// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 审计哈希链的数据库侧操作：存量回填、校验、保留期清理（锚点）、导出读取、保留天数设置。
 *
 * 链本身由数据库触发器维护（迁移 20261023000010_audit_hash_chain_triggers），这里只读不写链字段。
 * 会改数据的操作（回填、清理、检查点、验证约束）全部走迁移里的 SECURITY DEFINER 函数：
 * 最小权限部署下应用账号对这几张表只有 SELECT/INSERT。
 * 查询走 $queryRaw：新列新表用原始 SQL，在 Prisma Client 未重新生成的环境里照样工作，也便于
 * 直接调用库内的 audit_log_compute_hash() —— 校验与写入用同一个函数，杜绝两份实现不一致导致的误报。
 *
 * 不用长事务：全量校验与导出都按 seq（或 createdAt+id）keyset 分批、每批一条短查询。
 * why：长事务占着连接、挡住 vacuum。代价是读的过程中保留期清理可能删掉链头 ——
 * 校验在发现缺口时会重读锚点，确认是清理造成的就从新锚点接着校验，不误报；导出则在 _meta 里注明。
 */
import { Prisma } from '@prisma/client'
import { prisma } from '../lib/prisma'
import { logger } from '../lib/logger'
import { getRedisConnection } from '../lib/redis'
import {
  GENESIS_HASH,
  chainStartSeq,
  createChainVerifier,
  nextSeq,
  type ChainBreak,
} from '../lib/audit-chain'
import { writeAuditLog } from './audit'

type Db = Prisma.TransactionClient | typeof prisma

const VERIFY_BATCH = 5000
/** 一次 purge 调用至多删这么多行（一个短事务），调用方循环直到删完 */
const PURGE_BATCH = 50_000
/** 校验途中因清理换锚点而续跑的上限，超过则报「范围已变化」 */
const VERIFY_MAX_RESTARTS = 3

/**
 * Date 参数显式转成「UTC 的无时区 timestamp」再和列比较。
 * why：AuditLog.createdAt 是 timestamp(3)（无时区，存的是 UTC）。原始 SQL 里直接传 Date，
 * 驱动可能按 timestamptz 发送，再被会话 TimeZone 隐式换算 —— 库的时区不是 UTC 时边界就偏了几个小时。
 */
function utcTs(d: Date): Prisma.Sql {
  return Prisma.sql`(${d.toISOString()}::timestamptz AT TIME ZONE 'UTC')`
}

const sleep = (ms: number) => new Promise((res) => setTimeout(res, ms))

export interface ChainAnchor {
  seq: number
  hash: string
  cutoff: Date
  createdAt: Date
}

export interface ChainState {
  tenantId: string
  legacyCount: number | null
  legacyDone: number
  legacyTailHash: string | null
  backfillCompletedAt: Date | null
  checkpointSeq: number | null
  checkpointHash: string | null
  checkpointAt: Date | null
  lastFullVerifyAt: Date | null
  updatedAt: Date
}

/**
 * OK          校验通过
 * BROKEN      发现断链（break 给出第一处）
 * BACKFILLING 存量回填尚未完成：只校验了新段（seq >= 1），存量段待回填完再校验，不算告警
 * UNSEALED    回填已完成却仍有未入链的记录（触发器被关闭或被绕过）——按异常处理
 * CHANGED     校验途中链头被保留期清理反复截断，范围已变化，请重试（不是断链）
 */
export type ChainVerifyStatus = 'OK' | 'BROKEN' | 'BACKFILLING' | 'UNSEALED' | 'CHANGED'

export interface ChainVerifyResult {
  ok: boolean
  status: ChainVerifyStatus
  tenantId: string
  /** 实际校验的 seq 区间（含两端）；区间内无记录时为 null */
  fromSeq: number | null
  toSeq: number | null
  checked: number
  /** 当前链尾 seq */
  headSeq: number | null
  /** 校验到的最后一条（供增量校验检查点与链尾外送） */
  verifiedHead: { seq: number; hash: string } | null
  /** 是否从检查点增量校验（检查点无效时会自动退回全量） */
  incremental: boolean
  anchor: ChainAnchor | null
  backfill: { legacyCount: number | null; legacyDone: number; completed: boolean } | null
  break: ChainBreak | null
  verifiedAt: string
}

export async function latestAnchor(tenantId: string, db: Db = prisma): Promise<ChainAnchor | null> {
  const rows = await db.$queryRaw<ChainAnchor[]>`
    SELECT "seq", "hash", "cutoff", "createdAt" FROM "AuditChainAnchor"
     WHERE "tenantId" = ${tenantId}
     ORDER BY "seq" DESC LIMIT 1`
  return rows[0] ?? null
}

export async function getChainState(tenantId: string, db: Db = prisma): Promise<ChainState | null> {
  const rows = await db.$queryRaw<ChainState[]>`
    SELECT "tenantId", "legacyCount", "legacyDone", "legacyTailHash", "backfillCompletedAt",
           "checkpointSeq", "checkpointHash", "checkpointAt", "lastFullVerifyAt", "updatedAt"
      FROM "AuditChainState" WHERE "tenantId" = ${tenantId}`
  return rows[0] ?? null
}

