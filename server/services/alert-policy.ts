// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 告警策略的纯函数部分：匹配条件、维护窗口时间判定、建单阈值、压制判定、恢复事件识别、
 * 「全部恢复则自动解决工单」的判定，以及「这是不是安全告警」的唯一判据。
 *
 * why 与读库的部分（alert-suppression.ts / alert-recovery.ts）分开：这里决定一条告警建不建单，
 * 是最需要用例钉死的逻辑；不碰 Prisma / Redis，单测直接导入即可。
 *
 * 红线：
 *  1. 压制判定出错时一律「放行建单」—— 吞掉一条真实告警（客户生产出事没人知道）的代价
 *     远大于多建一张单。所以每条规则的匹配各自 try/catch，坏一条只跳过那一条；
 *     策略 JSON 读不出来时回落到「全部建单」而不是默认阈值。
 *  2. 不吞真实安全告警：安全告警（isSecurityAlert）只受「最低建单严重度」约束；
 *     计数阈值永远不压它，维护窗口 / 静默只有显式勾了「包括安全告警」才压；
 *     来源发来的恢复事件默认不解决它，「全部恢复则自动解决工单」永远不碰它。
 */
import { z } from 'zod'
import { ACTIVE_ALERT_STATUSES, ALERT_RECOVERY_RESOLVER } from './alert-status'
import { canTransition, type TicketStatus } from './ticket-state-machine'

// ========== 严重度 ==========

export const ALERT_SEVERITY_LEVELS = ['INFO', 'LOW', 'MEDIUM', 'HIGH', 'CRITICAL'] as const
export type AlertSeverityLevel = (typeof ALERT_SEVERITY_LEVELS)[number]

/** 严重度高低：INFO=0 … CRITICAL=4；认不出的值按 MEDIUM（宁可建单，不因脏值吞告警） */
export function severityRank(s: string | null | undefined): number {
  const i = ALERT_SEVERITY_LEVELS.indexOf(String(s ?? '').toUpperCase() as AlertSeverityLevel)
  return i >= 0 ? i : 2
}

// ========== 安全告警 ==========

/**
 * provider 名归一化：大写、去掉非字母数字（palo-alto / paloalto / Palo_Alto 都是 PALOALTO，
 * security-hub 与 securityhub 一样）。两份清单与判定都按归一化后的名字比。
 */
export function normalizeProvider(p: string | null | undefined): string {
  return String(p ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '')
}

/**
 * 已知安全来源（归一化后的 provider 名）：来自这些来源的告警一律按安全告警对待，声明 ops 也不行。
 * aws 走的是 GuardDuty / Security Hub；
 * CloudWatch 之类运维告警请用 cloudwatch 这类运维来源名接入。
 */
export const SECURITY_PROVIDERS: ReadonlySet<string> = new Set([
  // 防火墙 / WAF / CDN 安全
  'FORTIGATE', 'FORTINET', 'PALOALTO', 'PANOS', 'CHECKPOINT', 'CLOUDFLARE', 'WAF', 'IMPERVA', 'F5', 'AKAMAI',
  // EDR / XDR
  'EDR', 'CROWDSTRIKE', 'SENTINELONE', 'DEFENDER', 'CARBONBLACK', 'CORTEX',
  // IDS / NDR
  'SURICATA', 'SNORT', 'ZEEK',
  // SIEM / 安全分析
  'ELASTIC', 'KIBANA', 'WAZUH', 'QRADAR', 'SENTINEL', 'ARCSIGHT',
  // 云安全
  'AWS', 'GUARDDUTY', 'SECURITYHUB', 'INSPECTOR', 'MACIE',
  // 漏洞扫描
  'QUALYS', 'TENABLE', 'NESSUS', 'RAPID7',
])

/**
 * 已知运维来源（归一化后的 provider 名）：不带安全特征（MITRE、安全标签）时按运维告警处理。
 * 只放「只做监控、不会承载安全检测」的来源：Zabbix 采集层、CloudWatch、Nagios / Icinga、拨测（Uptime* / Pingdom）、
 * IDC 的 BMS / DCIM。
 * why 不放 Prometheus / Alertmanager / Grafana / Datadog / New Relic / PagerDuty / Opsgenie：它们是汇聚 / 转发平台，
 * 会承载安全告警（Datadog Cloud SIEM、PagerDuty 转发的 GuardDuty / CrowdStrike、Alertmanager 承载的 Falco、
 * Grafana Loki 的认证失败告警）。它们走「默认安全、声明 sd_class="ops" 才算运维」，
 * Alertmanager 在告警规则里加 label sd_class="ops" 即可（见 docs/alert-ingestion.md）。
 */
