// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach } from 'vitest'

/**
 * AI 值班助手 · 外部连接器与只读调查工具（server/services/soc/connectors）。
 *
 * 不连库、不连真 AWS / Splunk：prisma、AWS SDK 客户端、HTTP 传输层、DNS 全部替身。
 * 钉住的性质：
 *  1. AssumeRole 带 ExternalId，临时凭据按 (连接器, Region) 缓存、临期重换、改配置失效；
 *  2. 每个工具严格校验参数、受 deadline 约束、出错不抛、返回有上限；
 *  3. isAvailable 按租户是否有启用的对应连接器判定；
 *  4. SPL 写命令 / 宏 / 内联时间一律拒，且被拒时不产生任何出站请求；
 *  5. Splunk 地址指向内网时出站前就拦下。
 */

process.env.JWT_SECRET ||= 'test-jwt-secret-at-least-32-chars-long-xxxx'
delete process.env.OUTBOUND_ALLOW_INSECURE

const h = vi.hoisted(() => {
  type Handler = (input: any, clientCfg: any, opts: any) => any
  const handlers: Record<string, Handler> = {}
  const calls: Array<{ cmd: string; input: any; clientCfg: any }> = []
  function makeClient() {
    return class FakeClient {
      cfg: any
      constructor(cfg: any) {
        this.cfg = cfg
      }
      async send(cmd: any, opts: any) {
        calls.push({ cmd: cmd.__cmd, input: cmd.input, clientCfg: this.cfg })
        const fn = handlers[cmd.__cmd]
        if (!fn) throw new Error(`no handler for ${cmd.__cmd}`)
        return fn(cmd.input, this.cfg, opts)
      }
      destroy() {}
    }
  }
  function makeCmd(name: string) {
    return class FakeCommand {
      __cmd = name
      input: any
      constructor(input: any) {
        this.input = input
      }
    }
  }
  function sdk(client: string, cmds: string[]) {
    const mod: Record<string, unknown> = { [client]: makeClient() }
    for (const c of cmds) mod[c] = makeCmd(c)
    return mod
  }
  return { handlers, calls, sdk }
})

vi.mock('@aws-sdk/client-sts', () => h.sdk('STSClient', ['AssumeRoleCommand', 'GetCallerIdentityCommand']))
vi.mock('@aws-sdk/client-cloudtrail', () => h.sdk('CloudTrailClient', ['LookupEventsCommand']))
vi.mock('@aws-sdk/client-guardduty', () => h.sdk('GuardDutyClient', ['ListDetectorsCommand', 'GetFindingsCommand']))
vi.mock('@aws-sdk/client-cloudwatch-logs', () =>
  h.sdk('CloudWatchLogsClient', ['StartQueryCommand', 'GetQueryResultsCommand'])
)
vi.mock('@aws-sdk/client-ec2', () => h.sdk('EC2Client', ['DescribeInstancesCommand']))
vi.mock('@aws-sdk/client-iam', () =>
  h.sdk('IAMClient', [
    'GetUserCommand',
    'GetRoleCommand',
    'ListAccessKeysCommand',
    'GetAccessKeyLastUsedCommand',
    'ListAttachedUserPoliciesCommand',
    'ListAttachedRolePoliciesCommand',
    'ListUserPoliciesCommand',
    'ListRolePoliciesCommand',
    'ListGroupsForUserCommand',
    'ListMFADevicesCommand',
  ])
)

const db = vi.hoisted(() => ({
  connectors: [] as any[],
  assets: [] as any[],
  countError: false,
}))
vi.mock('../../server/lib/prisma', () => ({
  prisma: {
    integrationConnector: {
      count: vi.fn(async ({ where }: any) => {
        if (db.countError) throw new Error('db down')
        return db.connectors.filter((c) => c.tenantId === where.tenantId && c.kind === where.kind && c.enabled === where.enabled).length
      }),
      findMany: vi.fn(async ({ where }: any) =>
        db.connectors.filter(
          (c) => c.tenantId === where.tenantId && (!where.kind || c.kind === where.kind) && (where.enabled === undefined || c.enabled === where.enabled)
        )
      ),
    },
    asset: { findMany: vi.fn(async ({ where }: any) => db.assets.filter((a) => a.tenantId === where.tenantId)) },
  },
}))

const httpMock = vi.hoisted(() => ({ fn: null as any }))
vi.mock('../../server/services/soc/connectors/http', () => ({
  httpRequest: vi.fn((req: any) => httpMock.fn(req)),
}))

const DNS: Record<string, string[]> = {
  'splunk.example.com': ['203.0.113.20'],
  'splunk.corp.example.com': ['10.1.2.3'],
}
vi.mock('node:dns/promises', () => ({
  lookup: vi.fn(async (host: string) => {
    const addrs = DNS[host]
    if (!addrs) throw Object.assign(new Error('ENOTFOUND'), { code: 'ENOTFOUND' })
    return addrs.map((address) => ({ address, family: 4 }))
  }),
}))

