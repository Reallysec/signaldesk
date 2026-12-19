// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'

/**
 * /api/soc/connectors 路由：Splunk token 加密落库、任何响应都不回显；写只给 OPS_ADMIN；
 * Splunk 地址过出站守卫；改地址必须重填 token；测试连接写回 lastTested*。
 * prisma、审计、AWS / HTTP 传输层全部替身，不连库、不出网。
 */

process.env.JWT_SECRET ||= 'test-jwt-secret-at-least-32-chars-long-xxxx'
delete process.env.OUTBOUND_ALLOW_INSECURE

const state = vi.hoisted(() => ({
  role: 'OPS_ADMIN',
  tenantId: 'tenant-a',
  rows: [] as any[],
  seq: 0,
  actions: [] as any[],
  tickets: [] as any[],
}))

vi.mock('../../server/middleware/auth', () => ({
  auth: () => async (c: any, next: any) => {
    c.set('tenantId', state.tenantId)
    c.set('user', { userId: 'u1', name: 'Tester', role: state.role, tenantId: state.tenantId })
    await next()
  },
  requireRoles:
    (...roles: string[]) =>
    async (c: any, next: any) => {
      if (!roles.includes(c.get('user').role)) throw new HTTPException(403, { message: '权限不足' })
      await next()
    },
}))

vi.mock('../../server/services/audit', () => ({ writeAuditLog: vi.fn() }))

vi.mock('../../server/lib/prisma', () => {
  const match = (r: any, where: any) => Object.entries(where).every(([k, v]) => r[k] === v)
  return {
    prisma: {
      integrationConnector: {
        findMany: vi.fn(async ({ where }: any) => state.rows.filter((r) => match(r, where))),
        findFirst: vi.fn(async ({ where }: any) => state.rows.find((r) => match(r, where)) ?? null),
        create: vi.fn(async ({ data }: any) => {
          const row = {
            id: `c${++state.seq}`,
            lastTestedAt: null,
            lastTestResult: null,
            lastTestError: null,
            createdAt: new Date(),
            updatedAt: new Date(),
            ...data,
          }
          state.rows.push(row)
          return row
        }),
        update: vi.fn(async ({ where, data }: any) => {
          const row = state.rows.find((r) => r.id === where.id)
          Object.assign(row, data, { updatedAt: new Date() })
          return row
        }),
        delete: vi.fn(async ({ where }: any) => {
          state.rows = state.rows.filter((r) => r.id !== where.id)
        }),
      },
      responseAction: {
        findMany: vi.fn(async ({ where }: any) =>
          state.actions.filter(
            (a) =>
              a.tenantId === where.tenantId &&
              a.actionKey.startsWith(where.actionKey.startsWith) &&
              where.status.in.includes(a.status)
          )
        ),
      },
      ticket: {
        findMany: vi.fn(async ({ where, take }: any) =>
          state.tickets
            .filter((t) => t.tenantId === where.tenantId && where.id.in.includes(t.id))
            .sort((x, y) => x.ticketNumber.localeCompare(y.ticketNumber))
            .slice(0, take)
        ),
      },
    },
  }
})

const httpMock = vi.hoisted(() => ({ fn: null as any }))
vi.mock('../../server/services/soc/connectors/http', () => ({
  httpRequest: vi.fn((req: any) => httpMock.fn(req)),
}))

const sts = vi.hoisted(() => ({ account: '111122223333', fail: false }))
vi.mock('@aws-sdk/client-sts', () => {
  class STSClient {
    async send(cmd: any) {
      if (cmd.kind === 'assume') {
        if (sts.fail) throw Object.assign(new Error('not authorized'), { name: 'AccessDenied' })
        return {
          Credentials: { AccessKeyId: 'ASIA', SecretAccessKey: 's', SessionToken: 't', Expiration: new Date(Date.now() + 3600_000) },
        }
      }
      return { Account: sts.account, Arn: `arn:aws:sts::${sts.account}:assumed-role/SignalDesk-Investigate/x` }
    }
    destroy() {}
  }
  class AssumeRoleCommand {
    kind = 'assume'
    constructor(public input: any) {}
  }
  class GetCallerIdentityCommand {
    kind = 'whoami'
    constructor(public input: any) {}
  }
  return { STSClient, AssumeRoleCommand, GetCallerIdentityCommand }
})