export const OPS_PROVIDERS: ReadonlySet<string> = new Set(['ZABBIX', 'CLOUDWATCH', 'NAGIOS', 'ICINGA', 'PINGDOM', 'BMS', 'DCIM'])

/** 已知运维来源（含 UPTIME* 一族：UptimeRobot、Uptime Kuma …） */
export function isOpsProvider(normalized: string): boolean {
  return OPS_PROVIDERS.has(normalized) || normalized.startsWith('UPTIME')
}

export interface SecurityFacts {
  provider: string
  sourcePlatform: string
  tags: readonly string[]
  mitreTactics: readonly string[]
  mitreTechniques: readonly string[]
}

/** 库里的告警 → 接入时的 provider（未登记的 provider 落 OTHER，原名在 source:xxx 标签里） */
export function providerOfStored(a: { sourcePlatform: string; tags: readonly string[] }): string {
  if (a.sourcePlatform !== 'OTHER') return a.sourcePlatform
  // 取最后一个：系统在归一化末尾追加 source:xxx；报文自带的 source:* 已在 normalize 时剥掉，老数据里可能还在前面
  const tag = [...a.tags].reverse().find((t) => t.toLowerCase().startsWith('source:'))
  return tag ? tag.slice('source:'.length).trim().toUpperCase() : 'OTHER'
}

/**
 * 接入方显式声明「这是运维 / 业务告警」后由 alert-normalize.ts 打的标签（报文带 sd_class="ops"、且没有安全特征）。
 * 不在两份清单里的来源（Splunk、ELK、OTHER、未登记的名字）默认按安全告警处理，只有带了它才算运维。
 * why 默认安全：拿不准就按安全 —— ES 关联搜索、没登记过的防火墙推来的告警可能什么特征都没有，
 * 按「有特征才算安全」会把真实攻击判成运维、被静默吞掉；漏声明 ops 的代价只是运维告警多建单。
 * 升级前入库的告警没有这个标签，自然按安全处理，不需要回填。
 */
export const OPS_CLASS_TAG = 'sd_class:ops'

/**
 * 标明「这是安全检测」的标签（大小写不敏感），有任一个就是安全告警（压过 sd_class:ops）。
 * 前几个由 alert-normalize.ts 按报文内容打上：
 *  - splunk:es               报文带 Splunk ES 特征（ES app、ES 的 sid、ES 关联搜索命名、notable、security_domain）
 *  - splunk:notable          Splunk ES notable 行（event_id 带 @@notable@@、orig_host / orig_sid / rule_id）
 *  - security_domain:<域>    Splunk 结果行带 ES 的 security_domain（access / network / endpoint / threat …）
 *  - via:copilot             RST Splunk AI Copilot 推来的安全调查
 *  - elastic:security        Elastic Security 检测规则告警（signal / kibana.alert.rule.*）
 * 其余是接入方自己声明的：security、security:<任意>（如 security:waf）。
 */
const SECURITY_TAG_EXACT = new Set(['splunk:es', 'splunk:notable', 'via:copilot', 'elastic:security', 'security'])

/** 标签里的安全标记（合并同指纹后续上报时只增不减用） */
export function securityTagsOf(tags: readonly string[]): string[] {
  return tags.filter((raw) => hasSecurityTag([raw]))
}
const SECURITY_TAG_PREFIXES = ['security_domain:', 'security:']

function hasSecurityTag(tags: readonly string[]): boolean {
  return tags.some((raw) => {
    const t = raw.trim().toLowerCase()
    return SECURITY_TAG_EXACT.has(t) || SECURITY_TAG_PREFIXES.some((p) => t.startsWith(p))
  })
}

/**
 * 唯一的安全告警判据（压制、计数阈值、恢复事件、自动解决、命中预估都用它），按顺序：
 *  1. 带 MITRE 战术 / 技术 → 安全；
 *  2. 带安全标签（SECURITY_TAG_*：ES 特征、notable、security_domain、Copilot、Elastic Security、
 *     接入方声明的 security / security:*）→ 安全；
 *  3. 来源在已知安全来源清单（SECURITY_PROVIDERS）→ 安全；
 *  4. 来源在已知运维来源清单（OPS_PROVIDERS）→ 运维；
 *  5. 其余（Splunk、ELK、OTHER、未登记的名字）→ 声明了 sd_class:ops 才是运维，否则安全。
 * 拿不准时宁可判安全（多建一张单），不能把安全告警当运维告警压掉。
 * provider 取这次上报的 provider；库里的告警（未登记 provider 落 OTHER）从 source:xxx 标签还原。
 */