const { encryptSecret } = await import('../../server/lib/secret-box')
const { httpRequest } = await import('../../server/services/soc/connectors/http')
const aws = await import('../../server/services/soc/connectors/aws')
const { splReadOnlyError, buildSpl, FORBIDDEN_SPL_COMMANDS } = await import('../../server/services/soc/connectors/splunk')
const { boundData, MAX_DATA_CHARS } = await import('../../server/services/soc/connectors/tools/common')
const { buildFlowQuery } = await import('../../server/services/soc/connectors/tools/flow-logs')
const { CONNECTOR_TOOLS } = await import('../../server/services/soc/connectors/tools')
const { splunkConfigSchema } = await import('../../server/services/soc/connectors/schemas')
const { connectorsModule } = await import('../../server/services/soc/connectors')
const { listTools, resetRegistry } = await import('../../server/services/soc/registry')

const T = 'tenant-a'
const AWS_ROW = {
  id: 'conn-aws',
  tenantId: T,
  kind: 'AWS',
  name: 'prod',
  enabled: true,
  config: {
    accountId: '111122223333',
    regions: ['ap-southeast-1', 'us-east-1'],
    investigateRoleArn: 'arn:aws:iam::111122223333:role/SignalDesk-Investigate',
    externalId: 'ext-123',
  },
  secret: null,
  createdAt: new Date('2026-01-01'),
}
const SPLUNK_TOKEN = 'splunk-token-super-secret'
const splunkRow = (baseUrl = 'https://splunk.example.com:8089', verifyTls = true) => ({
  id: 'conn-splunk',
  tenantId: T,
  kind: 'SPLUNK',
  name: 'siem',
  enabled: true,
  config: { baseUrl, verifyTls, enterpriseSecurity: false },
  secret: encryptSecret(SPLUNK_TOKEN),
  createdAt: new Date('2026-01-01'),
})

function tool(name: string) {
  const t = CONNECTOR_TOOLS.find((x) => x.name === name)
  if (!t) throw new Error(name)
  return t
}

const ctx = (ms = 30_000) => ({ tenantId: T, ticketId: 'tk-1', deadline: new Date(Date.now() + ms) })

let assumeCount = 0
function defaultHandlers() {
  for (const k of Object.keys(h.handlers)) delete h.handlers[k]
  h.handlers.AssumeRoleCommand = () => {
    assumeCount++
    return {
      Credentials: {
        AccessKeyId: `ASIA${assumeCount}`,
        SecretAccessKey: 'tmp-secret',
        SessionToken: 'tmp-token',
        Expiration: new Date(Date.now() + 3600_000),
      },
    }
  }
}

beforeEach(() => {
  db.connectors = [AWS_ROW]
  db.assets = []
  db.countError = false
  h.calls.length = 0
  assumeCount = 0
  aws.resetAwsCredentialCache()
  defaultHandlers()
  httpMock.fn = async () => {
    throw new Error('unexpected http call')
  }
  vi.mocked(httpRequest).mockClear()
})

// ================================================================
// AssumeRole 与凭据缓存
// ================================================================

