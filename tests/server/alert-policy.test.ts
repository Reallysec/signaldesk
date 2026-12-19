// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect } from 'vitest'
import {
  DEFAULT_ALERT_POLICY,
  FAIL_OPEN_POLICY,
  allAlertsRecovered,
  alertMatcherSchema,
  alertPolicySchema,
  appendOccurrence,
  decideSuppression,
  globMatch,
  isOpsCategory,
  isRecoveryEvent,
  isSecurityAlert,
  isTooBroadPattern,
  isWindowActive,
  lastWindowEnd,
  maxSeverity,
  mergeStoredFacts,
  normalizeProvider,
  providerOfStored,
  securityTagsOf,
  zonedTimeToUtc,
  matchesAlert,
  minSeverityFor,
  pathToResolved,
  policyFromSettings,
  suppressionData,
  type AlertFacts,
  type SuppressionContext,
} from '../../server/services/alert-policy'
import { ALERT_RECOVERY_RESOLVER, TICKET_CASCADE_RESOLVER } from '../../server/services/alert-status'
import { normalizeAlert } from '../../server/services/alert-normalize'

/**
 * 告警策略纯函数：匹配条件、维护窗口时间（含时区与跨午夜）、阈值、压制判定的顺序与放行兜底、
 * 恢复事件约定、自动解决工单的判定。
 */

const facts = (over: Partial<AlertFacts> = {}): AlertFacts => ({
  provider: 'ZABBIX',
  sourcePlatform: 'OTHER',
  severity: 'HIGH',
  fingerprint: 'fp-1',
  ruleName: 'CPU usage high',
  hostnames: ['pay-api-sg-01'],
  sourceIps: ['10.30.1.5'],
  destIps: [],
  tags: ['env:prod', 'team:payments', 'source:zabbix'],
  mitreTactics: [],
  mitreTechniques: [],
  ...over,
})

const matcher = (m: Record<string, unknown>) => alertMatcherSchema.parse(m)

const ctx = (over: Partial<SuppressionContext> = {}): SuppressionContext => ({
  windows: [],
  silences: [],
  policy: DEFAULT_ALERT_POLICY,
  assetHosts: new Map(),
  ...over,
})

describe('isSecurityAlert', () => {
  it('带 MITRE 或来自安全类来源（含 OTHER + source:xxx 标签）', () => {
    expect(isSecurityAlert(facts())).toBe(false)
    expect(isSecurityAlert(facts({ mitreTechniques: ['T1110'] }))).toBe(true)
    // R1 Splunk / ELK 默认安全：只有声明了 sd_class:ops 才是运维（存量告警没有这个标签 → 安全）
    expect(isSecurityAlert(facts({ provider: 'SPLUNK', sourcePlatform: 'SPLUNK', tags: [] }))).toBe(true)
    expect(isSecurityAlert(facts({ provider: 'ELK', sourcePlatform: 'ELK', tags: [] }))).toBe(true)
    expect(isSecurityAlert(facts({ provider: 'SPLUNK', sourcePlatform: 'SPLUNK', tags: ['sd_class:ops'] }))).toBe(false)
    expect(isSecurityAlert(facts({ provider: 'ELK', sourcePlatform: 'ELK', tags: ['SD_CLASS:OPS'] }))).toBe(false)
    // 声明了 ops 但带安全特征：安全优先
    for (const tag of ['splunk:es', 'splunk:notable', 'security_domain:network', 'via:copilot', 'elastic:security', 'Security', 'security:waf']) {
      expect(isSecurityAlert(facts({ provider: 'SPLUNK', sourcePlatform: 'SPLUNK', tags: ['sd_class:ops', tag] }))).toBe(true)
    }
    expect(isSecurityAlert(facts({ provider: 'WAZUH', sourcePlatform: 'WAZUH', tags: [] }))).toBe(true)
    expect(isSecurityAlert(facts({ tags: ['securityteam'] }))).toBe(false)
    expect(isSecurityAlert(facts({ provider: 'GUARDDUTY', sourcePlatform: 'OTHER' }))).toBe(true)
    // 库里的老告警：provider 只能从 source: 标签还原
    expect(isSecurityAlert(facts({ provider: 'OTHER', sourcePlatform: 'OTHER', tags: ['source:aws'] }))).toBe(true)
    expect(providerOfStored({ sourcePlatform: 'OTHER', tags: ['env:prod', 'source:zabbix'] })).toBe('ZABBIX')
    expect(providerOfStored({ sourcePlatform: 'WAZUH', tags: [] })).toBe('WAZUH')
  })
})

describe('globMatch', () => {
  it('精确匹配大小写不敏感，* 是通配，其余正则元字符按字面量', () => {
    expect(globMatch('PAY-API-SG-01', 'pay-api-sg-01')).toBe(true)
    expect(globMatch('pay-api-*', 'pay-api-br-02')).toBe(true)
    expect(globMatch('10.30.*', '10.30.1.5')).toBe(true)
    expect(globMatch('10.30.*', '10.31.1.5')).toBe(false)
    // . 不是任意字符
    expect(globMatch('10.30.1.5', '10x30x1x5')).toBe(false)
    expect(globMatch('pay-api', 'pay-api-sg-01')).toBe(false)
  })
})

