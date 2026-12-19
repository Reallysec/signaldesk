// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'

/**
 * routes/alerts.ts appendSiemRef 的真库测试：去重时追加 Splunk 引用，并在同一个事务里刷新挂着的工单 updatedAt
 * （开放接口 GET /api/open/tickets 靠它拉到新 event_id）。
 *
 * 重点是加锁顺序：结案（changeTicketStatus）与软删都是先锁工单、再改告警；appendSiemRef 必须同序，
 * 否则并发时死锁、被选为牺牲方的一侧回滚 —— 轮到 appendSiemRef 回滚，这次的 notable 引用就丢了。
 *
 * 需要可达的 Postgres（TEST_DATABASE_URL 或 DATABASE_URL），否则跳过，同 api-key.test.ts。
 */

process.env.JWT_SECRET ||= 'test-jwt-secret-at-least-32-chars-long-xxxx'

const DB_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || ''
const hasDb = /:\/\/[^@]+@[^:/]+:\d+\//.test(DB_URL)
// routes/alerts 一导入就带出 prisma 单例（构造时读连接串），必须在导入前落定
if (hasDb) process.env.DATABASE_URL = DB_URL

/* eslint-disable @typescript-eslint/no-explicit-any */
let prisma: any
let appendSiemRef: any
let tenantA = ''
let tenantB = ''
const SUFFIX = Date.now().toString(36)
const OLD = new Date('2026-01-01T00:00:00Z')

let seq = 0
async function mkTicketWithAlert(refs: unknown[]) {
  seq += 1
  const t = await prisma.ticket.create({
    data: { tenantId: tenantA, ticketNumber: `SR-${SUFFIX}-${seq}`, title: 't', description: 'x', priority: 'P3', source: 'API' },
    select: { id: true },
  })
  await prisma.$executeRaw`UPDATE "Ticket" SET "updatedAt" = ${OLD} WHERE id = ${t.id}`
  const a = await prisma.alert.create({
    data: {
      tenantId: tenantA,
      ticketId: t.id,
      alertId: `SR-${SUFFIX}-${seq}`,
      externalAlertId: `scheduler__sr${SUFFIX}${seq}-0123456789ab`,
      title: 'a',
      fingerprint: `sr-fp-${SUFFIX}-${seq}`,
      severity: 'MEDIUM',
      sourcePlatform: 'SPLUNK',
      status: 'RESOLVED',
      alertTime: OLD,
      siemRefs: refs,
    },
  })
  return { ticketId: t.id, alert: a }
}

const updatedAtOf = async (id: string) =>
  (await prisma.ticket.findUnique({ where: { id }, select: { updatedAt: true } })).updatedAt as Date
const eventIdsOf = async (id: string) =>
  ((await prisma.alert.findUnique({ where: { id }, select: { siemRefs: true } })).siemRefs as any[]).map((r) => r.eventId)

const ref = (n: number) => ({ sid: `scheduler__r${n}`, eventId: `R${n}@@notable@@z`, at: `2026-01-01T00:0${n}:00.000Z` })

beforeAll(async () => {
  if (!hasDb) return
  ;({ prisma } = await import('../../server/lib/prisma'))
  ;({ appendSiemRef } = await import('../../server/routes/alerts'))
  tenantA = (await prisma.tenant.create({ data: { name: 'sr-A ' + SUFFIX }, select: { id: true } })).id
  tenantB = (await prisma.tenant.create({ data: { name: 'sr-B ' + SUFFIX }, select: { id: true } })).id
})

afterAll(async () => {
  if (!hasDb || !prisma) return
  const ids = [tenantA, tenantB].filter(Boolean)
  await prisma.alert.deleteMany({ where: { tenantId: { in: ids } } }).catch(() => {})
  await prisma.ticket.deleteMany({ where: { tenantId: { in: ids } } }).catch(() => {})
  await prisma.tenant.deleteMany({ where: { id: { in: ids } } }).catch(() => {})
  await prisma.$disconnect()
})