describe('AWS AssumeRole', () => {
  it('带 ExternalId 扮演调查角色，临时凭据交给业务客户端', async () => {
    h.handlers.LookupEventsCommand = () => ({ Events: [] })
    const r = await tool('cloudtrail_lookup').execute(ctx(), { attributeKey: 'Username', attributeValue: 'alice' })
    expect(r.ok).toBe(true)

    const assume = h.calls.find((c) => c.cmd === 'AssumeRoleCommand')!
    expect(assume.input).toMatchObject({
      RoleArn: 'arn:aws:iam::111122223333:role/SignalDesk-Investigate',
      ExternalId: 'ext-123',
      DurationSeconds: 3600,
    })
    expect(assume.input.RoleSessionName).toMatch(/^signaldesk-investigate-/)
    // STS 客户端用的是默认凭据链（不带 credentials），业务客户端拿的是临时凭据
    expect(assume.clientCfg.credentials).toBeUndefined()
    const lookup = h.calls.find((c) => c.cmd === 'LookupEventsCommand')!
    expect(lookup.clientCfg.credentials).toMatchObject({ accessKeyId: 'ASIA1', sessionToken: 'tmp-token' })
    expect(lookup.clientCfg.region).toBe('ap-southeast-1')
  })

  it('同一 (连接器, Region) 复用缓存；换 Region 单独换；临期重换', async () => {
    const conn = { ...AWS_ROW, kind: 'AWS' as const, secret: null }
    await aws.getAwsCredentials(conn)
    await aws.getAwsCredentials(conn)
    expect(assumeCount).toBe(1)

    await aws.getAwsCredentials(conn, { region: 'us-east-1' })
    expect(assumeCount).toBe(2)

    // 下一把只剩 1 分钟就过期 —— 在 5 分钟余量内，必须重换
    h.handlers.AssumeRoleCommand = () => {
      assumeCount++
      return {
        Credentials: { AccessKeyId: 'ASIAX', SecretAccessKey: 's', SessionToken: 't', Expiration: new Date(Date.now() + 60_000) },
      }
    }
    aws.resetAwsCredentialCache()
    await aws.getAwsCredentials(conn)
    await aws.getAwsCredentials(conn)
    expect(assumeCount).toBe(4)
  })

  it('并发请求只 AssumeRole 一次；invalidate 后重换', async () => {
    const conn = { ...AWS_ROW, kind: 'AWS' as const, secret: null }
    await Promise.all([aws.getAwsCredentials(conn), aws.getAwsCredentials(conn), aws.getAwsCredentials(conn)])
    expect(assumeCount).toBe(1)
    aws.invalidateAwsCredentials(conn.id)
    await aws.getAwsCredentials(conn)
    expect(assumeCount).toBe(2)
  })

  it('改了角色 ARN / ExternalId 不会命中旧缓存', async () => {
    const conn = { ...AWS_ROW, kind: 'AWS' as const, secret: null }
    await aws.getAwsCredentials(conn)
    await aws.getAwsCredentials({ ...conn, config: { ...conn.config, externalId: 'ext-456' } })
    expect(assumeCount).toBe(2)
  })

  it('不在连接器 Region 列表里的 Region 拒绝', async () => {
    const r = await tool('cloudtrail_lookup').execute(ctx(), {
      region: 'eu-west-1',
      attributeKey: 'Username',
      attributeValue: 'alice',
    })
    expect(r.ok).toBe(false)
    expect(r.error).toMatch(/eu-west-1 is not configured/)
    expect(h.calls).toHaveLength(0)
  })

  it('respond 角色未配置时拒绝换凭据', async () => {
    const conn = { ...AWS_ROW, kind: 'AWS' as const, secret: null }
    await expect(aws.getAwsCredentials(conn, { role: 'respond' })).rejects.toMatchObject({ code: 'NO_RESPOND_ROLE' })
  })

  it('测试连接：强制重换 + GetCallerIdentity，账号不符报错', async () => {
    const conn = { ...AWS_ROW, kind: 'AWS' as const, secret: null }
    await aws.getAwsCredentials(conn)
    h.handlers.GetCallerIdentityCommand = () => ({ Account: '111122223333', Arn: 'arn:aws:sts::111122223333:assumed-role/x/y' })
    await expect(aws.testAwsConnector(conn)).resolves.toMatchObject({ account: '111122223333' })
    expect(assumeCount).toBe(2) // fresh：没用缓存

    h.handlers.GetCallerIdentityCommand = () => ({ Account: '999999999999', Arn: 'x' })
    await expect(aws.testAwsConnector(conn)).rejects.toMatchObject({ code: 'ACCOUNT_MISMATCH' })
  })

  it('AssumeRole 失败的错误里不带凭据', async () => {
    h.handlers.AssumeRoleCommand = () => {
      throw Object.assign(new Error('not authorized to perform sts:AssumeRole'), { name: 'AccessDenied' })
    }
    const r = await tool('cloudtrail_lookup').execute(ctx(), { attributeKey: 'Username', attributeValue: 'alice' })
    expect(r.ok).toBe(false)
    expect(r.error).toMatch(/AccessDenied/)
  })
})

// ================================================================
// 工具骨架：注册、Schema、可用性、参数、超时、上限
// ================================================================

describe('工具注册与 Schema', () => {
  it('register() 把六个只读工具挂进注册表', () => {
    resetRegistry()
    connectorsModule.register!()
    expect(listTools().map((t) => t.name).sort()).toEqual(
      ['asset_lookup', 'cloudtrail_lookup', 'flow_logs_query', 'guardduty_finding', 'iam_context', 'siem_search'].sort()
    )
    resetRegistry()
  })

  it('每个工具的 parameters 是严格的 object schema', () => {
    for (const t of CONNECTOR_TOOLS) {
      expect(t.parameters.type, t.name).toBe('object')
      expect(t.parameters.additionalProperties, t.name).toBe(false)
      expect(t.parameters.$schema).toBeUndefined()
      expect(t.description.length).toBeGreaterThan(20)
    }
  })
})

describe('isAvailable', () => {
  it('有启用的 AWS 连接器时 AWS 工具可用、siem_search 不可用', async () => {
    expect(await tool('cloudtrail_lookup').isAvailable(T)).toBe(true)
    expect(await tool('siem_search').isAvailable(T)).toBe(false)
  })

  it('别的租户 / 停用的连接器不算', async () => {
    expect(await tool('asset_lookup').isAvailable('tenant-b')).toBe(false)
    db.connectors = [{ ...AWS_ROW, enabled: false }]
    expect(await tool('asset_lookup').isAvailable(T)).toBe(false)
  })

  it('有 Splunk 连接器时 siem_search 可用', async () => {
    db.connectors = [splunkRow()]
    expect(await tool('siem_search').isAvailable(T)).toBe(true)
    expect(await tool('iam_context').isAvailable(T)).toBe(false)
  })

  it('查库失败当作不可用，不抛', async () => {
    db.countError = true
    expect(await tool('guardduty_finding').isAvailable(T)).toBe(false)
  })
})

