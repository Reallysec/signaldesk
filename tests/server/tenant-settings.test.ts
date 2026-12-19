// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect, vi, beforeAll } from 'vitest'
import { Hono } from 'hono'

/**
 * 设置 → 通用 的租户级设置：schema 校验、默认值回落、白名单判定、PATCH 只改传了的键。
 * 角色门禁由 require-roles.test.ts 覆盖，这里放行。
 */
vi.mock('../../server/middleware/auth', () => ({
  auth: () => async (c: { set: (k: string, v: unknown) => void }, next: () => Promise<void>) => {
    c.set('user', { userId: 'u1', tenantId: 't1', name: 'admin', role: 'OPS_ADMIN' })
    await next()
  },
  requireRoles: () => async (_c: unknown, next: () => Promise<void>) => next(),
}))

interface TenantRow {
  name: string
  displayName: string | null
  settings: Record<string, unknown>
  requireCloseApproval: boolean
  enforce2FA: boolean
  ticketVisibility: string
}
const db: { tenant: TenantRow } = {
  tenant: { name: 'SOC', displayName: null, settings: { otherModuleKey: 'keep-me' }, requireCloseApproval: false, enforce2FA: false, ticketVisibility: 'TENANT' },
}

vi.mock('../../server/lib/prisma', () => ({
  prisma: {
    tenant: {
      findUnique: vi.fn(async () => ({ ...db.tenant })),
      update: vi.fn(async (args: { data: Partial<TenantRow> & { settings: Record<string, unknown> } }) => {
        db.tenant = { ...db.tenant, ...args.data }
        return { ...db.tenant }
      }),
    },
  },
}))

const audit = vi.fn(async () => {})
vi.mock('../../server/services/audit', () => ({ writeAuditLog: (e: unknown) => audit(e) }))
vi.mock('../../server/lib/storage', () => ({ saveObject: vi.fn(), readObject: vi.fn() }))

/* eslint-disable @typescript-eslint/no-explicit-any */
let app: Hono

beforeAll(async () => {
  const { tenantRoutes } = await import('../../server/routes/tenants')
  app = new Hono()
  app.route('/api/tenants', tenantRoutes)
})

describe('核心租户路由', () => {
  // 新建 / 编辑 / 删除 / 切换租户是企业版多租户（server/ee/routes/tenants.ts），核心路由里不该有
  it.each([
    ['POST', '/api/tenants'],
    ['PATCH', '/api/tenants/t2'],
    ['DELETE', '/api/tenants/t2'],
    ['POST', '/api/tenants/switch'],
  ])('%s %s → 404', async (method, path) => {
    const res = await app.request(path, { method, headers: { 'content-type': 'application/json' }, body: '{}' })
    expect(res.status).toBe(404)
  })
})

describe('settingsFrom / emailDomainAllowed', () => {
  it('空 settings 全部回落默认；脏值不透出', async () => {
    const { settingsFrom } = await import('../../server/services/tenant-settings')
    const s = settingsFrom({ name: 'SOC', displayName: null, settings: { dateFormat: 'weird', brandColor: 'red', allowedEmailDomains: ['ok.com', 42, 'BAD DOMAIN'] } })
    expect(s).toEqual({
      displayName: 'SOC',
      portalUrl: '',
      allowedEmailDomains: ['ok.com'],
      brandColor: '',
      portalLanguage: '',
      dateFormat: 'auto',
      requireCloseApproval: false,
      enforce2FA: false,
      ticketVisibility: 'TENANT',
    })
    expect(settingsFrom({ name: 'SOC', displayName: null, settings: {}, ticketVisibility: 'weird' }).ticketVisibility).toBe('TENANT')
  })

  it('白名单为空放行；非空只认精确域名', async () => {
    const { emailDomainAllowed } = await import('../../server/services/tenant-settings')
    expect(emailDomainAllowed('a@x.com', [])).toBe(true)
    expect(emailDomainAllowed('a@x.com', ['x.com'])).toBe(true)
    expect(emailDomainAllowed('a@X.COM', ['x.com'])).toBe(true)
    expect(emailDomainAllowed('a@sub.x.com', ['x.com'])).toBe(false)
    expect(emailDomainAllowed('nope', ['x.com'])).toBe(false)
  })
})

describe('PATCH /api/tenants/current/settings', () => {
  const patch = (body: unknown) =>
    app.request('/api/tenants/current/settings', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })

  it('坏 URL / 坏域名 / 坏颜色 → 400', async () => {
    expect((await patch({ portalUrl: 'reallysec.com' })).status).toBe(400)
    expect((await patch({ allowedEmailDomains: ['not a domain'] })).status).toBe(400)
    expect((await patch({ brandColor: 'blue' })).status).toBe(400)
    expect((await patch({ dateFormat: 'dmy2' })).status).toBe(400)
  })

  it('只改传了的键，别的模块写进 settings 的键原样保留，并留审计', async () => {
    const res = await patch({ displayName: 'Reallysec Support', allowedEmailDomains: ['Acme.com', 'acme.com'], brandColor: '#0EA5E9' })
    expect(res.status).toBe(200)
    const body = (await res.json()) as any
    expect(body.data).toMatchObject({
      displayName: 'Reallysec Support',
      allowedEmailDomains: ['acme.com'],
      brandColor: '#0ea5e9',
      dateFormat: 'auto',
    })
    expect(db.tenant.settings.otherModuleKey).toBe('keep-me')
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({ type: 'TENANT_SETTINGS_UPDATE' }))
  })

  it('关单审批 / 工单按组隔离落 Tenant 列，不进 settings JSON；可见范围只收 TENANT / GROUP', async () => {
    expect((await patch({ ticketVisibility: 'ALL' })).status).toBe(400)
    const res = await patch({ requireCloseApproval: true, ticketVisibility: 'GROUP' })
    expect(res.status).toBe(200)
    const body = (await res.json()) as any
    expect(body.data).toMatchObject({ requireCloseApproval: true, ticketVisibility: 'GROUP' })
    expect(db.tenant.requireCloseApproval).toBe(true)
    expect(db.tenant.ticketVisibility).toBe('GROUP')
    expect(db.tenant.settings).not.toHaveProperty('requireCloseApproval')
    expect(db.tenant.settings).not.toHaveProperty('ticketVisibility')
  })

  it('强制 2FA 落 Tenant 列（登录时 routes/auth.ts 读的就是这一列）', async () => {
    expect((await patch({ enforce2FA: 'yes' })).status).toBe(400)
    const res = await patch({ enforce2FA: true })
    expect(res.status).toBe(200)
    expect(((await res.json()) as any).data.enforce2FA).toBe(true)
    expect(db.tenant.enforce2FA).toBe(true)
    expect(db.tenant.settings).not.toHaveProperty('enforce2FA')
  })

  it('GET 回带默认值的整份设置', async () => {
    const res = await app.request('/api/tenants/current/settings')
    expect(res.status).toBe(200)
    const body = (await res.json()) as any
    expect(body.data.portalLanguage).toBe('')
    expect(body.data.allowedEmailDomains).toEqual(['acme.com'])
  })
})
