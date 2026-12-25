// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 系统更新记录（设置 › 在线更新 › 更新记录、更新后的提示）。
 *
 * 结果从两处来：
 *   1. updater 侧车 GET /status 里的安装状态。它由宿主上 root 的 rst-update.sh / install.sh 写在
 *      app 挂不到的 .rst-update/ 里，在线安装、手动 rst-update.sh、回滚、重跑 install.sh 都经过它。
 *      方向只有「updater → app」：root 脚本从不读 app 这边的记录，所以这张表被改了也影响不到宿主。
 *   2. 启动时比对版本：这个进程的版本比上次见到的新，而 updater 没有对应的结果（没配 updater、
 *      手动 docker load 换镜像），记一条方式未知的成功；之后等到了 updater 的结果再补全。
 *
 * 没有历史时只写一行 BASELINE（不展示），不编造记录。
 */
import { Prisma, type SystemUpdate } from '@prisma/client'

import { isDemoMode } from '../lib/demo'
import { logger } from '../lib/logger'
import { prisma } from '../lib/prisma'
import {
  notesBetween,
  packagedReleaseNotes,
  sanitizeReleaseNotes,
  type ReleaseNote,
} from '../lib/release-notes'
import { verLte } from '../lib/rstlic/release-store'
import { APP_VERSION } from '../lib/version'
import { getReleaseStore } from './license'
import { getUpdaterState, type InstallStatus, type UpdaterState } from './updater'

export type UpdateMethod = 'ONLINE' | 'INSTALLER' | 'CLI'

/** 更新页显示最近几次更新；没有记录时显示当前及之前共几个版本的说明 */
const SHOWN = 3
const ACTIVE = new Set(['queued', 'verifying', 'installing'])
/** updater 与 app 同时启动，刚起来时连不上不等于没有结果：这段时间内先不靠版本比对下结论 */
const UPDATER_GRACE_S = 120
const WATCH_INTERVAL_MS = 15_000
const WATCH_LIMIT_MS = 10 * 60_000

const newer = (a: string, b: string) => !verLte(a, b)
/** 版本比对得出的记录 / 起点，等到 updater 的结果后可以被补全 */
const isProvisional = (row: SystemUpdate) => row.statusKey === 'baseline' || row.statusKey.startsWith('detected:')

/** rst-update.sh / install.sh 写的 requested_by → 方式与操作人 */
export function describeRequester(by: string | undefined): { method: UpdateMethod | null; operator: string | null } {
  if (by === 'host') return { method: 'CLI', operator: null }
  if (by === 'installer') return { method: 'INSTALLER', operator: null }
  // --recover 收尾的是一次被中断的安装，原来是谁、怎么发起的已经不知道了
  if (!by || by === 'recover') return { method: null, operator: null }
  return { method: 'ONLINE', operator: by }
}

function isDuplicate(e: unknown): boolean {
  return e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002'
}

async function insert(data: Prisma.SystemUpdateCreateInput): Promise<void> {
  try {
    await prisma.systemUpdate.create({ data })
  } catch (e) {
    // 多节点 / 并发请求同时记同一件事：唯一键挡下后来的
    if (!isDuplicate(e)) throw e
  }
}

const latestRow = () => prisma.systemUpdate.findFirst({ orderBy: { createdAt: 'desc' } })

/** 没装成的版本，它的说明不在当前镜像里，从暂存区的签名清单取 */
async function notesForAttempt(from: string | null, to: string): Promise<ReleaseNote[]> {
  const local = notesBetween(packagedReleaseNotes(), from, to)
  if (local.some((n) => n.version === to)) return local
  const staged = await getReleaseStore()?.stagedNotes()
  return staged?.version === to ? notesBetween(staged.notes, from, to) : local
}

async function recordStatus(s: InstallStatus, latest: SystemUpdate | null): Promise<void> {
  if (!s.version || !s.started_at) return
  const finishedAt = new Date(s.updated_at ?? '')
  if (Number.isNaN(finishedAt.getTime())) return
  const statusKey = `${s.started_at}|${s.version}`.slice(0, 200)
  if (await prisma.systemUpdate.findUnique({ where: { statusKey }, select: { id: true } })) return

  const succeeded = s.state === 'healthy'
  // healthy 却不是这个进程的版本：回答的是重启前的旧进程，或之后又换过版本，都不能记成「已更新到」
  if (succeeded && s.version !== APP_VERSION) return
  if (latest) {
    // 起点之前的旧结果不补记：那时还没有这个功能，也排不进现在的顺序
    // （补全「版本比对」那条除外：它可能比结果晚写进来）
    const completes = succeeded && isProvisional(latest) && latest.toVersion === s.version
    if (finishedAt <= latest.createdAt && !completes) return
    // 多节点各自升级到同一版：已经有完整的一条了
    if (succeeded && latest.result === 'SUCCESS' && latest.toVersion === s.version && !isProvisional(latest)) return
  } else if (!succeeded) {
    return
  }

  const from = s.from_version || latest?.runningVersion || null
  const notes = succeeded ? [] : await notesForAttempt(from, s.version)
  const data = {
    statusKey,
    result: succeeded ? 'SUCCESS' : s.state === 'rolled_back' ? 'ROLLED_BACK' : 'FAILED',
    fromVersion: from,
    toVersion: s.version,
    runningVersion: APP_VERSION,
    ...describeRequester(s.requested_by),
    message: succeeded ? null : (s.message ?? '').slice(0, 1000) || null,
    ...(notes.length ? { notes: notes as unknown as Prisma.InputJsonValue } : {}),
    finishedAt,
  }
  // --recover 收尾的是上一条失败的那次更新：改它的结果，不另算一次
  if (s.requested_by === 'recover' && latest?.result === 'FAILED' && latest.toVersion === s.version) {
    await prisma.systemUpdate.update({
      where: { id: latest.id },
      data: { statusKey, result: data.result, message: data.message, runningVersion: APP_VERSION, finishedAt },
    })
    return
  }
  // 启动时先按版本比对记了一条，现在等到了真正的结果：补全那一条，不另加一条
  if (latest && isProvisional(latest) && latest.toVersion === s.version) {
    if (latest.statusKey !== 'baseline') data.fromVersion ??= latest.fromVersion
    try {
      await prisma.systemUpdate.update({ where: { id: latest.id }, data })
    } catch (e) {
      if (!isDuplicate(e)) throw e
    }
    return
  }
  await insert(data)
}