describe('参数校验', () => {
  const cases: Array<[string, Record<string, unknown>]> = [
    ['cloudtrail_lookup', { attributeKey: 'Username', attributeValue: 'a', extra: 1 }],
    ['cloudtrail_lookup', { attributeKey: 'Password', attributeValue: 'a' }],
    ['cloudtrail_lookup', { attributeKey: 'Username', attributeValue: 'a', maxResults: 500 }],
    ['cloudtrail_lookup', { attributeKey: 'Username', attributeValue: 'a', startTime: 'yesterday' }],
    ['guardduty_finding', { findingId: 'abc"; drop' }],
    ['guardduty_finding', {}],
    ['flow_logs_query', { logGroupName: '/vpc/flow', ip: '10.0.0.1" or 1=1' }],
    ['flow_logs_query', { logGroupName: '/vpc/flow', ip: '10.0.0.1', maxResults: 0 }],
    ['asset_lookup', {}],
    ['asset_lookup', { instanceId: 'not-an-instance' }],
    ['iam_context', {}],
    ['iam_context', { userName: 'alice', roleName: 'admin' }],
    ['iam_context', { userName: 'alice', accountId: '123' }],
    ['siem_search', { query: '' }],
    ['siem_search', { query: 'index=x', maxResults: 1000 }],
  ]
  it.each(cases)('%s 拒绝 %j', async (name, args) => {
    const r = await tool(name).execute(ctx(), args)
    expect(r.ok).toBe(false)
    expect(r.summary).toMatch(/invalid arguments/)
    expect(h.calls).toHaveLength(0)
  })
})

describe('deadline 与超时', () => {
  it('deadline 已过：不发任何请求', async () => {
    const r = await tool('cloudtrail_lookup').execute(
      { tenantId: T, ticketId: 't', deadline: new Date(Date.now() - 1) },
      { attributeKey: 'Username', attributeValue: 'alice' }
    )
    expect(r).toMatchObject({ ok: false, error: 'Investigation deadline reached' })
    expect(h.calls).toHaveLength(0)
  })

  it('AWS 调用挂住：按 deadline 剩余时间超时返回，且 abortSignal 被触发', async () => {
    let signal: AbortSignal | undefined
    h.handlers.LookupEventsCommand = (_i, _c, opts) => {
      signal = opts.abortSignal
      return new Promise(() => {})
    }
    const t0 = Date.now()
    const r = await tool('cloudtrail_lookup').execute(ctx(150), { attributeKey: 'Username', attributeValue: 'alice' })
    expect(r.ok).toBe(false)
    expect(r.error).toMatch(/Timed out/)
    expect(Date.now() - t0).toBeLessThan(2000)
    expect(signal?.aborted).toBe(true)
  })

  it('flow_logs_query 轮询到 deadline 为止', async () => {
    h.handlers.StartQueryCommand = () => ({ queryId: 'q1' })
    h.handlers.GetQueryResultsCommand = () => ({ status: 'Running' })
    const r = await tool('flow_logs_query').execute(ctx(300), { logGroupName: '/vpc/flow', ip: '10.0.0.8' })
    expect(r.ok).toBe(false)
    expect(r.error).toMatch(/Timed out|Aborted/)
  })

  it('siem_search 挂住同样超时', async () => {
    db.connectors = [splunkRow()]
    httpMock.fn = () => new Promise(() => {})
    const r = await tool('siem_search').execute(ctx(150), { query: 'index=main' })
    expect(r.ok).toBe(false)
    expect(r.error).toMatch(/Timed out/)
  })
})

describe('结果上限', () => {
  it('boundData 把超大结果收敛到上限以内', () => {
    const big = { rows: Array.from({ length: 5000 }, (_, i) => ({ i, raw: 'x'.repeat(2000), nested: { a: { b: { c: { d: { e: 1 } } } } } })) }
    const out = boundData(big)
    expect(JSON.stringify(out).length).toBeLessThanOrEqual(MAX_DATA_CHARS)
  })

  it('去掉 null / 空数组，Date 转 ISO', () => {
    expect(boundData({ a: null, b: [], c: new Date('2026-01-01T00:00:00Z'), d: 'x' })).toEqual({
      c: '2026-01-01T00:00:00.000Z',
      d: 'x',
    })
  })
})

// ================================================================
// 各工具
// ================================================================

describe('cloudtrail_lookup', () => {
  it('按属性查、时间范围封顶 7 天、解析 CloudTrailEvent 要点', async () => {
    h.handlers.LookupEventsCommand = () => ({
      Events: [
        {
          EventTime: new Date('2026-10-20T01:00:00Z'),
          EventName: 'CreateAccessKey',
          EventSource: 'iam.amazonaws.com',
          Username: 'alice',
          ReadOnly: 'false',
          Resources: [{ ResourceType: 'AWS::IAM::AccessKey', ResourceName: 'AKIA1' }],
          CloudTrailEvent: JSON.stringify({ sourceIPAddress: '198.51.100.9', userAgent: 'aws-cli/2', awsRegion: 'us-east-1' }),
        },
      ],
      NextToken: 'more',
    })
    const r = await tool('cloudtrail_lookup').execute(ctx(), {
      attributeKey: 'Username',
      attributeValue: 'alice',
      startTime: '2026-01-01T00:00:00Z',
      endTime: new Date().toISOString(),
    })
    expect(r.ok).toBe(true)
    const input = h.calls.find((c) => c.cmd === 'LookupEventsCommand')!.input
    expect(input.LookupAttributes).toEqual([{ AttributeKey: 'Username', AttributeValue: 'alice' }])
    expect(input.EndTime.getTime() - input.StartTime.getTime()).toBeLessThanOrEqual(7 * 86400_000)
    expect(input.MaxResults).toBe(20)
    const data = r.data as any
    expect(data.range.clamped).toBe(true)
    expect(data.hasMore).toBe(true)
    expect(data.events[0]).toMatchObject({ eventName: 'CreateAccessKey', sourceIp: '198.51.100.9', userAgent: 'aws-cli/2' })
  })

  it('按 accountId 选连接器；未接入的账号报错', async () => {
    const r = await tool('cloudtrail_lookup').execute(ctx(), {
      accountId: '999999999999',
      attributeKey: 'Username',
      attributeValue: 'alice',
    })
    expect(r.ok).toBe(false)
    expect(r.error).toMatch(/999999999999 is not connected/)
  })
})

