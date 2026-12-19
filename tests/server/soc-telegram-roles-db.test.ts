// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'

/**
 * 事件通知管线（triggerNotification → webhook 队列任务）跳过仅通知（notify）的 Telegram 渠道：
 * 告警群只收工单卡片、状态通报与又触发，订阅了事件也不推。交互渠道照常推。真库。
 */

process.env.JWT_SECRET ||= 'test-jwt-secret-at-least-32-chars-long-xxxx'

const DB_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || ''
const hasDb = /:\/\/[^@]+@[^:/]+:\d+\//.test(DB_URL)
if (hasDb) process.env.DATABASE_URL = DB_URL

const queued = vi.hoisted(() => [] as any[])
vi.mock('../../server/lib/queue', () => {
  const fake = { add: vi.fn(async (_n: string, data: any) => (queued.push(data), { id: 'job' })) }
  const names = ['slaAttachQueue', 'slaCheckQueue', 'escalationCheckQueue', 'notificationQueue', 'aiTriageQueue', 'ldapSyncQueue', 'retentionQueue', 'automationQueue', 'reportQueue', 'inboundMailQueue', 'recurringTicketQueue', 'oncallQueue']
  return Object.fromEntries(names.map((n) => [n, fake]))
})

let prisma: any
let triggerNotification: any
let tenantId = ''
const ids = { i: '', n: '', ticket: '' }
const SUFFIX = Date.now().toString(36)

beforeAll(async () => {
  if (!hasDb) return
  ;({ prisma } = await import('../../server/lib/prisma'))
  ;({ triggerNotification } = await import('../../server/services/notification'))
  const { encryptSecret } = await import('../../server/lib/secret-box')
  tenantId = (await prisma.tenant.create({ data: { name: 'tg-role ' + SUFFIX }, select: { id: true } })).id
  const mk = async (chatId: string, role?: string) =>
    (
      await prisma.notificationChannel.create({
        data: {
          tenantId,
          name: `tg-${chatId}`,
          type: 'TELEGRAM',
          webhookUrl: `telegram:${chatId}`,
          events: ['TICKET_CREATED'],
          config: { chatId, forumTopics: false, ...(role ? { role } : {}), secret: encryptSecret('123456789:AAEhBOweik6ad9r_QXMENQjcrKbJ6ZsMgx0') },
        },
        select: { id: true },
      })
    ).id
  ids.i = await mk('-1001111111111')
  ids.n = await mk('-1002222222222', 'notify')
  ids.ticket = (
    await prisma.ticket.create({
      data: { tenantId, ticketNumber: `TR-${SUFFIX}`, title: 't', description: 'x', priority: 'P2', source: 'API' },
      select: { id: true },
    })
  ).id
})

afterAll(async () => {
  if (!hasDb || !tenantId) return
  await prisma.notification.deleteMany({ where: { tenantId } }).catch(() => {})
  await prisma.ticket.deleteMany({ where: { tenantId } })
  await prisma.notificationChannel.deleteMany({ where: { tenantId } })
  await prisma.tenant.delete({ where: { id: tenantId } }).catch(() => {})
})

describe.skipIf(!hasDb)('事件通知与渠道角色', () => {
  it('订阅了同一事件：只投交互渠道，仅通知渠道跳过', async () => {
    queued.length = 0
    await triggerNotification('TICKET_CREATED', {
      id: ids.ticket,
      tenantId,
      ticketNumber: `TR-${SUFFIX}`,
      title: 't',
      priority: 'P2',
      status: 'NEW',
      assigneeId: null,
      assigneeName: null,
      createdById: null,
    })
    const webhooks = queued.filter((j) => j.kind === 'webhook')
    expect(webhooks.map((j) => j.channelId)).toEqual([ids.i])
  })
})