describe('matchesAlert', () => {
  it('空条件不匹配任何告警（防止一条配错的规则压掉整个租户）', () => {
    expect(matchesAlert(matcher({}), facts())).toBe(false)
  })

  it('字段之间是「且」，同一字段多个值是「或」', () => {
    expect(matchesAlert(matcher({ hosts: ['pay-api-*'], ruleNames: ['CPU*'] }), facts())).toBe(true)
    expect(matchesAlert(matcher({ hosts: ['pay-api-*'], ruleNames: ['Disk*'] }), facts())).toBe(false)
    expect(matchesAlert(matcher({ ruleNames: ['Disk*', 'CPU*'] }), facts())).toBe(true)
  })

  it('hosts 默认比对主机名与目标 IP，源 IP 要显式开', () => {
    const f = facts({ sourceIps: ['10.30.1.5'], destIps: ['10.40.0.9'] })
    expect(matchesAlert(matcher({ hosts: ['10.40.0.9'] }), f)).toBe(true)
    // 源 IP 常是攻击方：按网段配的窗口默认不该因为「从这个网段打进来」就压
    expect(matchesAlert(matcher({ hosts: ['10.30.1.5'] }), f)).toBe(false)
    expect(matchesAlert(matcher({ hosts: ['10.30.1.5'], hostsIncludeSourceIps: true }), f)).toBe(true)
    expect(matchesAlert(matcher({ hosts: ['10.30.9.9'], hostsIncludeSourceIps: true }), f)).toBe(false)
  })

  it('isTooBroadPattern：去掉 * 与分隔符后不足 3 个字符的模式拒绝', () => {
    for (const p of ['*', '1*', '*.*', 'a-*', '10.*', '*:*', ' * ']) expect(isTooBroadPattern(p)).toBe(true)
    for (const p of ['pay*', '10.30.*', 'CPU*', 'env:prod', 'aws']) expect(isTooBroadPattern(p)).toBe(false)
  })

  it('sources 认 provider 也认来源平台，大小写不敏感', () => {
    expect(matchesAlert(matcher({ sources: ['zabbix'] }), facts())).toBe(true)
    expect(matchesAlert(matcher({ sources: ['other'] }), facts())).toBe(true)
    expect(matchesAlert(matcher({ sources: ['splunk'] }), facts())).toBe(false)
  })

  it('tags 任一命中，fingerprints 精确', () => {
    expect(matchesAlert(matcher({ tags: ['team:*'] }), facts())).toBe(true)
    expect(matchesAlert(matcher({ tags: ['env:staging'] }), facts())).toBe(false)
    expect(matchesAlert(matcher({ fingerprints: ['fp-1'] }), facts())).toBe(true)
    expect(matchesAlert(matcher({ fingerprints: ['fp-2'] }), facts())).toBe(false)
  })

  it('assetIds 取资产当前的主机名 / IP 比对；查不到的资产不命中', () => {
    const assets = new Map([['as-1', ['pay-api-sg-01', '10.30.1.5']]])
    expect(matchesAlert(matcher({ assetIds: ['as-1'] }), facts(), assets)).toBe(true)
    expect(matchesAlert(matcher({ assetIds: ['as-2'] }), facts(), assets)).toBe(false)
  })
})

describe('isWindowActive', () => {
  const at = (iso: string) => new Date(iso)

  it('一次性窗口：[startsAt, endsAt)', () => {
    const w = { startsAt: at('2026-10-25T02:00:00Z'), endsAt: at('2026-10-25T04:00:00Z'), recurrence: null, timezone: 'UTC' }
    expect(isWindowActive(w, at('2026-10-25T01:59:59Z'))).toBe(false)
    expect(isWindowActive(w, at('2026-10-25T02:00:00Z'))).toBe(true)
    expect(isWindowActive(w, at('2026-10-25T03:59:59Z'))).toBe(true)
    expect(isWindowActive(w, at('2026-10-25T04:00:00Z'))).toBe(false)
  })

  it('一次性窗口没有结束时间：不生效（不会变成永久压制）', () => {
    const w = { startsAt: at('2026-10-01T00:00:00Z'), endsAt: null, recurrence: null, timezone: 'UTC' }
    expect(isWindowActive(w, at('2026-10-25T03:00:00Z'))).toBe(false)
  })

  it('每周日 02:00–04:00，按窗口时区解释（上海 = UTC+8）', () => {
    const w = {
      startsAt: at('2026-01-01T00:00:00Z'),
      endsAt: null,
      recurrence: { days: [0], startTime: '02:00', endTime: '04:00' },
      timezone: 'Asia/Shanghai',
    }
    // 2026-10-25 是周日；上海 02:30 = UTC 前一天 18:30
    expect(isWindowActive(w, at('2026-10-24T18:30:00Z'))).toBe(true)
    // UTC 周日 02:30 = 上海周日 10:30，不在窗口里
    expect(isWindowActive(w, at('2026-10-25T02:30:00Z'))).toBe(false)
    // 上海周一 02:30 不在窗口里
    expect(isWindowActive(w, at('2026-10-25T18:30:00Z'))).toBe(false)
  })

  it('跨午夜（周六 23:00–01:00）：周日 00:30 仍算在周六的窗口里', () => {
    const w = {
      startsAt: at('2026-01-01T00:00:00Z'),
      endsAt: null,
      recurrence: { days: [6], startTime: '23:00', endTime: '01:00' },
      timezone: 'UTC',
    }
    expect(isWindowActive(w, at('2026-10-24T23:30:00Z'))).toBe(true) // 周六 23:30
    expect(isWindowActive(w, at('2026-10-25T00:30:00Z'))).toBe(true) // 周日 00:30
    expect(isWindowActive(w, at('2026-10-25T01:00:00Z'))).toBe(false)
    expect(isWindowActive(w, at('2026-10-25T23:30:00Z'))).toBe(false) // 周日 23:30
  })

  it('周期窗口受生效期约束', () => {
    const w = {
      startsAt: at('2026-11-01T00:00:00Z'),
      endsAt: null,
      recurrence: { days: [0, 1, 2, 3, 4, 5, 6], startTime: '00:00', endTime: '23:59' },
      timezone: 'UTC',
    }
    expect(isWindowActive(w, at('2026-10-25T10:00:00Z'))).toBe(false)
    expect(isWindowActive(w, at('2026-11-02T10:00:00Z'))).toBe(true)
  })

  it('时区非法时抛错（调用方按放行处理），周期 JSON 坏了不生效', () => {
    const base = { startsAt: at('2026-01-01T00:00:00Z'), endsAt: null }
    expect(() =>
      isWindowActive({ ...base, recurrence: { days: [0], startTime: '02:00', endTime: '04:00' }, timezone: 'Mars/Base' }, at('2026-10-25T03:00:00Z'))
    ).toThrow()
    expect(isWindowActive({ ...base, recurrence: { days: 'sun' }, timezone: 'UTC' }, at('2026-10-25T03:00:00Z'))).toBe(false)
  })
})

