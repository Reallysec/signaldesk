// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/* eslint-disable @typescript-eslint/no-explicit-any -- 假 Prisma / Hono 上下文只实现用到的形状 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

/**
 * TELEGRAM 渠道的配置接口（/api/configs/channels）与个人绑定接口（/api/soc/telegram）：
 * token 加密落库、出站掩码、webhookUrl 由 chatId 生成、掩码回传保留原 token、绑定接口只管自己。
 */

process.env.JWT_SECRET ||= 'test-jwt-secret-at-least-32-chars-long-xxxx'

vi.mock('../../server/lib/prisma', async () => ({ prisma: (await import('./soc-telegram-fakes')).db }))
vi.mock('../../server/lib/redis', async () => {
  const f = await import('./soc-telegram-fakes')
  return { getRedisConnection: () => f.redis }
})
vi.mock('../../server/lib/logger', () => {
  const noop = () => {}
  return { logger: { info: noop, warn: noop, error: noop, debug: noop } }
})
vi.mock('../../server/lib/queue', () => ({ notificationQueue: { add: vi.fn() } }))
vi.mock('../../server/middleware/auth', () => ({
  auth: () => async (c: any, next: any) => {
    c.set('tenantId', 'tenant-a')
    c.set('user', { userId: 'u-mgr', name: '王主管', role: 'SOC_MANAGER', tenantId: 'tenant-a' })
    await next()
  },
  requireRoles: () => async (_c: any, next: any) => next(),
}))

const f = await import('./soc-telegram-fakes')
const { db, redis, resetDb, TOKEN } = f
const { decryptSecret, isEncrypted } = await import('../../server/lib/secret-box')
const { configRoutes } = await import('../../server/routes/configs')
const { telegramRoutes } = await import('../../server/services/soc/telegram/routes')
const binding = await import('../../server/services/soc/telegram/binding')

// 假表没有 update，这里补一个够用的
;(db.notificationChannel as any).update = vi.fn(async ({ where, data }: any) => {
  const row = db.notificationChannel.rows.find((r) => r.id === where.id)!
  // 与 Prisma 一致：值为 undefined 的字段不动
  Object.assign(row, Object.fromEntries(Object.entries(data).filter(([, v]) => v !== undefined)))
  return row
})