const DNS: Record<string, string[]> = {
  'splunk.example.com': ['203.0.113.20'],
  'evil.example.com': ['203.0.113.66'],
  'splunk.corp.example.com': ['10.1.2.3'],
  // 内网开关打开后仍须挡住：解析到云元数据地址
  'meta.corp.example.com': ['169.254.169.254'],
}
vi.mock('node:dns/promises', () => ({
  lookup: vi.fn(async (host: string) => {
    const addrs = DNS[host]
    if (!addrs) throw Object.assign(new Error('ENOTFOUND'), { code: 'ENOTFOUND' })
    return addrs.map((address) => ({ address, family: 4 }))
  }),
}))

const { connectorRoutes } = await import('../../server/services/soc/connectors/routes')
const { errorHandler } = await import('../../server/middleware/error-handler')
const { decryptSecret, isEncrypted } = await import('../../server/lib/secret-box')
const { resetAwsCredentialCache } = await import('../../server/services/soc/connectors/aws')
const { httpRequest } = await import('../../server/services/soc/connectors/http')

const app = new Hono()
app.route('/api/soc/connectors', connectorRoutes)
app.onError(errorHandler)

const TOKEN = 'splunk-token-super-secret-value'

function req(method: string, path: string, body?: unknown) {
  return app.request(`/api/soc/connectors${path}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  })
}

const splunkBody = (baseUrl = 'https://splunk.example.com:8089') => ({
  kind: 'SPLUNK',
  name: 'siem',
  config: { baseUrl, verifyTls: true, enterpriseSecurity: true },
  token: TOKEN,
})

const awsBody = {
  kind: 'AWS',
  name: 'prod',
  config: {
    accountId: '111122223333',
    regions: ['ap-southeast-1'],
    investigateRoleArn: 'arn:aws:iam::111122223333:role/SignalDesk-Investigate',
    respondRoleArn: 'arn:aws:iam::111122223333:role/SignalDesk-Respond',
    externalId: 'ext-123',
  },
}

beforeEach(() => {
  state.role = 'OPS_ADMIN'
  state.tenantId = 'tenant-a'
  state.rows = []
  state.actions = []
  state.tickets = []
  sts.account = '111122223333'
  sts.fail = false
  resetAwsCredentialCache()
  httpMock.fn = async () => {
    throw new Error('unexpected http call')
  }
  vi.mocked(httpRequest).mockClear()
})

describe('Splunk token 不回显', () => {
  it('创建：token 以密文落库，响应只有 hasSecret', async () => {
    const res = await req('POST', '', splunkBody())
    expect(res.status).toBe(201)
    const text = await res.text()
    expect(text).not.toContain(TOKEN)
    expect(text).not.toContain('enc:v1:')
    const body = JSON.parse(text)
    expect(body.data.hasSecret).toBe(true)
    expect(body.data.secret).toBeUndefined()
    expect(body.data.token).toBeUndefined()

    const stored = state.rows[0].secret
    expect(isEncrypted(stored)).toBe(true)
    expect(decryptSecret(stored)).toBe(TOKEN)
  })

  it('列表与 PATCH 响应都不带 secret', async () => {
    await req('POST', '', splunkBody())
    const list = await (await req('GET', '')).text()
    expect(list).not.toContain(TOKEN)
    expect(list).not.toContain('enc:v1:')

    const patched = await (await req('PATCH', `/${state.rows[0].id}`, { token: 'new-token-123456' })).text()
    expect(patched).not.toContain('new-token-123456')
    expect(decryptSecret(state.rows[0].secret)).toBe('new-token-123456')
  })

  it('config 里夹带多余字段（如 token）被拒', async () => {
    const res = await req('POST', '', { ...splunkBody(), config: { ...splunkBody().config, token: 'x' } })
    expect(res.status).toBe(400)
  })
})

describe('权限', () => {
  it('SOC_MANAGER 能读不能写', async () => {
    state.role = 'SOC_MANAGER'
    expect((await req('GET', '')).status).toBe(200)
    expect((await req('POST', '', awsBody)).status).toBe(403)
    state.rows.push({ id: 'x1', tenantId: 'tenant-a', kind: 'AWS', name: 'n', config: awsBody.config, secret: null })
    expect((await req('PATCH', '/x1', { enabled: false })).status).toBe(403)
    expect((await req('DELETE', '/x1')).status).toBe(403)
    expect((await req('POST', '/x1/test')).status).toBe(403)
  })

  it('分析师连读都不行', async () => {
    state.role = 'SOC_ANALYST'
    expect((await req('GET', '')).status).toBe(403)
  })

  it('别的租户的连接器 404', async () => {
    state.rows.push({ id: 'other', tenantId: 'tenant-b', kind: 'AWS', name: 'n', config: awsBody.config, secret: null })
    expect((await req('PATCH', '/other', { enabled: false })).status).toBe(404)
    expect((await req('DELETE', '/other')).status).toBe(404)
    expect((await req('POST', '/other/test')).status).toBe(404)
    const list = await (await req('GET', '')).json()
    expect(list.data).toEqual([])
  })
})

describe('出站守卫与地址变更', () => {
  it.each(['https://10.0.0.5:8089', 'https://127.0.0.1:8089', 'https://splunk.corp.example.com:8089', 'http://splunk.example.com:8089'])(
    '内网 / 非 https 的 Splunk 地址被拒: %s',
    async (url) => {
      const res = await req('POST', '', splunkBody(url))
      expect(res.status).toBe(400)
      expect(state.rows).toHaveLength(0)
    }
  )

  it('改地址必须重填 token', async () => {
    await req('POST', '', splunkBody())
    const id = state.rows[0].id
    const cfg = { baseUrl: 'https://evil.example.com:8089', verifyTls: true, enterpriseSecurity: false }
    const res = await req('PATCH', `/${id}`, { config: cfg })
    expect(res.status).toBe(400)
    expect((await res.json()).error.message).toBe('修改 Splunk 地址时必须重新填写 Token')
    expect((await req('PATCH', `/${id}`, { config: cfg, token: 'fresh-token' })).status).toBe(200)
  })

  it('改成内网地址即使带 token 也拒', async () => {
    await req('POST', '', splunkBody())
    const res = await req('PATCH', `/${state.rows[0].id}`, {
      config: { baseUrl: 'https://10.0.0.9:8089', verifyTls: true, enterpriseSecurity: false },
      token: 'fresh-token',
    })
    expect(res.status).toBe(400)
  })
})

describe('经 VPN 的内网 Splunk（privateNetwork）', () => {
  const vpnBody = (baseUrl: string) => ({
    ...splunkBody(baseUrl),
    config: { baseUrl, verifyTls: true, enterpriseSecurity: true, privateNetwork: true },
  })

  it.each(['https://10.0.0.5:8089', 'https://172.20.1.9:8089', 'https://100.64.3.2:8089', 'https://splunk.corp.example.com:8089'])(
    '打开开关后私网地址可建: %s',
    async (url) => {
      const res = await req('POST', '', vpnBody(url))
      expect(res.status).toBe(201)
    }
  )

  it.each([
    'https://127.0.0.1:8089',
    'https://169.254.169.254',
    'https://[::1]:8089',
    'https://[::ffff:7f00:1]:8089',
    'https://localhost:8089',
    'https://meta.corp.example.com',
    'http://10.0.0.5:8089',
  ])('打开开关也挡环回 / 链路本地 / 非 https: %s', async (url) => {
    const res = await req('POST', '', vpnBody(url))
    expect(res.status).toBe(400)
    expect(state.rows).toHaveLength(0)
  })

  it('地址不变、关掉开关：内网地址当场报错，不等到出站才失败', async () => {
    await req('POST', '', vpnBody('https://10.0.0.5:8089'))
    const res = await req('PATCH', `/${state.rows[0].id}`, {
      config: { baseUrl: 'https://10.0.0.5:8089', verifyTls: true, enterpriseSecurity: true, privateNetwork: false },
    })
    expect(res.status).toBe(400)
  })
})

describe('AWS 配置校验', () => {
  it('合法配置可建，respondRoleArn 可选', async () => {
    expect((await req('POST', '', awsBody)).status).toBe(201)
    const { respondRoleArn: _r, ...noRespond } = awsBody.config
    expect((await req('POST', '', { ...awsBody, config: noRespond })).status).toBe(201)
  })

  it('角色 ARN 的账号与 accountId 不一致被拒', async () => {
    const res = await req('POST', '', {
      ...awsBody,
      config: { ...awsBody.config, investigateRoleArn: 'arn:aws:iam::999999999999:role/X' },
    })
    expect(res.status).toBe(400)
  })

  it('缺 ExternalId、AWS 带 token 都被拒', async () => {
    const { externalId: _e, ...noExt } = awsBody.config
    expect((await req('POST', '', { ...awsBody, config: noExt })).status).toBe(400)
    expect((await req('POST', '', { ...awsBody, token: 'x' })).status).toBe(400)
  })
})

describe('删除 / 停用 AWS 连接器前检查依赖它的处置动作', () => {
  async function seedAws(config: Record<string, unknown> = awsBody.config) {
    const res = await req('POST', '', { ...awsBody, config })
    return ((await res.json()) as any).data.id as string
  }

  it('还有已执行未回滚的 aws.* 动作 → 删除与停用都 409，文案带条数与工单号，连接器不动', async () => {
    const id = await seedAws()
    state.tickets = [
      { id: 'tk1', tenantId: 'tenant-a', ticketNumber: 'INC-0002' },
      { id: 'tk2', tenantId: 'tenant-a', ticketNumber: 'INC-0001' },
    ]
    state.actions = [
      { tenantId: 'tenant-a', ticketId: 'tk1', actionKey: 'aws.waf.block_ip', status: 'EXECUTED' },
      { tenantId: 'tenant-a', ticketId: 'tk2', actionKey: 'aws.ec2.isolate', status: 'ROLLBACK_FAILED' },
      { tenantId: 'tenant-a', ticketId: 'tk2', actionKey: 'aws.iam.deactivate_access_key', status: 'PENDING_APPROVAL' },
      // 已回滚、非 AWS、别的租户的不算
      { tenantId: 'tenant-a', ticketId: 'tk1', actionKey: 'aws.s3.block_public', status: 'ROLLED_BACK' },
      { tenantId: 'tenant-a', ticketId: 'tk1', actionKey: 'ticket.note', status: 'EXECUTED' },
      { tenantId: 'tenant-b', ticketId: 'tk9', actionKey: 'aws.waf.block_ip', status: 'EXECUTED' },
    ]

    const del = await req('DELETE', `/${id}`)
    expect(del.status).toBe(409)
    const delBody = (await del.json()) as any
    const msg = delBody.message ?? delBody.error?.message
    expect(msg).toContain('仍有 3 条处置动作')
    expect(msg).toContain('INC-0001, INC-0002')
    expect(msg).toContain('删除')

    const dis = await req('PATCH', `/${id}`, { enabled: false })
    expect(dis.status).toBe(409)
    const disBody = (await dis.json()) as any
    expect(disBody.message ?? disBody.error?.message).toContain('停用')

    expect(state.rows.find((r) => r.id === id)?.enabled).toBe(true)
  })

  it('依赖的动作都回滚了 → 可删除、可停用', async () => {
    const id = await seedAws()
    state.actions = [{ tenantId: 'tenant-a', ticketId: 'tk1', actionKey: 'aws.waf.block_ip', status: 'ROLLED_BACK' }]
    expect((await req('PATCH', `/${id}`, { enabled: false })).status).toBe(200)
    expect((await req('DELETE', `/${id}`)).status).toBe(200)
  })

  it('没配处置角色的连接器处置用不到，不拦；改名之类的 PATCH 也不拦', async () => {
    const { respondRoleArn: _r, ...noRespond } = awsBody.config
    const id = await seedAws(noRespond)
    const withRole = await seedAws()
    state.actions = [{ tenantId: 'tenant-a', ticketId: 'tk1', actionKey: 'aws.waf.block_ip', status: 'EXECUTED' }]
    expect((await req('PATCH', `/${withRole}`, { name: 'renamed' })).status).toBe(200)
    expect((await req('DELETE', `/${id}`)).status).toBe(200)
  })

  it('英文文案能翻出来', async () => {
    const { toEnglish } = await import('../../server/lib/messages')
    expect(toEnglish('仍有 2 条处置动作依赖该 AWS 连接器（工单 INC-1, INC-2），请先回滚后再停用')).toBe(
      '2 response action(s) still depend on this AWS connector (tickets INC-1, INC-2). Roll them back before disabling it.'
    )
  })
})

describe('测试连接', () => {
  it('AWS：AssumeRole + GetCallerIdentity 成功，写回 lastTestResult', async () => {
    await req('POST', '', awsBody)
    const res = await req('POST', `/${state.rows[0].id}/test`)
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.data.ok).toBe(true)
    expect(body.data.identity.account).toBe('111122223333')
    expect(state.rows[0].lastTestResult).toBe(true)
  })

  it('AWS：AssumeRole 被拒时 ok:false 并记 lastTestError', async () => {
    sts.fail = true
    await req('POST', '', awsBody)
    const body = await (await req('POST', `/${state.rows[0].id}/test`)).json()
    expect(body.data).toMatchObject({ ok: false, code: 'ASSUME_ROLE_FAILED' })
    expect(state.rows[0].lastTestResult).toBe(false)
    expect(state.rows[0].lastTestError).toMatch(/AccessDenied/)
  })

  it('Splunk：读 server/info，带 Bearer token，响应不含 token', async () => {
    await req('POST', '', splunkBody())
    httpMock.fn = async (r: any) => {
      expect(r.method).toBe('GET')
      expect(r.url).toBe('https://splunk.example.com:8089/services/server/info?output_mode=json')
      expect(r.headers.Authorization).toBe(`Bearer ${TOKEN}`)
      expect(r.verifyTls).toBe(true)
      return { status: 200, truncated: false, body: JSON.stringify({ entry: [{ content: { serverName: 'sh1', version: '9.2.1' } }] }) }
    }
    const res = await req('POST', `/${state.rows[0].id}/test`)
    const text = await res.text()
    expect(text).not.toContain(TOKEN)
    expect(JSON.parse(text).data).toMatchObject({ ok: true, message: 'sh1 9.2.1' })
  })

  it('Splunk：库里老配置指向内网时测试也不出站', async () => {
    state.rows.push({
      id: 'legacy',
      tenantId: 'tenant-a',
      kind: 'SPLUNK',
      name: 'old',
      config: { baseUrl: 'https://10.0.0.5:8089', verifyTls: true, enterpriseSecurity: false },
      secret: 'plain-legacy-token',
    })
    const body = await (await req('POST', '/legacy/test')).json()
    expect(body.data).toMatchObject({ ok: false, code: 'OUTBOUND_BLOCKED' })
    expect(httpRequest).not.toHaveBeenCalled()
  })
})
