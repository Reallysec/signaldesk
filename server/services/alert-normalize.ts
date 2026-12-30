// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 告警归一化 —— 把各监控/SIEM 平台的上报格式收敛成一组统一字段。
 *
 * why 单独成服务：这是纯函数业务逻辑，放在路由文件里就只能连着 Redis/Prisma 一起
 * 导入才能测（server/lib/queue.ts 在模块加载时就建 Redis 连接）。而 default 分支的
 * 通用格式是对外契约 —— 外部采集层（Zabbix media type 等）按它推送，字段名改了
 * 对方就静默丢数据，必须有用例守着。
 */
import { createHash, randomUUID } from 'crypto'
import { isIP } from 'net'
import { deriveCorrelation, stableFingerprint } from './alert-correlation'
import { serverLang, type Lang } from '../lib/locale'

/**
 * 来源没给编号时自己生成。
 * why 不能只用毫秒时间戳：编号进唯一约束，同一毫秒到达的两条会撞号，后一条被当成重投，
 * 回 200 却没入库 —— 一批主机同时失联时大部分告警就这么丢了。
 */
const generatedAlertId = (prefix: string) => `${prefix}-${Date.now()}-${randomUUID().slice(0, 8)}`

/** 一条 ELK 命中（_source）里的实体 */
const elkHitEntities = (hit: any) => ({
  sourceIps: extractArray(hit?.source?.ip || hit?.src_ip),
  destIps: extractArray(hit?.destination?.ip || hit?.dest_ip),
  usernames: extractArray(hit?.user?.name),
  hostnames: extractArray(hit?.host?.name),
})

/** 一份 ELK 报文涉及的全部主实体（主机名优先，没有退到 IP / 用户），去重；一次执行可能命中多台主机 */
export function elkEntities(payload: any): string[] {
  const keys = elkSources(payload).map((s) => deriveCorrelation(elkHitEntities(s))?.key)
  return [...new Set(keys.filter((k): k is string => !!k))]
}

/**
 * 全部命中的 _source。Watcher 用 foreach 逐条发送时，ctx.payload 直接就是单条命中，没有 hits 这一层；
 * 都没有时，报文（或 ctx）本身就是事件
 */
function elkSources(payload: any): any[] {
  const ctx = payload?.ctx || payload
  const hits = ctx?.payload?.hits?.hits
  const sources = (Array.isArray(hits) ? hits : [ctx?.payload]).map((h: any) => h?._source).filter(Boolean)
  return sources.length ? sources : [ctx]
}

/** 已知不含主机信息的字段（Watcher 自带的执行信息、恢复与分类标记） */
const ELK_HOSTLESS_KEYS = new Set([
  'watch_id', 'id', 'execution_time', 'trigger', 'metadata', 'severity', 'status', 'event_type', 'sd_event_type',
  'sd_class', 'ctx', 'payload',
])

/**
 * 能确定这份 ELK 报文不带任何主机：只有已知字段，且查询没有命中。
 * why 用白名单：不带主机的恢复会关掉整个 watch 的告警。报文是用户自己写的模板，主机可能放在我们不认识的
 * 字段里（host、agent.name…），认不出就当「没有主机」会把还在告警的其他主机一起关掉
 */
export function isElkHostless(payload: any): boolean {
  const known = (o: any) => Object.keys(o ?? {}).every((k) => ELK_HOSTLESS_KEYS.has(k))
  const ctx = payload?.ctx || payload
  const hits = ctx?.payload?.hits?.hits
  return known(payload) && known(ctx) && (ctx?.payload === undefined || (Array.isArray(hits) && hits.length === 0))
}

/** 某个 watch 在某个实体上的指纹。分隔符用 ::，不带主机的恢复事件要按「watch_id::」找回名下告警 */
export const elkFingerprint = (watchId: string, entity: string) => `${watchId}::${entity}`.slice(0, 255)

/** 描述与时间线里最多列出的实体数，完整内容在原始报文里 */
const ENTITY_LIST_MAX = 50
export const listEntities = (names: string[]) =>
  names.slice(0, ENTITY_LIST_MAX).join(', ') + (names.length > ENTITY_LIST_MAX ? ' …' : '')
/** 告警描述最前面的对象名单；工单描述里要剥掉它、改成转义过的列表行 */
const entitiesPrefix = (names: string[]) => (names.length > 1 ? `[${names.length}] ${listEntities(names)}\n\n` : '')

