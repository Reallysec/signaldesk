// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { purgeAuditLogs } from '../helpers/audit-log'

/**
 * 真库集成测试:验证告警路由的多租户隔离在「完整 HTTP + 认证 + Prisma」链路上真实生效。
 *
 * 静态守卫(tenant-isolation.test.ts)只 grep 源码确认查询带 tenantId;这里补它测不到的
 * 端到端行为:跨租户 id 在 bulk 被过滤、在 delete/patch 上 404,且别租户数据分毫未动。
 *
 * 需要一个可达的 Postgres。设 TEST_DATABASE_URL(或让 DATABASE_URL 指向可达库)才运行,
 * 否则整组跳过——与项目「CI 无 DB、默认走静态守卫」的现状一致,不阻断纯单测流水线。
 *
 * 运行:
 *   TEST_DATABASE_URL="postgresql://signaldesk:<pw>@localhost:15432/signaldesk" \
 *     npx vitest run tests/server/alert-tenant-isolation.test.ts
 */

const DB_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || ''
// 粗判是否是「带凭据+主机+端口」的连接串,避免拿默认占位串去连不存在的库
const hasDb = /:\/\/[^@]+@[^:/]+:\d+\//.test(DB_URL)

/* eslint-disable @typescript-eslint/no-explicit-any */
let prisma: any
let signJwt: any
let sessionCookieString: any
let alertRoutes: any

let tenantA = ''
let tenantB = ''
let alertA1 = '' // tenantA,用于 bulk 断言被更新
let alertA2 = '' // tenantA,用于同租户 delete 断言成功
let alertB = '' // tenantB,跨租户目标(应被隔离)
let cookieA = '' // tenantA 的 OPS_ADMIN 会话 cookie

async function mkAlert(tenantId: string, tag: string): Promise<string> {
  const a = await prisma.alert.create({
    data: {
      tenantId,
      alertId: `IT-${tag}`,
      externalAlertId: `IT-EXT-${tag}`,
      title: `iso-test ${tag}`,
      fingerprint: `it-fp-${tag}`,
      severity: 'MEDIUM',
      sourcePlatform: 'OTHER',
      status: 'NEW',
      alertTime: new Date('2020-01-01T00:00:00Z'),
    },
    select: { id: true },
  })
  return a.id
}

beforeAll(async () => {
  if (!hasDb) return
  // 必须在导入 prisma 单例前落定连接串(单例在首次 import 时按 env 实例化)
  process.env.DATABASE_URL = DB_URL
  ;({ prisma } = await import('../../server/lib/prisma'))
  ;({ signJwt, sessionCookieString } = await import('../../server/lib/auth'))
  ;({ alertRoutes } = await import('../../server/routes/alerts'))

  const ta = await prisma.tenant.create({ data: { name: 'iso-A ' + Date.now() }, select: { id: true } })
  const tb = await prisma.tenant.create({ data: { name: 'iso-B ' + Date.now() }, select: { id: true } })
  tenantA = ta.id
  tenantB = tb.id

  alertA1 = await mkAlert(tenantA, 'A1-' + tenantA.slice(-8))
  alertA2 = await mkAlert(tenantA, 'A2-' + tenantA.slice(-8))
  alertB = await mkAlert(tenantB, 'B-' + tenantB.slice(-8))

  // 建真 User:auth 快路径本不查库(伪造 JWT 即可),但 delete/bulk 会 fire-and-forget
  // 写审计日志,AuditLog.userId 有 FK,故需一个真实用户 id 让审计落库不报 FK 噪声。
  const suffix = tenantA.slice(-10)
  const userA = await prisma.user.create({
    data: {
      tenantId: tenantA,
      username: `it-user-${suffix}`,
      email: `it-${suffix}@it.local`,
      password: 'x',
      name: 'IT-A',
      role: 'OPS_ADMIN',
    },
    select: { id: true },
  })

  // 同进程内 signJwt 与 auth 中间件共用同一 JWT_SECRET,签发/验证自洽。
  const token = await signJwt({
    sub: userA.id,
    tenantId: tenantA,
    email: 'a@it.local',
    name: 'IT-A',
    role: 'OPS_ADMIN',
    permissions: [],
  })
  cookieA = sessionCookieString(token).split(';')[0]
}, 30000)

afterAll(async () => {
  if (!hasDb || !prisma) return
  const ids = [tenantA, tenantB].filter(Boolean)
  await prisma.alert.deleteMany({ where: { tenantId: { in: ids } } }).catch(() => {})
  // 审计日志由 delete/bulk fire-and-forget 写入,先清审计与用户再删租户,避免 FK 残留
  await purgeAuditLogs(prisma, { tenantId: { in: ids } }).catch(() => {})
  await prisma.user.deleteMany({ where: { tenantId: { in: ids } } }).catch(() => {})
  await prisma.tenant.deleteMany({ where: { id: { in: ids } } }).catch(() => {})
  await prisma.$disconnect().catch(() => {})
})

const req = (path: string, method: string, body?: unknown) =>
  alertRoutes.request(path, {
    method,
    headers: {
      cookie: cookieA,
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  })

describe.skipIf(!hasDb)('alert tenant isolation (integration, real DB)', () => {
  it('bulk 只更新本租户告警,跨租户 id 被 where 过滤掉', async () => {
    const res = await req('/bulk', 'POST', {
      ids: [alertA1, alertB],
      status: 'ACKNOWLEDGED',
    })
    expect(res.status).toBe(200)
    const json = await res.json()
    // requested 记录客户端传入总数,updated 只计命中本租户的
    expect(json.data.requested).toBe(2)
    expect(json.data.updated).toBe(1)

    const a1 = await prisma.alert.findUnique({ where: { id: alertA1 }, select: { status: true } })
    const b = await prisma.alert.findUnique({ where: { id: alertB }, select: { status: true } })
    expect(a1.status).toBe('ACKNOWLEDGED')
    expect(b.status).toBe('NEW') // 别租户告警分毫未动
  })

  it('PATCH 跨租户告警返回 404,且目标未被修改', async () => {
    const res = await req(`/${alertB}`, 'PATCH', { status: 'CLOSED' })
    expect(res.status).toBe(404)
    const b = await prisma.alert.findUnique({ where: { id: alertB }, select: { status: true } })
    expect(b.status).toBe('NEW')
  })

  it('DELETE 跨租户告警返回 404,且目标仍存在', async () => {
    const res = await req(`/${alertB}`, 'DELETE')
    expect(res.status).toBe(404)
    const b = await prisma.alert.findUnique({ where: { id: alertB } })
    expect(b).not.toBeNull()
  })

  it('DELETE 同租户告警成功,记录被删除', async () => {
    const res = await req(`/${alertA2}`, 'DELETE')
    expect(res.status).toBe(200)
    const a2 = await prisma.alert.findUnique({ where: { id: alertA2 } })
    expect(a2).toBeNull()
  })
})