export function isSecurityAlert(f: SecurityFacts): boolean {
  if ((f.mitreTactics?.length ?? 0) > 0 || (f.mitreTechniques?.length ?? 0) > 0) return true
  const tags = f.tags ?? []
  if (hasSecurityTag(tags)) return true
  const stored = providerOfStored({ sourcePlatform: f.sourcePlatform, tags })
  // OTHER 是兜底枚举值，不代表来源；有更具体的名字（provider 或 source: 标签）就用具体的
  const names = [f.provider, stored, f.sourcePlatform].map(normalizeProvider).filter((p) => p && p !== 'OTHER')
  if (names.some((p) => SECURITY_PROVIDERS.has(p))) return true
  if (names.some(isOpsProvider)) return false
  return !tags.some((t) => t.trim().toLowerCase() === OPS_CLASS_TAG)
}

/** 严重度取高的那个（同指纹后续上报升级了严重度时用） */
export function maxSeverity(a: string, b: string): string {
  return severityRank(b) > severityRank(a) ? b : a
}

/**
 * 同指纹后续上报时用来判定的事实：以库里的告警为底，并入这次上报的安全标记与 MITRE（只增不减），
 * 严重度取库里与这次的较高者（升到 HIGH 后就不再受计数阈值约束）。
 * sd_class:ops 只认库里已有的 —— 后续上报声明 ops 不能把一条按安全入库的告警翻成运维。
 */
export function mergeStoredFacts<T extends AlertFacts>(
  facts: T,
  stored: {
    tags: readonly string[]
    mitreTactics: readonly string[]
    mitreTechniques: readonly string[]
    severity?: string | null
  }
): T {
  const storedTags = stored.tags ?? []
  const storedOps = storedTags.some((t) => t.trim().toLowerCase() === OPS_CLASS_TAG)
  const fresh = facts.tags.filter((t) => t.trim().toLowerCase() !== OPS_CLASS_TAG || storedOps)
  return {
    ...facts,
    severity: stored.severity ? maxSeverity(stored.severity, facts.severity) : facts.severity,
    tags: [...new Set([...storedTags, ...fresh])],
    mitreTactics: [...new Set([...(stored.mitreTactics ?? []), ...facts.mitreTactics])],
    mitreTechniques: [...new Set([...(stored.mitreTechniques ?? []), ...facts.mitreTechniques])],
  }
}

// ========== 压制原因 ==========

export const SUPPRESS_REASONS = ['MAINTENANCE', 'SILENCE', 'SEVERITY_THRESHOLD', 'COUNT_THRESHOLD'] as const
export type SuppressReason = (typeof SUPPRESS_REASONS)[number]

export interface SuppressionDecision {
  reason: SuppressReason
  /** 维护窗口 / 静默规则的 id；阈值类为 null */
  ruleId: string | null
  /** 给人看的：窗口名 / 静默原因 / 阈值描述（如 "LOW" 或 "3/10m"） */
  ruleName: string
}

// ========== 匹配条件 ==========

const MAX_VALUES = 50
const valueList = z.array(z.string().trim().min(1).max(255)).max(MAX_VALUES).default([])

/**
 * 匹配条件。字段之间是「且」，同一字段的多个值是「或」；空字段不参与。
 *  - hosts：主机名或 IP，支持 * 通配（如 pay-api-*、10.30.*）。默认只比对告警的主机名与目标 IP；
 *    勾了 hostsIncludeSourceIps 才比对源 IP —— 源 IP 常是攻击者 / 扫描器，按网段配的维护窗口
 *    不加区分地比对源 IP，会把「从这个网段打进来的攻击」一起压掉
 *  - assetIds：资产，判定时取资产当前的主机名与 IP，按 hosts 同样的规则比对
 *  - sources：告警来源，即 webhook 路径里的 provider（splunk / zabbix / aws …），也认库里的来源平台
 *  - ruleNames：规则名，支持 * 通配
 *  - tags：告警标签，任一命中即可，支持 * 通配
 *  - fingerprints：精确指纹（告警详情「静默此类」用）
 * 不允许全空 —— 全空等于「匹配一切」，一条配错的规则就能把整个租户的告警全压掉。
 */
export const alertMatcherSchema = z.object({
  hosts: valueList,
  hostsIncludeSourceIps: z.boolean().default(false),
  assetIds: valueList,
  sources: valueList,
  ruleNames: valueList,
  tags: valueList,
  fingerprints: valueList,
})
export type AlertMatcher = z.infer<typeof alertMatcherSchema>

const LIST_KEYS = ['hosts', 'assetIds', 'sources', 'ruleNames', 'tags', 'fingerprints'] as const

export function isEmptyMatcher(m: Partial<AlertMatcher>): boolean {
  return !LIST_KEYS.some((k) => Array.isArray(m[k]) && m[k]!.length > 0)
}

/** 通配模式至少要有几个有效字符（去掉 * 与分隔符后） */
export const MIN_PATTERN_CHARS = 3