describe('建单阈值策略', () => {
  it('默认：INFO 不建单（最低 LOW），计数阈值关，自动解决关', () => {
    expect(DEFAULT_ALERT_POLICY.minSeverity).toBe('LOW')
    expect(DEFAULT_ALERT_POLICY.countThreshold.enabled).toBe(false)
    expect(DEFAULT_ALERT_POLICY.autoResolve.enabled).toBe(false)
  })

  it('没配过用默认；配坏了回落「全部建单」并标 corrupt', () => {
    expect(policyFromSettings({}).policy).toEqual(DEFAULT_ALERT_POLICY)
    expect(policyFromSettings(null).policy).toEqual(DEFAULT_ALERT_POLICY)
    const bad = policyFromSettings({ alertPolicy: { minSeverity: 'BOGUS' } })
    expect(bad.corrupt).toBe(true)
    expect(bad.policy).toEqual(FAIL_OPEN_POLICY)
    expect(bad.policy.minSeverity).toBe('INFO')
  })

  it('按来源覆盖：provider 优先，其次来源平台，键大小写不敏感', () => {
    const p = alertPolicySchema.parse({ minSeverity: 'LOW', sourceMinSeverity: { splunk: 'MEDIUM', other: 'HIGH', zabbix: 'INFO' } })
    expect(minSeverityFor(p, { provider: 'SPLUNK', sourcePlatform: 'SPLUNK' })).toBe('MEDIUM')
    expect(minSeverityFor(p, { provider: 'ZABBIX', sourcePlatform: 'OTHER' })).toBe('INFO')
    expect(minSeverityFor(p, { provider: 'BMS', sourcePlatform: 'OTHER' })).toBe('HIGH')
    expect(minSeverityFor(p, { provider: 'WAZUH', sourcePlatform: 'WAZUH' })).toBe('LOW')
  })

  it('appendOccurrence：只留阈值次数那么多条，坏值剔除', () => {
    const p = alertPolicySchema.parse({ countThreshold: { enabled: true, count: 3, windowMinutes: 10 } })
    const t = (m: number) => new Date(Date.UTC(2026, 9, 22, 0, m))
    expect(appendOccurrence([t(1), t(2), t(3)], t(4), p)).toEqual([t(2), t(3), t(4)])
    expect(appendOccurrence(undefined, t(4), p)).toEqual([t(4)])
    expect(appendOccurrence([new Date('x')], t(4), DEFAULT_ALERT_POLICY)).toEqual([t(4)])
    // L2：读不到策略时保留原列表再追加，别把攒下的计数清掉
    expect(appendOccurrence([t(1), t(2)], t(4), null)).toEqual([t(1), t(2), t(4)])
  })
})