describe('guardduty_finding', () => {
  it('没给 detectorId 时先 ListDetectors，再 GetFindings，返回精简后的 finding', async () => {
    h.handlers.ListDetectorsCommand = () => ({ DetectorIds: ['det1'] })
    h.handlers.GetFindingsCommand = (input) => {
      expect(input).toEqual({ DetectorId: 'det1', FindingIds: ['f123'] })
      return {
        Findings: [
          {
            Id: 'f123',
            Type: 'UnauthorizedAccess:EC2/SSHBruteForce',
            Severity: 5,
            Resource: { ResourceType: 'Instance', InstanceDetails: { InstanceId: 'i-0abc12345678' } },
            Service: {
              Count: 42,
              Action: {
                ActionType: 'NETWORK_CONNECTION',
                NetworkConnectionAction: { ConnectionDirection: 'INBOUND', RemoteIpDetails: { IpAddressV4: '203.0.113.5' } },
              },
            },
          },
        ],
      }
    }
    const r = await tool('guardduty_finding').execute(ctx(), { findingId: 'f123' })
    expect(r.ok).toBe(true)
    const f = (r.data as any).finding
    expect(f.resource.instance.instanceId).toBe('i-0abc12345678')
    expect(f.service.networkConnection.remoteIp).toBe('203.0.113.5')
    expect(f.service.count).toBe(42)
  })

  it('找不到 finding 返回 found:false 而不是失败', async () => {
    h.handlers.GetFindingsCommand = () => ({ Findings: [] })
    const r = await tool('guardduty_finding').execute(ctx(), { findingId: 'nope', detectorId: 'det1' })
    expect(r.ok).toBe(true)
    expect((r.data as any).found).toBe(false)
  })
})

describe('flow_logs_query', () => {
  it('固定模板只按校验过的 IP 过滤；轮询到 Complete 后转成普通对象', async () => {
    expect(() => buildFlowQuery('1.2.3.4" | x', 10)).toThrow()
    let polls = 0
    h.handlers.StartQueryCommand = (input) => {
      expect(input.queryString).toContain('filter srcAddr = "10.0.0.8" or dstAddr = "10.0.0.8"')
      expect(input.logGroupNames).toEqual(['/vpc/flow'])
      expect(input.endTime - input.startTime).toBeLessThanOrEqual(48 * 3600)
      return { queryId: 'q1' }
    }
    h.handlers.GetQueryResultsCommand = () =>
      ++polls < 2
        ? { status: 'Running' }
        : {
            status: 'Complete',
            results: [
              [
                { field: 'srcAddr', value: '10.0.0.8' },
                { field: 'dstAddr', value: '203.0.113.9' },
                { field: 'totalBytes', value: '1234' },
                { field: '@ptr', value: 'internal' },
              ],
            ],
          }
    const r = await tool('flow_logs_query').execute(ctx(), { logGroupName: '/vpc/flow', ip: '10.0.0.8' })
    expect(r.ok).toBe(true)
    expect((r.data as any).peers).toEqual([{ srcAddr: '10.0.0.8', dstAddr: '203.0.113.9', totalBytes: '1234' }])
  })

  it('查询失败如实返回', async () => {
    h.handlers.StartQueryCommand = () => ({ queryId: 'q1' })
    h.handlers.GetQueryResultsCommand = () => ({ status: 'Failed' })
    const r = await tool('flow_logs_query').execute(ctx(), { logGroupName: '/vpc/flow', ip: '10.0.0.8' })
    expect(r).toMatchObject({ ok: false })
    expect(r.error).toMatch(/Failed/)
  })
})