/** 缺行 = 迁移后才建的租户，没有存量 */
function backfillCompleted(state: ChainState | null): boolean {
  return !state || state.backfillCompletedAt !== null
}

async function scalarSeq(db: Db, query: Prisma.Sql): Promise<number | null> {
  const rows = await db.$queryRaw<{ seq: number | null }[]>(query)
  const v = rows[0]?.seq
  return v === null || v === undefined ? null : Number(v)
}

/**
 * 回填完成时库函数写进新段的那条「存量入链完成」记录（取最早一条：之后再有人插同类记录也盖不掉它）。
 * 存量段的 L 与链尾 hash 以它为准，而不是可变的状态列。
 */
async function legacyCompletionRecord(tenantId: string): Promise<{ seq: number; legacyCount: number; legacyTailHash: string } | null> {
  const rows = await prisma.$queryRaw<{ seq: number; legacyCount: number | null; legacyTailHash: string | null }[]>`
    SELECT "seq", ("metadata"->>'legacyCount')::int AS "legacyCount", "metadata"->>'legacyTailHash' AS "legacyTailHash"
      FROM "AuditLog"
     WHERE "tenantId" = ${tenantId} AND "seq" > 0 AND "type" = 'AUDIT_VERIFY'
       AND "metadata"->>'event' = 'legacy_backfill_complete'
     ORDER BY "seq" ASC LIMIT 1`
  const r = rows[0]
  if (!r || r.legacyCount === null || !r.legacyTailHash) return null
  return { seq: Number(r.seq), legacyCount: Number(r.legacyCount), legacyTailHash: r.legacyTailHash }
}

export interface VerifyOptions {
  from?: Date
  to?: Date
  /** 增量校验：从已校验过的检查点之后开始（每日任务用）；检查点无效时自动退回全量 */
  startAt?: { seq: number; hash: string }
}

/**
 * 校验一个租户的链（可选时间范围 / 检查点），返回第一处断链。
 *
 * 不给 from / startAt：从最新锚点（或链头）起校验，能发现被删的链头、中间缺失、篡改。
 * 给 from：从该时间点附近的第一条起，先核对它与前一条的衔接再往后。
 * 发现不了的：链尾被整段删掉（没有后继可比对）—— 靠每日校验把链尾 seq/hash 外送留存。
 */