describe('decideSuppression', () => {
  const now = new Date('2026-10-25T03:00:00Z')
  const window = {
    id: 'mw-1',
    name: '周日变更',
    enabled: true,
    matcher: { hosts: ['pay-api-*'] },
    startsAt: new Date('2026-10-25T02:00:00Z'),
    endsAt: new Date('2026-10-25T04:00:00Z'),
    recurrence: null,
    timezone: 'UTC',
  }
  const silence = {
    id: 'si-1',
    name: '网关压测',
    matcher: { ruleNames: ['CPU*'] },
    startsAt: new Date('2026-10-25T00:00:00Z'),
    endsAt: new Date('2026-10-25T06:00:00Z'),
  }

  it('ctx 为 null（读库失败）→ 放行', () => {
    expect(decideSuppression(null, facts(), [now], now)).toBeNull()
  })

  it('维护窗口优先于静默', () => {
    expect(decideSuppression(ctx({ windows: [window], silences: [silence] }), facts(), [now], now)).toEqual({
      reason: 'MAINTENANCE', ruleId: 'mw-1', ruleName: '周日变更',
    })
  })

  it('停用的窗口、已结束的静默不生效', () => {
    const c = ctx({
      windows: [{ ...window, enabled: false }],
      silences: [{ ...silence, endsAt: new Date('2026-10-25T02:59:59Z') }],
    })
    expect(decideSuppression(c, facts(), [now], now)).toBeNull()
  })

  it('静默命中', () => {
    expect(decideSuppression(ctx({ silences: [silence] }), facts(), [now], now)?.reason).toBe('SILENCE')
  })

  it('INFO 低于默认阈值 → SEVERITY_THRESHOLD；LOW 建单', () => {
    expect(decideSuppression(ctx(), facts({ severity: 'INFO' }), [now], now)).toEqual({
      reason: 'SEVERITY_THRESHOLD', ruleId: null, ruleName: 'LOW',
    })
    expect(decideSuppression(ctx(), facts({ severity: 'LOW' }), [now], now)).toBeNull()
  })

  it('计数阈值：窗口内次数不够压，够了放行；窗口外的不算', () => {
    const policy = alertPolicySchema.parse({ countThreshold: { enabled: true, count: 3, windowMinutes: 10 } })
    const m = (min: number) => new Date(now.getTime() - min * 60_000)
    const f = facts({ severity: 'MEDIUM' })
    expect(decideSuppression(ctx({ policy }), f, [m(2), now], now)).toEqual({
      reason: 'COUNT_THRESHOLD', ruleId: null, ruleName: '3/10m',
    })
    expect(decideSuppression(ctx({ policy }), f, [m(5), m(2), now], now)).toBeNull()
    expect(decideSuppression(ctx({ policy }), f, [m(30), m(2), now], now)?.reason).toBe('COUNT_THRESHOLD')
  })

  it('计数阈值：比这次 now 晚的记录也算（并发上报提交顺序与 now 先后不一致）', () => {
    const policy = alertPolicySchema.parse({ countThreshold: { enabled: true, count: 3, windowMinutes: 10 } })
    const later = (ms: number) => new Date(now.getTime() + ms)
    // 自己那条已被截断挤掉，库里留下的最近 3 条全比这次请求的 now 晚
    expect(decideSuppression(ctx({ policy }), facts({ severity: 'MEDIUM' }), [later(1), later(2), later(3)], now)).toBeNull()
  })

  it('H1 计数阈值不压单次 HIGH / CRITICAL（exemptFrom 默认 HIGH，可调）', () => {
    const policy = alertPolicySchema.parse({ countThreshold: { enabled: true, count: 3, windowMinutes: 10 } })
    expect(decideSuppression(ctx({ policy }), facts({ severity: 'CRITICAL' }), [now], now)).toBeNull()
    expect(decideSuppression(ctx({ policy }), facts({ severity: 'HIGH' }), [now], now)).toBeNull()
    const strict = alertPolicySchema.parse({ countThreshold: { enabled: true, count: 3, windowMinutes: 10, exemptFrom: 'CRITICAL' } })
    expect(decideSuppression(ctx({ policy: strict }), facts({ severity: 'HIGH' }), [now], now)?.reason).toBe('COUNT_THRESHOLD')
    expect(decideSuppression(ctx({ policy: strict }), facts({ severity: 'CRITICAL' }), [now], now)).toBeNull()
  })

  it('H1 安全告警（带 MITRE 或安全来源）不受计数阈值约束', () => {
    const policy = alertPolicySchema.parse({ countThreshold: { enabled: true, count: 3, windowMinutes: 10 } })
    expect(decideSuppression(ctx({ policy }), facts({ severity: 'LOW', mitreTactics: ['TA0001'] }), [now], now)).toBeNull()
    expect(
      decideSuppression(ctx({ policy }), facts({ severity: 'LOW', provider: 'SPLUNK', sourcePlatform: 'SPLUNK', tags: [] }), [now], now)
    ).toBeNull()
    // 严重度阈值照样适用于安全告警
    expect(decideSuppression(ctx({ policy }), facts({ severity: 'INFO', mitreTactics: ['TA0001'] }), [now], now)?.reason).toBe(
      'SEVERITY_THRESHOLD'
    )
  })

  it('计数读不到（recent=null，原子计数失败）：放行', () => {
    const policy = alertPolicySchema.parse({ countThreshold: { enabled: true, count: 3, windowMinutes: 10 } })
    expect(decideSuppression(ctx({ policy }), facts({ severity: 'LOW' }), null, now)).toBeNull()
  })

  it('H5 维护窗口 / 静默默认不压安全告警；勾了 includeSecurity 才压', () => {
    const sec = facts({ provider: 'AWS', sourcePlatform: 'OTHER', tags: ['source:aws'] })
    expect(decideSuppression(ctx({ windows: [window], silences: [silence] }), sec, [now], now)).toBeNull()
    expect(decideSuppression(ctx({ windows: [{ ...window, includeSecurity: true }] }), sec, [now], now)?.reason).toBe(
      'MAINTENANCE'
    )
    expect(decideSuppression(ctx({ silences: [{ ...silence, includeSecurity: true }] }), sec, [now], now)?.reason).toBe('SILENCE')
  })

  it('坏规则只跳过自己：时区非法的窗口报给回调，后面的规则照常判定', () => {
    const errors: string[] = []
    const broken = {
      ...window,
      id: 'mw-bad',
      recurrence: { days: [0], startTime: '00:00', endTime: '23:00' },
      startsAt: new Date('2026-01-01T00:00:00Z'),
      endsAt: null,
      timezone: 'Mars/Base',
    }
    const d = decideSuppression(ctx({ windows: [broken], silences: [silence] }), facts(), [now], now, (id) => errors.push(id))
    expect(errors).toEqual(['mw-bad'])
    expect(d?.reason).toBe('SILENCE')
  })

  it('规则里存的 matcher 读不出来 → 当不命中（放行）', () => {
    const c = ctx({ silences: [{ ...silence, matcher: { hosts: 'not-a-list' } }] })
    expect(decideSuppression(c, facts(), [now], now)).toBeNull()
  })
})

describe('suppressionData', () => {
  const now = new Date('2026-10-25T03:00:00Z')
  const earlier = new Date('2026-10-25T02:10:00Z')

  it('放行时清空全部压制字段', () => {
    expect(suppressionData(null, now)).toEqual({ suppressReason: null, suppressRuleId: null, suppressRuleName: null, suppressedAt: null })
  })

  it('同原因同规则持续压制保留首次时间，换了规则重新计时', () => {
    const d = { reason: 'MAINTENANCE' as const, ruleId: 'mw-1', ruleName: 'w' }
    const prev = { suppressReason: 'MAINTENANCE', suppressRuleId: 'mw-1', suppressedAt: earlier }
    expect(suppressionData(d, now, prev).suppressedAt).toBe(earlier)
    expect(suppressionData({ ...d, ruleId: 'mw-2' }, now, prev).suppressedAt).toBe(now)
  })
})