describe('asset_lookup', () => {
  it('EC2 与 SignalDesk 资产库都查；只取本租户资产', async () => {
    db.assets = [
      { tenantId: T, id: 'a1', name: 'web-01', criticality: 'CRITICAL' },
      { tenantId: 'tenant-b', id: 'b1', name: 'other' },
    ]
    h.handlers.DescribeInstancesCommand = (input) =>
      input.Filters?.[0]?.Name === 'ip-address'
        ? { Reservations: [{ Instances: [{ InstanceId: 'i-0abc12345678', State: { Name: 'running' }, Tags: [{ Key: 'Name', Value: 'web-01' }] }] }] }
        : { Reservations: [] }
    const r = await tool('asset_lookup').execute(ctx(), { ip: '203.0.113.30' })
    expect(r.ok).toBe(true)
    const data = r.data as any
    expect(data.ec2.instances[0]).toMatchObject({ instanceId: 'i-0abc12345678', state: 'running', tags: { Name: 'web-01' } })
    expect(data.signaldeskAssets).toEqual([{ tenantId: T, id: 'a1', name: 'web-01', criticality: 'CRITICAL' }])
    // 私网 IP 先查，没有再查公网 IP
    expect(h.calls.filter((c) => c.cmd === 'DescribeInstancesCommand').map((c) => c.input.Filters[0].Name)).toEqual([
      'private-ip-address',
      'ip-address',
    ])
  })

  it('EC2 失败时仍返回资产库结果', async () => {
    db.assets = [{ tenantId: T, id: 'a1', name: 'web-01' }]
    h.handlers.DescribeInstancesCommand = () => {
      throw Object.assign(new Error('denied'), { name: 'UnauthorizedOperation' })
    }
    const r = await tool('asset_lookup').execute(ctx(), { instanceId: 'i-0abc12345678' })
    expect(r.ok).toBe(true)
    expect((r.data as any).ec2.error).toMatch(/UnauthorizedOperation/)
    expect((r.data as any).signaldeskAssets).toHaveLength(1)
  })
})

describe('iam_context', () => {
  it('用户：策略、分组、MFA、访问密钥最后使用；缺权限的子项单独报错', async () => {
    h.handlers.GetUserCommand = () => ({ User: { UserName: 'alice', Arn: 'arn:aws:iam::111122223333:user/alice' } })
    h.handlers.ListAccessKeysCommand = () => ({ AccessKeyMetadata: [{ AccessKeyId: 'AKIA1', Status: 'Active' }] })
    h.handlers.GetAccessKeyLastUsedCommand = () => ({
      AccessKeyLastUsed: { LastUsedDate: new Date('2026-10-20T00:00:00Z'), ServiceName: 's3', Region: 'us-east-1' },
    })
    h.handlers.ListAttachedUserPoliciesCommand = () => ({ AttachedPolicies: [{ PolicyArn: 'arn:aws:iam::aws:policy/AdministratorAccess' }] })
    h.handlers.ListUserPoliciesCommand = () => ({ PolicyNames: [] })
    h.handlers.ListGroupsForUserCommand = () => ({ Groups: [{ GroupName: 'devs' }] })
    h.handlers.ListMFADevicesCommand = () => {
      throw Object.assign(new Error('no perm'), { name: 'AccessDenied' })
    }
    const r = await tool('iam_context').execute(ctx(), { userName: 'alice' })
    expect(r.ok).toBe(true)
    const d = r.data as any
    expect(d.kind).toBe('user')
    expect(d.accessKeys[0]).toMatchObject({ accessKeyId: 'AKIA1', lastUsedService: 's3' })
    expect(d.attachedPolicies).toEqual(['arn:aws:iam::aws:policy/AdministratorAccess'])
    expect(d.groups).toEqual(['devs'])
    expect(d.mfaEnabled.error).toMatch(/AccessDenied/)
  })

  it('角色：解码信任策略', async () => {
    const trust = encodeURIComponent(JSON.stringify({ Statement: [{ Effect: 'Allow', Principal: { Service: 'ec2.amazonaws.com' } }] }))
    h.handlers.GetRoleCommand = () => ({ Role: { RoleName: 'app', AssumeRolePolicyDocument: trust } })
    h.handlers.ListAttachedRolePoliciesCommand = () => ({ AttachedPolicies: [] })
    h.handlers.ListRolePoliciesCommand = () => ({ PolicyNames: ['inline1'] })
    const r = await tool('iam_context').execute(ctx(), { roleName: 'app' })
    expect(r.ok).toBe(true)
    expect((r.data as any).trust).toEqual([{ effect: 'Allow', principal: { Service: 'ec2.amazonaws.com' } }])
  })
})

// ================================================================
// Splunk
// ================================================================

describe('SPL 只读校验', () => {
  it.each(FORBIDDEN_SPL_COMMANDS.map((c) => [c]))('拒绝 %s', (cmd) => {
    expect(splReadOnlyError(`index=main | ${cmd} foo`)).toMatch(/not allowed/)
  })

  it.each([
    'index=main | stats count | COLLECT index=x',
    'index=main |outputlookup bad.csv',
    'index=main | eval a=1\n|\tsendemail to=x@example.com',
    'index=main [| outputlookup x.csv]',
    'index=main [ map search="search x" ]',
    '| delete',
    'delete index=main',
    'index=main | `my_macro`',
    'index=main earliest=-1y',
    'index=main | search latest = now',
    'index=main _index_earliest=-30d',
  ])('拒绝 %s', (spl) => {
    expect(splReadOnlyError(spl)).not.toBeNull()
  })

  it.each([
    'index=proxy src_ip=203.0.113.7 | stats count by dest',
    'search index=main user=alice | table _time host action',
    '| tstats count where index=main by host',
    'index=main [search index=threat | fields ip] | head 5',
    'index=main | stats latest(_time) as last by host',
  ])('放行 %s', (spl) => {
    expect(splReadOnlyError(spl)).toBeNull()
  })

  it('补 search 前缀并追加 head', () => {
    expect(buildSpl('index=main', 20)).toBe('search index=main | head 20')
    expect(buildSpl('| tstats count', 5)).toBe('| tstats count | head 5')
  })
})

