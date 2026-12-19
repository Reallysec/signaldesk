// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * Splunk REST（管理端口 8089）的只读访问：测试连接 + oneshot 搜索。
 *
 * 安全边界（缺一不可）：
 *  1. 每次出站前都过 outbound-url（字面 + DNS 解析），库里的老配置、改过解析的域名都挡得住；
 *  2. 不跟随重定向（见 http.ts）；
 *  3. SPL 进 Splunk 前先展开宏，再对展开结果过 spl-guard.ts：凡是能写索引、写 lookup、
 *     发邮件 / 告警、跑脚本、删数据、批量派生搜索、跑已保存搜索的命令一律拒绝，每条管道
 *     的开头必须是只读生成命令，配了索引白名单时还要限定在白名单内。SPL 的作者是模型，
 *     而模型读过攻击者控制的告警正文 —— 必须当作不可信输入。
 */
import { assertOutboundUrl, assertPrivateServiceUrl, publicLookup, serviceLookup } from '../../../lib/outbound-url'
import type { ResolvedConnector } from '../contracts'
import { httpRequest } from './http'
import { readSplunkConfig, type ParsedSplunkConfig } from './schemas'
import { MACRO_PLACEHOLDER, splPolicyError } from './spl-guard'

export class SplunkConnectorError extends Error {
  constructor(
    public code:
      | 'CONFIG_INVALID'
      | 'NO_TOKEN'
      | 'OUTBOUND_BLOCKED'
      | 'AUTH_FAILED'
      | 'HTTP_ERROR'
      | 'BAD_RESPONSE'
      /** SPL 不合格：含写命令、宏展开失败等。调用方应把它当输入错误回给模型，而不是连接器故障 */
      | 'SPL_REJECTED',
    message: string
  ) {
    super(message)
    this.name = 'SplunkConnectorError'
  }
}

// ================================================================
// SPL 只读校验
// ================================================================

export { FORBIDDEN_SPL_COMMANDS, LEADING_SPL_COMMANDS, splPolicyError } from './spl-guard'

/**
 * 只读校验：禁用命令、每条管道的开头命令白名单、拒 index=*；传了 allowedIndexes 还查索引白名单。
 * 规则与理由见 spl-guard.ts。
 *
 * 必须是**已展开**的 SPL：还剩反引号说明有宏没展开，拒。宏由 expandSplMacros 在我们这边
 * 展开后再查，提交给 Splunk 的就是这份展开结果 —— 查的与跑的是同一份。
 */
export function splReadOnlyError(spl: string, allowedIndexes?: readonly string[]): string | null {
  return splPolicyError(spl, { allowedIndexes })
}

/**
 * 展开前的快速预检：把宏调用换成占位词，查看得见的部分。被拒的 SPL 不必再去 Splunk 读宏定义。
 * 只是提前失败，不是放行依据 —— 放行看的是展开后的 splReadOnlyError。
 */
export function splPrecheckError(spl: string, allowedIndexes?: readonly string[]): string | null {
  const masked = spl.replace(/`[^`]*`/g, ` ${MACRO_PLACEHOLDER} `).replace(/`/g, ' ')
  return splPolicyError(masked, { allowedIndexes, precheck: true })
}

// ================================================================
// 宏展开
// ================================================================

/** 展开上限：ES 的 `notable` 一个宏就嵌了 20 多个子宏，上限按它留足余量 */
const MACRO_MAX_DEPTH = 10
const MACRO_MAX_EXPANSIONS = 200
const MACRO_MAX_LENGTH = 20_000

export interface MacroDefinition {
  definition: string
  /** 形参名，按位置对应 */
  args: string[]
  /** iseval=1：定义是 eval 表达式，运行时才知道展开成什么 */
  isEval: boolean
}

/** 按宏的完整名（带参数个数，如 `notable_by_id(1)`）取定义；不存在返回 null */
export type MacroLookup = (stanza: string) => Promise<MacroDefinition | null>