describe('isRecoveryEvent', () => {
  it('通用格式：status=resolved / event_type=recovery', () => {
    expect(isRecoveryEvent('ZABBIX', { status: 'RESOLVED', title: 'CPU high' })).toBe(true)
    expect(isRecoveryEvent('OTHER', { status: 'ok' })).toBe(true)
    expect(isRecoveryEvent('OTHER', { event_type: 'recovery' })).toBe(true)
    expect(isRecoveryEvent('OTHER', { status: 'firing' })).toBe(false)
    expect(isRecoveryEvent('OTHER', { title: 'x' })).toBe(false)
    expect(isRecoveryEvent('OTHER', null)).toBe(false)
  })

  it('Splunk：只认 sd_event_type；notable 自带的 status / status_label、原始事件的 event_type 都不算', () => {
    expect(isRecoveryEvent('SPLUNK', { sid: 's', result: { host: 'h', sd_event_type: 'recovery' } })).toBe(true)
    expect(isRecoveryEvent('SPLUNK', { sid: 's', result: { host: 'h', status: '4', status_label: 'Resolved' } })).toBe(false)
    expect(isRecoveryEvent('SPLUNK', { sid: 's', result: { host: 'h', status: 'resolved' } })).toBe(false)
    // L4：没有 result 包一层时结果行字段就在顶层，同样不认 status / event_type
    expect(isRecoveryEvent('SPLUNK', { host: 'h', status: 'resolved' })).toBe(false)
    expect(isRecoveryEvent('SPLUNK', { host: 'h', event_type: 'recovery' })).toBe(false)
    expect(isRecoveryEvent('SPLUNK', { host: 'h', sd_event_type: 'recovery' })).toBe(true)
  })
})

describe('全部恢复则自动解决工单', () => {
  const a = (
    over: Partial<{
      status: string
      resolvedBy: string | null
      sourcePlatform: string
      tags: string[]
      mitreTactics: string[]
      mitreTechniques: string[]
    }> = {}
  ) => ({
    status: 'RESOLVED',
    resolvedBy: ALERT_RECOVERY_RESOLVER,
    sourcePlatform: 'OTHER',
    tags: ['source:zabbix'],
    mitreTactics: [] as string[],
    mitreTechniques: [] as string[],
    ...over,
  })

  it('运维类分类清单：大小写不敏感，清单为空一张都不算', () => {
    expect(isOpsCategory('Infrastructure', ['infrastructure', 'payment'])).toBe(true)
    expect(isOpsCategory('threat', ['infrastructure'])).toBe(false)
    expect(isOpsCategory('infrastructure', [])).toBe(false)
    expect(isOpsCategory(null, ['infrastructure'])).toBe(false)
  })

  const OPS = ['zabbix']

  it('全部非活跃且至少一条是来源恢复的才算', () => {
    expect(allAlertsRecovered([a(), a({ status: 'FALSE_POSITIVE', resolvedBy: 'u1' })], OPS)).toBe(true)
    expect(allAlertsRecovered([a(), a({ status: 'NEW', resolvedBy: null })], OPS)).toBe(false)
    expect(allAlertsRecovered([a({ resolvedBy: 'u1' })], OPS)).toBe(false)
    expect(allAlertsRecovered([a({ resolvedBy: TICKET_CASCADE_RESOLVER })], OPS)).toBe(false)
    expect(allAlertsRecovered([], OPS)).toBe(false)
  })

  it('H4 带 MITRE / 来自安全来源 / 来源不在运维白名单（或白名单为空）的，不自动解决', () => {
    expect(allAlertsRecovered([a({ mitreTactics: ['TA0011'] })], OPS)).toBe(false)
    expect(allAlertsRecovered([a({ sourcePlatform: 'SPLUNK', tags: ['splunk:notable'] })], [...OPS, 'splunk'])).toBe(false)
    // 没声明 ops 的 Splunk 告警（含存量）按安全，不自动解决；声明了 ops 的运维告警来源在白名单里才行
    expect(allAlertsRecovered([a({ sourcePlatform: 'SPLUNK', tags: [] })], [...OPS, 'splunk'])).toBe(false)
    expect(allAlertsRecovered([a({ sourcePlatform: 'SPLUNK', tags: ['sd_class:ops'] })], [...OPS, 'splunk'])).toBe(true)
    expect(allAlertsRecovered([a({ tags: ['source:aws'] })], [...OPS, 'aws'])).toBe(false)
    expect(allAlertsRecovered([a(), a({ tags: ['source:cloudwatch'] })], OPS)).toBe(false)
    expect(allAlertsRecovered([a(), a({ tags: ['source:cloudwatch'] })], [...OPS, 'CloudWatch'])).toBe(true)
    expect(allAlertsRecovered([a()], [])).toBe(false)
  })

  it('状态机路径：NEW 要经 IN_PROGRESS，PENDING 直达，终态不动', () => {
    expect(pathToResolved('NEW')).toEqual(['IN_PROGRESS', 'RESOLVED'])
    expect(pathToResolved('TRIAGE')).toEqual(['IN_PROGRESS', 'RESOLVED'])
    expect(pathToResolved('REOPENED')).toEqual(['IN_PROGRESS', 'RESOLVED'])
    expect(pathToResolved('IN_PROGRESS')).toEqual(['RESOLVED'])
    expect(pathToResolved('PENDING')).toEqual(['RESOLVED'])
    expect(pathToResolved('RESOLVED')).toBeNull()
    expect(pathToResolved('CLOSED')).toBeNull()
  })
})

