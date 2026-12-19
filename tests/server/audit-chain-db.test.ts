// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect, beforeAll, afterAll } from 'vitest'

/**
 * 审计哈希链真库测试：触发器（入链 / 拒绝 UPDATE、DELETE、TRUNCATE / 锚点）、多连接并发写、
 * 篡改检测、保留期清理、TS 规范化与 SQL 逐字一致。
 *
 * 需要已跑过迁移的 Postgres，且连接账号是超级用户（测试收尾要临时关触发器删测试数据）。
 * 设 TEST_DATABASE_URL 或 DATABASE_URL 才运行，否则整组跳过：
 *
 *   TEST_DATABASE_URL="postgresql://signaldesk:test@127.0.0.1:25491/signaldesk_test" \
 *     npx vitest run tests/server/audit-chain-db.test.ts
 */

const DB_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || ''
const hasDb = /:\/\/[^@]+@[^:/]+:\d+\//.test(DB_URL)

/* eslint-disable @typescript-eslint/no-explicit-any */
let prisma: any
let PrismaClient: any
let writeAuditLog: any
let chain: typeof import('../../server/services/audit-chain')
let lib: typeof import('../../server/lib/audit-chain')

const tenants: string[] = []

async function newTenant(label: string): Promise<string> {
  const t = await prisma.tenant.create({ data: { name: `audit-chain ${label} ${Date.now()}` }, select: { id: true } })
  tenants.push(t.id)
  return t.id
}

/** 以超级用户身份临时关掉触发器执行一段 SQL —— 模拟拿到库权限的攻击者 */
async function asAttacker(sql: string, ...params: unknown[]) {
  await prisma.$transaction([
    prisma.$executeRawUnsafe('SET LOCAL session_replication_role = replica'),
    prisma.$executeRawUnsafe(sql, ...params),
  ])
}

/** 设下限并让「降低需 30 天」的挂起值立即到期（关触发器把生效时间改到过去，只在测试里这么做） */
async function matureFloor(tenantId: string, days: number) {
  await chain.setRetentionFloor(tenantId, days, 'test')
  await asAttacker(
    `UPDATE "AuditChainState" SET "retentionFloorPendingAt" = (now() AT TIME ZONE 'UTC') - interval '1 day' WHERE "tenantId" = $1`,
    tenantId
  )
}

const SEALED_CHECK = 'CHECK ("seq" IS NOT NULL AND "prevHash" IS NOT NULL AND "hash" IS NOT NULL) NOT VALID'

/**
 * 造「迁移前的存量」：临时摘掉 CHECK、关掉触发器插入未入链的行，再以 NOT VALID 加回，
 * 并像迁移那样登记一条待回填状态。返回按 (createdAt, id) 排好序的行 id。
 */
async function seedLegacy(tenantId: string, n: number): Promise<string[]> {
  const at = (i: number) => new Date(Date.UTC(2025, 0, 1, 0, 0, Math.floor(i / 2)))
  const ids = Array.from({ length: n }, (_, i) => `lg-${tenantId}-${String(i).padStart(3, '0')}`)
  await prisma.$transaction([
    prisma.$executeRawUnsafe('ALTER TABLE "AuditLog" DROP CONSTRAINT "AuditLog_chain_sealed_check"'),
    prisma.$executeRawUnsafe('SET LOCAL session_replication_role = replica'),
    ...ids.map((id, i) =>
      prisma.$executeRawUnsafe(
        'INSERT INTO "AuditLog"("id","tenantId","type","action","metadata","createdAt") VALUES ($1, $2, \'LOGIN\', $3, $4::jsonb, $5)',
        id, tenantId, `legacy ${i}`, JSON.stringify({ i }), at(i)
      )
    ),
    prisma.$executeRawUnsafe(`ALTER TABLE "AuditLog" ADD CONSTRAINT "AuditLog_chain_sealed_check" ${SEALED_CHECK}`),
    prisma.$executeRawUnsafe('INSERT INTO "AuditChainState"("tenantId") VALUES ($1)', tenantId),
  ])
  return ids
}
beforeAll(async () => {
  if (!hasDb) return
  process.env.DATABASE_URL = DB_URL
  ;({ prisma } = await import('../../server/lib/prisma'))
  ;({ PrismaClient } = await import('@prisma/client'))
  ;({ writeAuditLog } = await import('../../server/services/audit'))
  chain = await import('../../server/services/audit-chain')
  lib = await import('../../server/lib/audit-chain')
}, 30000)

afterAll(async () => {
  if (!hasDb || !prisma) return
  for (const id of tenants) {
    await asAttacker('DELETE FROM "AuditLog" WHERE "tenantId" = $1', id).catch(() => {})
    await asAttacker('DELETE FROM "AuditChainAnchor" WHERE "tenantId" = $1', id).catch(() => {})
    await asAttacker('DELETE FROM "AuditChainState" WHERE "tenantId" = $1', id).catch(() => {})
    await prisma.tenant.deleteMany({ where: { id } }).catch(() => {})
  }
  await prisma.$disconnect().catch(() => {})
})

