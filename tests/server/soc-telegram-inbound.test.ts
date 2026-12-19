// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/* eslint-disable @typescript-eslint/no-explicit-any -- 假 Prisma / Hono 上下文只实现用到的形状 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

/**
 * Telegram 入站：绑定码（单次、过期、跨租户）、审批回调鉴权、总开关命令、轮询锁与 offset。
 * 入站数据一律当作不可信：未绑定、跨租户、chat_id 不匹配都必须被拒。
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

const f = await import('./soc-telegram-fakes')
const { db, tg, fakeFetch, resetDb, redis, clock, TOKEN, TOKEN_B } = f
const { tgDeps, tokenFingerprint } = await import('../../server/services/soc/telegram/api')
const { encryptSecret } = await import('../../server/lib/secret-box')
const registry = await import('../../server/services/soc/registry')
const binding = await import('../../server/services/soc/telegram/binding')
const { handleUpdate, MSG } = await import('../../server/services/soc/telegram/inbound')
const { listAllTelegramChannels } = await import('../../server/services/soc/telegram/channels')
const poller = await import('../../server/services/soc/telegram/poller')

tgDeps.fetch = fakeFetch as unknown as typeof fetch
tgDeps.sleep = async () => {}

const CHAT_A = '-1001111111111'
const CHAT_B = '-1002222222222'

function seed() {
  db.tenant.rows.push({ id: 'tenant-a', settings: { aiSoc: { mode: 'LIVE' } } })
  db.tenant.rows.push({ id: 'tenant-b', settings: {} })
  for (const [id, tenantId, chatId, token] of [
    ['ch-a', 'tenant-a', CHAT_A, TOKEN],
    ['ch-b', 'tenant-b', CHAT_B, TOKEN],
  ] as const) {
    db.notificationChannel.rows.push({
      id,
      tenantId,
      name: id,
      type: 'TELEGRAM',
      enabled: true,
      createdAt: new Date(),
      config: { chatId, forumTopics: true, secret: encryptSecret(token) },
    })
  }
  db.user.rows.push(
    { id: 'u-mgr', tenantId: 'tenant-a', name: '王主管', role: 'SOC_MANAGER', isActive: true, status: 'ACTIVE' },
    { id: 'u-l1', tenantId: 'tenant-a', name: '小李', role: 'L1_ANALYST', isActive: true, status: 'ACTIVE' },
    { id: 'u-off', tenantId: 'tenant-a', name: '离职', role: 'SOC_MANAGER', isActive: false, status: 'INACTIVE' },
    { id: 'u-b', tenantId: 'tenant-b', name: 'B 租户', role: 'SOC_MANAGER', isActive: true, status: 'ACTIVE' }
  )
}

async function ctx() {
  return { token: TOKEN, botUsername: 'SignalDeskBot', channels: await listAllTelegramChannels() }
}

let uid = 1
function message(chatId: string, fromId: number, text: string) {
  return {
    update_id: uid++,
    message: {
      message_id: 500 + uid,
      chat: { id: Number(chatId), type: 'supergroup' },
      from: { id: fromId, first_name: 'Tg', username: `user${fromId}` },
      text,
      is_topic_message: true,
      message_thread_id: 77,
    },
  }
}

function callback(chatId: string, fromId: number, data: string) {
  return {
    update_id: uid++,
    callback_query: {
      id: `cb${uid}`,
      from: { id: fromId, first_name: 'Tg' },
      data,
      message: { message_id: 900, chat: { id: Number(chatId), type: 'supergroup' }, text: '建议封 IP' },
    },
  }
}

function bindDirect(tenantId: string, userId: string, externalUserId: number) {
  db.chatIdentity.rows.push({ id: `i${externalUserId}${tenantId}`, tenantId, channelType: 'TELEGRAM', externalUserId: String(externalUserId), userId })
}

const decide = vi.fn(async (_input: any) => ({ ok: true, message: '已批准，开始执行' }))
const setPaused = vi.fn(async () => {})

beforeEach(() => {
  resetDb()
  redis.store.clear()
  tg.reset()
  decide.mockClear()
  setPaused.mockClear()
  clock.now = () => Date.now()
  registry.resetRegistry()
  registry.setApprovalHandler({ decide })
  registry.setKillSwitch({ setPaused, isPaused: async () => false })
  seed()
})

describe('绑定码', () => {
  it('单次有效：第二次用同一个码失败', async () => {
    const { code, expiresInSec } = await binding.createBindCode('tenant-a', 'u-mgr')
    expect(code).toMatch(/^[A-Z2-9]{8}$/)
    expect(expiresInSec).toBe(600)
    expect(await binding.consumeBindCode(code)).toEqual({ tenantId: 'tenant-a', userId: 'u-mgr' })
    expect(await binding.consumeBindCode(code)).toBeNull()
  })

  it('10 分钟后过期', async () => {
    const t0 = Date.now()
    clock.now = () => t0
    const { code } = await binding.createBindCode('tenant-a', 'u-mgr')
    clock.now = () => t0 + 601_000
    expect(await binding.consumeBindCode(code)).toBeNull()
  })

  it('重新生成会作废旧码', async () => {
    const first = await binding.createBindCode('tenant-a', 'u-mgr')
    const second = await binding.createBindCode('tenant-a', 'u-mgr')
    expect(await binding.consumeBindCode(first.code)).toBeNull()
    expect(await binding.consumeBindCode(second.code)).not.toBeNull()
  })

  it('格式不对的码不查 Redis', async () => {
    redis.getdel.mockClear()
    expect(await binding.consumeBindCode('../../etc')).toBeNull()
    expect(redis.getdel).not.toHaveBeenCalled()
  })

  it('/bind 在本租户的群里写 ChatIdentity 并回复', async () => {
    const { code } = await binding.createBindCode('tenant-a', 'u-mgr')
    await handleUpdate(await ctx(), message(CHAT_A, 4242, `/bind@SignalDeskBot ${code.toLowerCase()}`))
    expect(db.chatIdentity.rows).toEqual([
      expect.objectContaining({ tenantId: 'tenant-a', channelType: 'TELEGRAM', externalUserId: '4242', userId: 'u-mgr' }),
    ])
    const reply = tg.of('sendMessage')[0].params
    expect(reply.text).toContain('王主管')
    expect(reply.chat_id).toBe(CHAT_A)
    expect(reply.message_thread_id).toBe(77)
  })

  it('/bind 用别的租户的码：拒绝，码也作废', async () => {
    const { code } = await binding.createBindCode('tenant-a', 'u-mgr')
    await handleUpdate(await ctx(), message(CHAT_B, 4242, `/bind ${code}`))
    expect(db.chatIdentity.rows).toHaveLength(0)
    expect(tg.of('sendMessage')[0].params.text).toBe(MSG.bindInvalid)
    expect(await binding.consumeBindCode(code)).toBeNull()
  })

  it('/bind 停用账号的码：拒绝', async () => {
    const { code } = await binding.createBindCode('tenant-a', 'u-off')
    await handleUpdate(await ctx(), message(CHAT_A, 4242, `/bind ${code}`))
    expect(db.chatIdentity.rows).toHaveLength(0)
  })

  it('在未配置的群里发 /bind：完全忽略，码不被消耗', async () => {
    const { code } = await binding.createBindCode('tenant-a', 'u-mgr')
    await handleUpdate(await ctx(), message('-1009999999999', 4242, `/bind ${code}`))
    expect(tg.calls).toHaveLength(0)
    expect(await binding.consumeBindCode(code)).not.toBeNull()
  })

  it('发给群里另一个 bot 的命令忽略', async () => {
    const { code } = await binding.createBindCode('tenant-a', 'u-mgr')
    await handleUpdate(await ctx(), message(CHAT_A, 4242, `/bind@OtherBot ${code}`))
    expect(tg.calls).toHaveLength(0)
  })

  it('换绑：同一用户的旧 Telegram 账号被替换', async () => {
    bindDirect('tenant-a', 'u-mgr', 1111)
    await binding.bindIdentity({ tenantId: 'tenant-a', userId: 'u-mgr', externalUserId: '2222', externalName: 'new' })
    expect(db.chatIdentity.rows.map((r) => r.externalUserId)).toEqual(['2222'])
    expect(await binding.unbindIdentity('tenant-a', 'u-mgr')).toBe(1)
    expect(db.chatIdentity.rows).toHaveLength(0)
  })
})

describe('审批回调', () => {
  it('已绑定用户：decide(via TELEGRAM)，回答结果并去掉按钮', async () => {
    bindDirect('tenant-a', 'u-l1', 4242)
    await handleUpdate(await ctx(), callback(CHAT_A, 4242, 'act:approve:act_123'))
    expect(decide).toHaveBeenCalledWith({
      tenantId: 'tenant-a',
      actionId: 'act_123',
      decision: 'APPROVE',
      userId: 'u-l1',
      userName: '小李',
      via: 'TELEGRAM',
    })
    expect(tg.of('answerCallbackQuery')[0].params.text).toBe('已批准，开始执行')
    expect(tg.of('editMessageReplyMarkup')[0].params).toEqual({
      chat_id: CHAT_A,
      message_id: 900,
      reply_markup: { inline_keyboard: [] },
    })
  })

  it('decide 返回失败：按钮保留', async () => {
    bindDirect('tenant-a', 'u-l1', 4242)
    decide.mockResolvedValueOnce({ ok: false, message: '角色不足' })
    await handleUpdate(await ctx(), callback(CHAT_A, 4242, 'act:reject:act_123'))
    expect(decide.mock.calls[0][0].decision).toBe('REJECT')
    expect(tg.of('answerCallbackQuery')[0].params.text).toBe('角色不足')
    expect(tg.of('editMessageReplyMarkup')).toHaveLength(0)
  })

  it('未绑定：提示先绑定，不调 decide', async () => {
    await handleUpdate(await ctx(), callback(CHAT_A, 4242, 'act:approve:act_123'))
    expect(decide).not.toHaveBeenCalled()
    expect(tg.of('answerCallbackQuery')[0].params.text).toBe(MSG.unbound)
  })

  it('跨租户：在 A 租户绑定的人去点 B 租户群里的按钮，被当作未绑定', async () => {
    bindDirect('tenant-a', 'u-mgr', 4242)
    await handleUpdate(await ctx(), callback(CHAT_B, 4242, 'act:approve:act_123'))
    expect(decide).not.toHaveBeenCalled()
    expect(tg.of('answerCallbackQuery')[0].params.text).toBe(MSG.unbound)
  })

  it('绑定指向别的租户的用户（非 OPS_ADMIN）：拒绝', async () => {
    bindDirect('tenant-a', 'u-b', 4242)
    await handleUpdate(await ctx(), callback(CHAT_A, 4242, 'act:approve:act_123'))
    expect(decide).not.toHaveBeenCalled()
  })

  it('chat_id 不是任何已配置渠道：完全不回应', async () => {
    bindDirect('tenant-a', 'u-mgr', 4242)
    await handleUpdate(await ctx(), callback('-1009999999999', 4242, 'act:approve:act_123'))
    expect(decide).not.toHaveBeenCalled()
    expect(tg.calls).toHaveLength(0)
  })

  it('伪造的回调数据：不调 decide', async () => {
    bindDirect('tenant-a', 'u-mgr', 4242)
    for (const data of ['act:approve:', 'act:delete:x', 'act:approve:a b', 'act:approve:' + 'x'.repeat(60)]) {
      await handleUpdate(await ctx(), callback(CHAT_A, 4242, data))
    }
    expect(decide).not.toHaveBeenCalled()
  })

  it('停用账号的旧绑定不认', async () => {
    bindDirect('tenant-a', 'u-off', 4242)
    await handleUpdate(await ctx(), callback(CHAT_A, 4242, 'act:approve:act_123'))
    expect(decide).not.toHaveBeenCalled()
  })

  it('decide 抛错不让轮询崩', async () => {
    bindDirect('tenant-a', 'u-mgr', 4242)
    decide.mockRejectedValueOnce(new Error('boom'))
    await expect(handleUpdate(await ctx(), callback(CHAT_A, 4242, 'act:approve:act_123'))).resolves.toBeUndefined()
  })
})

describe('总开关命令', () => {
  it('SOC_MANAGER 可以 /ai_pause', async () => {
    bindDirect('tenant-a', 'u-mgr', 4242)
    await handleUpdate(await ctx(), message(CHAT_A, 4242, '/ai_pause'))
    expect(setPaused).toHaveBeenCalledWith('tenant-a', true, { userId: 'u-mgr', name: '王主管' })
  })

  it('L1 可以暂停 —— 夜里值班的人一条命令踩刹车（与网页端一致）', async () => {
    bindDirect('tenant-a', 'u-l1', 4242)
    await handleUpdate(await ctx(), message(CHAT_A, 4242, '/ai_pause'))
    expect(setPaused).toHaveBeenCalledWith('tenant-a', true, expect.objectContaining({ userId: 'u-l1' }))
  })

  it('L1 不能恢复：恢复会重新放开自动处置，只给管理层', async () => {
    bindDirect('tenant-a', 'u-l1', 4242)
    await handleUpdate(await ctx(), message(CHAT_A, 4242, '/ai_resume'))
    expect(setPaused).not.toHaveBeenCalled()
    expect(tg.of('sendMessage')[0].params.text).toBe(MSG.noPermission)
  })

  it('未绑定不行', async () => {
    await handleUpdate(await ctx(), message(CHAT_A, 4242, '/ai_pause'))
    expect(setPaused).not.toHaveBeenCalled()
    expect(tg.of('sendMessage')[0].params.text).toBe(MSG.unbound)
  })

  it('跨租户：A 的主管在 B 的群里发 /ai_pause 无效', async () => {
    bindDirect('tenant-a', 'u-mgr', 4242)
    await handleUpdate(await ctx(), message(CHAT_B, 4242, '/ai_pause'))
    expect(setPaused).not.toHaveBeenCalled()
  })

  it('/status 报模式与暂停状态', async () => {
    await handleUpdate(await ctx(), message(CHAT_A, 4242, '/status'))
    expect(tg.of('sendMessage')[0].params.text).toBe('值班模式：按策略执行 · 自动处置：运行中')
  })
})

describe('长轮询', () => {
  it('同一 token 只有一个实例拿到锁；释放后另一个能拿到', async () => {
    const fp = tokenFingerprint(TOKEN)
    expect(await poller.acquireLock(fp, 'inst-1')).toBe(true)
    expect(await poller.acquireLock(fp, 'inst-2')).toBe(false)
    // 别人的锁不能被续期或删掉
    expect(await poller.renewLock(fp, 'inst-2')).toBe(false)
    await poller.releaseLock(fp, 'inst-2')
    expect(await poller.acquireLock(fp, 'inst-2')).toBe(false)
    await poller.releaseLock(fp, 'inst-1')
    expect(await poller.acquireLock(fp, 'inst-2')).toBe(true)
  })

  it('锁过期后别的实例接手', async () => {
    const fp = tokenFingerprint(TOKEN)
    const t0 = Date.now()
    clock.now = () => t0
    expect(await poller.acquireLock(fp, 'inst-1')).toBe(true)
    clock.now = () => t0 + poller.LOCK_TTL_MS + 1
    expect(await poller.acquireLock(fp, 'inst-2')).toBe(true)
  })

  it('pollOnce：抢锁 → getUpdates（只要 message / callback_query）→ 处理并持久化 offset', async () => {
    bindDirect('tenant-a', 'u-mgr', 4242)
    const channels = await listAllTelegramChannels()
    const state = poller.newPollerState(TOKEN, channels, 'inst-1')
    const upd = message(CHAT_A, 4242, '/ai_pause')
    tg.queue('getUpdates', { body: { ok: true, result: [upd] } })

    expect(await poller.pollOnce(state)).toBe(0)
    expect(state.hasLock).toBe(true)
    const gu = tg.of('getUpdates')[0].params
    expect(gu.allowed_updates).toEqual(['message', 'callback_query'])
    expect(gu.offset).toBeUndefined()
    expect(setPaused).toHaveBeenCalledTimes(1)
    expect(await redis.get(poller.offsetKey(state.fp))).toBe(String(upd.update_id + 1))

    // 下一轮从持久化的 offset 继续
    await poller.pollOnce(state)
    expect(tg.of('getUpdates')[1].params.offset).toBe(upd.update_id + 1)

    await poller.stopPoller(state)
    expect(await redis.get(poller.lockKey(state.fp))).toBeNull()
  })

  it('拿不到锁的实例不调 getUpdates', async () => {
    const channels = await listAllTelegramChannels()
    const a = poller.newPollerState(TOKEN, channels, 'inst-1')
    const b = poller.newPollerState(TOKEN, channels, 'inst-2')
    await poller.pollOnce(a)
    tg.reset()
    expect(await poller.pollOnce(b)).toBeGreaterThan(0)
    expect(tg.of('getUpdates')).toHaveLength(0)
    await poller.stopPoller(a)
    await poller.stopPoller(b)
  })

  it('getUpdates 429：按 retry_after 退避', async () => {
    const state = poller.newPollerState(TOKEN, [], 'inst-1')
    tg.queue('getUpdates', { status: 429, body: { ok: false, error_code: 429, description: 'Too Many Requests', parameters: { retry_after: 7 } } })
    expect(await poller.pollOnce(state)).toBe(7000)
    await poller.stopPoller(state)
  })

  it('不同 token 各一把锁、各一个 offset', () => {
    expect(tokenFingerprint(TOKEN)).not.toBe(tokenFingerprint(TOKEN_B))
    expect(poller.lockKey(tokenFingerprint(TOKEN))).not.toContain(TOKEN)
  })
})