describe('siem_search', () => {
  it('写命令被拒时不产生任何出站请求', async () => {
    db.connectors = [splunkRow()]
    const r = await tool('siem_search').execute(ctx(), { query: 'index=main | outputlookup x.csv' })
    expect(r.ok).toBe(false)
    expect(r.error).toMatch(/outputlookup/)
    expect(httpRequest).not.toHaveBeenCalled()
  })

  it('oneshot 搜索：Bearer token、时间封顶 7 天、行数封顶、verifyTls 透传', async () => {
    db.connectors = [splunkRow('https://splunk.example.com:8089', false)]
    httpMock.fn = async (req: any) => {
      expect(req.url).toBe('https://splunk.example.com:8089/services/search/jobs')
      expect(req.method).toBe('POST')
      expect(req.headers.Authorization).toBe(`Bearer ${SPLUNK_TOKEN}`)
      expect(req.verifyTls).toBe(false)
      const form = new URLSearchParams(req.body)
      expect(form.get('exec_mode')).toBe('oneshot')
      expect(form.get('search')).toBe('search index=main src=1.2.3.4 | head 10')
      expect(form.get('count')).toBe('10')
      const span = Number(form.get('latest_time')) - Number(form.get('earliest_time'))
      expect(span).toBeLessThanOrEqual(7 * 86400)
      return {
        status: 200,
        truncated: false,
        body: JSON.stringify({
          results: [{ _time: '2026-10-20', _bkt: 'internal', host: 'web-01', _raw: 'x'.repeat(5000) }],
        }),
      }
    }
    const r = await tool('siem_search').execute(ctx(), {
      query: 'index=main src=1.2.3.4',
      earliest: '2026-01-01T00:00:00Z',
      maxResults: 10,
    })
    expect(r.ok).toBe(true)
    const row = (r.data as any).results[0]
    expect(row._bkt).toBeUndefined()
    expect(row.host).toBe('web-01')
    expect(row._raw.length).toBeLessThan(500)
    expect((r.data as any).range.clamped).toBe(true)
    // token 不进返回给模型的数据
    expect(JSON.stringify(r)).not.toContain(SPLUNK_TOKEN)
  })

  it('Splunk 地址解析到内网：出站前拦下', async () => {
    db.connectors = [splunkRow('https://splunk.corp.example.com:8089')]
    const r = await tool('siem_search').execute(ctx(), { query: 'index=main' })
    expect(r.ok).toBe(false)
    expect(r.error).toMatch(/内网/)
    expect(httpRequest).not.toHaveBeenCalled()
  })

  it('Splunk 地址是内网字面 IP：拦下', async () => {
    db.connectors = [splunkRow('https://10.0.0.5:8089')]
    const r = await tool('siem_search').execute(ctx(), { query: 'index=main' })
    expect(r.ok).toBe(false)
    expect(httpRequest).not.toHaveBeenCalled()
  })

  it('401 报成 token 被拒', async () => {
    db.connectors = [splunkRow()]
    httpMock.fn = async () => ({ status: 401, truncated: false, body: '{"messages":[{"text":"bad token"}]}' })
    const r = await tool('siem_search').execute(ctx(), { query: 'index=main' })
    expect(r.ok).toBe(false)
    expect(r.error).toMatch(/rejected the token/)
  })
})

describe('siem_search 宏展开（端到端）', () => {
  /** 按 URL 分流：宏定义走 GET admin/macros，搜索走 POST search/jobs */
  function splunkWithMacros(macros: Record<string, { definition: string; args?: string; iseval?: string }>) {
    const searches: string[] = []
    httpMock.fn = async (req: any) => {
      const url = new URL(req.url)
      const m = /\/servicesNS\/-\/-\/admin\/macros\/(.+)$/.exec(url.pathname)
      if (m) {
        const def = macros[decodeURIComponent(m[1])]
        if (!def) return { status: 404, truncated: false, body: '{"messages":[{"text":"Could not find object"}]}' }
        return { status: 200, truncated: false, body: JSON.stringify({ entry: [{ content: def }] }) }
      }
      searches.push(new URLSearchParams(req.body).get('search') ?? '')
      return { status: 200, truncated: false, body: JSON.stringify({ results: [{ host: 'web-01' }] }) }
    }
    return searches
  }

  it('宏在我们这边展开，提交给 Splunk 的是展开后的 SPL（不含反引号）', async () => {
    db.connectors = [splunkRow()]
    const searches = splunkWithMacros({
      notable: { definition: '`notable_by_id("*")`' },
      'notable_by_id(1)': { definition: 'index=notable | search event_id="$event_id$"', args: 'event_id' },
    })
    const r = await tool('siem_search').execute(ctx(), { query: '`notable` | stats count by src' })
    expect(r.ok).toBe(true)
    expect(searches).toEqual(['search index=notable | search event_id="*" | stats count by src | head 20'])
  })

  it('宏里藏着写命令：展开后拦下，搜索请求一次都不发', async () => {
    db.connectors = [splunkRow()]
    const searches = splunkWithMacros({ innocent: { definition: 'index=main | outputlookup stolen.csv' } })
    const r = await tool('siem_search').execute(ctx(), { query: 'index=x | `innocent`' })
    expect(r.ok).toBe(false)
    expect(r.error).toMatch(/outputlookup.*after macro expansion/)
    expect(searches).toEqual([])
  })

  it('iseval 宏拒绝', async () => {
    db.connectors = [splunkRow()]
    const searches = splunkWithMacros({ dyn: { definition: '"index=main"', iseval: '1' } })
    const r = await tool('siem_search').execute(ctx(), { query: '`dyn`' })
    expect(r.ok).toBe(false)
    expect(r.error).toMatch(/eval-based/)
    expect(searches).toEqual([])
  })

  it('宏不存在：拒绝，不交给 Splunk 自己去猜', async () => {
    db.connectors = [splunkRow()]
    const searches = splunkWithMacros({})
    const r = await tool('siem_search').execute(ctx(), { query: '`nope`' })
    expect(r.ok).toBe(false)
    expect(r.error).toMatch(/macro not found: nope/)
    expect(searches).toEqual([])
  })
})