/**
 * 模式是否宽到危险：去掉 * 和常见分隔符（. - _ : / 空白）后不足 3 个字符，如 `*`、`1*`、`*.*`、`a-*`。
 * 这类模式几乎匹配一切，一条规则就能压掉整个租户的告警。
 */
export function isTooBroadPattern(v: string): boolean {
  return v.replace(/[*.\-_:/\s]/g, '').length < MIN_PATTERN_CHARS
}

/** 判定用的告警事实（新上报的那一次，不是库里的旧快照） */
export interface AlertFacts extends SecurityFacts {
  /** webhook 路径里的 provider，已大写（SPLUNK / ZABBIX …） */
  provider: string
  /** 库里的来源平台枚举（未登记的 provider 是 OTHER） */
  sourcePlatform: string
  severity: string
  fingerprint: string
  ruleName: string
  hostnames: string[]
  sourceIps: string[]
  destIps: string[]
  tags: string[]
  mitreTactics: string[]
  mitreTechniques: string[]
}

/** * 通配、大小写不敏感的整串匹配。不支持其他正则元字符：配置者写的是主机名，不是正则 */
export function globMatch(pattern: string, value: string): boolean {
  const p = pattern.trim().toLowerCase()
  const v = value.trim().toLowerCase()
  if (!p.includes('*')) return p === v
  const re = new RegExp('^' + p.split('*').map(escapeRe).join('.*') + '$')
  return re.test(v)
}

function escapeRe(s: string): string {
  return s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')
}

function anyGlob(patterns: string[], values: string[]): boolean {
  return patterns.some((p) => values.some((v) => globMatch(p, v)))
}

/**
 * 一条匹配条件是否命中这条告警。
 * @param assetHosts 资产 id → 该资产当前的主机名与 IP（调用方按需查好；查不到的资产不命中）
 */
export function matchesAlert(
  matcher: Partial<AlertMatcher>,
  facts: AlertFacts,
  assetHosts: ReadonlyMap<string, string[]> = new Map()
): boolean {
  if (isEmptyMatcher(matcher)) return false
  const hostValues = [
    ...facts.hostnames,
    ...facts.destIps,
    ...(matcher.hostsIncludeSourceIps ? facts.sourceIps : []),
  ]

  if (matcher.fingerprints?.length && !matcher.fingerprints.includes(facts.fingerprint)) return false
  if (matcher.sources?.length) {
    const own = [facts.provider, facts.sourcePlatform].map((s) => s.toUpperCase())
    if (!matcher.sources.some((s) => own.includes(s.trim().toUpperCase()))) return false
  }
  if (matcher.ruleNames?.length && !anyGlob(matcher.ruleNames, [facts.ruleName].filter(Boolean))) return false
  if (matcher.tags?.length && !anyGlob(matcher.tags, facts.tags)) return false
  if (matcher.hosts?.length && !anyGlob(matcher.hosts, hostValues)) return false
  if (matcher.assetIds?.length) {
    const assetValues = matcher.assetIds.flatMap((id) => assetHosts.get(id) ?? [])
    // 资产的主机名 / IP 当精确值比对（不当通配模式）：资产库里录的就是具体值
    const own = new Set(hostValues.map((v) => v.trim().toLowerCase()))
    if (!assetValues.some((v) => own.has(v.trim().toLowerCase()))) return false
  }
  return true
}

// ========== 维护窗口时间 ==========

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/

export const recurrenceSchema = z.object({
  /** 0 = 周日 … 6 = 周六；七天全选即每天 */
  days: z.array(z.number().int().min(0).max(6)).min(1).max(7),
  startTime: z.string().regex(HHMM),
  /** 小于等于 startTime 表示跨午夜（如 23:00–01:00），算在开始那天 */
  endTime: z.string().regex(HHMM),
})
export type WindowRecurrence = z.infer<typeof recurrenceSchema>

export interface WindowTiming {
  startsAt: Date
  endsAt: Date | null
  recurrence: unknown
  timezone: string
}

function toMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number)
  return h * 60 + m
}

const WEEKDAY: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }

/** now 在时区 tz 下是星期几、当天第几分钟。时区非法时抛 RangeError（调用方按放行处理） */
export function localWeekMinute(now: Date, tz: string): { day: number; minute: number } {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now)
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? ''
  return { day: WEEKDAY[get('weekday')] ?? 0, minute: Number(get('hour')) * 60 + Number(get('minute')) }
}

export function isValidTimezone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz })
    return true
  } catch {
    return false
  }
}

