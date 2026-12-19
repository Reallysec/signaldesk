// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { ZodError } from 'zod'

/** /api/soc/settings：社区版的运行模式与脱敏。角色门禁、只收这两项、审计 */

process.env.JWT_SECRET ||= 'test-jwt-secret-at-least-32-chars-long-xxxx'

let role = 'OPS_ADMIN'
vi.mock('../../server/middleware/auth', async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>
  return {
    ...actual,
    auth: () => async (c: any, next: any) => {
      c.set('tenantId', 't1')
      c.set('user', { userId: 'u1', name: 'Admin', role, tenantId: 't1' })
      await next()
    },
  }
})

const audits: any[] = []
vi.mock('../../server/services/audit', () => ({ writeAuditLog: vi.fn(async (e: any) => audits.push(e)) }))

const db = { settings: {} as Record<string, unknown> }
vi.mock('../../server/lib/prisma', () => {
  const prisma: any = {
    $queryRaw: vi.fn(async () => []),
    tenant: {
      findUnique: vi.fn(async () => ({ settings: db.settings })),
      update: vi.fn(async (args: any) => {
        db.settings = args.data.settings
        return {}
      }),
    },
  }
  prisma.$transaction = async (fn: any) => fn(prisma)
  return { prisma }
})

const { socSettingsRoutes } = await import('../../server/services/soc/settings-routes')
const app = new Hono()
app.route('/api/soc/settings', socSettingsRoutes)
app.onError((err, c) => {
  if (err instanceof ZodError) return c.json({ message: 'invalid' }, 400)
  return c.json({ message: err.message }, err instanceof HTTPException ? err.status : 500)
})

function patch(body: unknown) {
  return app.request('/api/soc/settings', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

beforeEach(() => {
  role = 'OPS_ADMIN'
  audits.length = 0
  db.settings = {}
})

describe('/api/soc/settings', () => {
  it('GET 只返回运行模式与脱敏，默认值为影子模式 + pii', async () => {
    const res = await app.request('/api/soc/settings')
    expect(res.status).toBe(200)
    expect(((await res.json()) as any).data).toEqual({ mode: 'SHADOW', masking: { mode: 'pii' } })
  })

  it('GET：主管可读，一线分析员 403', async () => {
    role = 'SOC_MANAGER'
    expect((await app.request('/api/soc/settings')).status).toBe(200)
    role = 'L1_ANALYST'
    expect((await app.request('/api/soc/settings')).status).toBe(403)
  })

  it('PATCH：只有平台管理员能改', async () => {
    role = 'SOC_MANAGER'
    expect((await patch({ mode: 'OFF' })).status).toBe(403)
  })

  it('PATCH 改模式与脱敏，处置设置原样保留', async () => {
    db.settings = { aiSoc: { allowlist: { ips: ['10.0.0.1'] } }, other: 1 }
    const res = await patch({ mode: 'OFF', masking: { mode: 'strict' } })
    expect(res.status).toBe(200)
    expect(((await res.json()) as any).data).toEqual({ mode: 'OFF', masking: { mode: 'strict' } })
    const saved = db.settings as any
    expect(saved.aiSoc.allowlist.ips).toEqual(['10.0.0.1'])
    expect(saved.other).toBe(1)
    expect(audits[0]).toMatchObject({ action: 'soc.settings.update', severity: 'INFO', after: { mode: 'OFF' } })
  })

  it('PATCH 带处置字段 → 400，不落库', async () => {
    expect((await patch({ paused: true })).status).toBe(400)
    expect((await patch({ allowlist: { ips: ['1.2.3.4'] } })).status).toBe(400)
    expect((await patch({ mode: 'NOPE' })).status).toBe(400)
    expect(db.settings).toEqual({})
  })

  it('关掉脱敏、切到实时执行都记 WARNING 审计', async () => {
    await patch({ masking: { mode: 'off' } })
    expect(audits[0].severity).toBe('WARNING')
    await patch({ mode: 'LIVE' })
    expect(audits[1].severity).toBe('WARNING')
    await patch({ mode: 'SHADOW' })
    expect(audits[2].severity).toBe('INFO')
  })
})