export function normalizeAlert(provider: string, payload: any) {
  const base = {
    provider,
    alertId: '',
    externalAlertId: '',
    title: 'Untitled Alert',
    description: '',
    severity: 'MEDIUM',
    fingerprint: '',
    sourceIps: [] as string[],
    destIps: [] as string[],
    usernames: [] as string[],
    hostnames: [] as string[],
    ruleName: '',
    mitreTactics: [] as string[],
    mitreTechniques: [] as string[],
    tags: [] as string[],
    category: '',
    alertTime: new Date(),
    /** Copilot 推来的调查报告（已截到 REPORT_MAX）；工单描述要把它放最前面 */
    report: '',
    /** 这次上报对应的 Splunk 引用（sid / notable event_id），ES 回写与认领按它找 notable */
    siemRef: null as SiemRef | null,
    /** 回源平台查原始结果的链接（Splunk results_link）；工单描述把它做成可点的链接 */
    externalLink: '',
    /** 一份报文涉及的全部对象（目前只有 ELK，多于一个时才填） */
    affected: [] as string[],
  }

  switch (provider) {
    case 'SPLUNK': {
      // Splunk Alert Actions 格式：{ sid, search_name, results_link, result: {...} }
      // sid 在顶层而不在 result 里；result 里也找一下是兼容手工拼的报文。
      const result = payload.result || payload
      const sid = payload.sid || result.sid
      // 同一次搜索的多行结果共享同一个 sid，而 alertId 与 externalAlertId 各自进唯一约束
      // ((tenantId, alertId) 与 (tenantId, externalAlertId, sourcePlatform)) —— 只用 sid
      // 会让同批第二条起全部撞约束。拼上结果内容的哈希：同一行重投得到同一个 ID，不同行
      // 各自独立；sid 仍是前缀，回查 Splunk 用它（results_link 里也带着）。
      base.alertId = sid ? `${sid}-${shortHash(JSON.stringify(result))}` : generatedAlertId('SPL')
      base.externalAlertId = base.alertId
      // 结果行本身是一条 notable（Incident Review 里对 notable 执行响应动作 / `| sendalert`，
      // 以及 Copilot 推送）：行里的 host 是 ES 搜索头本身，真实主机在 orig_host（ES 写 notable
      // 时把原事件的 host 改名成 orig_host）。按 host 取实体会把所有 notable 并成一条告警（联调实测）。
      // 关联搜索的告警动作发来的是规则结果行，没有这些字段，照旧用 host。
      const notableRow = isNotableRow(result)
      // 规则名：notable 行的 search_name 常是「Manual Finding Event - Rule」这类通用名，rule_name
      // 才是规则本身。ES 对 notable 手动执行响应动作（及 | sendalert）时外层没有 search_name
      const ruleName = notableRow
        ? str(result.rule_name) || str(result.rule_title) || str(payload.search_name) || str(result.search_name)
        : payload.search_name || result.search_name || result.rule_name || ''
      // 标题：notable 行优先 rule_title（Incident Review 里显示的标题，已代入实体）
      base.title = (notableRow && str(result.rule_title)) || ruleName || result.source || 'Splunk Alert'
      // RST Splunk AI Copilot 推过来的工单带一份调查报告（Markdown）：它比原始事件更有用，
      // 放在描述最前面；原始事件附在后面备查
      const raw = result._raw || JSON.stringify(result, null, 2)
      const report = typeof payload.report === 'string' ? payload.report.trim().slice(0, REPORT_MAX) : ''
      base.report = report
      base.description = report ? `${report}\n\n---\n\n${raw}` : raw
      if (payload.source === 'copilot') base.tags.push('via:copilot')
      // results_link 是回 Splunk 查原始结果的唯一入口，Alert 上没有专门的列，附在描述末尾
      if (payload.results_link) {
        base.externalLink = String(payload.results_link)
        base.description += `\n\nSplunk: ${base.externalLink}`
      }
      // ES 的 urgency 是 severity 叠加资产优先级后的结果，分析员看的就是它，优先于 severity
      base.severity = mapSplunkSeverity(result.urgency || payload.severity || result.severity)
      // 不再拿 search_name 当指纹：一条 ES 关联规则一次常命中几十台主机，按规则名去重会把
      // 它们全并成一条告警，后面的主机只剩计数。留空交给下面的 stableFingerprint（规则名 + 主实体）。
      base.sourceIps = extractArray(result.src_ip || result.src)
      base.destIps = extractArray(result.dest_ip || result.dest)
      base.usernames = extractArray(result.user)
      base.hostnames = notableRow ? notableHosts(result) : extractArray(result.host)
      // ES 风险类 notable（Risk - ... Threshold Exceeded）只带 risk_object，没有 src/dest/user，
      // 不映射的话工单上看不到是哪个资产，也无法按实体去重与归并
      if (result.risk_object) {
        const objs = extractArray(result.risk_object)
        if (result.risk_object_type === 'user') base.usernames.push(...objs)
        else {
          base.sourceIps.push(...objs.filter((o) => isIP(o)))
          base.hostnames.push(...objs.filter((o) => !isIP(o)))
        }
      }
      base.ruleName = ruleName
      // 分类：结果行的 security_domain（notable 行）优先；其次插件从 ES 关联搜索配置带来的顶层
      // security_domain（关联搜索的结果行不带域，见插件 es_security_domain）。插件报文（带 result）时
      // 顶层这个只用于分类、不进 classifySplunk：安全 / 运维判定照旧只看结果行与 ES 特征。
      // 报文不带 result 时 result 就是报文本身，顶层字段即结果行字段，按结果行的规则参与判定（原有行为）
      base.category =
        result.security_domain || str(payload.security_domain).slice(0, SECURITY_DOMAIN_MAX) || result.source || ''
      // 安全 / 运维的标记（alert-policy.ts isSecurityAlert 认这些标签）。Splunk 默认按安全告警处理，
      // 只有报文显式声明 sd_class="ops"、且没有任何 ES 特征时才打 sd_class:ops（见 classifySplunk）。
      // 记成标签而不是只在内存里判：入库后恢复事件、自动解决、命中预估都要从库里的告警再判一次
      base.tags.push(...classifySplunk(payload, result, notableRow))
      if (result._time) {
        // Splunk _time 可能是 epoch seconds（如 "1775208223.859"）或 ISO 字符串
        const t = Number(result._time)
        base.alertTime = !isNaN(t) && t > 1e9 ? new Date(t * 1000) : new Date(result._time)
      }
      base.siemRef = splunkSiemRef(payload, isNaN(base.alertTime.getTime()) ? new Date() : base.alertTime)
      break
    }

    case 'ELK':
    case 'ELASTICSEARCH': {
      // Elasticsearch Watcher / Kibana Alert 格式
      const ctx = payload.ctx || payload
      const hit = elkSources(payload)[0]
      // watch_id 是规则号，每次触发都一样，不能单独当编号：告警处置后同一 watch 再触发，会撞唯一约束、
      // 被当成重投丢掉。报文是用户自己写的模板，带了执行时间才能用内容哈希区分「重投」和「又触发一次」；
      // 没带时两者内容一样，用随机串 —— 宁可重复，不能丢告警。
      // 不认 ctx.id：ctx 可能直接放事件文档，那里的 id 是固定的实体编号
      const executed = ctx.execution_time || ctx.trigger?.triggered_time || payload.execution_time
      base.alertId = !payload.watch_id
        ? payload.id || generatedAlertId('ELK')
        : executed
          ? `${payload.watch_id}-${shortHash(JSON.stringify(payload))}`
          : generatedAlertId(payload.watch_id)
      base.externalAlertId = base.alertId
      base.title = payload.metadata?.name || ctx.watch_id || 'Elasticsearch Alert'
      base.description = payload.metadata?.description || JSON.stringify(hit, null, 2)
      base.severity = mapGenericSeverity(payload.severity || payload.metadata?.severity)
      // 只涉及一台主机的按「规则 + 主机」合并，否则后面的主机只剩计数。一份报文带多台的仍按规则合并：
      // 命中名单每次都可能变，按名单算指纹会每次都建新单；全部主机列在描述里，后来新增的写进工单时间线。
      // hostnames 仍只放第一台：维护窗口是任一主机命中就整条压制，全放进去会连累没在维护的主机
      const entities = elkEntities(payload)
      base.fingerprint = !payload.watch_id
        ? ''
        : entities.length === 1
          ? elkFingerprint(payload.watch_id, entities[0])
          : String(payload.watch_id)
      if (entities.length > 1) {
        base.affected = entities
        base.description = entitiesPrefix(entities) + base.description
      }
      // 取第一条带实体的命中：第一条可能没有主机，照它取会和指纹里的主机对不上
      Object.assign(base, elkHitEntities(elkSources(payload).find((s) => deriveCorrelation(elkHitEntities(s))) ?? hit))
      base.ruleName = payload.metadata?.name || ''
      // 与 Splunk 同一套：ELK 默认按安全告警处理；Elastic Security 检测规则（signal / kibana.alert.rule.*）
      // 一定是安全；普通 Watcher 运维告警要在报文里声明 sd_class="ops" 才算运维（见 alert-policy.ts isSecurityAlert）
      const elasticSecurity = Boolean(
        hit?.signal || hit?.['kibana.alert.rule.uuid'] || hit?.kibana?.alert?.rule || payload['kibana.alert.rule.uuid']
      )
      if (elasticSecurity) base.tags.push('elastic:security')
      else if (declaresOps(payload, ctx, hit)) base.tags.push(OPS_CLASS_TAG)
      if (hit?.['@timestamp']) base.alertTime = new Date(hit['@timestamp'])
      break
    }

    case 'WAZUH': {
      // Wazuh Alert 格式
      // 原生告警顶层就有 rule，同级的 data 是解码出的字段（srcip 等），不是外层包装；
      // 只有顶层没有 rule 时，才当作外面多包了一层 data
      const data = payload.rule ? payload : payload.data || payload
      // Wazuh 的 id 是「秒.日志偏移」，只在单台管理节点内唯一；拼内容哈希，多节点不撞号、重投仍相同
      base.alertId = data.id ? `${data.id}-${shortHash(JSON.stringify(data))}` : generatedAlertId('WAZ')
      base.externalAlertId = base.alertId
      base.title = data.rule?.description || 'Wazuh Alert'
      base.description = JSON.stringify(data, null, 2)
      base.severity = mapWazuhLevel(data.rule?.level)
      base.sourceIps = extractArray(data.data?.srcip || data.srcip)
      base.destIps = extractArray(data.data?.dstip || data.dstip)
      base.usernames = extractArray(data.data?.srcuser || data.data?.dstuser)
      base.hostnames = extractArray(data.agent?.name)
      base.ruleName = data.rule?.description || ''
      // 指纹要带主实体：只用规则号的话，几台主机触发同一条规则会并成一条告警，后面的主机只剩计数
      if (data.rule?.id) {
        base.fingerprint = `wazuh-${data.rule.id}-${deriveCorrelation(base)?.key ?? ''}`.slice(0, 255)
      }
      base.mitreTactics = extractArray(data.rule?.mitre?.tactic)
      base.mitreTechniques = extractArray(data.rule?.mitre?.id)
      base.tags = externalTags(data.rule?.groups)
      base.category = data.rule?.groups?.[0] || ''
      if (data.timestamp) base.alertTime = new Date(data.timestamp)
      break
    }

    default: {
      // 通用格式 — 直接使用 payload 字段
      base.alertId = payload.alertId || payload.id || generatedAlertId('ALT')
      base.externalAlertId = payload.externalAlertId || base.alertId
      base.title = payload.title || payload.name || 'Alert'
      base.description = payload.description || payload.message || JSON.stringify(payload, null, 2)
      base.severity = mapGenericSeverity(payload.severity || payload.priority)
      base.fingerprint = payload.fingerprint || ''
      base.sourceIps = extractArray(payload.sourceIps || payload.src_ip)
      base.destIps = extractArray(payload.destIps || payload.dest_ip)
      base.usernames = extractArray(payload.usernames || payload.user)
      base.hostnames = extractArray(payload.hostnames || payload.host)
      base.ruleName = payload.ruleName || payload.rule_name || ''
      base.mitreTactics = extractArray(payload.mitreTactics)
      base.mitreTechniques = extractArray(payload.mitreTechniques)
      base.tags = externalTags(payload.tags)
      base.category = payload.category || ''
      if (payload.alertTime || payload.timestamp) {
        base.alertTime = new Date(payload.alertTime || payload.timestamp)
      }
      // 未登记 / OTHER 来源默认按安全告警处理（alert-policy.ts isSecurityAlert），声明 sd_class="ops" 才算运维；
      // 带 MITRE 的声明了也不算
      if (!base.mitreTactics.length && !base.mitreTechniques.length && declaresOpsGeneric(payload)) base.tags.push(OPS_CLASS_TAG)
      break
    }
  }

  // 未登记的 provider（zabbix / bms / …）在库里归到 OTHER（见 toSourcePlatform），
  // 原名记成标签，按来源筛选与排查时还认得出是谁送来的
  if (toSourcePlatform(provider) === 'OTHER' && provider !== 'OTHER') {
    base.tags.push(`source:${provider.toLowerCase()}`)
  }

  // 如果 provider 没给 fingerprint，用稳定字段（规则名+主实体）生成，
  // 剔除易变的 title 噪声，避免动态标题让每条告警指纹都唯一、精确去重失效。
  if (!base.fingerprint) {
    base.fingerprint = stableFingerprint(base)
  }

  // 防御 Invalid Date
  if (isNaN(base.alertTime.getTime())) {
    base.alertTime = new Date()
  }

  return base
}