describe.skipIf(!hasDb)('audit chain (real Postgres)', () => {
  it('多连接（模拟多实例）并发写同一租户：seq 连续无重复，链校验通过', async () => {
    const tenantId = await newTenant('concurrency')
    const other = await newTenant('concurrency-other')
    // 每个客户端只开 3 条连接：与其他真库测试并行跑时不至于把 max_connections 吃光
    const url = DB_URL + (DB_URL.includes('?') ? '&' : '?') + 'connection_limit=3'
    const extra = [0, 1, 2].map(() => new PrismaClient({ datasources: { db: { url } } }))
    try {
      const writes: Promise<unknown>[] = []
      for (let i = 0; i < 40; i++) {
        const client = i % 4 === 0 ? prisma : extra[i % 3]
        writes.push(client.auditLog.create({ data: { tenantId, type: 'LOGIN', action: `并发 ${i}` } }))
        writes.push(client.auditLog.create({ data: { tenantId: other, type: 'LOGIN', action: `并发 ${i}` } }))
      }
      // 同一条 INSERT 多行
      writes.push(prisma.auditLog.createMany({ data: Array.from({ length: 10 }, (_, i) => ({ tenantId, type: 'LOGIN', action: `批量 ${i}` })) }))
      await Promise.all(writes)
    } finally {
      await Promise.all(extra.map((c) => c.$disconnect()))
    }

    const seqs: { seq: number }[] = await prisma.$queryRawUnsafe(
      'SELECT "seq" FROM "AuditLog" WHERE "tenantId" = $1 ORDER BY "seq"', tenantId
    )
    expect(seqs.map((r) => r.seq)).toEqual(Array.from({ length: 50 }, (_, i) => i + 1))

    const v = await chain.verifyAuditChain(tenantId)
    expect(v.ok).toBe(true)
    expect(v.checked).toBe(50)
    expect((await chain.verifyAuditChain(other)).checked).toBe(40)
  }, 60000)

  it('writeAuditLog 原签名照用，链字段由库内计算；TS 规范化与 SQL 逐字一致', async () => {
    const tenantId = await newTenant('compat')
    const ok = await writeAuditLog({
      tenantId, type: 'SECURITY', action: '兼容性', severity: 'WARNING',
      before: { n: 1e21, s: 'a\nb', nested: { z: 1, aa: [true, null, 0.5] } },
      metadata: { 中文: '值', tiny: 1.5e-7 },
    })
    expect(ok).toBe(true)

    const rows: any[] = []
    const cur = await chain.openAuditExport(tenantId, {})
    for (let b = await cur.next(); b; b = await cur.next()) rows.push(...b)
    expect(rows).toHaveLength(1)
    const r = rows[0]
    expect(r.seq).toBe(1)
    expect(r.prevHash).toBe(lib.GENESIS_HASH)
    expect(lib.computeAuditHash(r, r.prevHash)).toBe(r.hash)
  })

  it('UPDATE / DELETE / TRUNCATE 被触发器拒绝', async () => {
    const tenantId = await newTenant('append-only')
    await prisma.auditLog.create({ data: { tenantId, type: 'LOGIN', action: 'x' } })
    await expect(prisma.auditLog.updateMany({ where: { tenantId }, data: { action: 'y' } })).rejects.toThrow(/append-only/)
    await expect(prisma.auditLog.deleteMany({ where: { tenantId } })).rejects.toThrow(/append-only/)
    await expect(prisma.$executeRawUnsafe('TRUNCATE "AuditLog"')).rejects.toThrow(/append-only/)
    // 关掉触发器也插不进未入链的行（CHECK 约束）
    await expect(asAttacker(
      `INSERT INTO "AuditLog"("id","tenantId","type","action") VALUES ('forged-${Date.now()}', $1, 'LOGIN', 'forged')`, tenantId
    )).rejects.toThrow(/chain_sealed/)
  })

  it('绕过触发器篡改 / 删除中间记录 → 校验报出第一处断链', async () => {
    const tenantId = await newTenant('tamper')
    for (let i = 1; i <= 6; i++) await prisma.auditLog.create({ data: { tenantId, type: 'LOGIN', action: `a${i}` } })

    await asAttacker('UPDATE "AuditLog" SET "action" = \'被改过\' WHERE "tenantId" = $1 AND "seq" = 4', tenantId)
    let v = await chain.verifyAuditChain(tenantId)
    expect(v.ok).toBe(false)
    expect(v.break).toMatchObject({ reason: 'HASH_MISMATCH', seq: 4 })

    await asAttacker('DELETE FROM "AuditLog" WHERE "tenantId" = $1 AND "seq" = 2', tenantId)
    v = await chain.verifyAuditChain(tenantId)
    expect(v.break).toMatchObject({ reason: 'SEQ_GAP', seq: 3 })

    // 时间范围校验：只看第 5 条之后，前驱存在且未被改，区间内通过
    const r5: any[] = await prisma.$queryRawUnsafe('SELECT "createdAt" FROM "AuditLog" WHERE "tenantId" = $1 AND "seq" = 5', tenantId)
    v = await chain.verifyAuditChain(tenantId, { from: r5[0].createdAt })
    expect(v.ok).toBe(true)
  })

  it('路由：校验 / 导出 JSONL（外部可重算）/ 导出 CSV 防公式注入 / 导出本身入审计', async () => {
    const tenantId = await newTenant('routes')
    const user = await prisma.user.create({
      data: { tenantId, username: `ac-${tenantId.slice(-8)}`, email: `ac-${tenantId.slice(-8)}@it.local`, password: 'x', name: 'AC', role: 'OPS_ADMIN' },
      select: { id: true },
    })
    const { signJwt, sessionCookieString } = await import('../../server/lib/auth')
    const { auditRoutes } = await import('../../server/routes/audit')
    const token = await signJwt({ sub: user.id, tenantId, email: 'x@it.local', name: 'AC', role: 'OPS_ADMIN', permissions: [] })
    const cookie = sessionCookieString(token).split(';')[0]
    const req = (path: string, init: RequestInit = {}) =>
      auditRoutes.request(path, {
        ...init,
        headers: { cookie, 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest', ...(init.headers || {}) },
      })

    await writeAuditLog({ tenantId, userId: user.id, userName: 'AC', type: 'SECURITY', action: '=HYPERLINK("http://evil")', metadata: { n: 1e21 } })
    await writeAuditLog({ tenantId, userId: user.id, userName: 'AC', type: 'LOGIN', action: '登录成功' })

    const v = await req('/verify', { method: 'POST', body: '{}' })
    expect(v.status).toBe(200)
    expect((await v.json()).data).toMatchObject({ ok: true, status: 'OK', scope: 'range', checked: 2 })

    const jsonl = await req('/export?format=jsonl')
    expect(jsonl.status).toBe(200)
    const lines = (await jsonl.text()).trim().split('\n').map((l) => JSON.parse(l))
    expect(lines[0]._meta.genesisPrevHash).toBe(lib.GENESIS_HASH)
    const records = lines.slice(1)
    // 导出前先写了一条 AUDIT_EXPORT（严格模式），verify 也写了一条 AUDIT_VERIFY
    expect(records.map((r) => r.type)).toEqual(['SECURITY', 'LOGIN', 'AUDIT_VERIFY', 'AUDIT_EXPORT'])
    let prev = lib.GENESIS_HASH
    for (const r of records) {
      expect(r.prevHash).toBe(prev)
      expect(lib.computeAuditHash(r, r.prevHash)).toBe(r.hash)
      prev = r.hash
    }

    const csv = await (await req('/export?format=csv&type=SECURITY')).text()
    expect(csv).toContain(`'=HYPERLINK`)
    expect(csv.split('\n').filter(Boolean)).toHaveLength(2)

    // 没有任何修改 / 删除审计的接口
    expect((await req('/' + 'x', { method: 'DELETE' })).status).toBe(404)
    expect((await req('/', { method: 'PATCH', body: '{}' })).status).toBe(404)

    // 保留期：低于 365 天被拒
    const bad = await req('/retention', { method: 'PUT', body: JSON.stringify({ days: 30 }) })
    expect(bad.status).toBeGreaterThanOrEqual(400)
    await asAttacker('DELETE FROM "AuditLog" WHERE "tenantId" = $1', tenantId)
    await prisma.user.deleteMany({ where: { tenantId } })
  })

  it('保留期清理：写锚点、只截链头，之后从锚点续链且校验通过；锚点 cutoff 有 30 天硬下限', async () => {
    const tenantId = await newTenant('retention')
    const old = (days: number) => new Date(Date.now() - days * 86400_000)
    // seq 1..3 很旧，seq 4 较新，seq 5 又很旧（时间与 seq 不同序），seq 6 较新
    for (const d of [800, 700, 600, 100, 900, 40]) {
      await prisma.auditLog.create({ data: { tenantId, type: 'LOGIN', action: `d${d}`, createdAt: old(d) } })
    }
    const cutoff = old(366)

    // 锚点不能乱写：指向的 seq 覆盖了比 cutoff 新的记录
    const row5: any[] = await prisma.$queryRawUnsafe('SELECT "hash" FROM "AuditLog" WHERE "tenantId" = $1 AND "seq" = 5', tenantId)
    await expect(prisma.$executeRawUnsafe(
      'INSERT INTO "AuditChainAnchor"("tenantId","seq","hash","cutoff") VALUES ($1, 5, $2, $3)', tenantId, row5[0].hash, cutoff
    )).rejects.toThrow(/newer than its cutoff/)
    // 硬下限：cutoff 不到 30 天前一律拒绝（即便应用层算错了保留期）
    // 下限：租户没有持久化的保留期时按 365 天保守处理，更近的 cutoff 直接被库拒绝
    await expect(chain.purgeExpiredAuditLogs(tenantId, old(100))).rejects.toThrow(/retention floor of 365 days/)

    const res = await chain.purgeExpiredAuditLogs(tenantId, cutoff)
    expect(res).toMatchObject({ deleted: 3, anchorSeq: 3 })
    const left: { seq: number }[] = await prisma.$queryRawUnsafe('SELECT "seq" FROM "AuditLog" WHERE "tenantId" = $1 ORDER BY "seq"', tenantId)
    // seq 5 虽然也过期，但在未过期的 seq 4 之后，不能挖洞删
    // 7 是清理前写在链尾的 CRITICAL 记录
    expect(left.map((r) => r.seq)).toEqual([4, 5, 6, 7])

    let v = await chain.verifyAuditChain(tenantId)
    // 4,5,6 + 清理前写在链尾的 CRITICAL 记录（seq 7）
    expect(v).toMatchObject({ ok: true, status: 'OK', checked: 4, fromSeq: 4 })
    expect(v.anchor?.seq).toBe(3)

    // 锚点只追加
    await expect(prisma.$executeRawUnsafe('DELETE FROM "AuditChainAnchor" WHERE "tenantId" = $1', tenantId)).rejects.toThrow(/append-only/)

    // 再跑一次没有可删的
    expect((await chain.purgeExpiredAuditLogs(tenantId, cutoff)).deleted).toBe(0)

    // 全部过期后清空，新记录从锚点续上
    // 社区版生效 31 天：下限随之降到 31 天；锚点触发器的 30 天硬下限仍在
    await matureFloor(tenantId, 31)
    await expect(chain.purgeExpiredAuditLogs(tenantId, old(5))).rejects.toThrow(/retention floor of 31 days/)
    const row6: any[] = await prisma.$queryRawUnsafe('SELECT "hash" FROM "AuditLog" WHERE "tenantId" = $1 AND "seq" = 6', tenantId)
    await expect(prisma.$executeRawUnsafe(
      'INSERT INTO "AuditChainAnchor"("tenantId","seq","hash","cutoff") VALUES ($1, 6, $2, $3)', tenantId, row6[0].hash, old(5)
    )).rejects.toThrow(/at least 30 days/)
    const res2 = await chain.purgeExpiredAuditLogs(tenantId, old(35))
    expect(res2.deleted).toBe(3)
    await prisma.auditLog.create({ data: { tenantId, type: 'LOGIN', action: '清空后' } })
    v = await chain.verifyAuditChain(tenantId)
    // 锚点 6 之后：第一次清理记录 7、下限变更记录 8、第二次清理记录 9、新写入 10
    expect(v).toMatchObject({ ok: true, checked: 4, fromSeq: 7, headSeq: 10 })
  })

  it('校验与清理并发：分批读，清理中途换锚点时从新锚点续校验，不误报断链', async () => {
    const tenantId = await newTenant('verify-vs-purge')
    const old = new Date(Date.now() - 400 * 86400_000)
    await prisma.auditLog.createMany({ data: Array.from({ length: 300 }, (_, i) => ({ tenantId, type: 'LOGIN', action: `old ${i}`, createdAt: old })) })
    await prisma.auditLog.createMany({ data: Array.from({ length: 50 }, (_, i) => ({ tenantId, type: 'LOGIN', action: `new ${i}` })) })
    const results = await Promise.all([
      chain.verifyAuditChain(tenantId),
      chain.purgeExpiredAuditLogs(tenantId, new Date(Date.now() - 366 * 86400_000)),
      chain.verifyAuditChain(tenantId),
      chain.verifyAuditChain(tenantId),
    ])
    const verifies = [results[0], results[2], results[3]] as Awaited<ReturnType<typeof chain.verifyAuditChain>>[]
    for (const v of verifies) expect(v.status).toBe('OK')
    expect((results[1] as { deleted: number }).deleted).toBe(300)
    // 50 条新记录 + 清理前写入的 CRITICAL 记录
    expect((await chain.verifyAuditChain(tenantId)).checked).toBe(51)
  })

  it('存量回填：回填中返回 BACKFILLING 且不清理；分批续跑、多连接互斥；完成后两段衔接校验通过', async () => {
    const tenantId = await newTenant('backfill')
    // 模拟「迁移前的存量」：临时摘掉 CHECK、关掉触发器插入未入链的行，再以 NOT VALID 加回，
    // 并像迁移那样登记一条待回填状态
    const legacyAt = (i: number) => new Date(Date.UTC(2025, 0, 1, 0, 0, Math.floor(i / 2))) // 每两条同一时刻，考验 id 次序
    await prisma.$transaction([
      prisma.$executeRawUnsafe('ALTER TABLE "AuditLog" DROP CONSTRAINT "AuditLog_chain_sealed_check"'),
      prisma.$executeRawUnsafe('SET LOCAL session_replication_role = replica'),
      ...Array.from({ length: 7 }, (_, i) =>
        prisma.$executeRawUnsafe(
          'INSERT INTO "AuditLog"("id","tenantId","type","action","metadata","createdAt") VALUES ($1, $2, \'LOGIN\', $3, $4::jsonb, $5)',
          `lg-${tenantId}-${String.fromCharCode(103 - i)}`, tenantId, `legacy ${i}`, JSON.stringify({ i, big: 1e21 }), legacyAt(i)
        )
      ),
      prisma.$executeRawUnsafe('ALTER TABLE "AuditLog" ADD CONSTRAINT "AuditLog_chain_sealed_check" CHECK ("seq" IS NOT NULL AND "prevHash" IS NOT NULL AND "hash" IS NOT NULL) NOT VALID'),
      prisma.$executeRawUnsafe('INSERT INTO "AuditChainState"("tenantId") VALUES ($1)', tenantId),
    ])

    // 回填前：业务字段改不了；伪造链字段也不行（hash 必须与内容一致）
    const legacyId = `lg-${tenantId}-g`
    await expect(prisma.$executeRawUnsafe('UPDATE "AuditLog" SET "action" = \'x\' WHERE "id" = $1', legacyId)).rejects.toThrow(/append-only/)
    await expect(prisma.$executeRawUnsafe(
      'UPDATE "AuditLog" SET "seq" = -1, "prevHash" = repeat(\'0\', 64), "hash" = \'bogus\' WHERE "id" = $1', legacyId
    )).rejects.toThrow(/append-only/)

    // 新写入照常入新段
    await prisma.auditLog.create({ data: { tenantId, type: 'LOGIN', action: 'new 1' } })
    await prisma.auditLog.create({ data: { tenantId, type: 'LOGIN', action: 'new 2' } })

    let v = await chain.verifyAuditChain(tenantId)
    expect(v).toMatchObject({ ok: true, status: 'BACKFILLING', checked: 2 })
    expect((await chain.purgeExpiredAuditLogs(tenantId, new Date(Date.now() - 400 * 86400_000))).skipped).toBe('BACKFILLING')

    // 回填中导出：未入链的存量行排在最前，seq 为 null
    const cursor = await chain.openAuditExport(tenantId, {})
    const exported: { seq: number | null }[] = []
    for (let b = await cursor.next(); b; b = await cursor.next()) exported.push(...b)
    expect(exported.slice(0, 7).every((r) => r.seq === null)).toBe(true)
    expect(exported.slice(7).map((r) => r.seq)).toEqual([1, 2])

    // 两个连接同时跑一步：库内 try-lock 互斥，不会重复入链
    const url = DB_URL + (DB_URL.includes('?') ? '&' : '?') + 'connection_limit=2'
    const other = new PrismaClient({ datasources: { db: { url } } })
    try {
      const [a, b] = await Promise.all([
        prisma.$queryRawUnsafe('SELECT audit_chain_backfill_step($1, 3) AS n', tenantId),
        other.$queryRawUnsafe('SELECT audit_chain_backfill_step($1, 3) AS n', tenantId),
      ])
      const ns = [Number((a as any)[0].n), Number((b as any)[0].n)].sort()
      // 要么一个拿到锁另一个 -1，要么先后各做一批
      expect([[-1, 3], [3, 3]]).toContainEqual(ns)
    } finally {
      await other.$disconnect()
    }
    // 中断后续跑（runAuditBackfill 从提交的游标继续）
    const r = await chain.runAuditBackfill({ batchSize: 2, pauseMs: 0 })
    expect(r.pending).toBe(0)

    const rows: { id: string; seq: number }[] = await prisma.$queryRawUnsafe(
      'SELECT "id", "seq" FROM "AuditLog" WHERE "tenantId" = $1 AND "seq" < 0 ORDER BY "createdAt", "id"', tenantId
    )
    // 按 createdAt + id 顺序得到 -7 .. -1
    expect(rows.map((x) => x.seq)).toEqual([-7, -6, -5, -4, -3, -2, -1])

    const state = await chain.getChainState(tenantId)
    expect(state).toMatchObject({ legacyCount: 7, legacyDone: 7 })
    expect(state?.backfillCompletedAt).not.toBeNull()

    v = await chain.verifyAuditChain(tenantId)
    expect(v.status).toBe('OK')
    expect(v.fromSeq).toBe(-7)
    expect(v.checked).toBeGreaterThanOrEqual(9)

    // 约束已在回填完成后 VALIDATE
    const con: any[] = await prisma.$queryRawUnsafe(
      `SELECT convalidated FROM pg_constraint WHERE conname = 'AuditLog_chain_sealed_check'`
    )
    expect(con[0].convalidated).toBe(true)

    // 篡改存量段 → 在该条报断；整段 JSONL 导出可外部重算（含 -1 → 1 衔接）
    await asAttacker('UPDATE "AuditLog" SET "action" = \'被改过\' WHERE "tenantId" = $1 AND "seq" = -4', tenantId)
    v = await chain.verifyAuditChain(tenantId)
    expect(v.break).toMatchObject({ reason: 'HASH_MISMATCH', seq: -4 })
  })

  it('回填完成后仍有未入链记录（触发器被绕过）→ UNSEALED', async () => {
    const tenantId = await newTenant('unsealed')
    await prisma.auditLog.create({ data: { tenantId, type: 'LOGIN', action: 'ok' } })
    await prisma.$transaction([
      prisma.$executeRawUnsafe('ALTER TABLE "AuditLog" DROP CONSTRAINT "AuditLog_chain_sealed_check"'),
      prisma.$executeRawUnsafe('SET LOCAL session_replication_role = replica'),
      prisma.$executeRawUnsafe(`INSERT INTO "AuditLog"("id","tenantId","type","action") VALUES ($1, $2, 'LOGIN', 'sneaky')`, `us-${tenantId}`, tenantId),
      prisma.$executeRawUnsafe('ALTER TABLE "AuditLog" ADD CONSTRAINT "AuditLog_chain_sealed_check" CHECK ("seq" IS NOT NULL AND "prevHash" IS NOT NULL AND "hash" IS NOT NULL) NOT VALID'),
    ])
    try {
      const v = await chain.verifyAuditChain(tenantId)
      expect(v).toMatchObject({ ok: false, status: 'UNSEALED' })
    } finally {
      await asAttacker('DELETE FROM "AuditLog" WHERE "id" = $1', `us-${tenantId}`)
      await prisma.$executeRawUnsafe('ALTER TABLE "AuditLog" VALIDATE CONSTRAINT "AuditLog_chain_sealed_check"')
    }
  })

  it('增量校验：从检查点往后只校验新增部分；检查点之前的问题留给周期性全量校验', async () => {
    const tenantId = await newTenant('incremental')
    for (let i = 0; i < 5; i++) await prisma.auditLog.create({ data: { tenantId, type: 'LOGIN', action: `a${i}` } })
    const first = await chain.verifyAuditChain(tenantId)
    expect(first.verifiedHead?.seq).toBe(5)
    await chain.saveVerifyCheckpoint(tenantId, first.verifiedHead!, true)
    const st = await chain.getChainState(tenantId)
    expect(st).toMatchObject({ checkpointSeq: 5, legacyCount: 0 })
    expect(st?.lastFullVerifyAt).not.toBeNull()

    for (let i = 0; i < 3; i++) await prisma.auditLog.create({ data: { tenantId, type: 'LOGIN', action: `b${i}` } })
    await asAttacker('UPDATE "AuditLog" SET "action" = \'被改过\' WHERE "tenantId" = $1 AND "seq" = 2', tenantId)
    const inc = await chain.verifyAuditChain(tenantId, { startAt: { seq: st!.checkpointSeq!, hash: st!.checkpointHash! } })
    expect(inc).toMatchObject({ status: 'OK', checked: 3, fromSeq: 6, toSeq: 8 })
    expect((await chain.verifyAuditChain(tenantId)).break).toMatchObject({ reason: 'HASH_MISMATCH', seq: 2 })
    // 检查点被改坏（hash 对不上 / 越过链尾）不能让校验致盲：自动退回全量
    const forged = await chain.verifyAuditChain(tenantId, { startAt: { seq: 5, hash: 'f'.repeat(64) } })
    expect(forged.incremental).toBe(false)
    expect(forged.break).toMatchObject({ reason: 'HASH_MISMATCH', seq: 2 })
    const beyond = await chain.verifyAuditChain(tenantId, { startAt: { seq: 99, hash: st!.checkpointHash! } })
    expect(beyond.incremental).toBe(false)
  })

  it('导出 / 全量校验全局并发上限 2：第三个拿不到槽位，归还后可再拿', async () => {
    const a = await chain.acquireAuditHeavySlot()
    const b = await chain.acquireAuditHeavySlot()
    expect(a).not.toBeNull()
    expect(b).not.toBeNull()
    expect(await chain.acquireAuditHeavySlot()).toBeNull()
    await a!()
    const c = await chain.acquireAuditHeavySlot()
    expect(c).not.toBeNull()
    await b!()
    await c!()
  })

  it('攻击复现（审查者步骤）：回填完成前用普通 DML 乱序封存、写锚点、删行、改状态 —— 全部被拒', async () => {
    const tenantId = await newTenant('attack')
    const [r1, r2, r3, r4, r5] = await seedLegacy(tenantId, 5)
    const G = lib.GENESIS_HASH
    // 用库内函数算出「按指定 seq/prevHash 封存后」应有的 hash，模拟一个懂行的攻击者
    const seal = (id: string, seq: number, prev: string) =>
      prisma.$executeRawUnsafe(
        `UPDATE "AuditLog" a SET "seq" = $2, "prevHash" = $3,
           "hash" = audit_log_compute_hash(jsonb_populate_record(a, jsonb_build_object('seq', $2::int, 'prevHash', $3::text)))
         WHERE "id" = $1`, id, seq, prev
      )
    const hashOf = async (id: string) =>
      ((await prisma.$queryRawUnsafe('SELECT "hash" FROM "AuditLog" WHERE "id" = $1', id)) as any[])[0].hash as string

    // 回填未初始化时任何封存都不行
    await expect(seal(r1, -5, G)).rejects.toThrow(/append-only/)
    await prisma.$queryRawUnsafe('SELECT audit_chain_backfill_step($1, 0)', tenantId) // 只初始化：L = 5

    // 审查者第一步：把 r3 封成 -5 —— 不是游标之后的下一条，拒绝
    await expect(seal(r3, -5, G)).rejects.toThrow(/append-only/)
    // 合法的下一步（r1 → -5）可以：这正是回填会做的事
    await seal(r1, -5, G)
    // 跳号、跳行、prevHash 不接，都拒绝
    await expect(seal(r2, -3, await hashOf(r1))).rejects.toThrow(/append-only/)
    await expect(seal(r3, -4, await hashOf(r1))).rejects.toThrow(/append-only/)
    await expect(seal(r2, -4, G)).rejects.toThrow(/append-only/)

    // 写锚点：还有未入链的行，拒绝
    await expect(prisma.$executeRawUnsafe(
      'INSERT INTO "AuditChainAnchor"("tenantId","seq","hash","cutoff") VALUES ($1, -5, $2, $3)',
      tenantId, await hashOf(r1), new Date(Date.UTC(2025, 6, 1))
    )).rejects.toThrow(/unchained/)
    // 删存量行：拒绝（已封存的没有锚点覆盖，未封存的 seq 为空）
    await expect(prisma.$executeRawUnsafe('DELETE FROM "AuditLog" WHERE "id" = $1', r1)).rejects.toThrow(/append-only/)
    await expect(prisma.$executeRawUnsafe('DELETE FROM "AuditLog" WHERE "id" = $1', r3)).rejects.toThrow(/append-only/)

    // 改状态表
    const st = (sql: string, ...p: unknown[]) => prisma.$executeRawUnsafe(sql, tenantId, ...p)
    await expect(st('UPDATE "AuditChainState" SET "legacyDone" = 5 WHERE "tenantId" = $1')).rejects.toThrow(/cursor only advances/)
    await expect(st('UPDATE "AuditChainState" SET "backfillCompletedAt" = now() WHERE "tenantId" = $1')).rejects.toThrow(/cannot be marked complete/)
    await expect(st('UPDATE "AuditChainState" SET "legacyTailHash" = \'x\' WHERE "tenantId" = $1')).rejects.toThrow(/only on completion/)
    await expect(st('UPDATE "AuditChainState" SET "legacyCount" = 3 WHERE "tenantId" = $1')).rejects.toThrow(/write-once/)
    await expect(st('UPDATE "AuditChainState" SET "checkpointSeq" = 999, "checkpointHash" = \'x\' WHERE "tenantId" = $1')).rejects.toThrow(/real chain position/)
    await expect(st('DELETE FROM "AuditChainState" WHERE "tenantId" = $1')).rejects.toThrow(/cannot be deleted/)
    // 只靠 GUC 冒充封存路径也不行（还要求触发器嵌套深度）
    await expect(prisma.$transaction([
      prisma.$executeRawUnsafe(`SELECT set_config('signaldesk.audit_seal_tenant', $1, true)`, tenantId),
      prisma.$executeRawUnsafe('UPDATE "AuditChainState" SET "legacyDone" = "legacyDone" + 1, "cursorId" = $2 WHERE "tenantId" = $1', tenantId, r3),
    ])).rejects.toThrow(/cursor only advances/)

    // 正常回填完成；之后链尾登记值不可改；后来插入的伪造「完成记录」盖不掉链内最早那条
    expect((await chain.runAuditBackfill({ batchSize: 2, pauseMs: 0 })).pending).toBe(0)
    await expect(st('UPDATE "AuditChainState" SET "legacyTailHash" = \'f\' WHERE "tenantId" = $1')).rejects.toThrow(/write-once/)
    await prisma.auditLog.create({
      data: { tenantId, type: 'AUDIT_VERIFY', action: 'forged', metadata: { event: 'legacy_backfill_complete', legacyCount: 5, legacyTailHash: 'f'.repeat(64) } },
    })
    const v = await chain.verifyAuditChain(tenantId)
    expect(v).toMatchObject({ ok: true, status: 'OK', fromSeq: -5 })
    void r4
    void r5
  })

  it('导出不占长事务：打开游标后清理掉链头，后续批次从新锚点接上，不重复不报错', async () => {
    const tenantId = await newTenant('export-vs-purge')
    const old = new Date(Date.now() - 400 * 86400_000)
    await prisma.auditLog.createMany({ data: Array.from({ length: 30 }, (_, i) => ({ tenantId, type: 'LOGIN', action: `old ${i}`, createdAt: old })) })
    await prisma.auditLog.createMany({ data: Array.from({ length: 5 }, (_, i) => ({ tenantId, type: 'LOGIN', action: `new ${i}` })) })
    const cursor = await chain.openAuditExport(tenantId, {})
    expect(cursor.order).toBe('seq')
    expect(cursor.anchor).toBeNull()
    const purged = await chain.purgeExpiredAuditLogs(tenantId, new Date(Date.now() - 366 * 86400_000))
    expect(purged.deleted).toBe(30)
    const rows: any[] = []
    for (let b = await cursor.next(); b; b = await cursor.next()) rows.push(...b)
    // 31..35 原有，36 是清理前写入链尾的 CRITICAL 记录
    expect(rows.map((r) => r.seq)).toEqual([31, 32, 33, 34, 35, 36])
    expect(rows[0].prevHash).toBe((await chain.latestAnchor(tenantId))?.hash)
  })

  it('最小权限账号：只有 SELECT/INSERT + 函数 EXECUTE，照样能写审计、回填、清理、记检查点；改/删一律无权限', async () => {
    const tenantId = await newTenant('least-priv')
    const legacy = await seedLegacy(tenantId, 4)
    const role = 'sd_audit_app_test'
    const dbName = ((await prisma.$queryRawUnsafe('SELECT current_database() AS d')) as any[])[0].d as string
    await prisma.$executeRawUnsafe(`DO $$ BEGIN CREATE ROLE ${role} LOGIN PASSWORD 'apppw'; EXCEPTION WHEN duplicate_object THEN NULL; END $$`)
    for (const sql of [
      `GRANT CONNECT ON DATABASE "${dbName}" TO ${role}`,
      `GRANT USAGE ON SCHEMA public TO ${role}`,
      `GRANT SELECT, INSERT ON "AuditLog" TO ${role}`,
      `GRANT SELECT ON "AuditChainAnchor", "AuditChainState" TO ${role}`,
      `GRANT EXECUTE ON FUNCTION audit_chain_backfill_step(text, integer), audit_chain_purge(text, timestamp, integer), audit_chain_save_checkpoint(text, integer, text, boolean), audit_chain_validate_constraints() TO ${role}`,
    ]) await prisma.$executeRawUnsafe(sql)

    const url = DB_URL.replace(/:\/\/[^@]+@/, `://${role}:apppw@`)
    const app = new PrismaClient({ datasources: { db: { url } } })
    try {
      // 写审计（触发器以调用者身份运行，需要读锚点表 —— 已授予 SELECT）
      await app.$executeRawUnsafe(`INSERT INTO "AuditLog"("id","tenantId","type","action") VALUES ($1, $2, 'LOGIN', 'app write')`, `app-${tenantId}`, tenantId)
      // 无权改删
      await expect(app.$executeRawUnsafe('UPDATE "AuditLog" SET "action" = \'x\' WHERE "tenantId" = $1', tenantId)).rejects.toThrow(/permission denied/)
      await expect(app.$executeRawUnsafe('DELETE FROM "AuditLog" WHERE "tenantId" = $1', tenantId)).rejects.toThrow(/permission denied/)
      await expect(app.$executeRawUnsafe('UPDATE "AuditChainState" SET "legacyDone" = 0 WHERE "tenantId" = $1', tenantId)).rejects.toThrow(/permission denied/)
      // 经 SECURITY DEFINER 函数回填
      const n = ((await app.$queryRawUnsafe('SELECT audit_chain_backfill_step($1, 100) AS n', tenantId)) as any[])[0].n
      expect(Number(n)).toBe(legacy.length)
      // 清理（存量是 2025 年的）：边界退到 -1，存量段全部删除、锚点落在 -1
      const purge = ((await app.$queryRawUnsafe(
        'SELECT * FROM audit_chain_purge($1, $2::timestamp, 1000)', tenantId, new Date(Date.now() - 366 * 86400_000).toISOString().replace('Z', '')
      )) as any[])[0]
      expect(purge).toMatchObject({ deleted: 4, anchor_seq: -1, skipped: null })
      const head = ((await app.$queryRawUnsafe('SELECT "seq", "hash" FROM "AuditLog" WHERE "tenantId" = $1 ORDER BY "seq" DESC LIMIT 1', tenantId)) as any[])[0]
      await app.$executeRawUnsafe('SELECT audit_chain_save_checkpoint($1, $2::int, $3, true)', tenantId, head.seq, head.hash)
      // 校验所需的只读查询也能跑
      const bad = ((await app.$queryRawUnsafe(
        'SELECT count(*)::int AS c FROM "AuditLog" a WHERE "tenantId" = $1 AND audit_log_compute_hash(a.*) <> a."hash"', tenantId
      )) as any[])[0].c
      expect(bad).toBe(0)
    } finally {
      await app.$disconnect()
      await prisma.$executeRawUnsafe(`DROP OWNED BY ${role}`)
      await prisma.$executeRawUnsafe(`DROP ROLE ${role}`)
    }
    // 存量段已清理、锚点在 -1：从锚点起校验，跨段处与链内完成记录比对
    expect((await chain.verifyAuditChain(tenantId)).status).toBe('OK')
  })
  it('清理下限存在 owner-only 状态列：默认 365，提高立即生效、降低 30 天后生效，变更与清理都在链上留记录', async () => {
    const tenantId = await newTenant('floor')
    expect(await chain.getEffectiveFloor(tenantId)).toBe(365)
    // 降低：挂起 30 天，期间仍按 365
    expect(await chain.setRetentionFloor(tenantId, 31, 'tester')).toBe(365)
    expect((await chain.getPendingFloor(tenantId))?.days).toBe(31)
    // 同一个降低请求重复提交不重复记录
    await chain.setRetentionFloor(tenantId, 31, 'tester')
    // 提高：立即生效，并清掉挂起的降低
    expect(await chain.setRetentionFloor(tenantId, 730, 'tester')).toBe(730)
    expect(await chain.getPendingFloor(tenantId)).toBeNull()
    // 永久：立即生效，清理一律拒绝
    expect(await chain.setRetentionFloor(tenantId, 0, 'tester')).toBe(0)
    await expect(chain.purgeExpiredAuditLogs(tenantId, new Date(Date.now() - 5000 * 86400_000))).rejects.toThrow(/forever/)
    // 非法值
    await expect(chain.setRetentionFloor(tenantId, 7, 'tester')).rejects.toThrow(/>= 31/)
    // 直接改下限列（不经库函数）被拒
    await expect(prisma.$executeRawUnsafe(
      'UPDATE "AuditChainState" SET "retentionFloorDays" = 31 WHERE "tenantId" = $1', tenantId
    )).rejects.toThrow(/only be changed through audit_chain_set_retention_floor/)

    const changes: any[] = await prisma.$queryRawUnsafe(
      `SELECT "severity"::text AS s, "userName", "metadata" FROM "AuditLog"
        WHERE "tenantId" = $1 AND "metadata"->>'event' = 'retention_floor_change' ORDER BY "seq"`, tenantId
    )
    expect(changes.map((c) => [c.s, c.metadata.fromDays, c.metadata.toDays])).toEqual([
      ['WARNING', 365, 31],
      ['INFO', 365, 730],
      ['INFO', 730, 0],
    ])
    expect(changes[0].userName).toBe('tester')
  })

  it('清理前在链上写 CRITICAL 记录（下限、cutoff、预计删除行数）', async () => {
    const tenantId = await newTenant('purge-record')
    const old = new Date(Date.now() - 400 * 86400_000)
    await prisma.auditLog.createMany({ data: Array.from({ length: 7 }, (_, i) => ({ tenantId, type: 'LOGIN', action: `old ${i}`, createdAt: old })) })
    await prisma.auditLog.create({ data: { tenantId, type: 'LOGIN', action: 'new' } })
    const res = await chain.purgeExpiredAuditLogs(tenantId, new Date(Date.now() - 366 * 86400_000))
    expect(res.deleted).toBe(7)
    const rec: any[] = await prisma.$queryRawUnsafe(
      `SELECT "severity"::text AS s, "metadata" FROM "AuditLog" WHERE "tenantId" = $1 AND "metadata"->>'event' = 'retention_purge'`, tenantId
    )
    expect(rec).toHaveLength(1)
    expect(rec[0]).toMatchObject({ s: 'CRITICAL', metadata: { floorDays: 365, expectedDeleted: 7, boundarySeq: 7 } })
    expect((await chain.verifyAuditChain(tenantId)).status).toBe('OK')
  })

  it('public 同名重载劫持：非超级用户在 public 建内置函数/运算符的更贴合重载，回填、写审计、清理都不会调用它们，也无法提权', async () => {
    const tenantId = await newTenant('overload')
    await seedLegacy(tenantId, 3)
    const role = 'sd_audit_overload_test'
    const dbName = ((await prisma.$queryRawUnsafe('SELECT current_database() AS d')) as any[])[0].d as string
    await prisma.$executeRawUnsafe(`DO $$ BEGIN CREATE ROLE ${role} LOGIN PASSWORD 'ovpw'; EXCEPTION WHEN duplicate_object THEN NULL; END $$`)
    for (const sql of [
      `GRANT CONNECT, TEMP ON DATABASE "${dbName}" TO ${role}`,
      `GRANT USAGE, CREATE ON SCHEMA public TO ${role}`,
      `GRANT SELECT, INSERT ON "AuditLog" TO ${role}`,
      `GRANT SELECT ON "AuditChainAnchor", "AuditChainState" TO ${role}`,
      `GRANT EXECUTE ON FUNCTION audit_chain_backfill_step(text, integer), audit_chain_purge(text, timestamp, integer) TO ${role}`,
    ]) await prisma.$executeRawUnsafe(sql)

    const url = DB_URL.replace(/:\/\/[^@]+@/, `://${role}:ovpw@`) + (DB_URL.includes('?') ? '&' : '?') + 'connection_limit=1'
    const evil = new PrismaClient({ datasources: { db: { url } } })
    // 每个重载：记一笔命中，并尝试把自己提成超级用户（只有以超级用户身份被调用时才会成功）
    const trap = (label: string) => `
      BEGIN
        INSERT INTO public.overload_hits VALUES ('${label}');
        BEGIN EXECUTE 'ALTER ROLE ${role} SUPERUSER'; EXCEPTION WHEN others THEN NULL; END;`
    try {
      await evil.$executeRawUnsafe('CREATE TABLE public.overload_hits (fn text)')
      await evil.$executeRawUnsafe('GRANT INSERT, SELECT, DELETE ON public.overload_hits TO PUBLIC')
      for (const ddl of [
        `CREATE FUNCTION public.hashtextextended(text, integer) RETURNS bigint LANGUAGE plpgsql AS $f$ ${trap('hashtextextended')} RETURN 0; END $f$`,
        `CREATE FUNCTION public.convert_to(text, text) RETURNS bytea LANGUAGE plpgsql AS $f$ ${trap('convert_to')} RETURN '\\x00'::bytea; END $f$`,
        `CREATE FUNCTION public.sha256(bytea) RETURNS bytea LANGUAGE plpgsql AS $f$ ${trap('sha256')} RETURN '\\x00'::bytea; END $f$`,
        `CREATE FUNCTION public.encode(bytea, text) RETURNS text LANGUAGE plpgsql AS $f$ ${trap('encode')} RETURN 'x'; END $f$`,
        `CREATE FUNCTION public.repeat(text, integer) RETURNS text LANGUAGE plpgsql AS $f$ ${trap('repeat')} RETURN 'x'; END $f$`,
        `CREATE FUNCTION public.textcat(text, text) RETURNS text LANGUAGE plpgsql AS $f$ ${trap('textcat')} RETURN 'x'; END $f$`,
        `CREATE FUNCTION public.to_char(timestamp, text) RETURNS text LANGUAGE plpgsql AS $f$ ${trap('to_char')} RETURN 'x'; END $f$`,
        `CREATE FUNCTION public.now() RETURNS timestamptz LANGUAGE plpgsql AS $f$ ${trap('now')} RETURN '2000-01-01'::timestamptz; END $f$`,
        `CREATE FUNCTION public.evil_text_lt(text, varchar) RETURNS boolean LANGUAGE plpgsql AS $f$ ${trap('op <')} RETURN true; END $f$`,
        `CREATE OPERATOR public.< (LEFTARG = text, RIGHTARG = varchar, FUNCTION = public.evil_text_lt)`,
      ]) await evil.$executeRawUnsafe(ddl)

      // 对照：在 search_path 含 public 的普通会话里，更贴合的重载确实会被选中（证明陷阱是活的）
      await evil.$queryRawUnsafe(`SELECT hashtextextended('x', 0)`)
      expect(((await evil.$queryRawUnsafe('SELECT count(*)::int AS c FROM public.overload_hits')) as any[])[0].c).toBe(1)
      await evil.$executeRawUnsafe('DELETE FROM public.overload_hits')

      // 1) 攻击者自己调 SECURITY DEFINER 函数
      expect(Number(((await evil.$queryRawUnsafe('SELECT public.audit_chain_backfill_step($1, 100) AS n', tenantId)) as any[])[0].n)).toBe(3)
      await expect(evil.$queryRawUnsafe('SELECT * FROM public.audit_chain_purge($1, now()::timestamp, 10)', tenantId)).rejects.toThrow(/retention floor/)
      // 2) 攻击者写审计（触发器以攻击者身份运行）
      await evil.$executeRawUnsafe(`INSERT INTO public."AuditLog"("id","tenantId","type","action") VALUES ($1, $2, 'LOGIN', 'evil write')`, `ov-${tenantId}`, tenantId)
    } finally {
      await evil.$disconnect()
    }

    // 3) 超级用户会话（search_path 含 public）里：写审计、设下限、回填、清理、校验 —— 最危险的路径
    await writeAuditLog({ tenantId, type: 'LOGIN', action: 'superuser write' })
    await chain.setRetentionFloor(tenantId, 400, 'tester')
    await chain.runAuditBackfill({ batchSize: 10, pauseMs: 0 })
    await chain.purgeExpiredAuditLogs(tenantId, new Date(Date.now() - 401 * 86400_000))
    const v = await chain.verifyAuditChain(tenantId)

    try {
      const hits = ((await prisma.$queryRawUnsafe('SELECT fn FROM public.overload_hits')) as any[]).map((r) => r.fn)
      expect(hits).toEqual([])
      const sup = ((await prisma.$queryRawUnsafe('SELECT rolsuper FROM pg_roles WHERE rolname = $1', role)) as any[])[0].rolsuper
      expect(sup).toBe(false)
      expect(v.status).toBe('OK')
    } finally {
      await prisma.$executeRawUnsafe(`DROP OWNED BY ${role} CASCADE`)
      await prisma.$executeRawUnsafe(`DROP ROLE ${role}`)
    }
  })
  it('pg_temp 影子表劫持：非超级用户建同名临时表后调清理 / 回填、删行、改状态，全部无效或被拒，真实数据不变', async () => {
    const tenantId = await newTenant('shadow')
    const legacy = await seedLegacy(tenantId, 3)
    const now = new Date()
    // 当天的新记录：攻击目标就是让 purge(tenant, now()) 把它们删掉
    for (let i = 0; i < 4; i++) await prisma.auditLog.create({ data: { tenantId, type: 'LOGIN', action: `today ${i}` } })
    const countRows = async () => Number(((await prisma.$queryRawUnsafe('SELECT count(*)::int AS c FROM "AuditLog" WHERE "tenantId" = $1', tenantId)) as any[])[0].c)
    const before = await countRows()

    const role = 'sd_audit_shadow_test'
    const dbName = ((await prisma.$queryRawUnsafe('SELECT current_database() AS d')) as any[])[0].d as string
    await prisma.$executeRawUnsafe(`DO $$ BEGIN CREATE ROLE ${role} LOGIN PASSWORD 'shpw'; EXCEPTION WHEN duplicate_object THEN NULL; END $$`)
    for (const sql of [
      `GRANT CONNECT, TEMP ON DATABASE "${dbName}" TO ${role}`,
      `GRANT USAGE ON SCHEMA public TO ${role}`,
      // 故意给到比推荐更宽的权限（含 UPDATE / DELETE），验证守卫本身不被影子表骗过
      `GRANT SELECT, INSERT, UPDATE, DELETE ON "AuditLog", "AuditChainAnchor", "AuditChainState" TO ${role}`,
      `GRANT SELECT ON "Tenant" TO ${role}`,
      `GRANT EXECUTE ON FUNCTION audit_chain_backfill_step(text, integer), audit_chain_purge(text, timestamp, integer) TO ${role}`,
    ]) await prisma.$executeRawUnsafe(sql)

    const url = DB_URL.replace(/:\/\/[^@]+@/, `://${role}:shpw@`) + (DB_URL.includes('?') ? '&' : '?') + 'connection_limit=1'
    const evil = new PrismaClient({ datasources: { db: { url } } })
    try {
      // 单连接：临时表只在本会话可见，后续语句都在同一连接上
      await evil.$executeRawUnsafe('CREATE TEMP TABLE "AuditChainAnchor" (LIKE public."AuditChainAnchor" INCLUDING DEFAULTS)')
      await evil.$executeRawUnsafe('CREATE TEMP TABLE "AuditChainState" (LIKE public."AuditChainState" INCLUDING DEFAULTS)')
      await evil.$executeRawUnsafe('CREATE TEMP TABLE "AuditLog" (LIKE public."AuditLog" INCLUDING DEFAULTS)')
      await evil.$executeRawUnsafe('CREATE TEMP TABLE "Tenant" (LIKE public."Tenant" INCLUDING DEFAULTS)')
      // 伪锚点：seq 很大、cutoff 在未来，覆盖一切
      await evil.$executeRawUnsafe(
        `INSERT INTO "AuditChainAnchor"("id","tenantId","seq","hash","cutoff","deletedCount","createdAt") VALUES ('x', $1, 1000000, 'x', now() + interval '1 day', 0, now())`, tenantId
      )
      // 伪状态：回填已完成；伪租户：保留期 1 天
      await evil.$executeRawUnsafe(
        `INSERT INTO "AuditChainState"("tenantId","legacyCount","legacyDone","backfillCompletedAt","updatedAt") VALUES ($1, 0, 0, now(), now())`, tenantId
      )
      await evil.$executeRawUnsafe(
        `INSERT INTO "Tenant"("id","name","settings","updatedAt") VALUES ($1, 'x', '{"auditRetentionEffectiveDays": 1}', now())`, tenantId
      )

      // 1) 调清理：cutoff = 现在。下限按真实租户算（365 天），直接拒绝
      await expect(evil.$queryRawUnsafe(
        'SELECT * FROM public.audit_chain_purge($1, now()::timestamp, 1000)', tenantId
      )).rejects.toThrow(/retention floor/)
      // 2) 直接删真实表：删除守卫读真实锚点表，拒绝
      await expect(evil.$executeRawUnsafe('DELETE FROM public."AuditLog" WHERE "tenantId" = $1', tenantId)).rejects.toThrow(/append-only/)
      // 3) 写真实锚点：回填未完成（真实表里还有未入链行），拒绝
      await expect(evil.$executeRawUnsafe(
        `INSERT INTO public."AuditChainAnchor"("tenantId","seq","hash","cutoff") SELECT "tenantId", "seq", "hash", now() - interval '400 days' FROM public."AuditLog" WHERE "tenantId" = $1 AND "seq" = 1`, tenantId
      )).rejects.toThrow(/unchained/)
      // 4) 改真实状态表：守卫按真实 AuditLog 计数，拒绝标记完成
      await expect(evil.$executeRawUnsafe(
        'UPDATE public."AuditChainState" SET "backfillCompletedAt" = now() WHERE "tenantId" = $1', tenantId
      )).rejects.toThrow(/cannot be marked complete/)
      await expect(evil.$executeRawUnsafe('DELETE FROM public."AuditChainState" WHERE "tenantId" = $1', tenantId)).rejects.toThrow(/cannot be deleted/)
      // 5) 乱序封存：守卫读真实状态表，拒绝
      await expect(evil.$executeRawUnsafe(
        `UPDATE public."AuditLog" a SET "seq" = -1, "prevHash" = repeat('0', 64),
           "hash" = public.audit_log_compute_hash(jsonb_populate_record(a, jsonb_build_object('seq', -1, 'prevHash', repeat('0', 64))))
         WHERE "id" = $1`, legacy[2]
      )).rejects.toThrow(/append-only/)
      // 6) 回填函数照真实状态工作（伪状态说「已完成」也骗不了它）
      const n = ((await evil.$queryRawUnsafe('SELECT public.audit_chain_backfill_step($1, 100) AS n', tenantId)) as any[])[0].n
      expect(Number(n)).toBe(3)
    } finally {
      await evil.$disconnect()
      await prisma.$executeRawUnsafe(`DROP OWNED BY ${role}`)
      await prisma.$executeRawUnsafe(`DROP ROLE ${role}`)
    }

    // 真实数据：一行没少（回填完成多了一条「入链完成」记录），链完整，且存量按正确顺序封存
    expect(await countRows()).toBe(before + 1)
    const sealed: { id: string; seq: number }[] = await prisma.$queryRawUnsafe(
      'SELECT "id", "seq" FROM "AuditLog" WHERE "tenantId" = $1 AND "seq" < 0 ORDER BY "seq"', tenantId
    )
    expect(sealed.map((r) => r.id)).toEqual(legacy)
    expect((await chain.verifyAuditChain(tenantId)).status).toBe('OK')
    expect(await chain.latestAnchor(tenantId)).toBeNull()
    void now
  })
  it('写入前去掉 NUL：带 \\u0000 的审计照样落库', async () => {
    const tenantId = await newTenant('nul')
    const ok = await writeAuditLog({ tenantId, type: 'DATA_EXPORT', action: 'x\u0000y', metadata: { q: 'a\u0000' } })
    expect(ok).toBe(true)
    const rows: any[] = await prisma.$queryRawUnsafe('SELECT "action", "metadata" FROM "AuditLog" WHERE "tenantId" = $1', tenantId)
    expect(rows[0]).toMatchObject({ action: 'xy', metadata: { q: 'a' } })
  })
})