describe('R1 Splunk / ELK 分类标签（normalizeAlert）', () => {
  const tagsOf = (provider: string, payload: unknown) => normalizeAlert(provider, payload).tags
  const SID_ES = 'scheduler__admin__SplunkEnterpriseSecuritySuite__RMD5abc_at_1_1'

  it('没声明 ops：不打 sd_class:ops（入库后按安全处理）', () => {
    expect(tagsOf('SPLUNK', { sid: 'scheduler__admin__search__x', search_name: 'Payment success rate drop', result: { host: 'h' } })).not.toContain(
      'sd_class:ops'
    )
  })

  it('声明了 sd_class="ops"（结果行或顶层，大小写不敏感）且无 ES 特征：打 sd_class:ops', () => {
    expect(tagsOf('SPLUNK', { sid: 's1', search_name: 'Payment success rate drop', result: { host: 'h', sd_class: 'OPS' } })).toContain('sd_class:ops')
    expect(tagsOf('SPLUNK', { sid: 's1', search_name: 'Gateway 5xx', sd_class: 'ops', result: { host: 'h' } })).toContain('sd_class:ops')
  })

  it('声明了 ops 但带 ES 特征：打 splunk:es，不打 sd_class:ops（安全优先）', () => {
    const cases = [
      { sid: SID_ES, search_name: 'x', result: { host: 'h', sd_class: 'ops' } },
      { sid: 's', app: 'SplunkEnterpriseSecuritySuite', search_name: 'x', result: { host: 'h', sd_class: 'ops' } },
      { sid: 's', app: 'SA-NetworkProtection', search_name: 'x', result: { host: 'h', sd_class: 'ops' } },
      { sid: 's', app: 'DA-ESS-EndpointProtection', search_name: 'x', result: { host: 'h', sd_class: 'ops' } },
      { sid: 'scheduler__admin__DA-ESS-ThreatIntelligence__RMD5x', search_name: 'x', result: { host: 'h', sd_class: 'ops' } },
      { sid: 's', search_name: 'Threat - Tor Egress Detected - Rule', result: { host: 'h', sd_class: 'ops' } },
      { sid: 's', search_name: 'x', result: { host: 'h', security_domain: 'network', sd_class: 'ops' } },
      { sid: 's', search_name: 'x', result: { orig_host: 'h', rule_id: 'r', sd_class: 'ops' } },
    ]
    for (const p of cases) {
      const tags = tagsOf('SPLUNK', p)
      expect(tags).toContain('splunk:es')
      expect(tags).not.toContain('sd_class:ops')
      expect(isSecurityAlert({ provider: 'SPLUNK', sourcePlatform: 'SPLUNK', tags, mitreTactics: [], mitreTechniques: [] })).toBe(true)
    }
  })

  it('ELK：Elastic Security 检测打 elastic:security；Watcher 声明 ops 才打 sd_class:ops', () => {
    expect(tagsOf('ELK', { watch_id: 'w', ctx: { payload: { hits: { hits: [{ _source: { signal: { rule: {} } } }] } } }, sd_class: 'ops' })).toEqual(
      expect.arrayContaining(['elastic:security'])
    )
    expect(tagsOf('ELK', { watch_id: 'w', sd_class: 'ops' })).toContain('sd_class:ops')
    expect(tagsOf('ELK', { watch_id: 'w' })).not.toContain('sd_class:ops')
  })
})

describe('R2 mergeStoredFacts', () => {
  const stored = (tags: string[]) => ({ tags, mitreTactics: [] as string[], mitreTechniques: [] as string[] })
  const splunkFacts = (tags: string[]) => facts({ provider: 'SPLUNK', sourcePlatform: 'SPLUNK', tags })

  it('按安全入库的告警，后续上报声明 ops 不会把它翻成运维', () => {
    const merged = mergeStoredFacts(splunkFacts(['sd_class:ops']), stored([]))
    expect(merged.tags).not.toContain('sd_class:ops')
    expect(isSecurityAlert(merged)).toBe(true)
  })

  it('按运维入库的告警，后续上报带了安全特征 → 从此按安全', () => {
    const merged = mergeStoredFacts(splunkFacts(['splunk:es']), stored(['sd_class:ops']))
    expect(merged.tags).toEqual(expect.arrayContaining(['sd_class:ops', 'splunk:es']))
    expect(isSecurityAlert(merged)).toBe(true)
    expect(isSecurityAlert(mergeStoredFacts(splunkFacts(['sd_class:ops']), stored(['sd_class:ops'])))).toBe(false)
  })

  it('securityTagsOf 只挑安全标签', () => {
    expect(securityTagsOf(['env:prod', 'splunk:es', 'sd_class:ops', 'security_domain:access'])).toEqual(['splunk:es', 'security_domain:access'])
  })
})

describe('N1 lastWindowEnd / zonedTimeToUtc', () => {
  it('zonedTimeToUtc：上海 = UTC+8，圣保罗 = UTC-3', () => {
    expect(zonedTimeToUtc(2026, 10, 25, 2, 0, 'Asia/Shanghai').toISOString()).toBe('2026-10-24T18:00:00.000Z')
    expect(zonedTimeToUtc(2026, 10, 25, 2, 0, 'America/Sao_Paulo').toISOString()).toBe('2026-10-25T05:00:00.000Z')
  })

  it('一次性：结束了才有', () => {
    const w = { startsAt: new Date('2026-10-25T02:00:00Z'), endsAt: new Date('2026-10-25T04:00:00Z'), recurrence: null, timezone: 'UTC' }
    expect(lastWindowEnd(w, new Date('2026-10-25T03:00:00Z'))).toBeNull()
    expect(lastWindowEnd(w, new Date('2026-10-25T05:00:00Z'))?.toISOString()).toBe('2026-10-25T04:00:00.000Z')
  })

  it('每周日 02:00–04:00（上海）：返回最近一次已结束的时段结束时刻', () => {
    const w = {
      startsAt: new Date('2026-01-01T00:00:00Z'),
      endsAt: null,
      recurrence: { days: [0], startTime: '02:00', endTime: '04:00' },
      timezone: 'Asia/Shanghai',
    }
    // 上海周日 03:00（窗口进行中）：最近一次已结束的是上周日
    expect(lastWindowEnd(w, new Date('2026-10-24T19:00:00Z'))?.toISOString()).toBe('2026-10-17T20:00:00.000Z')
    // 上海周日 05:00：刚结束的这一次
    expect(lastWindowEnd(w, new Date('2026-10-24T21:00:00Z'))?.toISOString()).toBe('2026-10-24T20:00:00.000Z')
  })

  it('跨午夜（周六 23:00–01:00 UTC）：结束算在周日 01:00；受生效期截止约束', () => {
    const w = {
      startsAt: new Date('2026-01-01T00:00:00Z'),
      endsAt: null,
      recurrence: { days: [6], startTime: '23:00', endTime: '01:00' },
      timezone: 'UTC',
    }
    expect(lastWindowEnd(w, new Date('2026-10-25T02:00:00Z'))?.toISOString()).toBe('2026-10-25T01:00:00.000Z')
    const cut = { ...w, endsAt: new Date('2026-10-25T00:30:00Z') }
    expect(lastWindowEnd(cut, new Date('2026-10-25T02:00:00Z'))?.toISOString()).toBe('2026-10-25T00:30:00.000Z')
  })
})