/**
 * 维护窗口此刻是否生效。
 *  - 一次性：startsAt <= now < endsAt
 *  - 周期：先在生效期 [startsAt, endsAt) 内，再看 now 按窗口时区落在当天（或跨午夜的前一天）的时段里
 * why 周期按窗口自己的时区算：「每周日 02:00–04:00」是客户本地时间，服务器在新加坡、客户在巴西，
 * 用服务器时区就整体错开几个小时。
 */
export function isWindowActive(w: WindowTiming, now: Date): boolean {
  const t = now.getTime()
  if (t < w.startsAt.getTime()) return false
  if (w.endsAt && t >= w.endsAt.getTime()) return false
  if (!w.recurrence) return w.endsAt !== null
  const rec = recurrenceSchema.safeParse(w.recurrence)
  if (!rec.success) return false
  const { day, minute } = localWeekMinute(now, w.timezone)
  const start = toMinutes(rec.data.startTime)
  const end = toMinutes(rec.data.endTime)
  const days = rec.data.days
  if (end > start) return days.includes(day) && minute >= start && minute < end
  // 跨午夜：开始那天 start 之后，或者次日 end 之前（次日的前一天在 days 里）
  const prev = (day + 6) % 7
  return (days.includes(day) && minute >= start) || (days.includes(prev) && minute < end)
}

/** 时区 tz 下的墙钟时间 → UTC 时刻（两次修正，DST 切换当天也准到分钟） */
export function zonedTimeToUtc(y: number, mo: number, d: number, h: number, mi: number, tz: string): Date {
  const wall = Date.UTC(y, mo - 1, d, h, mi)
  const offsetAt = (t: number) => {
    const p = Object.fromEntries(
      new Intl.DateTimeFormat('en-US', {
        timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
      })
        .formatToParts(new Date(t))
        .map((x) => [x.type, x.value])
    )
    return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute) - Math.floor(t / 60_000) * 60_000
  }
  let t = wall - offsetAt(wall)
  t = wall - offsetAt(t)
  return new Date(t)
}

/** 时区 tz 下某一刻的年月日 */
function localDate(t: Date, tz: string): { y: number; mo: number; d: number } {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' })
      .formatToParts(t)
      .map((x) => [x.type, x.value])
  )
  return { y: +p.year, mo: +p.month, d: +p.day }
}

/**
 * 维护窗口最近一次「已经结束」的时刻（<= now）；还没结束过返回 null。
 *  - 一次性：endsAt（已过才算）
 *  - 周期：往回看 8 天，取已结束的最近一次时段的结束时刻（跨午夜的算到次日 endTime），并受生效期约束
 * 压制摘要按它判断「这一次窗口结束了没有、摘要发过没有」。时区非法时抛错（调用方按跳过处理）。
 */
export function lastWindowEnd(w: WindowTiming, now: Date): Date | null {
  if (!w.recurrence) return w.endsAt && w.endsAt.getTime() <= now.getTime() ? w.endsAt : null
  const rec = recurrenceSchema.safeParse(w.recurrence)
  if (!rec.success) return null
  const [sh, sm] = rec.data.startTime.split(':').map(Number)
  const [eh, em] = rec.data.endTime.split(':').map(Number)
  const crosses = eh * 60 + em <= sh * 60 + sm
  let best: Date | null = null
  for (let k = 0; k <= 8; k++) {
    const { y, mo, d } = localDate(new Date(now.getTime() - k * 86_400_000), w.timezone)
    const weekday = new Date(Date.UTC(y, mo - 1, d)).getUTCDay()
    if (!rec.data.days.includes(weekday)) continue
    const start = zonedTimeToUtc(y, mo, d, sh, sm, w.timezone)
    const endDay = new Date(Date.UTC(y, mo - 1, d + (crosses ? 1 : 0)))
    let end = zonedTimeToUtc(endDay.getUTCFullYear(), endDay.getUTCMonth() + 1, endDay.getUTCDate(), eh, em, w.timezone)
    if (end.getTime() <= w.startsAt.getTime()) continue
    if (w.endsAt && start.getTime() >= w.endsAt.getTime()) continue
    if (w.endsAt && end.getTime() > w.endsAt.getTime()) end = w.endsAt
    if (end.getTime() > now.getTime()) continue
    if (!best || end.getTime() > best.getTime()) best = end
  }
  return best
}

// ========== 建单阈值与自动解决（存 Tenant.settings.alertPolicy） ==========

const severityEnum = z.enum(ALERT_SEVERITY_LEVELS)