export async function verifyAuditChain(tenantId: string, opts: VerifyOptions = {}): Promise<ChainVerifyResult> {
  const db = prisma
  const state = await getChainState(tenantId, db)
  const done = backfillCompleted(state)
  let anchor = await latestAnchor(tenantId, db)
  const headSeq = await scalarSeq(db, Prisma.sql`SELECT MAX("seq")::int AS seq FROM "AuditLog" WHERE "tenantId" = ${tenantId}`)

  const base = {
    tenantId,
    headSeq,
    backfill: state ? { legacyCount: state.legacyCount, legacyDone: state.legacyDone, completed: done } : null,
    verifiedAt: new Date().toISOString(),
  }
  const result = (r: Omit<ChainVerifyResult, keyof typeof base | 'anchor' | 'incremental'> & { incremental?: boolean }): ChainVerifyResult => ({
    ...base, anchor, incremental: false, ...r,
  })
  const empty = (status: ChainVerifyStatus, ok = true) =>
    result({ ok, status, fromSeq: null, toSeq: null, checked: 0, verifiedHead: null, break: null })

  if (done) {
    // 回填已完成却仍有 seq 为空的行：只可能是关掉触发器插进来的
    const unsealed = await db.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM "AuditLog" WHERE "tenantId" = ${tenantId} AND "seq" IS NULL LIMIT 1`
    if (unsealed[0]) return empty('UNSEALED', false)
  }
  const okStatus: ChainVerifyStatus = done ? 'OK' : 'BACKFILLING'

  // 存量段的 L 与链尾 hash 以链内的完成记录为准
  let legacyCount = 0
  let legacyTailHash: string | null = null
  if (done && (state?.legacyCount ?? 0) > 0) {
    const rec = await legacyCompletionRecord(tenantId)
    // 链头已被清理到完成记录之后：存量段与衔接处都不在了，不再需要它
    const crossingGone = anchor !== null && rec !== null && anchor.seq >= rec.seq
    if (!crossingGone && (!rec || rec.legacyCount !== state!.legacyCount)) {
      if (!(anchor && anchor.seq >= 1)) {
        return result({
          ok: false, status: 'BROKEN', fromSeq: null, toSeq: null, checked: 0, verifiedHead: null,
          break: {
            reason: 'LEGACY_TAIL_MISMATCH', seq: 1, id: null, createdAt: null,
            expected: `legacyCount=${state!.legacyCount}`, actual: rec ? `legacyCount=${rec.legacyCount}` : 'completion record missing',
          },
        })
      }
    }
    legacyCount = rec?.legacyCount ?? state!.legacyCount!
    legacyTailHash = rec?.legacyTailHash ?? null
  }

  // 回填进行中只看新段（seq >= 1）：存量段还没写完，校验它只会得到误报
  const floorOf = (a: ChainAnchor | null) =>
    !done ? { seq: 0, hash: GENESIS_HASH } : a ? { seq: a.seq, hash: a.hash } : { seq: chainStartSeq(legacyCount), hash: GENESIS_HASH }
  let floor = floorOf(anchor)

  const toSeq = opts.to
    ? await scalarSeq(db, Prisma.sql`SELECT MAX("seq")::int AS seq FROM "AuditLog" WHERE "tenantId" = ${tenantId} AND "createdAt" <= ${utcTs(opts.to)} AND "seq" > ${floor.seq}`)
    : headSeq

  // 起点
  let start: { seq: number; hash: string }
  let incremental = false
  if (opts.startAt && (await checkpointUsable(tenantId, opts.startAt, floor, headSeq))) {
    start = opts.startAt
    incremental = true
  } else if (opts.from) {
    const fromSeq = await scalarSeq(
      db,
      Prisma.sql`SELECT MIN("seq")::int AS seq FROM "AuditLog" WHERE "tenantId" = ${tenantId} AND "createdAt" >= ${utcTs(opts.from)} AND "seq" > ${floor.seq}`
    )
    if (fromSeq === null) return empty(okStatus)
    // seq 0 不存在：1 的前驱是 -1（有存量段时）或链头 0
    const predSeq = fromSeq === 1 ? (legacyCount > 0 && done ? -1 : 0) : fromSeq - 1
    if (predSeq === floor.seq) {
      start = floor
    } else {
      const pred = await db.$queryRaw<{ hash: string }[]>`
        SELECT "hash" FROM "AuditLog" WHERE "tenantId" = ${tenantId} AND "seq" = ${predSeq}`
      if (!pred[0]) {
        // 前驱不在：可能是刚好被清理掉了 —— 重读锚点再判断
        const fresh = await latestAnchor(tenantId, db)
        if (fresh && fresh.seq >= predSeq) {
          anchor = fresh
          floor = floorOf(fresh)
          start = floor
        } else {
          const first = await db.$queryRaw<{ id: string; createdAt: Date }[]>`
            SELECT "id", "createdAt" FROM "AuditLog" WHERE "tenantId" = ${tenantId} AND "seq" = ${fromSeq}`
          return result({
            ok: false, status: 'BROKEN', fromSeq, toSeq, checked: 0, verifiedHead: null,
            break: {
              reason: 'MISSING_PREDECESSOR', seq: fromSeq, id: first[0]?.id ?? null,
              createdAt: first[0]?.createdAt ? first[0].createdAt.toISOString() : null,
              expected: String(predSeq), actual: 'missing',
            },
          })
        }
      } else {
        start = { seq: predSeq, hash: pred[0].hash }
      }
    }
  } else {
    start = floor
  }

  if (toSeq === null || toSeq < nextSeq(start.seq)) {
    return result({ ok: true, status: okStatus, fromSeq: null, toSeq: null, checked: 0, verifiedHead: start, break: null, incremental })
  }

  let verifier = createChainVerifier(start, { legacyTailHash })
  let cursor = start.seq
  let firstSeq: number | null = null
  let checkedBefore = 0
  let restarts = 0

  for (;;) {
    const rows = await db.$queryRaw<
      { id: string; seq: number; prevHash: string; hash: string; recomputed: string; createdAt: Date }[]
    >`
      SELECT a."id", a."seq", a."prevHash", a."hash", a."createdAt",
             public.audit_log_compute_hash(a.*) AS recomputed
        FROM "AuditLog" a
       WHERE a."tenantId" = ${tenantId} AND a."seq" > ${cursor} AND a."seq" <= ${toSeq}
       ORDER BY a."seq" ASC
       LIMIT ${VERIFY_BATCH}`

    let broke: ChainBreak | null = null
    for (const row of rows) {
      const seq = Number(row.seq)
      if (firstSeq === null) firstSeq = seq
      broke = verifier.push({ ...row, seq })
      if (broke) break
    }

    // 缺口可能是读的过程中保留期清理截掉了链头：锚点前进到缺口处或之后，就从新锚点接着校验
    const gapEnd = !broke && rows.length < VERIFY_BATCH && verifier.last.seq < toSeq
    if ((broke && (broke.reason === 'SEQ_GAP' || broke.reason === 'PREV_HASH_MISMATCH')) || gapEnd) {
      const fresh = done ? await latestAnchor(tenantId, db) : null
      const expected = nextSeq(verifier.last.seq)
      if (fresh && (!anchor || fresh.seq > anchor.seq) && fresh.seq >= expected) {
        if (++restarts > VERIFY_MAX_RESTARTS) return empty('CHANGED', false)
        anchor = fresh
        checkedBefore += verifier.checked
        verifier = createChainVerifier({ seq: fresh.seq, hash: fresh.hash }, { legacyTailHash })
        cursor = fresh.seq
        continue
      }
    }

    if (broke) {
      return result({
        ok: false, status: 'BROKEN', fromSeq: firstSeq, toSeq, checked: checkedBefore + verifier.checked,
        verifiedHead: verifier.last, break: broke, incremental,
      })
    }
    if (rows.length === 0 || rows.length < VERIFY_BATCH) break
    cursor = Number(rows[rows.length - 1].seq)
  }

  // 区间末尾缺行：最后一条之后到 toSeq 之间不该有空洞
  if (verifier.last.seq < toSeq) {
    const missing = nextSeq(verifier.last.seq)
    return result({
      ok: false, status: 'BROKEN', fromSeq: firstSeq, toSeq, checked: checkedBefore + verifier.checked,
      verifiedHead: verifier.last, incremental,
      break: { reason: 'SEQ_GAP', seq: missing, id: null, createdAt: null, expected: String(missing), actual: 'missing' },
    })
  }

  return result({
    ok: true, status: okStatus, fromSeq: firstSeq, toSeq, checked: checkedBefore + verifier.checked,
    verifiedHead: verifier.last, break: null, incremental,
  })
}

/**
 * 检查点能否用作增量校验起点。不能用就退回全量 —— 检查点被改坏不该让校验「致盲」：
 * 越过链尾、指向的记录 hash 对不上、或落在已清理的区间之前，都视为无效。
 */
async function checkpointUsable(
  tenantId: string,
  cp: { seq: number; hash: string },
  floor: { seq: number; hash: string },
  headSeq: number | null
): Promise<boolean> {
  if (cp.seq < floor.seq) return false
  if (headSeq !== null && cp.seq > headSeq) return false
  if (cp.seq === floor.seq) return cp.hash === floor.hash
  const row = await prisma.$queryRaw<{ hash: string }[]>`
    SELECT "hash" FROM "AuditLog" WHERE "tenantId" = ${tenantId} AND "seq" = ${cp.seq}`
  return row[0]?.hash === cp.hash
}

/** 记下每日校验的检查点（下次从这里增量校验）。库函数 + 状态表守卫保证它只能前进、指向真实位置 */
export async function saveVerifyCheckpoint(tenantId: string, head: { seq: number; hash: string }, full: boolean): Promise<void> {
  await prisma.$executeRaw`SELECT public.audit_chain_save_checkpoint(${tenantId}, ${head.seq}::int, ${head.hash}, ${full})`
}

// ---------------------------------------------------------------------------
// 存量回填
// ---------------------------------------------------------------------------

export interface BackfillProgress {
  tenantId: string
  legacyCount: number | null
  legacyDone: number
  backfillStartedAt: Date | null
  updatedAt: Date
}

/** 尚未完成回填的租户（运维查看进度用；也可直接查表，见 docs） */
export async function getBackfillProgress(): Promise<BackfillProgress[]> {
  return prisma.$queryRaw<BackfillProgress[]>`
    SELECT "tenantId", "legacyCount", "legacyDone", "backfillStartedAt", "updatedAt"
      FROM "AuditChainState" WHERE "backfillCompletedAt" IS NULL ORDER BY "tenantId"`
}

let backfillRunning = false
/** 每租户连续报错次数（进程内）；到阈值告警一次 */
const backfillErrors = new Map<string, number>()
const BACKFILL_ERROR_ALERT = 3
/** 拿锁冲突时的退避（毫秒）：多实例同时启动时常见，短暂等一下通常就轮到自己或对方已做完 */
const LOCK_BACKOFF_MS = [500, 1000, 2000]

/**
 * 把迁移前的存量审计分批入链。每批调用一次 SECURITY DEFINER 函数 audit_chain_backfill_step
 * （一个短事务），批间暂停限速。可中断可续跑；多实例时同一租户由库内 try-lock 互斥，
 * 拿不到锁短暂退避重试，仍拿不到就跳过（另一实例在做）。完成时库函数在同一事务里把
 * 「存量入链完成」记录写进链；全部租户完成后验证迁移里 NOT VALID 的约束。
 */
export async function runAuditBackfill(opts: { batchSize?: number; pauseMs?: number } = {}): Promise<{
  rows: number
  pending: number
}> {
  const batchSize = opts.batchSize ?? 1000
  const pauseMs = opts.pauseMs ?? 50
  if (backfillRunning) return { rows: 0, pending: -1 }
  backfillRunning = true
  let rows = 0
  try {
    const pending = await getBackfillProgress()
    for (const p of pending) {
      let batches = 0
      let lockRetries = 0
      for (;;) {
        let n: number
        try {
          const r = await prisma.$queryRaw<{ n: number }[]>`SELECT public.audit_chain_backfill_step(${p.tenantId}, ${batchSize}::int) AS n`
          n = Number(r[0]?.n ?? -2)
          backfillErrors.delete(p.tenantId)
        } catch (err) {
          await recordBackfillError(p.tenantId, err)
          break
        }
        if (n === -1) {
          if (lockRetries < LOCK_BACKOFF_MS.length) {
            await sleep(LOCK_BACKOFF_MS[lockRetries++])
            continue
          }
          logger.warn({ tenantId: p.tenantId }, '[AuditChain] 存量回填锁被其他会话持有，本轮跳过该租户')
          break
        }
        if (n === -3) {
          logger.error({ tenantId: p.tenantId }, '[AuditChain] 存量回填计数对不上（存量行被删过），回填无法完成，需人工排查')
          break
        }
        if (n < 0) break
        lockRetries = 0
        rows += n
        batches++
        if (batches % 100 === 0) {
          const s = await getChainState(p.tenantId)
          logger.info({ tenantId: p.tenantId, done: s?.legacyDone, total: s?.legacyCount }, '[AuditChain] 存量回填进行中')
        }
        if (n < batchSize) {
          logger.info({ tenantId: p.tenantId }, '[AuditChain] 存量回填完成')
          break
        }
        if (pauseMs > 0) await sleep(pauseMs)
      }
    }
    const left = await getBackfillProgress()
    if (left.length === 0) await prisma.$executeRaw`SELECT public.audit_chain_validate_constraints()`
    return { rows, pending: left.length }
  } finally {
    backfillRunning = false
  }
}

async function recordBackfillError(tenantId: string, err: unknown): Promise<void> {
  const count = (backfillErrors.get(tenantId) ?? 0) + 1
  backfillErrors.set(tenantId, count)
  const message = err instanceof Error ? err.message : String(err)
  logger.error({ tenantId, err: message, consecutive: count }, '[AuditChain] 存量回填出错')
  if (count === BACKFILL_ERROR_ALERT) {
    await alertBackfillProblem(tenantId, `存量审计入链连续 ${count} 次出错：${message.slice(0, 200)}`)
  }
}

/** 回填停滞阈值：这么久没有进展就告警（锁被外部长期占用、反复出错、计数对不上） */
export const BACKFILL_STALL_MS = 24 * 60 * 60 * 1000

/**
 * 每日任务调用：找出停滞的回填并告警（站内通知管理员 + WARNING 审计）。
 * updatedAt 每封存一条就刷新一次，迁移时也会写入，所以「从未开始」同样能被发现。
 */
export async function checkBackfillStall(now: Date): Promise<string[]> {
  const stalled = (await getBackfillProgress()).filter((p) => now.getTime() - new Date(p.updatedAt).getTime() > BACKFILL_STALL_MS)
  for (const p of stalled) {
    await alertBackfillProblem(
      p.tenantId,
      `存量审计入链已超过 24 小时没有进展（${p.legacyDone} / ${p.legacyCount ?? '未开始'}）。可能原因：回填锁被其他会话长期占用、反复出错或存量行被删除。回填完成前不执行审计保留期清理。`
    )
  }
  return stalled.map((p) => p.tenantId)
}

async function alertBackfillProblem(tenantId: string, message: string): Promise<void> {
  logger.error({ tenantId, auditBackfillStalled: true }, `[AuditChain] ${message}`)
  await notifyAuditAdmins(tenantId, '审计存量入链异常', message, null)
  void writeAuditLog({ tenantId, type: 'AUDIT_VERIFY', severity: 'WARNING', success: false, action: '存量审计入链异常', errorMessage: message })
}

// ---------------------------------------------------------------------------
// 保留期清理
// ---------------------------------------------------------------------------

export interface PurgeResult {
  deleted: number
  anchorSeq: number | null
  cutoff: Date
  skipped?: 'BACKFILLING' | 'LOCKED'
}

/**
 * 删除超出保留期的链头一段（先写锚点，再删被覆盖的行），由库函数 audit_chain_purge 分批执行：
 * 每次至多 5 万行一个短事务，循环到删完。锚点触发器保证：已全部入链、锚点指向真实记录、
 * 只截链头、cutoff 至少 30 天前。存量回填完成前不清理。
 */
export async function purgeExpiredAuditLogs(tenantId: string, cutoff: Date): Promise<PurgeResult> {
  let deleted = 0
  let anchorSeq: number | null = null
  let lockRetries = 0
  for (;;) {
    const rows = await prisma.$queryRaw<{ deleted: number; anchor_seq: number | null; skipped: string | null }[]>`
      SELECT * FROM public.audit_chain_purge(${tenantId}, ${utcTs(cutoff)}::timestamp(3), ${PURGE_BATCH}::int)`
    const r = rows[0]
    if (r?.skipped === 'LOCKED') {
      if (lockRetries < LOCK_BACKOFF_MS.length) {
        await sleep(LOCK_BACKOFF_MS[lockRetries++])
        continue
      }
      return { deleted, anchorSeq, cutoff, skipped: 'LOCKED' }
    }
    if (r?.skipped === 'BACKFILLING') return { deleted, anchorSeq, cutoff, skipped: 'BACKFILLING' }
    const n = Number(r?.deleted ?? 0)
    if (n === 0) return { deleted, anchorSeq, cutoff }
    deleted += n
    anchorSeq = r.anchor_seq === null ? anchorSeq : Number(r.anchor_seq)
  }
}

// ---------------------------------------------------------------------------
// 导出 / 全量校验并发上限
// ---------------------------------------------------------------------------

/** 全局（跨实例）同时进行的审计导出 + 全量校验上限 */
export const AUDIT_HEAVY_MAX = 2
const HEAVY_KEY = 'audit:heavy-ops'
/** 槽位计数键的兜底过期：进程崩溃没来得及归还时，最多这么久后自愈 */
const HEAVY_TTL_SEC = 30 * 60

/**
 * 占一个「重操作」槽位；满了返回 null（调用方回 429）。
 * Redis 不可用时放行（可用性优先，单次导出本身已有行数上限与背压）。
 */
export async function acquireAuditHeavySlot(): Promise<(() => Promise<void>) | null> {
  let redis: ReturnType<typeof getRedisConnection>
  try {
    redis = getRedisConnection()
  } catch {
    return async () => {}
  }
  const withTimeout = <T>(p: Promise<T>) =>
    Promise.race([p, new Promise<never>((_, rej) => setTimeout(() => rej(new Error('redis timeout')), 1000))])
  try {
    const n = await withTimeout(redis.incr(HEAVY_KEY))
    await withTimeout(redis.expire(HEAVY_KEY, HEAVY_TTL_SEC))
    if (n > AUDIT_HEAVY_MAX) {
      await withTimeout(redis.decr(HEAVY_KEY)).catch(() => {})
      return null
    }
  } catch (err) {
    logger.warn({ err: (err as Error)?.message }, '[Audit] 重操作并发计数不可用，放行')
    return async () => {}
  }
  let released = false
  return async () => {
    if (released) return
    released = true
    await withTimeout(redis.decr(HEAVY_KEY)).catch(() => {})
  }
}

// ---------------------------------------------------------------------------
// 导出读取
// ---------------------------------------------------------------------------

export interface AuditExportFilter {
  type?: string
  userId?: string
  search?: string
  startDate?: Date
  endDate?: Date
}

export interface AuditExportRow {
  id: string
  tenantId: string
  seq: number | null
  prevHash: string | null
  hash: string | null
  createdAt: Date
  userId: string | null
  userName: string | null
  type: string
  action: string
  description: string | null
  severity: string
  resourceType: string | null
  resourceId: string | null
  resourceName: string | null
  before: unknown
  after: unknown
  ipAddress: string | null
  userAgent: string | null
  method: string | null
  path: string | null
  statusCode: number | null
  duration: number | null
  success: boolean
  errorMessage: string | null
  metadata: unknown
}

function exportWhere(tenantId: string, f: AuditExportFilter): Prisma.Sql {
  const parts: Prisma.Sql[] = [Prisma.sql`"tenantId" = ${tenantId}`]
  if (f.type) parts.push(Prisma.sql`"type" = ${f.type}`)
  if (f.userId) parts.push(Prisma.sql`"userId" = ${f.userId}`)
  if (f.startDate) parts.push(Prisma.sql`"createdAt" >= ${utcTs(f.startDate)}`)
  if (f.endDate) parts.push(Prisma.sql`"createdAt" <= ${utcTs(f.endDate)}`)
  if (f.search) {
    // ILIKE 的 % _ \ 按字面匹配，与列表接口 Prisma contains 的语义一致
    const like = '%' + f.search.replace(/[\\%_]/g, (m) => '\\' + m) + '%'
    parts.push(Prisma.sql`("action" ILIKE ${like} OR "description" ILIKE ${like} OR "userName" ILIKE ${like} OR "resourceName" ILIKE ${like})`)
  }
  return Prisma.join(parts, ' AND ')
}

const EXPORT_COLUMNS = Prisma.sql`
  "id", "tenantId", "seq", "prevHash", "hash", "createdAt", "userId", "userName",
  "type", "action", "description", "severity"::text AS "severity",
  "resourceType", "resourceId", "resourceName", "before", "after",
  "ipAddress", "userAgent", "method", "path", "statusCode", "duration",
  "success", "errorMessage", "metadata"`

/** 导出行数上限：一次导出一年量级的审计足够；更大的范围按时间分段导 */
export const AUDIT_EXPORT_MAX_ROWS = 500_000
const EXPORT_BATCH = 2000

export interface AuditExportCursor {
  anchor: ChainAnchor | null
  state: ChainState | null
  /** seq：按链顺序；createdAt：存量回填未完成时按时间顺序（封存状态在导出过程中会变） */
  order: 'seq' | 'createdAt'
  /** 取下一批；导完返回 null */
  next(): Promise<AuditExportRow[] | null>
}

/**
 * 打开一个导出游标：每批一条短查询（keyset 分页），不占长事务。
 *
 * 行序：回填已完成时按 seq（链顺序，便于外部核对 prevHash 首尾相接）；回填进行中按
 * (createdAt, id) —— 这两个键不会变，导出过程中有行被封存也不会重复或漏掉。
 * 元数据（锚点、存量段）在开头读一次；导出途中若恰好跑了保留期清理，开头几行可能已被删掉
 * （_meta 有说明），此时第一行的 prevHash 对应的是新锚点。
 */
export async function openAuditExport(tenantId: string, filter: AuditExportFilter): Promise<AuditExportCursor> {
  const where = exportWhere(tenantId, filter)
  const anchor = await latestAnchor(tenantId)
  const state = await getChainState(tenantId)
  const order: 'seq' | 'createdAt' = backfillCompleted(state) ? 'seq' : 'createdAt'

  let cursorSeq: number | null = null
  let cursorTs: Date | null = null
  let cursorId = ''
  let total = 0
  let finished = false

  async function next(): Promise<AuditExportRow[] | null> {
    if (finished || total >= AUDIT_EXPORT_MAX_ROWS) return null
    const limit = Math.min(EXPORT_BATCH, AUDIT_EXPORT_MAX_ROWS - total)
    let rows: AuditExportRow[]
    if (order === 'seq') {
      const after = cursorSeq === null ? Prisma.empty : Prisma.sql`AND "seq" > ${cursorSeq}`
      rows = await prisma.$queryRaw<AuditExportRow[]>`
        SELECT ${EXPORT_COLUMNS} FROM "AuditLog"
         WHERE ${where} ${after}
         ORDER BY "seq" ASC LIMIT ${limit}`
      if (rows.length > 0) cursorSeq = Number(rows[rows.length - 1].seq)
    } else {
      const after = cursorTs
        ? Prisma.sql`AND ("createdAt", "id") > (${utcTs(cursorTs)}, ${cursorId})`
        : Prisma.empty
      rows = await prisma.$queryRaw<AuditExportRow[]>`
        SELECT ${EXPORT_COLUMNS} FROM "AuditLog"
         WHERE ${where} ${after}
         ORDER BY "createdAt" ASC, "id" ASC LIMIT ${limit}`
      if (rows.length > 0) {
        cursorTs = rows[rows.length - 1].createdAt
        cursorId = rows[rows.length - 1].id
      }
    }
    for (const r of rows) if (r.seq !== null) r.seq = Number(r.seq)
    total += rows.length
    if (rows.length < limit) finished = true
    return rows.length > 0 ? rows : null
  }

  return { anchor, state, order, next }
}

// ---------------------------------------------------------------------------
// 保留天数（Tenant.settings 里的三个键）
// ---------------------------------------------------------------------------

export interface AuditRetentionSettings {
  /** 管理员设置的天数 */
  configured: number | null
  /** 最后一次生效的天数（授权期间每日刷新；降级后沿用它，0 = 永久） */
  lastEffective: number | null
  /** 已就降级沿用保留期通知过管理员的时间 */
  downgradeNotifiedAt: string | null
  /** 已就 public schema 对 PUBLIC 开放 CREATE 通知过管理员的时间 */
  schemaWarnedAt: string | null
}

export async function getAuditRetentionSettings(tenantId: string): Promise<AuditRetentionSettings> {
  const tenant = await prisma.tenant.findUnique({ where: { id: tenantId }, select: { settings: true } })
  const raw = (tenant?.settings && typeof tenant.settings === 'object' ? tenant.settings : {}) as Record<string, unknown>
  const int = (v: unknown, allowZero: boolean) =>
    typeof v === 'number' && Number.isInteger(v) && (allowZero ? v >= 0 : v > 0) ? v : null
  return {
    configured: int(raw.auditRetentionDays, false),
    lastEffective: int(raw.auditRetentionLastEffectiveDays, true),
    downgradeNotifiedAt: typeof raw.auditRetentionDowngradeNotifiedAt === 'string' ? raw.auditRetentionDowngradeNotifiedAt : null,
    schemaWarnedAt: typeof raw.auditPublicSchemaWarnedAt === 'string' ? raw.auditPublicSchemaWarnedAt : null,
  }
}

const RETENTION_KEYS = {
  configured: 'auditRetentionDays',
  lastEffective: 'auditRetentionLastEffectiveDays',
  downgradeNotifiedAt: 'auditRetentionDowngradeNotifiedAt',
  schemaWarnedAt: 'auditPublicSchemaWarnedAt',
} as const

/** 只改给出的键，settings JSON 里其他模块写的东西原样保留 */
export async function updateAuditRetentionSettings(
  tenantId: string,
  patch: Partial<{ configured: number; lastEffective: number; downgradeNotifiedAt: string | null; schemaWarnedAt: string }>
): Promise<void> {
  await prisma.$transaction(async (tx) => {
    // 行锁防并发覆盖：别的模块可能同时在改 settings 里的其他键
    await tx.$queryRaw`SELECT 1 FROM "Tenant" WHERE "id" = ${tenantId} FOR UPDATE`
    const tenant = await tx.tenant.findUnique({ where: { id: tenantId }, select: { settings: true } })
    const next = { ...((tenant?.settings && typeof tenant.settings === 'object' ? tenant.settings : {}) as Record<string, unknown>) }
    for (const [k, v] of Object.entries(patch)) {
      if (v === undefined) continue
      const key = RETENTION_KEYS[k as keyof typeof RETENTION_KEYS]
      if (v === null) delete next[key]
      else next[key] = v
    }
    await tx.tenant.update({ where: { id: tenantId }, data: { settings: next as Prisma.InputJsonValue } })
  })
}

// ---------------------------------------------------------------------------
// 通知
// ---------------------------------------------------------------------------

async function notifyAuditAdmins(tenantId: string, title: string, message: string, entityId: string | null): Promise<void> {
  try {
    const users = await prisma.user.findMany({
      where: { tenantId, isDeleted: false, isActive: true, role: { in: ['OPS_ADMIN', 'SOC_MANAGER'] } },
      select: { id: true },
    })
    if (users.length === 0) return
    await prisma.notification.createMany({
      data: users.map((u) => ({
        tenantId,
        userId: u.id,
        type: 'SYSTEM_ALERT' as const,
        title,
        message,
        priority: 'URGENT' as const,
        entityType: 'AUDIT_LOG',
        entityId,
        actionUrl: '/reports?view=audit',
        channels: ['IN_APP'],
      })),
    })
  } catch (err) {
    logger.error({ err: (err as Error)?.message, tenantId }, '[Audit] 管理员通知发送失败')
  }
}

/** 链校验失败（断链或有未入链记录）时给本租户的运维管理员与 SOC 主管发站内紧急通知 */
export async function notifyChainBroken(result: ChainVerifyResult): Promise<void> {
  if (result.status !== 'BROKEN' && result.status !== 'UNSEALED') return
  const b = result.break
  const message = result.status === 'UNSEALED'
    ? '发现未入链的审计记录（数据库触发器可能被关闭或绕过），请立即排查数据库访问记录。'
    : `审计链在 seq ${b?.seq} 处断开（${b?.reason}），审计记录可能被篡改或删除，请立即排查。`
  await notifyAuditAdmins(result.tenantId, '审计日志完整性校验失败', message, b?.id ?? null)
}

/** 许可证失效后沿用更长的历史保留期：通知一次，提醒续期或确认 */
// ---------------------------------------------------------------------------
// 清理下限（库内 owner-only 状态列，见迁移 audit_chain_set_retention_floor）
// ---------------------------------------------------------------------------

/** 设置清理下限：提高立即生效，降低 30 天后生效；实际变更会在链上留一条 AUDIT_RETENTION。返回当前生效下限 */
export async function setRetentionFloor(tenantId: string, days: number, actor: string): Promise<number> {
  const rows = await prisma.$queryRaw<{ floor: number }[]>`
    SELECT public.audit_chain_set_retention_floor(${tenantId}, ${days}::int, ${actor}) AS floor`
  return Number(rows[0]?.floor)
}

/** 当前生效的清理下限（天）；0 = 永久保留；从未设置过为 365 */
export async function getEffectiveFloor(tenantId: string): Promise<number> {
  const rows = await prisma.$queryRaw<{ floor: number }[]>`SELECT public.audit_chain_effective_floor(${tenantId}) AS floor`
  return Number(rows[0]?.floor ?? 365)
}

/** 挂起中的下限降低（运维查看用） */
export async function getPendingFloor(tenantId: string): Promise<{ days: number; effectiveAt: Date } | null> {
  const rows = await prisma.$queryRaw<{ days: number | null; at: Date | null }[]>`
    SELECT "retentionFloorPendingDays" AS days, "retentionFloorPendingAt" AS at
      FROM "AuditChainState" WHERE "tenantId" = ${tenantId}`
  const r = rows[0]
  return r && r.days !== null && r.at ? { days: Number(r.days), effectiveAt: r.at } : null
}

/** public schema 是否对 PUBLIC 开放 CREATE（纵深防御告警用） */
export async function publicSchemaOpenForCreate(): Promise<boolean> {
  const rows = await prisma.$queryRaw<{ open: boolean }[]>`
    SELECT EXISTS (
      SELECT 1 FROM pg_catalog.pg_namespace n,
             pg_catalog.aclexplode(COALESCE(n.nspacl, pg_catalog.acldefault('n'::"char", n.nspowner))) a
       WHERE n.nspname = 'public' AND a.grantee = 0 AND a.privilege_type = 'CREATE'
    ) AS open`
  return !!rows[0]?.open
}

/** 通知本租户运维管理员与 SOC 主管（供每日任务的一次性告警使用） */
export async function notifyAuditAdminsOnce(tenantId: string, title: string, message: string): Promise<void> {
  await notifyAuditAdmins(tenantId, title, message, null)
}