describe('Splunk 索引白名单（连接器配置）', () => {
  it('config：小写、去重；空数组存成不填；通配与非法字符拒绝', () => {
    const base = { baseUrl: 'https://splunk.example.com:8089' }
    expect(splunkConfigSchema.parse({ ...base, allowedIndexes: ['Main', 'proxy', 'main'] }).allowedIndexes).toEqual(['main', 'proxy'])
    expect(splunkConfigSchema.parse({ ...base, allowedIndexes: [] }).allowedIndexes).toBeUndefined()
    expect(splunkConfigSchema.safeParse({ ...base, allowedIndexes: ['main*'] }).success).toBe(false)
    expect(splunkConfigSchema.safeParse({ ...base, allowedIndexes: ['a b'] }).success).toBe(false)
    expect(splunkConfigSchema.parse({ ...base, allowedIndexes: ['_internal'] }).allowedIndexes).toEqual(['_internal'])
  })

  it('config：esOwner 空串存成不填；dispositionMap 只认告警状态键与数字值', () => {
    const base = { baseUrl: 'https://splunk.example.com:8089' }
    expect(splunkConfigSchema.parse({ ...base, esOwner: '' }).esOwner).toBeUndefined()
    expect(splunkConfigSchema.parse({ ...base, esOwner: 'signaldesk' }).esOwner).toBe('signaldesk')
    expect(splunkConfigSchema.safeParse({ ...base, esOwner: 'a b' }).success).toBe(false)
    expect(splunkConfigSchema.parse({ ...base, dispositionMap: { FALSE_POSITIVE: '3' } }).dispositionMap).toEqual({ FALSE_POSITIVE: '3' })
    expect(splunkConfigSchema.safeParse({ ...base, dispositionMap: { AI_FALSE_POSITIVE: '3' } }).success).toBe(false)
    expect(splunkConfigSchema.safeParse({ ...base, dispositionMap: { FALSE_POSITIVE: 'fp' } }).success).toBe(false)
  })

  const rowWith = (allowedIndexes: string[]) => ({
    ...splunkRow(),
    config: { ...splunkRow().config, allowedIndexes },
  })

  it('siem_search：不在白名单的索引拒绝，一次请求都不发', async () => {
    db.connectors = [rowWith(['main'])]
    const r = await tool('siem_search').execute(ctx(), { query: 'index=secret' })
    expect(r.ok).toBe(false)
    expect(r.error).toMatch(/not in the allowed list \(main\)/)
    expect(httpRequest).not.toHaveBeenCalled()
  })

  it('siem_search：没写 index 拒绝', async () => {
    db.connectors = [rowWith(['main'])]
    const r = await tool('siem_search').execute(ctx(), { query: 'sourcetype=x src=1.2.3.4' })
    expect(r.ok).toBe(false)
    expect(r.error).toMatch(/not restricted/)
  })

  it('siem_search：宏展开后才看到的索引也要在白名单里', async () => {
    db.connectors = [rowWith(['main'])]
    const searches: string[] = []
    httpMock.fn = async (req: any) => {
      const url = new URL(req.url)
      if (url.pathname.includes('/admin/macros/')) {
        return { status: 200, truncated: false, body: JSON.stringify({ entry: [{ content: { definition: 'index=notable' } }] }) }
      }
      searches.push(new URLSearchParams(req.body).get('search') ?? '')
      return { status: 200, truncated: false, body: JSON.stringify({ results: [] }) }
    }
    const r = await tool('siem_search').execute(ctx(), { query: '`notable` | stats count' })
    expect(r.ok).toBe(false)
    expect(r.error).toMatch(/notable.*not in the allowed list.*after macro expansion/)
    expect(searches).toEqual([])
  })

  it('siem_search：白名单内的索引照常查询', async () => {
    db.connectors = [rowWith(['main'])]
    httpMock.fn = async () => ({ status: 200, truncated: false, body: JSON.stringify({ results: [{ host: 'a' }] }) })
    const r = await tool('siem_search').execute(ctx(), { query: 'index=main src=1.2.3.4' })
    expect(r.ok).toBe(true)
  })
})