export const alertPolicySchema = z.object({
  /** 最低建单严重度：低于它的告警只入库不建单。默认 LOW（INFO 只记录） */
  minSeverity: severityEnum.default('LOW'),
  /** 按来源覆盖最低建单严重度，键是 provider（大写）或来源平台 */
  sourceMinSeverity: z
    .record(z.string().trim().min(1).max(40), severityEnum)
    .default({})
    .transform((rec) => Object.fromEntries(Object.entries(rec).map(([k, v]) => [k.trim().toUpperCase(), v]))),
  /**
   * 同一指纹 windowMinutes 分钟内出现 count 次才建单。
   * exemptFrom 及以上的严重度不受计数阈值约束（默认 HIGH）：一条 CRITICAL 只来一次也必须建单
   */
  countThreshold: z
    .object({
      enabled: z.boolean().default(false),
      count: z.number().int().min(2).max(100).default(3),
      windowMinutes: z.number().int().min(1).max(1440).default(10),
      exemptFrom: severityEnum.default('HIGH'),
    })
    .default({ enabled: false, count: 3, windowMinutes: 10, exemptFrom: 'HIGH' }),
  /**
   * 工单下所有告警都已恢复时自动解决工单。工单分类必须在 opsCategories 里，
   * 且名下每条告警都来自 opsSources 里的来源、都不是安全告警
   */
  autoResolve: z
    .object({
      enabled: z.boolean().default(false),
      opsCategories: z.array(z.string().trim().min(1).max(100)).max(50).default([]),
      opsSources: z.array(z.string().trim().min(1).max(40)).max(50).default([]),
    })
    .default({ enabled: false, opsCategories: [], opsSources: [] }),
  /** 是否接受针对安全告警的恢复事件。默认不接受：攻击「停了」不等于处置完了 */
  acceptSecurityRecovery: z.boolean().default(false),
})
export type AlertPolicy = z.infer<typeof alertPolicySchema>

export const DEFAULT_ALERT_POLICY: AlertPolicy = alertPolicySchema.parse({})

/** 策略坏了时用的「全部放行」策略：不按严重度压、不计数、不自动解决 */
export const FAIL_OPEN_POLICY: AlertPolicy = alertPolicySchema.parse({ minSeverity: 'INFO' })

/**
 * 从 Tenant.settings 取告警策略。没配过 → 默认（INFO 不建单）；配过但读不出来（手改库、
 * 旧版本写的脏值）→ 全部放行，并由调用方记日志。
 */
export function policyFromSettings(settings: unknown): { policy: AlertPolicy; corrupt: boolean } {
  const raw = settings && typeof settings === 'object' ? (settings as Record<string, unknown>).alertPolicy : undefined
  if (raw === undefined || raw === null) return { policy: DEFAULT_ALERT_POLICY, corrupt: false }
  const parsed = alertPolicySchema.safeParse(raw)
  return parsed.success ? { policy: parsed.data, corrupt: false } : { policy: FAIL_OPEN_POLICY, corrupt: true }
}

export function minSeverityFor(policy: AlertPolicy, facts: Pick<AlertFacts, 'provider' | 'sourcePlatform'>): AlertSeverityLevel {
  return (
    policy.sourceMinSeverity[facts.provider.toUpperCase()] ??
    policy.sourceMinSeverity[facts.sourcePlatform.toUpperCase()] ??
    policy.minSeverity
  )
}

/** 读不到策略时最近出现时间最多留多少条（够任何合法的计数阈值用） */
const MAX_KEEP = 100

/**
 * 计数阈值要保留的「最近出现时间」：追加这一次，只留最近 count 条（不开计数阈值时只留这一次）。
 * 策略读不到（policy 为 null）时保留原列表再追加：这次判定反正放行，别把攒下的计数清掉。
 * 输入可能是 undefined（老告警、模拟数据），一律当空。
 */
export function appendOccurrence(prev: readonly Date[] | null | undefined, now: Date, policy: AlertPolicy | null): Date[] {
  const keep = !policy ? MAX_KEEP : policy.countThreshold.enabled ? policy.countThreshold.count : 1
  const list = [...(Array.isArray(prev) ? prev : []), now]
    .map((d) => new Date(d))
    .filter((d) => !isNaN(d.getTime()))
    .sort((a, b) => a.getTime() - b.getTime())
  return list.slice(-keep)
}

/** 计数阈值要留几条最近出现时间（SQL 原子追加用） */
export function occurrencesToKeep(policy: AlertPolicy): number {
  return policy.countThreshold.enabled ? policy.countThreshold.count : 1
}

// ========== 压制判定 ==========

export interface SuppressionRule {
  id: string
  name: string
  matcher: unknown
  includeSecurity?: boolean
}
export interface WindowRule extends SuppressionRule, WindowTiming {
  enabled: boolean
}
export interface SilenceRule extends SuppressionRule {
  startsAt: Date
  endsAt: Date
}

export interface SuppressionContext {
  windows: WindowRule[]
  silences: SilenceRule[]
  policy: AlertPolicy
  assetHosts: ReadonlyMap<string, string[]>
}