/**
 * provider（URL 里的名字，已大写）→ Alert.sourcePlatform 枚举。
 *
 * why：接入文档承诺 provider「随便填」（zabbix / bms / dcim…），但 sourcePlatform 是
 * 只有五个值的枚举，原样写入会让 Prisma 拒绝、整条告警 500 —— 按文档接入的采集层
 * 永远建不了单。不认识的一律落 OTHER，原名由 normalizeAlert 记进 tags。
 */
export type SourcePlatform = 'SPLUNK' | 'ELK' | 'CURATOR' | 'WAZUH' | 'OTHER'

export function toSourcePlatform(provider: string): SourcePlatform {
  switch (provider) {
    case 'SPLUNK':
    case 'WAZUH':
    case 'CURATOR':
    case 'ELK':
      return provider
    case 'ELASTICSEARCH':
      return 'ELK'
    default:
      return 'OTHER'
  }
}

// —— 严重度映射 ——

/**
 * Splunk 告警严重度 → AlertSeverity。
 *
 * why 不走通用表：通用表里 "1" 是 CRITICAL（P1 惯例），而 Splunk 的 alert.severity 是
 * 1 debug / 2 info / 3 warn / 4 error / 5 severe / 6 fatal，1 恰恰最低 —— 走通用表会把
 * 最不重要的告警升成 P1 工单。按 Splunk Web 的标签（Info/Low/Medium/High/Critical，默认 3 = Medium）
 * 对齐：1→INFO、2→LOW、3→MEDIUM、4→HIGH、5/6→CRITICAL，超界的数夹到两端。
 * 字符串 P1..P5 是工单优先级写法（Copilot / 手工拼报文常这么填），单独认。
 * ES urgency（informational/low/medium/high/critical）等文字仍走通用表，调用方的
 * urgency 优先顺序不变。
 */