describe.skipIf(!hasDb)('appendSiemRef（真库）', () => {
  it('新引用追加并刷新工单 updatedAt；重投同一条返回 false、不刷新；别的租户名义既不追加也不刷新', async () => {
    const { ticketId, alert } = await mkTicketWithAlert([ref(1)])

    // 同一条引用（时间不同也算同一条）
    expect(await appendSiemRef(tenantA, alert, { ...ref(1), at: '2026-01-01T00:05:00.000Z' }, ticketId)).toBe(false)
    expect((await updatedAtOf(ticketId)).toISOString()).toBe(OLD.toISOString())

    expect(await appendSiemRef(tenantB, alert, ref(2), ticketId)).toBe(false)
    expect((await updatedAtOf(ticketId)).toISOString()).toBe(OLD.toISOString())
    expect(await eventIdsOf(alert.id)).toEqual(['R1@@notable@@z'])

    const before = Date.now()
    expect(await appendSiemRef(tenantA, alert, ref(2), ticketId)).toBe(true)
    expect((await updatedAtOf(ticketId)).getTime()).toBeGreaterThanOrEqual(before - 5)
    expect(await eventIdsOf(alert.id)).toEqual(['R1@@notable@@z', 'R2@@notable@@z'])
  })

  it('没挂工单（ticketId 为 null）：照样追加，不碰工单', async () => {
    const { ticketId, alert } = await mkTicketWithAlert([ref(1)])
    expect(await appendSiemRef(tenantA, alert, ref(3), null)).toBe(true)
    expect(await eventIdsOf(alert.id)).toEqual(['R1@@notable@@z', 'R3@@notable@@z'])
    expect((await updatedAtOf(ticketId)).toISOString()).toBe(OLD.toISOString())
  })

  it('与「先改工单、再改告警」的事务并发（结案连带处置 / 软删的加锁顺序）：不死锁、引用不丢、对方照常提交', async () => {
    const { ticketId, alert } = await mkTicketWithAlert([ref(1)])

    // 会话 A：模拟 changeTicketStatus —— 先改工单，停 1 秒，再改同一条告警
    const sessionA = prisma.$transaction(
      async (tx: any) => {
        await tx.$executeRaw`UPDATE "Ticket" SET "title" = 'locked-by-A' WHERE id = ${ticketId}`
        await tx.$executeRaw`SELECT 1 FROM pg_sleep(1)`
        await tx.$executeRaw`UPDATE "Alert" SET "occurrenceCount" = "occurrenceCount" + 1 WHERE id = ${alert.id}`
        return 'A-committed'
      },
      { timeout: 10_000 }
    )
    // 会话 B：A 已经拿到工单行锁之后再来追加引用
    await new Promise((r) => setTimeout(r, 200))
    const sessionB = appendSiemRef(tenantA, alert, ref(4), ticketId)

    const [a, b] = await Promise.all([sessionA, sessionB])
    expect(a).toBe('A-committed')
    expect(b).toBe(true)

    const row = await prisma.alert.findUnique({ where: { id: alert.id }, select: { occurrenceCount: true, siemRefs: true } })
    expect(row.occurrenceCount).toBe(2)
    expect(row.siemRefs.map((r: any) => r.eventId)).toEqual(['R1@@notable@@z', 'R4@@notable@@z'])
    const t = await prisma.ticket.findUnique({ where: { id: ticketId }, select: { title: true, updatedAt: true } })
    expect(t.title).toBe('locked-by-A')
    // A 用裸 SQL 改标题，不动 updatedAt；兜底路径也不刷新工单 —— updatedAt 变了，说明 B 的事务本身成功了，
    // 而不是被选为死锁牺牲方后靠兜底补上的引用
    expect(t.updatedAt.getTime()).toBeGreaterThan(OLD.getTime())
  }, 20_000)

  it('事务失败（如等工单锁超时 P2028）：兜底单独追加引用，引用落库、工单不刷新；同一条再来仍判重', async () => {
    const { ticketId, alert } = await mkTicketWithAlert([ref(1)])
    const err = Object.assign(new Error('Transaction API error: Unable to start a transaction in the given time.'), { code: 'P2028' })
    // 放在最后一条且不 restore：Prisma 客户端的 $transaction 由代理提供，spy 之后 restore 会变成 undefined、
    // 透传也不可靠，后面不能再有用到 $transaction 的用例（afterAll 只用 deleteMany）
    const spy = vi.spyOn(prisma, '$transaction').mockRejectedValueOnce(err)
    expect(await appendSiemRef(tenantA, alert, ref(5), ticketId)).toBe(true)
    expect(spy).toHaveBeenCalledTimes(1)
    expect(await eventIdsOf(alert.id)).toEqual(['R1@@notable@@z', 'R5@@notable@@z'])
    // 兜底不锁、不刷新工单：晚一轮才被增量拉到
    expect((await updatedAtOf(ticketId)).toISOString()).toBe(OLD.toISOString())

    // 兜底同样判重
    spy.mockRejectedValueOnce(err)
    expect(await appendSiemRef(tenantA, alert, ref(5), ticketId)).toBe(false)
    expect(spy).toHaveBeenCalledTimes(2)
    expect(await eventIdsOf(alert.id)).toEqual(['R1@@notable@@z', 'R5@@notable@@z'])
  })

})