describe('M 来源清单：已知安全 / 已知运维 / 其余默认安全', () => {
  const f = (provider: string, tags: string[] = [], sourcePlatform = 'OTHER') =>
    facts({ provider: provider.toUpperCase(), sourcePlatform, tags })

  it('已知安全来源（名字归一化后匹配）：声明 ops 也按安全', () => {
    for (const p of ['fortigate', 'palo-alto', 'PaloAlto', 'cloudflare', 'waf', 'imperva', 'f5', 'crowdstrike', 'sentinelone',
      'defender', 'suricata', 'snort', 'zeek', 'elastic', 'kibana', 'guardduty', 'security-hub', 'qualys', 'tenable']) {
      expect(isSecurityAlert(f(p, ['sd_class:ops']))).toBe(true)
    }
    expect(normalizeProvider('palo-alto')).toBe('PALOALTO')
    expect(normalizeProvider('Security_Hub')).toBe('SECURITYHUB')
  })

  it('已知运维来源：不带安全特征是运维；带 MITRE 或 security 标签仍按安全', () => {
    for (const p of ['zabbix', 'cloudwatch', 'nagios', 'icinga', 'uptime-kuma', 'UptimeRobot', 'pingdom', 'bms', 'dcim']) {
      expect(isSecurityAlert(f(p))).toBe(false)
    }
    // 汇聚 / 转发平台会承载安全告警（Datadog Cloud SIEM、PagerDuty 转发 GuardDuty、Alertmanager 承载 Falco）：
    // 不在运维清单里，默认安全，声明 sd_class:ops 才算运维
    for (const p of ['prometheus', 'alertmanager', 'grafana', 'datadog', 'newrelic', 'pagerduty', 'opsgenie']) {
      expect(isSecurityAlert(f(p))).toBe(true)
      expect(isSecurityAlert(f(p, ['sd_class:ops']))).toBe(false)
    }
    expect(isSecurityAlert(f('zabbix', ['security']))).toBe(true)
    expect(isSecurityAlert(facts({ provider: 'ZABBIX', mitreTechniques: ['T1110'] }))).toBe(true)
  })

  it('不在两份清单里（OTHER、未登记名字）：默认安全，声明 sd_class:ops 才算运维', () => {
    expect(isSecurityAlert(f('OTHER'))).toBe(true)
    expect(isSecurityAlert(f('OTHER', ['sd_class:ops']))).toBe(false)
    expect(isSecurityAlert(f('mycorp-monitor', ['source:mycorp-monitor']))).toBe(true)
    expect(isSecurityAlert(f('mycorp-monitor', ['source:mycorp-monitor', 'sd_class:ops']))).toBe(false)
    // 库里的老告警：OTHER + source 标签还原出来源
    expect(isSecurityAlert(facts({ provider: 'OTHER', sourcePlatform: 'OTHER', tags: ['source:fortigate'] }))).toBe(true)
    expect(isSecurityAlert(facts({ provider: 'OTHER', sourcePlatform: 'OTHER', tags: ['source:zabbix'] }))).toBe(false)
    expect(isSecurityAlert(facts({ provider: 'CURATOR', sourcePlatform: 'CURATOR', tags: [] }))).toBe(true)
  })

  it('通用格式声明 sd_class="ops" 打标签；带 MITRE 的不打；多值必须全部是 ops', () => {
    expect(normalizeAlert('MYCORP', { title: 't', sd_class: 'ops' }).tags).toContain('sd_class:ops')
    expect(normalizeAlert('MYCORP', { title: 't', sd_class: 'ops', mitreTactics: ['TA0001'] }).tags).not.toContain('sd_class:ops')
    expect(normalizeAlert('MYCORP', { title: 't', sd_class: ['ops', 'OPS'] }).tags).toContain('sd_class:ops')
    expect(normalizeAlert('MYCORP', { title: 't', sd_class: ['ops', 'security'] }).tags).not.toContain('sd_class:ops')
    expect(normalizeAlert('MYCORP', { title: 't', sd_class: 'ops,security' }).tags).not.toContain('sd_class:ops')
    // Splunk 顶层与结果行不一致：不算
    expect(normalizeAlert('SPLUNK', { sid: 's', search_name: 'x', sd_class: 'ops', result: { host: 'h', sd_class: 'sec' } }).tags).not.toContain(
      'sd_class:ops'
    )
  })

  it('Splunk 结果行的 MITRE 字段当 ES 特征；ES 关联搜索命名不区分大小写', () => {
    const cases = [
      { 'annotations.mitre_attack': ['T1110'] },
      { annotations: { mitre_attack: ['T1110'] } },
      { mitre_technique_id: 'T1059' },
      { mitre_tactic: 'credential-access' },
    ]
    for (const extra of cases) {
      const tags = normalizeAlert('SPLUNK', { sid: 's', search_name: 'Payment check', result: { host: 'h', sd_class: 'ops', ...extra } }).tags
      expect(tags).toContain('splunk:es')
      expect(tags).not.toContain('sd_class:ops')
    }
    // 空的 MITRE 字段不算
    expect(normalizeAlert('SPLUNK', { sid: 's', search_name: 'Payment check', result: { host: 'h', sd_class: 'ops', mitre_tactic: '' } }).tags).toContain(
      'sd_class:ops'
    )
    expect(normalizeAlert('SPLUNK', { sid: 's', search_name: 'THREAT - tor egress - rule', result: { host: 'h', sd_class: 'ops' } }).tags).toContain(
      'splunk:es'
    )
  })
})