function req(app: { request: (p: string, init?: RequestInit) => Response | Promise<Response> }, path: string, method: string, body?: unknown) {
  return app.request(path, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
}

beforeEach(() => {
  resetDb()
  redis.store.clear()
})

describe('/api/configs/channels TELEGRAM', () => {
  it('创建：token 加密进 config.secret，webhookUrl 由 chatId 生成，响应里只有掩码', async () => {
    const res = await req(configRoutes, '/channels', 'POST', {
      name: 'SOC 群',
      type: 'TELEGRAM',
      webhookUrl: 'https://evil.example/hook',
      events: ['TICKET_CREATED'],
      config: { chatId: '-1001234567890', forumTopics: true, secret: TOKEN },
    })
    expect(res.status).toBe(201)
    const body = await res.json()
    expect(JSON.stringify(body)).not.toContain(TOKEN)
    expect(body.data.config.secret).toMatch(/^\d{4}\*{4}/)

    const row = db.notificationChannel.rows[0]
    expect(row.webhookUrl).toBe('telegram:-1001234567890')
    expect(isEncrypted(row.config.secret)).toBe(true)
    expect(decryptSecret(row.config.secret)).toBe(TOKEN)
    expect(row.config).toMatchObject({ chatId: '-1001234567890', forumTopics: true })
  })

  it('chatId 不是数字 / token 格式不对：400', async () => {
    const bad1 = await req(configRoutes, '/channels', 'POST', {
      name: 'x',
      type: 'TELEGRAM',
      config: { chatId: '@mygroup', secret: TOKEN },
    })
    expect(bad1.status).toBe(400)
    const bad2 = await req(configRoutes, '/channels', 'POST', {
      name: 'x',
      type: 'TELEGRAM',
      config: { chatId: '-100123', secret: 'not-a-token' },
    })
    expect(bad2.status).toBe(400)
    expect(db.notificationChannel.rows).toHaveLength(0)
  })

  it('更新：回传掩码保留原 token，改 chatId 同步 webhookUrl', async () => {
    await req(configRoutes, '/channels', 'POST', {
      name: 'SOC 群',
      type: 'TELEGRAM',
      config: { chatId: '-1001234567890', forumTopics: false, secret: TOKEN },
    })
    const id = db.notificationChannel.rows[0].id
    const list = await (await req(configRoutes, '/channels', 'GET')).json()
    const masked = list.data[0].config.secret

    const res = await req(configRoutes, `/channels/${id}`, 'PATCH', {
      webhookUrl: 'https://evil.example/hook',
      config: { chatId: '-1009876543210', forumTopics: true, secret: masked },
    })
    expect(res.status).toBe(200)
    const row = db.notificationChannel.rows[0]
    expect(decryptSecret(row.config.secret)).toBe(TOKEN)
    expect(row.webhookUrl).toBe('telegram:-1009876543210')
    expect(row.config.forumTopics).toBe(true)
  })

  it('指定话题：存进 config，webhookUrl 带上话题；不设时 config 里没有这个键', async () => {
    const res = await req(configRoutes, '/channels', 'POST', {
      name: 'SOC 群',
      type: 'TELEGRAM',
      config: { chatId: '-1001234567890', forumTopics: false, topicThreadId: 525, secret: TOKEN },
    })
    expect(res.status).toBe(201)
    const row = db.notificationChannel.rows[0]
    expect(row.config).toMatchObject({ chatId: '-1001234567890', forumTopics: false, topicThreadId: 525 })
    expect(row.webhookUrl).toBe('telegram:-1001234567890/525')

    await req(configRoutes, '/channels', 'POST', {
      name: 'SOC 群 2',
      type: 'TELEGRAM',
      config: { chatId: '-1001234567891', forumTopics: true, secret: TOKEN },
    })
    expect('topicThreadId' in db.notificationChannel.rows[1].config).toBe(false)
    expect(db.notificationChannel.rows[1].webhookUrl).toBe('telegram:-1001234567891')
  })

  it('渠道角色：notify 存进 config；interactive（默认）不写这个键；改回 interactive 时去掉；非法值 400', async () => {
    const res = await req(configRoutes, '/channels', 'POST', {
      name: '告警群',
      type: 'TELEGRAM',
      config: { chatId: '-1001234567890', forumTopics: false, role: 'notify', secret: TOKEN },
    })
    expect(res.status).toBe(201)
    expect(db.notificationChannel.rows[0].config.role).toBe('notify')
    const id = db.notificationChannel.rows[0].id
    const masked = (await (await req(configRoutes, '/channels', 'GET')).json()).data[0].config.secret
    await req(configRoutes, '/channels/' + id, 'PATCH', {
      config: { chatId: '-1001234567890', forumTopics: false, role: 'interactive', secret: masked },
    })
    expect('role' in db.notificationChannel.rows[0].config).toBe(false)
    await req(configRoutes, '/channels', 'POST', {
      name: '值班群',
      type: 'TELEGRAM',
      config: { chatId: '-1001234567891', forumTopics: true, secret: TOKEN },
    })
    expect('role' in db.notificationChannel.rows[1].config).toBe(false)
    const bad = await req(configRoutes, '/channels', 'POST', {
      name: 'x',
      type: 'TELEGRAM',
      config: { chatId: '-1001234567892', forumTopics: false, role: 'boss', secret: TOKEN },
    })
    expect(bad.status).toBe(400)
  })

  it('PATCH 的 config 里不带 role：沿用库里的（仅通知渠道不会被静默改回交互）；显式传了才改', async () => {
    await req(configRoutes, '/channels', 'POST', {
      name: '告警群',
      type: 'TELEGRAM',
      config: { chatId: '-1001234567890', forumTopics: false, role: 'notify', secret: TOKEN },
    })
    const id = db.notificationChannel.rows[0].id
    const masked = (await (await req(configRoutes, '/channels', 'GET')).json()).data[0].config.secret
    // 老客户端只改 chatId，不带 role
    const res = await req(configRoutes, '/channels/' + id, 'PATCH', {
      config: { chatId: '-1009999999999', forumTopics: false, secret: masked },
    })
    expect(res.status).toBe(200)
    expect(db.notificationChannel.rows[0].config).toMatchObject({ chatId: '-1009999999999', role: 'notify' })
    // 显式改成 interactive
    await req(configRoutes, '/channels/' + id, 'PATCH', {
      config: { chatId: '-1009999999999', forumTopics: false, role: 'interactive', secret: masked },
    })
    expect('role' in db.notificationChannel.rows[0].config).toBe(false)
  })

  it('指定话题与话题模式同时设置 / 不是正整数：400，并说清是哪一项', async () => {
    const both = await req(configRoutes, '/channels', 'POST', {
      name: 'x',
      type: 'TELEGRAM',
      config: { chatId: '-1001234567890', forumTopics: true, topicThreadId: 525, secret: TOKEN },
    })
    expect(both.status).toBe(400)
    expect(await both.text()).toContain('不能同时设置')
    for (const bad of [0, -1, 2.5, '525']) {
      const r = await req(configRoutes, '/channels', 'POST', {
        name: 'x',
        type: 'TELEGRAM',
        config: { chatId: '-1001234567890', topicThreadId: bad, secret: TOKEN },
      })
      expect(r.status, String(bad)).toBe(400)
      expect(await r.text()).toContain('正整数')
    }
    expect(db.notificationChannel.rows).toHaveLength(0)
  })

  it('指定话题填 1（General）：400，提示留空；新建与更新都拦', async () => {
    const res = await req(configRoutes, '/channels', 'POST', {
      name: 'x',
      type: 'TELEGRAM',
      config: { chatId: '-1001234567890', forumTopics: false, topicThreadId: 1, secret: TOKEN },
    })
    expect(res.status).toBe(400)
    expect(await res.text()).toContain('General 话题无需填写，留空即可')
    expect(db.notificationChannel.rows).toHaveLength(0)

    await req(configRoutes, '/channels', 'POST', {
      name: 'SOC 群',
      type: 'TELEGRAM',
      config: { chatId: '-1001234567890', forumTopics: false, topicThreadId: 525, secret: TOKEN },
    })
    const id = db.notificationChannel.rows[0].id
    const patch = await req(configRoutes, `/channels/${id}`, 'PATCH', {
      config: { chatId: '-1001234567890', forumTopics: false, topicThreadId: 1, secret: TOKEN },
    })
    expect(patch.status).toBe(400)
    expect(await patch.text()).toContain('General 话题无需填写')
    // 被拒的更新不落库
    expect(db.notificationChannel.rows[0].config.topicThreadId).toBe(525)
    expect(db.notificationChannel.rows[0].webhookUrl).toBe('telegram:-1001234567890/525')
  })

  it('模式切换：指定话题 ↔ 话题模式，config 与 webhookUrl 跟着改', async () => {
    await req(configRoutes, '/channels', 'POST', {
      name: 'SOC 群',
      type: 'TELEGRAM',
      config: { chatId: '-1001234567890', forumTopics: false, topicThreadId: 525, secret: TOKEN },
    })
    const id = db.notificationChannel.rows[0].id
    const masked = (await (await req(configRoutes, '/channels', 'GET')).json()).data[0].config.secret

    let res = await req(configRoutes, `/channels/${id}`, 'PATCH', {
      config: { chatId: '-1001234567890', forumTopics: true, secret: masked },
    })
    expect(res.status).toBe(200)
    let row = db.notificationChannel.rows[0]
    expect(row.config.forumTopics).toBe(true)
    expect('topicThreadId' in row.config).toBe(false)
    expect(row.webhookUrl).toBe('telegram:-1001234567890')

    res = await req(configRoutes, `/channels/${id}`, 'PATCH', {
      config: { chatId: '-1001234567890', forumTopics: false, topicThreadId: 600, secret: masked },
    })
    expect(res.status).toBe(200)
    row = db.notificationChannel.rows[0]
    expect(row.config).toMatchObject({ forumTopics: false, topicThreadId: 600 })
    expect(row.webhookUrl).toBe('telegram:-1001234567890/600')
    expect(decryptSecret(row.config.secret)).toBe(TOKEN)
  })

  it('D6 只发 { enabled } 的局部 PATCH：config 与 events 不被默认值清空', async () => {
    await req(configRoutes, '/channels', 'POST', {
      name: 'SOC 群',
      type: 'TELEGRAM',
      events: ['TICKET_ESCALATED'],
      config: { chatId: '-1001234567890', forumTopics: true, secret: TOKEN },
    })
    const id = db.notificationChannel.rows[0].id
    const res = await req(configRoutes, `/channels/${id}`, 'PATCH', { enabled: false })
    expect(res.status).toBe(200)
    const row = db.notificationChannel.rows[0]
    expect(row.enabled).toBe(false)
    expect(row.events).toEqual(['TICKET_ESCALATED'])
    expect(row.config.chatId).toBe('-1001234567890')
    expect(decryptSecret(row.config.secret)).toBe(TOKEN)
  })
})

describe('/api/soc/telegram', () => {
  it('bind-code 生成当前用户的码；identity 查询与解绑', async () => {
    const res = await req(telegramRoutes, '/bind-code', 'POST')
    const { data } = await res.json()
    expect(data.expiresInSec).toBe(600)
    expect(await binding.consumeBindCode(data.code)).toEqual({ tenantId: 'tenant-a', userId: 'u-mgr' })

    let st = (await (await req(telegramRoutes, '/identity', 'GET')).json()).data
    expect(st).toMatchObject({ bound: false, channelConfigured: false })

    db.chatIdentity.rows.push({ id: 'i1', tenantId: 'tenant-a', channelType: 'TELEGRAM', externalUserId: '42', externalName: 'Tg', userId: 'u-mgr', createdAt: new Date() })
    // 别人的绑定不受影响
    db.chatIdentity.rows.push({ id: 'i2', tenantId: 'tenant-a', channelType: 'TELEGRAM', externalUserId: '43', userId: 'u-other' })
    st = (await (await req(telegramRoutes, '/identity', 'GET')).json()).data
    expect(st).toMatchObject({ bound: true, externalName: 'Tg' })

    const del = await (await req(telegramRoutes, '/identity', 'DELETE')).json()
    expect(del.data.removed).toBe(1)
    expect(db.chatIdentity.rows.map((r) => r.id)).toEqual(['i2'])
  })
})

describe('渠道变更后立即刷新入站轮询', () => {
  it('改成 notify 后立刻发 /status：不处理，没有任何 Telegram 调用（不等 60 秒的定时刷新）', async () => {
    const { tg, fakeFetch } = f
    const api = await import('../../server/services/soc/telegram/api')
    api.tgDeps.fetch = fakeFetch as unknown as typeof fetch
    api.tgDeps.sleep = async () => {}
    const poller = await import('../../server/services/soc/telegram/poller')
    const { handleUpdate } = await import('../../server/services/soc/telegram/inbound')
    const CHAT = '-1001234567890'
    let uid = 1
    const status = (fromId: number) => ({
      update_id: uid++,
      message: { message_id: 600 + uid, chat: { id: Number(CHAT), type: 'supergroup' }, from: { id: fromId, first_name: 'Tg' }, text: '/status' },
    })
    db.tenant.rows.push({ id: 'tenant-a', settings: {} })

    await req(configRoutes, '/channels', 'POST', {
      name: '告警群',
      type: 'TELEGRAM',
      config: { chatId: CHAT, forumTopics: false, secret: TOKEN },
    })
    const id = db.notificationChannel.rows[0].id
    // 锁先让「另一个实例」拿着：本实例的轮询循环只会隔 15 秒重试抢锁，不调 getUpdates，测试里只有我们手动喂的消息
    await poller.acquireLock(api.tokenFingerprint(TOKEN), 'other-instance')
    await poller.startTelegramPolling()
    try {
      const ctx = () => ({ token: TOKEN, botUsername: 'SignalDeskBot', channels: poller.getPollerState(TOKEN)!.channels })
      expect(ctx().channels.map((c) => c.role)).toEqual(['interactive'])

      // 对照：交互群里 /status 会回话
      tg.reset()
      await handleUpdate(ctx(), status(5001) as any)
      expect(tg.of('sendMessage')).toHaveLength(1)

      const masked = (await (await req(configRoutes, '/channels', 'GET')).json()).data[0].config.secret
      const res = await req(configRoutes, `/channels/${id}`, 'PATCH', {
        config: { chatId: CHAT, forumTopics: false, role: 'notify', secret: masked },
      })
      expect(res.status).toBe(200)

      // 换一个人发，避开上面那个人的 /status 节流
      tg.reset()
      await handleUpdate(ctx(), status(5002) as any)
      expect(tg.calls).toHaveLength(0)

      // 停用、重新启用、删除同样立即生效：渠道从轮询里消失时这个 bot 的循环停掉
      await req(configRoutes, `/channels/${id}`, 'PATCH', { enabled: false })
      expect(poller.getPollerState(TOKEN)).toBeUndefined()
      await req(configRoutes, `/channels/${id}`, 'PATCH', { enabled: true })
      expect(poller.getPollerState(TOKEN)?.channels.map((c) => c.role)).toEqual(['notify'])
      ;(db.notificationChannel as any).delete = vi.fn(async ({ where }: any) => {
        const i = db.notificationChannel.rows.findIndex((r) => r.id === where.id)
        return db.notificationChannel.rows.splice(i, 1)[0]
      })
      expect((await req(configRoutes, `/channels/${id}`, 'DELETE')).status).toBe(200)
      expect(poller.getPollerState(TOKEN)).toBeUndefined()
    } finally {
      await poller.stopAllPollers()
    }
  })

  it('本进程没起轮询时保存渠道不会拉起轮询', async () => {
    const poller = await import('../../server/services/soc/telegram/poller')
    await req(configRoutes, '/channels', 'POST', {
      name: '值班群',
      type: 'TELEGRAM',
      config: { chatId: '-1001234567891', forumTopics: false, secret: TOKEN },
    })
    expect(poller.getPollerState(TOKEN)).toBeUndefined()
  })
})