/** 按顶层逗号切参数：引号与括号里的逗号不算（同 Splunk） */
export function splitMacroArgs(raw: string): string[] {
  const out: string[] = []
  let cur = ''
  let depth = 0
  let quoted = false
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]
    if (quoted) {
      cur += ch
      if (ch === '\\' && i + 1 < raw.length) cur += raw[++i]
      else if (ch === '"') quoted = false
      continue
    }
    if (ch === '"') quoted = true
    else if (ch === '(') depth++
    else if (ch === ')') depth--
    else if (ch === ',' && depth === 0) {
      out.push(cur)
      cur = ''
      continue
    }
    cur += ch
  }
  out.push(cur)
  return out.map((a) => a.trim())
}

/** Splunk 会去掉实参两端的双引号再代入 */
function unquoteArg(a: string): string {
  return a.length >= 2 && a.startsWith('"') && a.endsWith('"') ? a.slice(1, -1).replace(/\\"/g, '"') : a
}

/**
 * 在我们这边把 SPL 里的宏全部展开，返回不含反引号的 SPL。
 *
 * why 不交给 Splunk 展开：宏定义在客户的 Splunk 上，展开后可能含写命令（collect、
 * outputlookup…）；只有先展开再过 splReadOnlyError，校验才看得到真正要跑的东西。
 * 展开结果原样提交，Splunk 那边不再有可展开的宏，查的与跑的一致。
 *
 * 拒绝（抛 SplunkConnectorError）：宏不存在、iseval 宏、参数个数不符、循环引用、
 * 超过深度 / 次数 / 长度上限、反引号不成对。
 */
export async function expandSplMacros(spl: string, lookup: MacroLookup): Promise<string> {
  const cache = new Map<string, MacroDefinition | null>()
  let expansions = 0

  async function expand(text: string, depth: number, chain: string[]): Promise<string> {
    if (!text.includes('`')) return text
    if (depth >= MACRO_MAX_DEPTH) throw macroError(`macro nesting exceeds ${MACRO_MAX_DEPTH} levels`)
    if ((text.match(/`/g) ?? []).length % 2 !== 0) throw macroError('unbalanced backticks in SPL')

    let out = ''
    let last = 0
    for (const m of text.matchAll(/`([^`]*)`/g)) {
      out += text.slice(last, m.index)
      last = m.index! + m[0].length

      const call = /^\s*([\w.:-]+)\s*(?:\(([\s\S]*)\))?\s*$/.exec(m[1])
      if (!call) throw macroError(`invalid macro call: \`${m[1].slice(0, 80)}\``)
      const name = call[1]
      const actuals = call[2] !== undefined ? splitMacroArgs(call[2]) : []
      const stanza = actuals.length ? `${name}(${actuals.length})` : name

      if (chain.includes(stanza)) throw macroError(`macro cycle: ${[...chain, stanza].join(' -> ')}`)
      if (++expansions > MACRO_MAX_EXPANSIONS) throw macroError(`more than ${MACRO_MAX_EXPANSIONS} macro expansions`)

      if (!cache.has(stanza)) cache.set(stanza, await lookup(stanza))
      const def = cache.get(stanza)
      if (!def) throw macroError(`macro not found: ${stanza}`)
      if (def.isEval) throw macroError(`eval-based macro is not allowed: ${stanza}`)
      if (def.args.length !== actuals.length) throw macroError(`macro ${stanza} expects ${def.args.length} arguments`)

      let body = def.definition
      def.args.forEach((formal, i) => {
        body = body.split(`$${formal}$`).join(unquoteArg(actuals[i]))
      })
      out += await expand(body, depth + 1, [...chain, stanza])
      if (out.length > MACRO_MAX_LENGTH) throw macroError(`expanded SPL exceeds ${MACRO_MAX_LENGTH} characters`)
    }
    out += text.slice(last)
    if (out.length > MACRO_MAX_LENGTH) throw macroError(`expanded SPL exceeds ${MACRO_MAX_LENGTH} characters`)
    return out
  }

  return expand(spl, 0, [])
}

function macroError(message: string): SplunkConnectorError {
  return new SplunkConnectorError('SPL_REJECTED', message)
}

/** 补上 Splunk 要求的 `search` 前缀，并追加 head 兜住行数 */
export function buildSpl(query: string, maxResults: number): string {
  const q = query.trim()
  const base = /^(search\b|\|)/i.test(q) ? q : `search ${q}`
  return `${base} | head ${maxResults}`
}

// ================================================================
// REST
// ================================================================

const MAX_RESPONSE_BYTES = 2 * 1024 * 1024

/**
 * Splunk 地址的出站校验：默认只放公网；连接器打开 privateNetwork（经 VPN / 专线）时
 * 放行私网，环回与链路本地照挡。写入时与每次真正出站前都走这一个入口。
 */
export async function assertSplunkBaseUrl(
  cfg: Pick<ParsedSplunkConfig, 'baseUrl' | 'privateNetwork'>,
  field = 'config.baseUrl'
): Promise<void> {
  if (cfg.privateNetwork) await assertPrivateServiceUrl(cfg.baseUrl, field)
  else await assertOutboundUrl(cfg.baseUrl, field)
}

export function splunkConfigOf(conn: ResolvedConnector): ParsedSplunkConfig {
  const cfg = conn.kind === 'SPLUNK' ? readSplunkConfig(conn.config) : null
  if (!cfg) throw new SplunkConnectorError('CONFIG_INVALID', `Splunk connector "${conn.name}" has an invalid config`)
  return cfg
}

async function splunkRequest(
  conn: ResolvedConnector,
  req: {
    method: 'GET' | 'POST'
    path: string
    query?: Record<string, string>
    /** 数组值按同名键重复提交（notable_update 的 ruleUIDs 就是这样传多个） */
    form?: Record<string, string | string[]>
    signal?: AbortSignal
  }
): Promise<unknown> {
  const cfg = splunkConfigOf(conn)
  if (!conn.secret) throw new SplunkConnectorError('NO_TOKEN', 'Splunk token is not set (re-enter it)')
  try {
    await assertSplunkBaseUrl(cfg, 'baseUrl')
  } catch (err) {
    throw new SplunkConnectorError('OUTBOUND_BLOCKED', (err as Error).message)
  }

  const url = new URL(cfg.baseUrl + req.path)
  for (const [k, v] of Object.entries(req.query ?? {})) url.searchParams.set(k, v)
  const body = req.form
    ? new URLSearchParams(
        Object.entries(req.form).flatMap(([k, v]) => (Array.isArray(v) ? v.map((x) => [k, x]) : [[k, v]]))
      ).toString()
    : undefined

  const res = await httpRequest({
    url: url.toString(),
    method: req.method,
    headers: {
      Authorization: `Bearer ${conn.secret}`,
      Accept: 'application/json',
      ...(body !== undefined ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
    },
    body,
    verifyTls: cfg.verifyTls,
    signal: req.signal,
    lookup: cfg.privateNetwork ? serviceLookup : publicLookup,
    maxBytes: MAX_RESPONSE_BYTES,
  })

  if (res.status === 401 || res.status === 403) {
    throw new SplunkConnectorError('AUTH_FAILED', `Splunk rejected the token (HTTP ${res.status})`)
  }
  if (res.status < 200 || res.status >= 300) {
    throw new SplunkConnectorError('HTTP_ERROR', `Splunk returned HTTP ${res.status}: ${splunkMessage(res.body)}`)
  }
  if (res.truncated) throw new SplunkConnectorError('BAD_RESPONSE', 'Splunk response exceeded the size limit')
  try {
    return JSON.parse(res.body)
  } catch {
    throw new SplunkConnectorError('BAD_RESPONSE', 'Splunk returned a non-JSON response')
  }
}

/** Splunk 错误体是 {messages:[{type,text}]}；只取文案，截短，不回显整段响应 */
function splunkMessage(body: string): string {
  try {
    const parsed = JSON.parse(body) as { messages?: Array<{ text?: string }> }
    const text = parsed.messages?.map((m) => m.text).filter(Boolean).join('; ')
    if (text) return text.slice(0, 300)
  } catch {
    /* 非 JSON 错误体 */
  }
  return body.slice(0, 200)
}

/** 测试连接：读 server/info（只读端点），确认地址、证书与 token 都可用 */
export async function testSplunkConnector(
  conn: ResolvedConnector,
  signal?: AbortSignal
): Promise<{ serverName: string; version: string }> {
  const data = (await splunkRequest(conn, {
    method: 'GET',
    path: '/services/server/info',
    query: { output_mode: 'json' },
    signal,
  })) as { entry?: Array<{ content?: { serverName?: string; version?: string } }> }
  const content = data.entry?.[0]?.content
  return { serverName: String(content?.serverName ?? ''), version: String(content?.version ?? '') }
}

export interface SplunkSearchInput {
  spl: string
  earliest: Date
  latest: Date
  maxResults: number
  /** Splunk 端搜索的最长运行秒数（max_time），由调用方按 deadline 算好 */
  maxTimeSec: number
  signal?: AbortSignal
  /**
   * 我们自己写死的 SPL（ES 回写查 notable）：不受连接器的索引白名单约束，只读校验照做。
   * why 豁免：白名单约束的是「模型能读什么」—— 模型是不可信的 SPL 作者；这类内部搜索的
   * SPL 是代码里的固定模板，只读 notable 索引，结果也不交给模型。要求客户为了回写把
   * notable 加进白名单，反而会把 notable 暴露给模型的 siem_search。
   */
  internal?: boolean
}

/**
 * 从客户 Splunk 读宏定义（token 对应用户可见的那些）。
 *
 * 同名宏在不同 App 里定义不同就拒：我们用哪一份，取决于搜索跑在哪个 App 上下文，
 * 猜错了就是「查的和 Splunk 本该跑的不一样」，不如让模型换个写法。
 */
export function splunkMacroLookup(conn: ResolvedConnector, signal?: AbortSignal): MacroLookup {
  return async (stanza) => {
    let data: { entry?: Array<{ content?: { definition?: unknown; args?: unknown; iseval?: unknown } }> }
    try {
      data = (await splunkRequest(conn, {
        method: 'GET',
        path: `/servicesNS/-/-/admin/macros/${encodeURIComponent(stanza)}`,
        query: { output_mode: 'json' },
        signal,
      })) as typeof data
    } catch (err) {
      // 404：这个宏不存在（或对 token 用户不可见），由展开逻辑报「macro not found」
      if (err instanceof SplunkConnectorError && err.code === 'HTTP_ERROR' && /HTTP 404/.test(err.message)) return null
      throw err
    }
    const defs = (data.entry ?? []).map((e) => ({
      definition: String(e.content?.definition ?? ''),
      args: String(e.content?.args ?? '')
        .split(',')
        .map((a) => a.trim())
        .filter(Boolean),
      isEval: String(e.content?.iseval ?? '0') === '1' || e.content?.iseval === true,
    }))
    if (defs.length === 0) return null
    const distinct = new Set(defs.map((d) => JSON.stringify(d)))
    if (distinct.size > 1) throw macroError(`macro ${stanza} has different definitions in different apps`)
    return defs[0]
  }
}

/**
 * oneshot 搜索：一次请求同步返回结果，不留下要轮询 / 清理的 job。
 *
 * 先在我们这边展开宏，再对展开结果做只读校验，提交的就是这份展开结果。
 * 任何入口都绕不过这一步。
 */
export async function searchSplunk(conn: ResolvedConnector, input: SplunkSearchInput): Promise<Array<Record<string, unknown>>> {
  const allowedIndexes = input.internal ? undefined : splunkConfigOf(conn).allowedIndexes
  const pre = splPrecheckError(input.spl, allowedIndexes)
  if (pre) throw new SplunkConnectorError('SPL_REJECTED', pre)
  const expanded = await expandSplMacros(input.spl, splunkMacroLookup(conn, input.signal))
  const err = splReadOnlyError(expanded, allowedIndexes)
  if (err) throw new SplunkConnectorError('SPL_REJECTED', expanded === input.spl ? err : `${err} (after macro expansion)`)
  const data = (await splunkRequest(conn, {
    method: 'POST',
    path: '/services/search/jobs',
    form: {
      search: buildSpl(expanded, input.maxResults),
      exec_mode: 'oneshot',
      output_mode: 'json',
      earliest_time: String(Math.floor(input.earliest.getTime() / 1000)),
      latest_time: String(Math.floor(input.latest.getTime() / 1000)),
      count: String(input.maxResults),
      max_time: String(Math.max(1, Math.floor(input.maxTimeSec))),
    },
    signal: input.signal,
  })) as { results?: Array<Record<string, unknown>> }
  return (data.results ?? []).slice(0, input.maxResults)
}

// ================================================================
// ES notable 回写
// ================================================================

/** sid 进 SPL 字符串字面量：只允许 Splunk 自己会生成的字符，杜绝引号逃逸 */
const SID_RE = /^[\w.:@-]{1,200}$/
/** event_id 同理：ES 8 的形状是 <guid>@@notable@@<time<epoch>|md5> */
const EVENT_ID_RE = /^[\w.:-]{1,120}@@notable@@[\w.:-]{1,120}$/

/**
 * 比对用的实体字段：[结果行里的字段（按顺序取第一个非空的）, notable 里的字段]，值必须一致。
 * why 要比对：同一次关联搜索（同一个 orig_sid）常常一次生成多个 notable（每台主机一个），
 * 只按 sid 回写会把别的主机的 notable 一起关掉。
 *
 * ES 写 notable 时把结果行里与索引保留字段同名的字段改名：host → orig_host（source、
 * sourcetype、index 同理，但它们不是实体）。src / dest / user 等原名照抄。所以关联搜索的
 * 结果行（只有 host）要拿 host 去比 notable 的 orig_host —— 只比同名字段时 host 从没比过，
 * 第一张单把所有主机的 notable 都认领、回写、结案了（联调实测，Splunk 10.4 + ES 8.7）。
 * 行里的字段都要在 alert-normalize.ts 的 SPLUNK_ENTITY_FIELDS 里（告警上存的快照只有这些）。
 */
export const NOTABLE_MATCH_PAIRS: ReadonlyArray<readonly [rowFields: readonly string[], notableField: string]> = [
  [['src'], 'src'],
  [['dest'], 'dest'],
  [['user'], 'user'],
  [['src_ip'], 'src_ip'],
  [['dest_ip'], 'dest_ip'],
  [['risk_object'], 'risk_object'],
  [['orig_host', 'host'], 'orig_host'],
]
/** notable 侧要取回的比对字段 */
export const NOTABLE_MATCH_FIELDS = [...new Set(NOTABLE_MATCH_PAIRS.map(([, n]) => n))]

/** `notable` 宏经 get_current_status 算出的当前审阅状态（ES 8.7 实测的字段形状） */
const NOTABLE_STATE_FIELDS = 'event_id status status_end owner disposition'

/** 一次搜索最多带几个 sid / event_id：展开后的 SPL 有长度上限（MACRO_MAX_LENGTH） */
const REF_CHUNK = 20

export interface NotableState {
  eventId: string
  /** ES 状态 id（"1" New … "5" Closed）；读不到为 '' */
  status: string
  /** 该状态是否终态（reviewstatuses 的 end）；读不到为 null */
  ended: boolean | null
  /** 当前负责人；未分配是 "unassigned" */
  owner: string
  /** 如 "disposition:6"；读不到为 '' */
  disposition: string
}

/** 告警上的一条 notable 引用（见 alert-normalize.ts 的 SiemRef） */
export interface NotableRef {
  sid?: string
  eventId?: string
  row?: Record<string, unknown>
  at: Date
}

function norm(v: unknown): string {
  return Array.isArray(v) ? v.map(String).sort().join('\n') : v == null ? '' : String(v)
}

function stateOf(r: Record<string, unknown>, eventId = String(r.event_id ?? '')): NotableState {
  const end = String(r.status_end ?? '').toLowerCase()
  return {
    eventId,
    status: norm(r.status),
    ended: end === 'true' || end === '1' ? true : end === 'false' || end === '0' ? false : null,
    owner: norm(r.owner),
    disposition: norm(r.disposition),
  }
}

const UNKNOWN_STATE = (eventId: string): NotableState => ({ eventId, status: '', ended: null, owner: '', disposition: '' })

function chunks<T>(xs: T[], n: number): T[][] {
  const out: T[][] = []
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n))
  return out
}

/** `f="a"` 或 `(f="a" OR f="b")`；值已过白名单正则 */
function anyOf(field: string, values: string[]): string {
  const terms = values.map((v) => `${field}="${v}"`)
  return terms.length === 1 ? terms[0] : `(${terms.join(' OR ')})`
}

/**
 * 同一个 sid 下的候选 notable 里，哪些是这一行的。
 * 行里有实体字段：每个都要对上；行认出了主机而 notable 对不上，就是别的主机的。
 * 行里一个实体字段都没有：只有这个 sid 恰好只出了一条 notable 时才认 —— 不回落成
 * 「这个 sid 的全部」。
 */
export function matchNotableRows(row: Record<string, unknown>, candidates: Array<Record<string, unknown>>): Array<Record<string, unknown>> {
  const wanted: Array<[string, string]> = []
  for (const [rowFields, notableField] of NOTABLE_MATCH_PAIRS) {
    const v = rowFields.map((f) => norm(row[f])).find((x) => x !== '')
    if (v !== undefined) wanted.push([notableField, v])
  }
  if (wanted.length === 0) return candidates.length === 1 ? candidates : []
  return candidates.filter((r) => wanted.every(([f, v]) => norm(r[f]) === v))
}

/**
 * 按告警上的全部引用找出对应的 notable，连同它们在 ES 里的当前状态（回写前据此去重、做重开保护）。
 *  - 带 event_id 的引用（告警来自 ES 对 notable 执行的响应动作）：按 id 查当前状态；
 *    查不到状态也照样返回这个 id（状态未知），由调用方决定是否回写
 *  - 只有 sid 的（关联规则触发）：按 orig_sid 查，再按实体字段筛；一个都对不上就算缺，
 *    宁可不回写也不回写错
 * 同一个 notable 只返回一次；missing 是一条 notable 都没找到的引用数（认领据此判断要不要重试）。
 */
export async function findNotablesForRefs(
  conn: ResolvedConnector,
  refs: NotableRef[],
  signal?: AbortSignal
): Promise<{ notables: NotableState[]; missing: number }> {
  const found = new Map<string, NotableState>()
  let missing = 0
  const add = (n: NotableState) => {
    if (!found.has(n.eventId)) found.set(n.eventId, n)
  }

  // —— 带 event_id 的 ——
  const byId = refs.filter((r) => r.eventId)
  for (const r of byId) if (!EVENT_ID_RE.test(r.eventId!)) add(UNKNOWN_STATE(r.eventId!))
  const ids = [...new Set(byId.map((r) => r.eventId!).filter((id) => EVENT_ID_RE.test(id)))]
  for (const part of chunks(ids, REF_CHUNK)) {
    // ES 8 的 id 尾巴是 time<epoch>：窗口收窄到前后 5 分钟；否则按告警时间前后一天
    const windows = part.map((id) => {
      const t = /@@time(\d{9,11})$/.exec(id)
      const ref = byId.find((r) => r.eventId === id)!
      const center = t ? Number(t[1]) * 1000 : ref.at.getTime()
      const span = t ? 300_000 : 86_400_000
      return [center - span, center + span]
    })
    const rows = await searchSplunk(conn, {
      spl: `\`notable\` | search ${anyOf('event_id', part)} | table ${NOTABLE_STATE_FIELDS}`,
      earliest: new Date(Math.min(...windows.map((w) => w[0]))),
      latest: new Date(Math.max(Date.now(), ...windows.map((w) => w[1]))),
      maxResults: part.length * 5,
      maxTimeSec: 60,
      signal,
      internal: true,
    })
    for (const id of part) {
      const hit = rows.find((r) => String(r.event_id ?? '') === id)
      add(hit ? stateOf(hit, id) : UNKNOWN_STATE(id))
    }
  }

  // —— 只有 sid 的 ——
  const bySid = refs.filter((r) => !r.eventId && r.sid)
  for (const r of bySid) {
    if (!SID_RE.test(r.sid!)) throw new SplunkConnectorError('SPL_REJECTED', 'sid has unexpected characters')
  }
  const sids = [...new Set(bySid.map((r) => r.sid!))]
  for (const part of chunks(sids, REF_CHUNK)) {
    const times = bySid.filter((r) => part.includes(r.sid!)).map((r) => r.at.getTime())
    const rows = await searchSplunk(conn, {
      spl: `\`notable\` | search ${anyOf('orig_sid', part)} | table ${NOTABLE_STATE_FIELDS} orig_sid ${NOTABLE_MATCH_FIELDS.join(' ')}`,
      // notable 在关联搜索跑完后几秒内写入；前后各留一天
      earliest: new Date(Math.min(...times) - 86_400_000),
      latest: new Date(Math.max(Date.now(), Math.max(...times) + 86_400_000)),
      maxResults: Math.min(1000, part.length * 100),
      maxTimeSec: 60,
      signal,
      // 固定模板、结果不进模型：不受索引白名单约束（见 SplunkSearchInput.internal）
      internal: true,
    })
    const notableRows = rows.filter((r) => String(r.event_id ?? '').includes('@@notable@@'))
    for (const sid of part) {
      const candidates = part.length === 1 ? notableRows : notableRows.filter((r) => norm(r.orig_sid) === sid)
      for (const ref of bySid.filter((r) => r.sid === sid)) {
        const hits = matchNotableRows(ref.row ?? {}, candidates)
        if (hits.length === 0) missing++
        for (const h of hits) add(stateOf(h))
      }
    }
  }
  return { notables: [...found.values()], missing }
}

/**
 * 单条告警行的入口（老调用方与测试用）：结果行里有 notable 的 event_id 就按 id 查，否则按 sid + 实体。
 */
export async function findNotables(
  conn: ResolvedConnector,
  input: { sid: string; row: Record<string, unknown>; alertTime: Date; signal?: AbortSignal }
): Promise<NotableState[]> {
  const direct = input.row.event_id
  const ref: NotableRef =
    typeof direct === 'string' && direct.includes('@@notable@@')
      ? { eventId: direct, at: input.alertTime }
      : { sid: input.sid, row: input.row, at: input.alertTime }
  if (!ref.eventId && !SID_RE.test(input.sid)) throw new SplunkConnectorError('SPL_REJECTED', 'sid has unexpected characters')
  return (await findNotablesForRefs(conn, [ref], input.signal)).notables
}

/** 只要 id 的旧入口 */
export async function findNotableEventIds(
  conn: ResolvedConnector,
  input: { sid: string; row: Record<string, unknown>; alertTime: Date; signal?: AbortSignal }
): Promise<string[]> {
  return (await findNotables(conn, input)).map((n) => n.eventId)
}

export interface NotableUpdate {
  eventIds: string[]
  /** ES 状态 id；只改负责人时不传 */
  status?: string
  /** ES disposition id（1~6…），提交为 disposition:N；不传则不动 */
  disposition?: string
  /** 新负责人（ES 用户名） */
  newOwner?: string
  comment: string
  signal?: AbortSignal
}

/**
 * 更新 notable 状态 / 处置结论 / 负责人并留言。
 * 注意：ES 8 的 notable_update 带 output_mode=json 会报「JSON reply had no payload」，
 * 不带反而返回 JSON —— 实测 Splunk 10.4 + ES 8.7。
 */
export async function updateNotables(
  conn: ResolvedConnector,
  input: NotableUpdate
): Promise<{ success: number; failure: number }> {
  if (input.eventIds.length === 0) return { success: 0, failure: 0 }
  if (input.disposition !== undefined && !/^\d{1,3}$/.test(input.disposition)) {
    throw new SplunkConnectorError('CONFIG_INVALID', `invalid disposition id: ${input.disposition.slice(0, 20)}`)
  }
  const form: Record<string, string | string[]> = { ruleUIDs: input.eventIds, comment: input.comment.slice(0, 1000) }
  if (input.status) form.status = input.status
  if (input.disposition) form.disposition = `disposition:${input.disposition}`
  if (input.newOwner) form.newOwner = input.newOwner
  const data = (await splunkRequest(conn, {
    method: 'POST',
    path: '/services/notable_update',
    form,
    signal: input.signal,
  })) as { success?: boolean; success_count?: number; failure_count?: number; message?: string }
  if (data.success === false) {
    throw new SplunkConnectorError('HTTP_ERROR', `notable_update failed: ${String(data.message ?? '').slice(0, 200)}`)
  }
  return { success: Number(data.success_count ?? 0), failure: Number(data.failure_count ?? 0) }
}