export function mapSplunkSeverity(s: string | number | undefined): string {
  const text = typeof s === 'string' ? s.trim() : s
  const n = typeof text === 'number' ? text : text !== undefined && /^\d+(\.\d+)?$/.test(text) ? Number(text) : NaN
  if (Number.isFinite(n)) {
    const level = Math.round(n)
    if (level <= 1) return 'INFO'
    if (level === 2) return 'LOW'
    if (level === 3) return 'MEDIUM'
    if (level === 4) return 'HIGH'
    return 'CRITICAL'
  }
  const p = typeof text === 'string' ? /^P([1-5])$/i.exec(text) : null
  if (p) return (['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'INFO'] as const)[Number(p[1]) - 1]
  return mapGenericSeverity(typeof text === 'string' ? text : undefined)
}

function mapWazuhLevel(level: unknown): string {
  // level 0 是 Wazuh 的最低档，不能当成「没给等级」。JSON 里的数字有时是字符串。
  const n = typeof level === 'number'
    ? level
    : typeof level === 'string' && level.trim() !== ''
      ? Number(level)
      : Number.NaN
  if (!Number.isFinite(n)) return 'MEDIUM'
  if (n >= 12) return 'CRITICAL'
  if (n >= 8) return 'HIGH'
  if (n >= 4) return 'MEDIUM'
  return 'LOW'
}

function mapGenericSeverity(s: string | undefined): string {
  if (!s) return 'MEDIUM'
  const upper = String(s).toUpperCase()
  if (['CRITICAL', 'FATAL', 'EMERGENCY', '1'].includes(upper)) return 'CRITICAL'
  if (['HIGH', 'ERROR', 'MAJOR', '2'].includes(upper)) return 'HIGH'
  if (['MEDIUM', 'WARNING', 'MODERATE', '3'].includes(upper)) return 'MEDIUM'
  if (['LOW', 'MINOR', '4'].includes(upper)) return 'LOW'
  if (['INFO', 'INFORMATIONAL', '5'].includes(upper)) return 'INFO'
  return 'MEDIUM'
}

// —— Splunk notable 行 / notable 引用 / 工单描述 ——

/** Copilot 调查报告的上限（告警描述与工单描述共用） */
export const REPORT_MAX = 20_000

/** 报文顶层 security_domain 的长度上限：ES 的域都是 access / network 这类短词，外来长串截断 */
const SECURITY_DOMAIN_MAX = 64

/**
 * 一条告警能对上的 Splunk notable 引用。同规则同主机的重复触发会去重进同一条告警，
 * 每次触发的 sid（及 notable 的 event_id）都不同 —— 只记第一次的话，后面触发生成的
 * notable 永远不会被认领、回写（联调实测）。所以每次上报都追加一条，存在 Alert.siemRefs。
 */
// type 而不是 interface：要能直接写进 Prisma 的 Json 列（interface 没有隐式索引签名）
export type SiemRef = {
  /** 搜索的 sid（= notable 的 orig_sid） */
  sid?: string
  /** 结果行就是 notable 时它的 event_id，直接按 id 查 */
  eventId?: string
  /** 告警时间（ISO），决定在 ES 里搜 notable 的时间窗 */
  at: string
  /** 结果行里用来区分「同一个 sid 下哪条 notable 是我的」的实体字段快照 */
  row?: Record<string, string | string[]>
}

/** Alert.siemRefs 最多留多少条：每分钟触发一次的规则约 3 小时的量，再多只留最近的 */
export const MAX_SIEM_REFS = 200

/**
 * 结果行里与 notable 比对用的实体字段（splunk.ts 的 NOTABLE_MATCH_PAIRS 用到的行字段都在这里）。
 * host 与 orig_host 都要：关联搜索的结果行是 host，ES 写 notable 时改名成 orig_host。
 */
export const SPLUNK_ENTITY_FIELDS = ['src', 'dest', 'user', 'src_ip', 'dest_ip', 'risk_object', 'host', 'orig_host'] as const

/** sid 只收 Splunk 自己会生成的字符：之后要进 SPL 字符串字面量 */
const SID_RE = /^[\w.:@-]{1,200}$/

/** 插件 / 解析器给 Splunk 告警的 externalAlertId 是 `${sid}-${12 位哈希}` */
export function sidOf(externalAlertId: string): string | null {
  const m = /^(.+)-[0-9a-f]{12}$/.exec(externalAlertId)
  return m ? m[1] : null
}

// —— 安全 / 运维分类 ——

/** 接入方显式声明「这是运维 / 业务告警」后打的标签（见 alert-policy.ts isSecurityAlert） */
export const OPS_CLASS_TAG = 'sd_class:ops'
/** 报文带 Splunk ES 特征时打的标签：安全优先，有它就算声明了 ops 也按安全告警 */
export const SPLUNK_ES_TAG = 'splunk:es'

/** sd_class 的所有取值：Splunk 多值字段是数组，也兼容逗号 / 空白分隔的字符串 */
function sdClassValues(v: unknown): string[] {
  const list = Array.isArray(v) ? v : typeof v === 'string' ? v.split(/[\s,;]+/) : v == null ? [] : [String(v)]
  return list.map((x) => String(x).trim().toLowerCase()).filter(Boolean)
}

/**
 * 报文声明了 sd_class="ops"（大小写不敏感）。所有带 sd_class 的层、所有取值都必须是 ops 才算 ——
 * 多值里混了别的（如 ["ops","security"]）或某一层写了别的，一律不算运维（拿不准就按安全）。
 */
export function declaresOps(...layers: unknown[]): boolean {
  const values = layers.flatMap((l) =>
    l && typeof l === 'object' && 'sd_class' in (l as object) ? sdClassValues((l as Record<string, unknown>).sd_class) : []
  )
  return values.length > 0 && values.every((v) => v === 'ops')
}

const ES_APP_RE = /^(SplunkEnterpriseSecuritySuite|SA-.+|DA-ESS-.+)$/i
const ES_SID_RE = /__(SplunkEnterpriseSecuritySuite|SA-|DA-ESS-)/i
/** ES 关联搜索的命名惯例：「Access - 某某 - Rule」（大小写不敏感） */
const ES_SEARCH_NAME_RE = /^(Access|Endpoint|Network|Threat|Identity|Audit) - .+ - Rule$/i
/** 结果行里的 MITRE 字段（ES 的 annotations.mitre_attack，或 SPL 里自己 eval 出来的 mitre_*） */
const MITRE_FIELD_RE = /(^|\.)mitre(_|\.|$)/i

/** 结果行带 MITRE 字段（非空）：annotations.mitre_attack（嵌套或展平）、mitre_technique_id、mitre_tactic … */
function hasMitreField(result: Record<string, unknown>): boolean {
  const nonEmpty = (v: unknown) => (Array.isArray(v) ? v.length > 0 : v != null && String(v).trim() !== '')
  for (const [k, v] of Object.entries(result)) {
    if (MITRE_FIELD_RE.test(k) && nonEmpty(v)) return true
  }
  const ann = result.annotations
  if (ann && typeof ann === 'object') {
    for (const [k, v] of Object.entries(ann as Record<string, unknown>)) if (MITRE_FIELD_RE.test(k) && nonEmpty(v)) return true
  }
  return false
}

/**
 * Splunk 告警的分类标签。
 *
 * why 默认安全、显式声明才算运维：ES 关联搜索经告警动作 webhook 推来时，结果行既不是 notable、
 * 也未必带 security_domain —— 按「有特征才算安全」会把真实攻击判成运维，被维护窗口 / 静默吞掉。
 * 反过来要求运维告警在 SPL 里 `| eval sd_class="ops"`，漏写的代价只是多建一张单。
 * 即使声明了 ops，只要带 ES 特征（ES app、ES 的 sid、ES 关联搜索命名、notable 字段、security_domain、
 * 结果行的 MITRE 字段）仍按安全告警：安全优先。
 */
function classifySplunk(payload: Record<string, unknown> | null | undefined, result: Record<string, unknown>, notableRow: boolean): string[] {
  const tags: string[] = []
  const domain = str(result.security_domain)
  const app = str(payload?.app) || str(result.app)
  const sid = str(payload?.sid) || str(result.sid)
  const searchName = str(payload?.search_name) || str(result.search_name)
  const esFeature =
    notableRow ||
    !!domain ||
    ES_APP_RE.test(app) ||
    ES_SID_RE.test(sid) ||
    ES_SEARCH_NAME_RE.test(searchName) ||
    hasMitreField(result)
  if (notableRow) tags.push('splunk:notable')
  if (domain) tags.push(`security_domain:${domain.toLowerCase()}`)
  if (esFeature) tags.push(SPLUNK_ES_TAG)
  else if (declaresOps(payload, result)) tags.push(OPS_CLASS_TAG)
  return tags
}

/**
 * 报文自带的标签，剥掉系统保留的两类：
 *  - source:*   来源由系统按 webhook 路径追加；让报文自带，就能把 zabbix 伪装成任何来源（或反过来）
 *  - payload:*  报文处理状态（如 payload:truncated，深层被截断），只能由入站路由打，报文自带的不算数
 *  - sd_class:* 运维声明只能由系统根据 sd_class 字段打（会先排除带安全特征的报文），报文直接塞
 *               sd_class:ops 标签等于绕过所有安全特征检查
 * 外部自带的安全类标签（security、splunk:es …）保留：只会让告警更按安全处理。
 */
function externalTags(val: unknown): string[] {
  return extractArray(val).filter((t) => {
    const lower = t.trim().toLowerCase()
    return !lower.startsWith('source:') && !lower.startsWith('sd_class:') && !lower.startsWith('payload:')
  })
}

/**
 * 通用格式（含 Prometheus / Alertmanager 的 webhook）的运维声明：sd_class 可以写在报文顶层、labels、annotations；
 * Alertmanager 批量报文（alerts[]）要求 commonLabels 声明了 ops，或每一条 alert 的 labels / annotations 都声明了 ops。
 * 任何一处写了 ops 以外的值都不算（拿不准就按安全）。
 */
type Obj = Record<string, unknown>
const asObj = (v: unknown): Obj | undefined => (v && typeof v === 'object' ? (v as Obj) : undefined)

function declaresOpsGeneric(raw: unknown): boolean {
  const payload = asObj(raw)
  if (!payload) return false
  const top = [payload, payload.labels, payload.annotations, payload.commonLabels, payload.commonAnnotations]
  const alerts: Obj[] = Array.isArray(payload.alerts) ? (payload.alerts.map(asObj).filter(Boolean) as Obj[]) : []
  const perAlert = alerts.flatMap((a) => [a.labels, a.annotations])
  const all = [...top, ...perAlert]
  // 有任何一处声明了 ops 以外的值：不算
  const declared = all.filter((l) => asObj(l) && 'sd_class' in (l as Obj))
  if (declared.length === 0 || !declaresOps(...declared)) return false
  if (alerts.length === 0) return true
  // 批量：commonLabels 声明了 ops，或每一条 alert 自己声明了 ops
  if (declaresOps(payload.commonLabels)) return true
  return alerts.every((a) => declaresOps(a.labels) || declaresOps(a.annotations))
}

/** 结果行是不是一条 ES notable（而不是关联搜索的原始结果行） */
export function isNotableRow(result: Record<string, unknown>): boolean {
  return (
    (typeof result.event_id === 'string' && result.event_id.includes('@@notable@@')) ||
    !!result.orig_host ||
    !!result.orig_sid ||
    !!result.rule_id
  )
}

function notableHosts(result: Record<string, unknown>): string[] {
  const orig = extractArray(result.orig_host)
  if (orig.length) return orig
  // 没有 orig_host 时退到 dest / src 里的主机名（IP 已经进了源 / 目标 IP）
  for (const v of [result.dest, result.src]) {
    const names = extractArray(v).filter((x) => !isIP(x))
    if (names.length) return names
  }
  return []
}

function resultOf(payload: unknown): Record<string, unknown> {
  const p = (payload ?? {}) as { result?: unknown }
  return (p.result && typeof p.result === 'object' ? p.result : p) as Record<string, unknown>
}

function entitySnapshot(result: Record<string, unknown>): Record<string, string | string[]> | undefined {
  const row: Record<string, string | string[]> = {}
  for (const f of SPLUNK_ENTITY_FIELDS) {
    const v = result[f]
    if (Array.isArray(v)) {
      if (v.length) row[f] = v.map(String).slice(0, 20)
    } else if (v != null && v !== '') row[f] = String(v).slice(0, 500)
  }
  return Object.keys(row).length ? row : undefined
}

/** 从一次 Splunk 上报里取 notable 引用；既没有可用的 sid 也没有 event_id 返回 null */
export function splunkSiemRef(payload: unknown, at: Date): SiemRef | null {
  const result = resultOf(payload)
  const rawSid = (payload as { sid?: unknown } | null)?.sid || result.sid
  const sid = typeof rawSid === 'string' && SID_RE.test(rawSid) ? rawSid : undefined
  const eventId =
    typeof result.event_id === 'string' && result.event_id.includes('@@notable@@') ? result.event_id.slice(0, 300) : undefined
  if (!sid && !eventId) return null
  const ref: SiemRef = { at: at.toISOString() }
  if (sid) ref.sid = sid
  if (eventId) ref.eventId = eventId
  else {
    const row = entitySnapshot(result)
    if (row) ref.row = row
  }
  return ref
}

/**
 * 加 siemRefs 列之前建的告警：从 externalAlertId（第一次触发的 sid）与 rawPayload（去重时被
 * 覆盖成最近一次的报文）还原出引用 —— 两个 sid 不同就各算一条。
 */
export function legacySiemRefs(alert: { externalAlertId: string; rawPayload: unknown; alertTime: Date }): SiemRef[] {
  const out: SiemRef[] = []
  const latest = splunkSiemRef(alert.rawPayload, alert.alertTime)
  const firstSid = sidOf(alert.externalAlertId)
  if (firstSid && SID_RE.test(firstSid) && !latest?.eventId && latest?.sid !== firstSid) {
    const row = entitySnapshot(resultOf(alert.rawPayload))
    out.push({ sid: firstSid, at: alert.alertTime.toISOString(), ...(row ? { row } : {}) })
  }
  if (latest) out.push(latest)
  return out
}

/** 比对「是不是同一条引用」用的键：不含时间（同一报文重投，解析出的时间可能不同） */
export function siemRefKey(ref: SiemRef): Omit<SiemRef, 'at'> {
  const key: Omit<SiemRef, 'at'> = {}
  if (ref.sid) key.sid = ref.sid
  if (ref.eventId) key.eventId = ref.eventId
  if (ref.row) key.row = ref.row
  return key
}

/**
 * 工单描述（从告警数据生成）。
 * Copilot 推来的工单带调查报告：报告整段放最前面（上限同告警描述，REPORT_MAX），
 * 告警摘要与原始事件在后 —— 分析员打开工单先看到的应是结论，不是 JSON。
 */
export function buildTicketDescription(
  alert: ReturnType<typeof normalizeAlert>,
  // webhook 没有用户语言，跟实例默认语言走，否则英文实例的工单里全是中文小标题
  lang: Lang = serverLang()
): string {
  const t = (zh: string, en: string) => (lang === 'zh' ? zh : en)
  const lines: string[] = []
  if (alert.report) {
    lines.push(alert.report.slice(0, REPORT_MAX), '', '---', '')
  }
  lines.push(`## ${t('告警信息', 'Alert details')}`)
  // 报文里来的值一律过 mdInline，防止伪造列表行 / 链接 / 围栏
  const list = (vals: string[]) => mdInline(vals.join(', '))
  lines.push(`- **${t('告警 ID', 'Alert ID')}**: ${mdInline(alert.alertId)}`)
  lines.push(`- **${t('严重度', 'Severity')}**: ${mdInline(alert.severity)}`)
  if (alert.ruleName) lines.push(`- **${t('规则名称', 'Rule')}**: ${mdInline(alert.ruleName)}`)
  if (alert.category) lines.push(`- **${t('分类', 'Category')}**: ${mdInline(alert.category)}`)
  lines.push(`- **${t('告警时间', 'Alert time')}**: ${alert.alertTime.toISOString()}`)
  // 列表中间不能有空行：空行会把它拆成两个「松散」列表，渲染出来间距忽大忽小
  if (alert.sourceIps.length) lines.push(`- **${t('源 IP', 'Source IP')}**: ${list(alert.sourceIps)}`)
  if (alert.destIps.length) lines.push(`- **${t('目标 IP', 'Destination IP')}**: ${list(alert.destIps)}`)
  if (alert.usernames.length) lines.push(`- **${t('用户名', 'User')}**: ${list(alert.usernames)}`)
  if (alert.hostnames.length) lines.push(`- **${t('主机名', 'Host')}**: ${list(alert.hostnames)}`)
  if (alert.affected.length) {
    lines.push(`- **${t('涉及对象', 'Affected')} (${alert.affected.length})**: ${mdInline(listEntities(alert.affected))}`)
  }
  const link = alert.externalLink ? markdownUrl(alert.externalLink) : null
  if (link) lines.push(`- **Splunk**: [${t('在 Splunk 中查看', 'View in Splunk')}](${link})`)

  // 三个小节同一级标题（## → 渲染成同一字号），避免「原始描述」比「告警信息」小一号
  if (alert.mitreTactics.length) {
    lines.push('')
    lines.push(`## MITRE ATT&CK`)
    lines.push(`- **${t('战术', 'Tactics')}**: ${list(alert.mitreTactics)}`)
    if (alert.mitreTechniques.length) lines.push(`- **${t('技术', 'Techniques')}**: ${list(alert.mitreTechniques)}`)
  }

  // 告警描述 = [报告 + 分隔线 +] 原始事件 [+ 「Splunk: 链接」]。报告已经在最前面、链接已经进了
  // 上面的列表，这里只剩原始事件
  let rest = alert.description.slice(entitiesPrefix(alert.affected).length)
  const linkSuffix = alert.externalLink ? `\n\nSplunk: ${alert.externalLink}` : ''
  if (linkSuffix && rest.endsWith(linkSuffix)) rest = rest.slice(0, -linkSuffix.length)
  if (alert.report && rest.startsWith(alert.report)) {
    rest = rest.slice(alert.report.length).replace(/^\s*---\s*/, '')
  }
  if (rest.trim()) {
    lines.push('')
    lines.push(`## ${t('原始描述', 'Original description')}`)
    lines.push(...rawBlock(rest, alert.provider === 'SPLUNK', lang))
  }

  return lines.join('\n')
}

/** 工单描述里原始事件的上限（按格式化后的字符数） */
const RAW_MAX = 4000

/**
 * 原始事件 → Markdown 行。JSON 放进 ```json 代码块（重新缩进，否则按段落渲染会丢掉缩进、挤成一团）；
 * Splunk 的 _raw 日志行放 ```text。其他平台的非 JSON 描述是对方写好的说明文字，照旧按 Markdown 渲染。
 * 截断只截代码块里的内容、围栏照样闭合；内容里自带 ``` 时用更长的围栏，内容就跑不出代码块。
 */
function rawBlock(raw: string, rawIsLog: boolean, uiLang: Lang): string[] {
  const zh = uiLang === 'zh'
  let body = raw.trim()
  let lang = ''
  try {
    const parsed = JSON.parse(body)
    if (parsed && typeof parsed === 'object') {
      body = JSON.stringify(parsed, null, 2)
      lang = 'json'
    }
  } catch {
    // 不是 JSON，按下面的规则处理
  }
  if (!lang && !rawIsLog) return [body.slice(0, RAW_MAX)]
  lang ||= 'text'

  // 重新缩进过的要说一声：解析再序列化会改掉超出精度的大整数、合并重复的键，排查时得回原文核对
  const reformatted = lang === 'json' && body !== raw.trim()
  const total = body.length
  const truncated = total > RAW_MAX
  if (truncated) {
    // 尽量在行尾截，免得半行 JSON 挂在最后
    const cut = body.lastIndexOf('\n', RAW_MAX)
    body = body.slice(0, cut > RAW_MAX / 2 ? cut : RAW_MAX)
  }
  const longestRun = Math.max(0, ...(body.match(/`+/g) ?? []).map((m) => m.length))
  const fence = '`'.repeat(Math.max(3, longestRun + 1))
  const out = [`${fence}${lang}`, body, fence]
  if (truncated && reformatted) out.push('', zh ? `*（已格式化并截断，共 ${total} 字符；原文见告警的原始报文）*` : `*(Reformatted and truncated, ${total} characters in total. See the alert's raw payload for the original.)*`)
  else if (truncated) out.push('', zh ? `*（已截断，共 ${total} 字符；完整内容见告警的原始报文）*` : `*(Truncated, ${total} characters in total. See the alert's raw payload for the full text.)*`)
  else if (reformatted) out.push('', zh ? `*（已格式化，原文见告警的原始报文）*` : `*(Reformatted. See the alert's raw payload for the original.)*`)
  return out
}

/**
 * 单行字段（规则名、IP、用户名、主机名…）进列表前的转义。这些值来自告警报文、可被外部控制：
 * 不转义的话，用户名里带「换行 + - **Splunk**: [..](恶意链接)」就能伪造出一行可点的链接，
 * 带「换行 + ```」能开一个围栏把后面的原始描述整个吞掉。
 *
 * 只转义在这个位置真正起作用的符号：反斜杠会原样存进 ticket.description，脱敏正则、描述搜索、
 * 纯文本消费方（值班卡片、邮件预览、开放接口、IM 模板）都看得到，转多了 svc_backup、CORP\jdoe
 * 这类值就搜不到、脱敏也会漏一截。值总在「- **标签**: 」之后，不在行首，且没有 GFM，所以：
 * - 换行压成空格（行首类语法：列表、标题、围栏、引用、表格都起不来）
 * - ` * [ ] 一律转义（行内代码、强调、链接 / 图片）；< 后接字母、/、!、? 时转（自动链接 / HTML），
 *   & 后接 # 或「字母…;」时转（实体）
 * - 一段 _ 两侧都是 ASCII 字母数字时是词内下划线，CommonMark 不当强调，不转；其余（含挨着中文）转
 * - \ 只在后面是 ASCII 标点（会变成转义）或在值末尾（行尾 \ 是硬换行）时转
 * - ( ) # ! | ~ + - 与数字不转：没有 [ 就成不了链接，其余只在行首或 GFM 下才有意义
 */
export function mdInline(value: string): string {
  const s = value.replace(/\s*[\r\n]+\s*/g, ' ')
  const alnum = (c: string | undefined) => !!c && /[A-Za-z0-9]/.test(c)
  // & 只在能起实体时转（&#… / &name;），< 只在能起 HTML / 自动链接时转（后接字母、/、!、?）：AT&T、a < b 原样
  return s.replace(/_+|[`*[\]\\]|&(?=#|[A-Za-z][A-Za-z0-9]*;)|<(?=[A-Za-z/!?])/g, (c: string, i: number) => {
    // 按整段下划线判断（CommonMark 的定界符串）：scheduler__admin 里的 __ 同样是词内、不起作用
    if (c[0] === '_') return alnum(s[i - 1]) && alnum(s[i + c.length]) ? c : c.replace(/_/g, '\\_')
    if (c === '\\') {
      const next = s[i + 1]
      return next === undefined || /[!-/:-@[-`{-~]/.test(next) ? '\\\\' : c
    }
    return `\\${c}`
  })
}

/**
 * Splunk 链接 → 列表里的一行；不是 http(s) 的不出链接（返回 null），原始报文里还查得到。
 * 链接目标用 <…> 包起来：URL 里的 ) 不会提前结束链接；<…> 里不允许的空白、尖括号与反斜杠做百分号编码。
 */
function markdownUrl(url: string): string | null {
  const u = url.trim()
  if (!/^https?:\/\//i.test(u)) return null
  return `<${u.replace(/[\s<>\\]/g, (c) => encodeURIComponent(c))}>`
}

// —— 辅助函数 ——

function str(v: unknown): string {
  if (typeof v === 'string') return v.trim()
  return Array.isArray(v) && typeof v[0] === 'string' ? v[0].trim() : ''
}

function shortHash(s: string): string {
  return createHash('sha1').update(s).digest('hex').slice(0, 12)
}

function extractArray(val: unknown): string[] {
  if (!val) return []
  if (Array.isArray(val)) return val.map(String).filter(Boolean)
  return [String(val)].filter(Boolean)
}