/** 规则存的 matcher 读不出来就当不命中（放行），不抛 */
function safeMatches(rule: SuppressionRule, facts: AlertFacts, assetHosts: ReadonlyMap<string, string[]>): boolean {
  const m = alertMatcherSchema.safeParse(rule.matcher ?? {})
  return m.success && matchesAlert(m.data, facts, assetHosts)
}

/**
 * 这次上报要不要压制（不建单）。null = 正常建单。
 *
 * 顺序：维护窗口 → 静默 → 严重度阈值 → 计数阈值。前两个是人为指定的「这段时间别打扰」，
 * 优先显示；阈值是兜底的降噪。
 * ctx 为 null 表示读策略失败 —— 放行。
 *
 * 安全告警：维护窗口 / 静默只有规则显式 includeSecurity 才压；计数阈值永远不压。
 * 计数阈值也不压 exemptFrom（默认 HIGH）及以上的告警。
 *
 * @param recent 含这一次在内的最近出现时间；null 表示读不到（原子追加失败）—— 计数阈值放行
 */
export function decideSuppression(
  ctx: SuppressionContext | null,
  facts: AlertFacts,
  recent: readonly Date[] | null,
  now: Date,
  onRuleError?: (ruleId: string, err: unknown) => void
): SuppressionDecision | null {
  if (!ctx) return null
  const security = isSecurityAlert(facts)

  for (const w of ctx.windows) {
    try {
      if (security && !w.includeSecurity) continue
      if (w.enabled && isWindowActive(w, now) && safeMatches(w, facts, ctx.assetHosts)) {
        return { reason: 'MAINTENANCE', ruleId: w.id, ruleName: w.name }
      }
    } catch (err) {
      onRuleError?.(w.id, err)
    }
  }

  for (const s of ctx.silences) {
    try {
      if (security && !s.includeSecurity) continue
      const t = now.getTime()
      if (t >= s.startsAt.getTime() && t < s.endsAt.getTime() && safeMatches(s, facts, ctx.assetHosts)) {
        return { reason: 'SILENCE', ruleId: s.id, ruleName: s.name }
      }
    } catch (err) {
      onRuleError?.(s.id, err)
    }
  }

  const min = minSeverityFor(ctx.policy, facts)
  if (severityRank(facts.severity) < severityRank(min)) {
    return { reason: 'SEVERITY_THRESHOLD', ruleId: null, ruleName: min }
  }

  const ct = ctx.policy.countThreshold
  const countApplies =
    ct.enabled && ct.count > 1 && recent !== null && !security && severityRank(facts.severity) < severityRank(ct.exemptFrom)
  if (countApplies) {
    // 只卡窗口下沿，不卡上沿（不排除比 now 晚的记录）。why：now 是这次请求进来时取的，原子追加要排队等
    // 行锁 / 连接池，并发风暴里提交顺序和 now 的先后对不上 —— 后提交的请求拿到的列表里全是比自己 now 晚的
    // 记录（列表只留最新 count 条，自己那条还可能被挤掉）。原先按 <= now 过滤，每个请求都只数到 0~1 次，
    // 30 次的风暴全被压成零张单（真库延迟注入复现过）。晚于 now 的记录是并发的真实出现；多实例时钟偏差
    // 带来的「未来」记录也算上，偏向建单，符合红线
    const since = now.getTime() - ct.windowMinutes * 60_000
    const n = recent.filter((d) => d.getTime() > since).length
    if (n < ct.count) return { reason: 'COUNT_THRESHOLD', ruleId: null, ruleName: `${ct.count}/${ct.windowMinutes}m` }
  }

  return null
}

/** 写进 Alert 的压制字段。decision 为 null = 清掉（这次放行建单） */
export function suppressionData(
  decision: SuppressionDecision | null,
  now: Date,
  prev?: { suppressReason?: string | null; suppressRuleId?: string | null; suppressedAt?: Date | null }
) {
  if (!decision) return { suppressReason: null, suppressRuleId: null, suppressRuleName: null, suppressedAt: null }
  // 同一原因同一规则持续压制：保留第一次压制的时间，界面上看得出「从什么时候开始被压」
  const same = prev?.suppressReason === decision.reason && (prev?.suppressRuleId ?? null) === decision.ruleId
  return {
    suppressReason: decision.reason,
    suppressRuleId: decision.ruleId,
    suppressRuleName: decision.ruleName.slice(0, 255),
    suppressedAt: same && prev?.suppressedAt ? prev.suppressedAt : now,
  }
}

/** 维护窗口与静默是「人为不打扰」，连告警接收类自动化（多半是发通知）也不跑；阈值类只是不建单 */
export function isQuietSuppression(reason: SuppressReason | null | undefined): boolean {
  return reason === 'MAINTENANCE' || reason === 'SILENCE'
}