/**
 * 把 updater 的结果与当前版本对进记录里。幂等，可以随时调用。
 * 返回 active 表示安装还在进行（此时不下任何结论：健康检查没过还会回滚）。
 */
export async function reconcileUpdates(known?: UpdaterState): Promise<'active' | 'settled'> {
  const state = known ?? (await getUpdaterState())
  if (state.available) {
    if (state.busy || (state.install && ACTIVE.has(state.install.state))) return 'active'
    if (state.install) await recordStatus(state.install, await latestRow())
  } else if (state.reason !== 'not_configured' && process.uptime() < UPDATER_GRACE_S) {
    return 'settled'
  }

  const latest = await latestRow()
  if (!latest) {
    await insert({
      statusKey: 'baseline',
      result: 'BASELINE',
      toVersion: APP_VERSION,
      runningVersion: APP_VERSION,
      finishedAt: new Date(),
    })
  } else if (newer(APP_VERSION, latest.runningVersion)) {
    // 只认变新：多节点滚动升级时，还没升级的旧节点重启不该记成一次降级
    await insert({
      statusKey: `detected:${latest.id}`,
      result: 'SUCCESS',
      fromVersion: latest.runningVersion,
      toVersion: APP_VERSION,
      runningVersion: APP_VERSION,
      finishedAt: new Date(),
    })
  }
  return 'settled'
}

/** 记录是附加信息：出错只记日志，绝不影响启动、更新和页面其余部分 */
export async function safeReconcile(known?: UpdaterState): Promise<'active' | 'settled'> {
  try {
    return await reconcileUpdates(known)
  } catch (e) {
    logger.warn(`[Release] 更新记录写入失败(忽略): ${(e as Error).message}`)
    return 'settled'
  }
}

/**
 * 启动后跟一段时间：升级到新版本时，本进程先起来，updater 过了健康检查才写结果。
 * 安装进行中一直跟；否则最多 10 分钟（install.sh 在 app 就绪后才写结果）。
 */
export function startUpdateHistory(): void {
  const startedAt = Date.now()
  const tick = async () => {
    const r = await safeReconcile()
    if (r === 'active' || Date.now() - startedAt < WATCH_LIMIT_MS) {
      setTimeout(() => void tick(), WATCH_INTERVAL_MS).unref()
    }
  }
  void tick()
}

export interface UpdateRecordView {
  id: string
  from: string | null
  to: string
  result: 'SUCCESS' | 'FAILED' | 'ROLLED_BACK'
  running: string
  method: UpdateMethod | null
  operator: string | null
  message: string | null
  finishedAt: string
  notes: ReleaseNote[]
}

function toView(row: SystemUpdate): UpdateRecordView {
  const stored = sanitizeReleaseNotes(row.notes)
  return {
    id: row.id,
    from: row.fromVersion,
    to: row.toVersion,
    result: row.result as UpdateRecordView['result'],
    running: row.runningVersion,
    method: row.method as UpdateMethod | null,
    operator: row.operator,
    message: row.message,
    finishedAt: row.finishedAt.toISOString(),
    notes: stored.length ? stored : notesBetween(packagedReleaseNotes(), row.fromVersion, row.toVersion),
  }
}

/** 最近三次更新；一次都没有时给当前及之前共三个版本的说明 */
export async function getUpdateHistory(): Promise<{ records: UpdateRecordView[]; recent: ReleaseNote[] }> {
  await safeReconcile()
  const rows = await prisma.systemUpdate.findMany({
    where: { result: { not: 'BASELINE' } },
    orderBy: { createdAt: 'desc' },
    take: SHOWN,
  })
  if (rows.length) return { records: rows.map(toView), recent: [] }
  return { records: [], recent: notesBetween(packagedReleaseNotes(), '0.0', APP_VERSION).slice(0, SHOWN) }
}

const PENDING = { result: 'SUCCESS', acknowledgedAt: null }

/**
 * 更新后的提示：还没人点「知道了」的成功更新。连着升了几次都没人看过，就从最早那次的起点算起，
 * 中间的版本也包括进来。之后又回滚了（当前版本不是最后一次更新到的版本）不提示。
 */
export async function getUpdateNotice(): Promise<{ from: string | null; to: string; notes: ReleaseNote[] } | null> {
  // 演示环境的访客共用管理员账号，也写不了「知道了」
  if (isDemoMode()) return null
  await safeReconcile()
  const rows = await prisma.systemUpdate.findMany({ where: PENDING, orderBy: { createdAt: 'desc' } })
  if (!rows.length || rows[0].toVersion !== APP_VERSION) return null
  const from = rows[rows.length - 1].fromVersion
  return { from, to: APP_VERSION, notes: notesBetween(packagedReleaseNotes(), from, APP_VERSION) }
}

export async function acknowledgeUpdateNotice(): Promise<void> {
  await prisma.systemUpdate.updateMany({ where: PENDING, data: { acknowledgedAt: new Date() } })
}