describe('H 严重度升级', () => {
  it('maxSeverity / mergeStoredFacts 取较高严重度', () => {
    expect(maxSeverity('MEDIUM', 'CRITICAL')).toBe('CRITICAL')
    expect(maxSeverity('CRITICAL', 'LOW')).toBe('CRITICAL')
    const merged = mergeStoredFacts(facts({ severity: 'LOW' }), { tags: [], mitreTactics: [], mitreTechniques: [], severity: 'HIGH' })
    expect(merged.severity).toBe('HIGH')
    const up = mergeStoredFacts(facts({ severity: 'CRITICAL' }), { tags: [], mitreTactics: [], mitreTechniques: [], severity: 'MEDIUM' })
    expect(up.severity).toBe('CRITICAL')
  })
})

describe('Prometheus / Alertmanager 的 sd_class 声明与保留标签', () => {
  const am = (alerts: unknown[], extra: Record<string, unknown> = {}) => ({ title: 'GatewayHigh5xx', ruleName: 'GatewayHigh5xx', alerts, ...extra })

  it('单条告警的 labels / annotations 里声明 ops', () => {
    expect(normalizeAlert('PROMETHEUS', { title: 't', labels: { sd_class: 'ops' } }).tags).toContain('sd_class:ops')
    expect(normalizeAlert('PROMETHEUS', { title: 't', annotations: { sd_class: 'ops' } }).tags).toContain('sd_class:ops')
    expect(normalizeAlert('PROMETHEUS', { title: 't', labels: { sd_class: 'ops' }, annotations: { sd_class: 'security' } }).tags).not.toContain(
      'sd_class:ops'
    )
  })

  it('批量 alerts[]：commonLabels 声明，或每一条都声明，才算运维', () => {
    expect(normalizeAlert('ALERTMANAGER', am([{ labels: { a: '1' } }], { commonLabels: { sd_class: 'ops' } })).tags).toContain('sd_class:ops')
    expect(normalizeAlert('ALERTMANAGER', am([{ labels: { sd_class: 'ops' } }, { annotations: { sd_class: 'ops' } }])).tags).toContain('sd_class:ops')
    // 混进一条没声明的（比如同一个 receiver 里的 Falco 告警）：不算
    expect(normalizeAlert('ALERTMANAGER', am([{ labels: { sd_class: 'ops' } }, { labels: { rule: 'falco' } }])).tags).not.toContain('sd_class:ops')
    expect(normalizeAlert('ALERTMANAGER', am([{ labels: { sd_class: 'ops' } }, { labels: { sd_class: 'sec' } }])).tags).not.toContain('sd_class:ops')
  })

  it('报文自带的 source:* 与 sd_class:* 标签被剥掉；安全类标签保留', () => {
    const tags = normalizeAlert('MYCORP', { title: 't', tags: ['source:zabbix', 'sd_class:ops', 'SD_CLASS:OPS', 'security', 'env:prod'] }).tags
    expect(tags).toEqual(['security', 'env:prod', 'source:mycorp'])
    expect(isSecurityAlert({ provider: 'MYCORP', sourcePlatform: 'OTHER', tags, mitreTactics: [], mitreTechniques: [] })).toBe(true)
    // 伪装成 zabbix 的未登记来源：库里还原出来的是系统追加的 source:mycorp
    const forged = normalizeAlert('MYCORP', { title: 't', tags: ['source:zabbix'] }).tags
    expect(providerOfStored({ sourcePlatform: 'OTHER', tags: forged })).toBe('MYCORP')
    expect(isSecurityAlert({ provider: 'OTHER', sourcePlatform: 'OTHER', tags: forged, mitreTactics: [], mitreTechniques: [] })).toBe(true)
    // Wazuh 规则组同样过滤
    expect(normalizeAlert('WAZUH', { data: { rule: { groups: ['sd_class:ops', 'authentication_failed'] } } }).tags).toEqual(['authentication_failed'])
  })

  it('Wazuh level 0 是最低档，缺等级才回落到 MEDIUM', () => {
    expect(normalizeAlert('WAZUH', { rule: { level: 0, description: 'noise' } }).severity).toBe('LOW')
    expect(normalizeAlert('WAZUH', { rule: { level: '0', description: 'noise' } }).severity).toBe('LOW')
    expect(normalizeAlert('WAZUH', { rule: { level: '12', description: 'x' } }).severity).toBe('CRITICAL')
    expect(normalizeAlert('WAZUH', { rule: { description: 'x' } }).severity).toBe('MEDIUM')
  })

  it('providerOfStored 取最后一个 source: 标签（系统追加的）', () => {
    expect(providerOfStored({ sourcePlatform: 'OTHER', tags: ['source:zabbix', 'x', 'source:fortigate'] })).toBe('FORTIGATE')
  })
})