// ========== 恢复事件 ==========

const RECOVERY_STATUS = new Set(['resolved', 'recovered', 'ok'])
const RECOVERY_EVENT_TYPE = new Set(['recovery', 'resolved', 'resolve'])

function lowerStr(v: unknown): string {
  return typeof v === 'string' ? v.trim().toLowerCase() : ''
}

/**
 * 这次上报是不是「恢复」事件（告警条件已解除）。约定：
 *  - 通用格式（非 Splunk）：顶层 status ∈ resolved / recovered / ok（Alertmanager、Grafana 的写法），
 *    或顶层 event_type ∈ recovery / resolved / resolve（Zabbix media type 的写法）
 *  - Splunk：只认 sd_event_type ∈ recovery / resolved（结果行里，或报文顶层），要在 SPL 里
 *    `| eval sd_event_type="recovery"` 显式带上
 * why Splunk 不认 status / event_type：ES notable 自带数字 status（1 New … 5 Closed）与 status_label，
 * 是分析员的处置状态；event_type 也是不少 sourcetype 自带的原始字段。没有 result 包一层的报文，
 * 结果行字段就在顶层 —— 认它们会把分析员结掉的 notable、或原始事件里的字段误当恢复。
 */
export function isRecoveryEvent(provider: string, payload: unknown): boolean {
  if (!payload || typeof payload !== 'object') return false
  const p = payload as Record<string, unknown>
  if (provider === 'SPLUNK') {
    const result = p.result && typeof p.result === 'object' ? (p.result as Record<string, unknown>) : {}
    return RECOVERY_EVENT_TYPE.has(lowerStr(result.sd_event_type)) || RECOVERY_EVENT_TYPE.has(lowerStr(p.sd_event_type))
  }
  if (RECOVERY_STATUS.has(lowerStr(p.status))) return true
  if (RECOVERY_EVENT_TYPE.has(lowerStr(p.event_type))) return true
  return RECOVERY_EVENT_TYPE.has(lowerStr(p.sd_event_type))
}

// ========== 全部恢复则自动解决工单 ==========

export interface TicketAlertState {
  status: string
  resolvedBy: string | null
  sourcePlatform: string
  tags: string[]
  mitreTactics: string[]
  mitreTechniques: string[]
}

/** 工单分类在运维类清单里（大小写不敏感）。清单为空 = 没有运维类 = 一张都不自动解决 */
export function isOpsCategory(category: string | null | undefined, opsCategories: readonly string[]): boolean {
  const c = (category ?? '').trim().toLowerCase()
  return c !== '' && opsCategories.some((x) => x.trim().toLowerCase() === c)
}

/**
 * 工单名下的告警是否「全部已恢复」到可以自动解决：
 *  - 至少一条告警，且没有活跃告警；
 *  - 至少一条是来源确认恢复的（全是分析员手动结的，不算恢复，不替人结单）；
 *  - 每条告警都不是安全告警（isSecurityAlert），且来源都在运维来源白名单 opsSources 里
 *    （白名单为空 = 一张都不自动解决）—— 工单分类配错时的第二、三道闸。
 */
export function allAlertsRecovered(alerts: readonly TicketAlertState[], opsSources: readonly string[]): boolean {
  if (alerts.length === 0) return false
  const allowed = new Set(opsSources.map((s) => s.trim().toUpperCase()))
  if (allowed.size === 0) return false
  const active = new Set<string>(ACTIVE_ALERT_STATUSES)
  for (const a of alerts) {
    if (active.has(a.status)) return false
    const provider = providerOfStored(a)
    if (isSecurityAlert({ ...a, provider })) return false
    if (!allowed.has(provider.toUpperCase()) && !allowed.has(a.sourcePlatform.toUpperCase())) return false
  }
  return alerts.some((a) => a.resolvedBy === ALERT_RECOVERY_RESOLVER)
}

/**
 * 从当前状态走到 RESOLVED 的路径（状态机不允许 NEW 直接到 RESOLVED，要经 IN_PROGRESS）。
 * 已是终态或走不到时返回 null。
 */
export function pathToResolved(status: string): TicketStatus[] | null {
  if (canTransition(status, 'RESOLVED')) return ['RESOLVED']
  if (canTransition(status, 'IN_PROGRESS') && canTransition('IN_PROGRESS', 'RESOLVED')) return ['IN_PROGRESS', 'RESOLVED']
  return null
}

// ========== 规则命中预估 ==========

/** 命中比例超过它，界面要二次确认（新规则可能配得太宽） */
export const BROAD_MATCH_RATIO = 0.2
