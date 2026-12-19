// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/* eslint-disable @typescript-eslint/no-explicit-any -- 假 Prisma / Hono 上下文只实现用到的形状 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

/**
 * PATCH /api/configs/ai/:id 只改传了的字段。
 *
 * why 守着：create schema 的 .default / .prefault 在 partial() 之后照样生效，联调实测一次
 * 「只设为默认」的 PATCH 把配额重置回 10 万 token / 60 次；本地复现还发现任何 PATCH 都会把
 * isDefault 置成 false（租户的默认模型被取消，分诊与调查全停）、护栏设置回到默认。
 */

process.env.JWT_SECRET ||= 'test-jwt-secret-at-least-32-chars-long-xxxx'

const h = vi.hoisted(() => ({ rows: [] as any[] }))

vi.mock('../../server/lib/prisma', () => ({
  prisma: {
    aIConfig: {
      findFirst: vi.fn(async ({ where }: any) => h.rows.find((r) => r.id === where.id && r.tenantId === where.tenantId) ?? null),
      updateMany: vi.fn(async () => ({ count: 0 })),
      update: vi.fn(async ({ where, data }: any) => {
        const row = h.rows.find((r) => r.id === where.id)
        // 同 Prisma：值为 undefined 的字段不更新
        for (const [k, v] of Object.entries(data)) if (v !== undefined) row[k] = v
        return row
      }),
    },
  },
}))
vi.mock('../../server/lib/logger', () => {
  const noop = () => {}
  return { logger: { info: noop, warn: noop, error: noop, debug: noop } }
})
vi.mock('../../server/lib/queue', () => ({ notificationQueue: { add: vi.fn() } }))
vi.mock('../../server/middleware/auth', () => ({
  auth: () => async (c: any, next: any) => {
    c.set('tenantId', 't1')
    c.set('user', { userId: 'u-admin', name: '管理员', role: 'OPS_ADMIN', tenantId: 't1' })
    await next()
  },
  requireRoles: () => async (_c: any, next: any) => next(),
}))

const { configRoutes } = await import('../../server/routes/configs')
const { encryptSecret } = await import('../../server/lib/secret-box')

const CUSTOM = {
  id: 'ai1',
  tenantId: 't1',
  isDeleted: false,
  name: 'MiniMax',
  provider: 'MINIMAX',
  isDefault: true,
  status: 'ACTIVE',
  auth: { apiKey: encryptSecret('sk-real') },
  modelParams: { model: 'MiniMax-M2', maxTokens: 8000, temperature: 0.2, topP: 0.9 },
  endpoint: { baseUrl: 'https://api.minimaxi.com/v1', timeout: 60000 },
  features: {
    summaryEnabled: true,
    classificationEnabled: false,
    threatIntelEnabled: true,
    maxOutputChars: 5000,
    sensitiveWords: ['内部代号'],
    autoApplyTriage: { enabled: true, minConfidence: 0.95 },
  },
  rateLimit: { enabled: true, maxRequestsPerMinute: 600, maxTokensPerDay: 100_000_000 },
}

function patch(body: unknown) {
  return configRoutes.request('/ai/ai1', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

beforeEach(() => {
  h.rows = [structuredClone(CUSTOM)]
})

describe('PATCH /api/configs/ai/:id', () => {
  it('只改名称：默认标记、配额、护栏、模型参数、端点都不动', async () => {
    const res = await patch({ name: '新名字' })
    expect(res.status).toBe(200)
    const row = h.rows[0]
    expect(row.name).toBe('新名字')
    expect(row.isDefault).toBe(true)
    expect(row.rateLimit).toEqual(CUSTOM.rateLimit)
    expect(row.features).toEqual(CUSTOM.features)
    expect(row.modelParams).toEqual(CUSTOM.modelParams)
    expect(row.endpoint).toEqual(CUSTOM.endpoint)
  })

  it('只设为默认（联调实测重置了配额）：配额与护栏保持', async () => {
    h.rows[0].isDefault = false
    await patch({ isDefault: true })
    expect(h.rows[0].isDefault).toBe(true)
    expect(h.rows[0].rateLimit).toEqual(CUSTOM.rateLimit)
    expect(h.rows[0].features).toEqual(CUSTOM.features)
  })

  it('只改一个护栏开关：其余护栏保留，嵌套对象逐层合并', async () => {
    await patch({ features: { autoApplyTriage: { minConfidence: 0.8 } } })
    expect(h.rows[0].features).toEqual({
      ...CUSTOM.features,
      autoApplyTriage: { enabled: true, minConfidence: 0.8 },
    })
  })

  it('只改日配额：其余限流字段保留', async () => {
    await patch({ rateLimit: { maxTokensPerDay: 5 } })
    expect(h.rows[0].rateLimit).toEqual({ ...CUSTOM.rateLimit, maxTokensPerDay: 5 })
  })

  it('只改模型名：maxTokens / temperature / topP 不被重置', async () => {
    await patch({ modelParams: { model: 'MiniMax-M2.5' } })
    expect(h.rows[0].modelParams).toEqual({ ...CUSTOM.modelParams, model: 'MiniMax-M2.5' })
  })

  it('显式取消默认仍然有效', async () => {
    await patch({ isDefault: false })
    expect(h.rows[0].isDefault).toBe(false)
  })
})
