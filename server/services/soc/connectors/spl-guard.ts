// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * SPL 只读校验与索引白名单（splunk.ts 的 searchSplunk / splPrecheckError 调用）。
 *
 * 两层，互相补位：
 *  1. 文本层（不剥引号，宁可误拒）：每个 `|` 和 `[` 之后的第一个词都当命令名查禁用表，
 *     查询开头的第一个词也查；`dbx*` 前缀、`savedsearch:` 数据集同样拒。
 *  2. 结构层（认引号、括号）：把 SPL 切成管道 → 段，判断每条管道（整条查询、每个子搜索）
 *     的开头命令是否在允许的生成命令表里，并据此做索引白名单检查。
 *     why 要认引号：rex / match 的正则里满是 `[Tt]` 之类的字符类，ES 的 `notable` 宏展开后
 *     就有几十处；不认引号的话「子搜索开头必须是生成命令」会把它们全当子搜索误拒。
 *     禁用命令的判定不依赖这一层，结构层只会多拒，不会少拒。
 *
 * 必须作用在**已展开**的 SPL 上（splunk.ts 先展开宏再调这里），查的与跑的是同一份。
 * 不禁宏：宏展开后再查，`notable` 之类的 ES 宏照常可用。
 */

/**
 * 有副作用、能外发、能执行、或能绕过本校验的命令。出现在任何 `|` / `[` 之后都拒。
 *  - 写数据：collect / summaryindex / tscollect / mcollect / meventcollect / outputlookup /
 *    outputcsv / outputtext / output（Copilot 表里的别名，一并拒）/ dump / delete /
 *    crawl（扫文件系统写 crawl 结果）
 *  - 外发：sendalert / sendemail / outputtelemetry（往 Splunk 遥测端点发数据）/
 *    curl（常见第三方 TA 提供的任意 HTTP 请求命令，可把结果带出去）
 *  - 执行：script / run / runshellscript / external（Copilot 表里的执行类别名）
 *  - 外部数据库：dbxquery / dbxoutput / dbxlookup —— 另有 `dbx` 前缀整体拒（DB Connect
 *    新版本还会加命令，能跑任意 SQL、能写库）
 *  - 绕过校验：map（逐行拼新搜索）；savedsearch（跑一个已保存搜索，正文不在我们手里，
 *    可能含写命令 —— 典型的校验绕过）；loadjob（读别的 job 的结果，含别人的搜索产物）
 *  - 机器学习写模型：fit（MLTK 训练并落盘模型，覆盖同名模型）、deletemodel（删模型）。
 *    apply / score / summary 只读模型，放行
 *  - 越界读取：rest（读 Splunk 配置与凭据存储端点）；history（读搜索历史，能看到别的搜索
 *    的 SPL 与参数，对查日志没有用）；inputcsv（读搜索头 dispatch 目录里的 CSV，等于读
 *    别的搜索 outputcsv 的产物，与 loadjob 同类；它还能 append=t 出现在管道中间）
 */
export const FORBIDDEN_SPL_COMMANDS = [
  'collect',
  'summaryindex',
  'tscollect',
  'mcollect',
  'meventcollect',
  'outputlookup',
  'outputcsv',
  'outputtext',
  'output',
  'dump',
  'delete',
  'crawl',
  'sendalert',
  'sendemail',
  'outputtelemetry',
  'curl',
  'dbxoutput',
  'dbxquery',
  'dbxlookup',
  'script',
  'run',
  'runshellscript',
  'external',
  'map',
  'savedsearch',
  'loadjob',
  'fit',
  'deletemodel',
  'rest',
  'history',
  'inputcsv',
] as const

const FORBIDDEN = new Set<string>(FORBIDDEN_SPL_COMMANDS)

/**
 * 一条管道（整条查询或子搜索）允许的开头命令（生成命令）。不以 `|` 开头的查询是隐式
 * `search`（buildSpl 会补前缀），总是允许。
 *
 * 来自 Copilot 的 _GEN_ALLOW，有增删：
 *  - 去掉 inputcsv / readinputcsv（见禁用表）、tstatsrange（不是现行命令）
 *  - 加上 mcatalog / mpreview / msearch：指标库的只读查询，与 mstats 同类
 */
export const LEADING_SPL_COMMANDS = [
  'search',
  'tstats',
  'mstats',
  'mcatalog',
  'mpreview',
  'msearch',
  'metadata',
  'metasearch',
  'eventcount',
  'typeahead',
  'dbinspect',
  'inputlookup',
  'makeresults',
  'gentimes',
  'from',
  'datamodel',
  'pivot',
  'union',
  'multisearch',
] as const

const LEADING = new Set<string>(LEADING_SPL_COMMANDS)

/** 方括号是「子管道」而不是子搜索的命令：括号里是对当前结果的流式处理，开头不必是生成命令 */
const SUBPIPELINE_OWNERS = new Set(['foreach', 'appendpipe'])

/** 直接读索引数据、自带 index= 参数的生成命令：白名单生效时必须显式写 index */
const INDEX_READERS = new Set([
  'tstats',
  'mstats',
  'mcatalog',
  'mpreview',
  'msearch',
  'metadata',
  'metasearch',
  'eventcount',
  'typeahead',
  'dbinspect',
])

/** 无法限定到具体索引的命令：白名单生效时拒，提示改用 tstats ... where index= */
const UNSCOPABLE = new Set(['datamodel', 'pivot', 'from'])

/** 宏在预检里被替换成这个占位词：它所在的管道开头与索引范围都要等展开后才知道 */
export const MACRO_PLACEHOLDER = '__spl_macro__'

export interface SplPolicyOptions {
  /**
   * 索引白名单（小写）。undefined = 不限（仍拒 index=*）。
   * 生效时：每个 index= / index IN (...) / index:: 的值都必须在表里、不得带通配符、不得取反；
   * 每条读索引的管道都必须在顶层（不与 OR 相邻、不被 NOT 修饰）显式限定 index。
   */
  allowedIndexes?: readonly string[]
  /** 展开前的预检：宏（占位词）所在的管道跳过开头命令与索引范围检查 */
  precheck?: boolean
}

// ================================================================
// 文本层
// ================================================================

function textLayerError(spl: string): string | null {
  if (spl.includes('`')) return 'SPL contains an unexpanded macro'
  if (/\b(_index_)?(earliest|latest)\s*=/i.test(spl)) {
    return 'Inline earliest=/latest= is not allowed; use the earliest/latest parameters'
  }
  // `| from savedsearch:x` / `| union savedsearch:x`：与 savedsearch 命令同一个绕过
  if (/\bsavedsearch\s*:/i.test(spl)) return 'Saved-search datasets (savedsearch:) are not allowed (read-only)'
  const first = /^\s*([A-Za-z_][\w-]*)/.exec(spl)
  const names = first ? [first[1]] : []
  for (const m of spl.matchAll(/[|[]\s*([A-Za-z_][\w-]*)/g)) names.push(m[1])
  for (const name of names) {
    const lower = name.toLowerCase()
    if (FORBIDDEN.has(lower)) return `SPL command "${name}" is not allowed (read-only)`
    if (lower.startsWith('dbx')) return `SPL command "${name}" (DB Connect) is not allowed`
  }
  return null
}

// ================================================================
// 结构层：管道 / 段 / 词法单元
// ================================================================

/** 嵌套方括号在父段文本里的占位符 */
const GROUP = '\u0001'

interface Pipeline {
  kind: 'top' | 'subsearch' | 'subpipeline'
  /** 段文本：引号原样保留，嵌套的 [...] 换成 GROUP */
  segments: string[]
  children: Pipeline[]
}

type ParseResult = { ok: true; root: Pipeline } | { ok: false; error: string }

function firstWord(text: string): string {
  return (/^\s*([A-Za-z_][\w-]*)/.exec(text)?.[1] ?? '').toLowerCase()
}

/** 按引号、方括号、竖线切分。引号里的 | [ ] 都是字面量 */
export function parseSplStructure(spl: string): ParseResult {
  const root: Pipeline = { kind: 'top', segments: [''], children: [] }
  const stack: Pipeline[] = [root]
  let quoted = false
  for (let i = 0; i < spl.length; i++) {
    const ch = spl[i]
    const cur = stack[stack.length - 1]
    const last = cur.segments.length - 1
    if (quoted) {
      cur.segments[last] += ch
      if (ch === '\\' && i + 1 < spl.length) cur.segments[last] += spl[++i]
      else if (ch === '"') quoted = false
      continue
    }
    if (ch === '"') {
      quoted = true
      cur.segments[last] += ch
    } else if (ch === '[') {
      const owner = firstWord(cur.segments[last])
      // 第一段的开头词可能是隐式 search 的检索词，只有管道中间的段才谈得上「命令」
      const isSub = (last > 0 || cur.kind === 'subpipeline') && SUBPIPELINE_OWNERS.has(owner)
      const child: Pipeline = { kind: isSub ? 'subpipeline' : 'subsearch', segments: [''], children: [] }
      cur.children.push(child)
      cur.segments[last] += ` ${GROUP} `
      stack.push(child)
    } else if (ch === ']') {
      if (stack.length === 1) return { ok: false, error: 'Unbalanced brackets in SPL' }
      stack.pop()
    } else if (ch === '|') {
      cur.segments.push('')
    } else {
      cur.segments[last] += ch
    }
  }
  if (quoted) return { ok: false, error: 'Unbalanced quotes in SPL' }
  if (stack.length > 1) return { ok: false, error: 'Unbalanced brackets in SPL' }
  return { ok: true, root }
}

type Tok =
  | { t: 'word'; v: string }
  | { t: 'str'; v: string }
  | { t: 'op'; v: string }
  | { t: 'lp' }
  | { t: 'rp' }
  | { t: 'comma' }
  | { t: 'group' }

function lex(text: string): Tok[] {
  const out: Tok[] = []
  let i = 0
  while (i < text.length) {
    const ch = text[i]
    if (/\s/.test(ch)) {
      i++
    } else if (ch === '"') {
      let v = ''
      i++
      while (i < text.length && text[i] !== '"') {
        if (text[i] === '\\' && i + 1 < text.length) i++
        v += text[i++]
      }
      i++
      out.push({ t: 'str', v })
    } else if (ch === '(') {
      out.push({ t: 'lp' })
      i++
    } else if (ch === ')') {
      out.push({ t: 'rp' })
      i++
    } else if (ch === ',') {
      out.push({ t: 'comma' })
      i++
    } else if (ch === GROUP) {
      out.push({ t: 'group' })
      i++
    } else if (/[=<>]/.test(ch) || (ch === '!' && text[i + 1] === '=')) {
      const m = /^(!=|<=|>=|==|=|<|>)/.exec(text.slice(i))!
      out.push({ t: 'op', v: m[1] })
      i += m[1].length
    } else {
      let v = ''
      while (i < text.length && !/[\s"(),=<>]/.test(text[i]) && text[i] !== GROUP && !(text[i] === '!' && text[i + 1] === '=')) {
        v += text[i++]
      }
      out.push({ t: 'word', v })
    }
  }
  return out
}

interface IndexRef {
  values: string[]
  negated: boolean
  /** 字段名正好是小写 index（Splunk 的范围限定词）；INDEX= 之类只查值，不算限定 */
  scoping: boolean
  /** index< / index> 之类的比较 */
  comparison: boolean
}

const valueOf = (t: Tok | undefined): string | null => (t && (t.t === 'word' || t.t === 'str') ? t.v : null)

/** 从 toks[i] 开始解析一个 index 引用；不是引用返回 null。end 是引用之后的下标 */
function indexRefAt(toks: Tok[], i: number): { ref: IndexRef; end: number } | null {
  const tok = toks[i]
  if (tok.t !== 'word') return null
  const prev = toks[i - 1]
  const negated = prev?.t === 'word' && prev.v === 'NOT'
  const dbl = /^index::(.*)$/i.exec(tok.v)
  if (dbl) {
    const scoping = tok.v.startsWith('index::')
    if (dbl[1]) return { ref: { values: [dbl[1]], negated, scoping, comparison: false }, end: i + 1 }
    return { ref: { values: [valueOf(toks[i + 1]) ?? ''], negated, scoping, comparison: false }, end: i + 2 }
  }
  if (tok.v.toLowerCase() !== 'index') return null
  const scoping = tok.v === 'index'
  const next = toks[i + 1]
  if (next?.t === 'op') {
    if (next.v === '=' || next.v === '==' || next.v === '!=') {
      return {
        ref: { values: [valueOf(toks[i + 2]) ?? ''], negated: negated || next.v === '!=', scoping, comparison: false },
        end: i + 3,
      }
    }
    return { ref: { values: [], negated, scoping, comparison: true }, end: i + 3 }
  }
  if (next?.t === 'word' && next.v.toLowerCase() === 'in' && toks[i + 2]?.t === 'lp') {
    const values: string[] = []
    let j = i + 3
    for (; j < toks.length && toks[j].t !== 'rp'; j++) {
      const v = valueOf(toks[j])
      if (v !== null) values.push(v)
    }
    return { ref: { values, negated, scoping, comparison: false }, end: j + 1 }
  }
  return null
}

function allIndexRefs(toks: Tok[]): IndexRef[] {
  const out: IndexRef[] = []
  for (let i = 0; i < toks.length; i++) {
    const r = indexRefAt(toks, i)
    if (r) {
      out.push(r.ref)
      i = r.end - 1
    }
  }
  return out
}

type Unit = { kind: 'op'; v: 'OR' | 'AND' | 'NOT' } | { kind: 'scope' } | { kind: 'term' }

/**
 * 把一段检索词切成顶层单元，标出「限定单元」：正向的 index 引用，或只由正向 index 引用
 * 以 OR 连起来的括号组（`(index=a OR index=b)`）。
 */
function topUnits(toks: Tok[]): Unit[] {
  const units: Unit[] = []
  let i = 0
  while (i < toks.length) {
    const tok = toks[i]
    if (tok.t === 'word' && (tok.v === 'OR' || tok.v === 'AND' || tok.v === 'NOT')) {
      units.push({ kind: 'op', v: tok.v })
      i++
      continue
    }
    if (tok.t === 'lp') {
      let depth = 0
      let j = i
      for (; j < toks.length; j++) {
        if (toks[j].t === 'lp') depth++
        else if (toks[j].t === 'rp' && --depth === 0) break
      }
      units.push({ kind: isScopeGroup(toks.slice(i + 1, j)) ? 'scope' : 'term' })
      i = j + 1
      continue
    }
    const r = indexRefAt(toks, i)
    if (r) {
      const ok = r.ref.scoping && !r.ref.negated && !r.ref.comparison && r.ref.values.length > 0
      units.push({ kind: ok ? 'scope' : 'term' })
      i = r.end
      continue
    }
    // field=value / field IN (...) 合成一个单元
    const next = toks[i + 1]
    if (tok.t === 'word' && next?.t === 'op') i += 3
    else if (tok.t === 'word' && next?.t === 'word' && next.v.toLowerCase() === 'in' && toks[i + 2]?.t === 'lp') {
      let j = i + 2
      while (j < toks.length && toks[j].t !== 'rp') j++
      i = j + 1
    } else i++
    units.push({ kind: 'term' })
  }
  return units
}

function isScopeGroup(inner: Tok[]): boolean {
  const units = topUnits(inner)
  if (units.length === 0) return false
  return units.every((u, k) => (k % 2 === 0 ? u.kind === 'scope' : u.kind === 'op' && u.v === 'OR'))
}

/**
 * 这段检索词是否被限定在显式写出的索引上。
 * Splunk search 的求值顺序是：括号 → NOT → OR → AND（隐式 AND 最后）。所以只要顶层有一个
 * 限定单元，它前后都不是 OR、前面不是 NOT，整条搜索就是「index=a AND (其余)」，其余部分
 * （包括运行时由子搜索生成的检索词）只能缩小范围，不能扩大。
 */
function scoped(toks: Tok[], strict: boolean): boolean {
  const units = topUnits(toks)
  // tstats 等命令的 where 子句：求值顺序不保证与 search 一致，顶层出现 OR 就不认
  if (strict && units.some((u) => u.kind === 'op' && u.v === 'OR')) return false
  return units.some((u, k) => {
    if (u.kind !== 'scope') return false
    const prev = units[k - 1]
    const next = units[k + 1]
    const isOp = (x: Unit | undefined, v: string) => x?.kind === 'op' && x.v === v
    return !isOp(prev, 'OR') && !isOp(prev, 'NOT') && !isOp(next, 'OR')
  })
}

/** 第一段的开头：返回生成命令名，或 'search'（隐式 / 显式 search），或 null（无法接受） */
function leadingCommand(p: Pipeline): { cmd: string; seg: number } | { error: string } | { macro: true } {
  const seg0 = p.segments[0]
  if (seg0.trim() === '') {
    if (p.segments.length < 2) return { error: p.kind === 'top' ? 'Empty SPL' : 'Empty subsearch' }
    const cmd = firstWord(p.segments[1])
    if (p.segments[1].trim().startsWith(MACRO_PLACEHOLDER)) return { macro: true }
    if (!LEADING.has(cmd)) {
      return { error: `A search must start with a read-only generating command, not "${cmd || p.segments[1].trim().slice(0, 20)}"` }
    }
    return { cmd, seg: 1 }
  }
  const toks = lex(seg0)
  const head = toks[0]
  if (head.t === 'word' && head.v === MACRO_PLACEHOLDER) return { macro: true }
  // 顶层不以 | 开头：buildSpl 会补 `search`，开头的词一律是检索词
  if (p.kind === 'top') return { cmd: 'search', seg: 0 }
  if (head.t !== 'word') return { cmd: 'search', seg: 0 }
  const w = head.v.toLowerCase()
  if (LEADING.has(w)) return { cmd: w, seg: 0 }
  // 子搜索里的裸词：后面跟 = / IN、或本身是 NOT / 通配 / 数字开头 → 检索词（隐式 search）
  const next = toks[1]
  const termLike =
    next?.t === 'op' ||
    (next?.t === 'word' && next.v.toLowerCase() === 'in') ||
    head.v === 'NOT' ||
    head.v.includes('::') ||
    !/^[A-Za-z_]/.test(head.v)
  if (termLike) return { cmd: 'search', seg: 0 }
  return { error: `A subsearch must start with a search or a read-only generating command, not "${head.v.slice(0, 40)}"` }
}

function walk(p: Pipeline, visit: (p: Pipeline) => string | null): string | null {
  const own = visit(p)
  if (own) return own
  for (const c of p.children) {
    const e = walk(c, visit)
    if (e) return e
  }
  return null
}

const NO_INDEX_HINT = 'name an allowed index explicitly, e.g. index=<name>'

function indexValueError(ref: IndexRef, allowed: Set<string> | null): string | null {
  if (ref.comparison) return allowed ? 'Comparisons on index (index<, index>) are not allowed' : null
  if (ref.values.length === 0 || ref.values.some((v) => v === '')) return 'Empty index value'
  for (const raw of ref.values) {
    const v = raw.toLowerCase()
    if (/^\*+$/.test(v)) return 'index=* (all indexes) is not allowed; name the indexes to search'
    if (!allowed) continue
    if (v.includes('*') || v.includes('?')) return `Wildcard index "${raw}" is not allowed; name the indexes explicitly`
    if (!allowed.has(v)) return `Index "${raw}" is not in the allowed list (${[...allowed].join(', ')})`
  }
  if (allowed && ref.negated) return 'Negated index terms (index!=, NOT index=) are not allowed when an index allowlist is set'
  return null
}

function pipelineError(p: Pipeline, opts: SplPolicyOptions, allowed: Set<string> | null): string | null {
  // 1. 每段里每个 index 引用的值（任何命令里都查，宁可误拒）
  for (const seg of p.segments) {
    for (const ref of allIndexRefs(lex(seg))) {
      const e = indexValueError(ref, allowed)
      if (e) return e
    }
  }

  // 2. 开头命令（子管道没有开头命令的要求）
  let lead: { cmd: string; seg: number } | null = null
  if (p.kind !== 'subpipeline') {
    const l = leadingCommand(p)
    if ('error' in l) return l.error
    if ('cmd' in l) lead = l
    else if (!opts.precheck) return 'SPL contains an unexpanded macro'
  }

  if (!allowed || opts.precheck) return null

  // 3. 索引范围
  if (lead?.cmd === 'search') {
    const toks = lex(p.segments[lead.seg])
    const body = toks[0]?.t === 'word' && toks[0].v.toLowerCase() === 'search' ? toks.slice(1) : toks
    if (!scoped(body, false)) return `The search is not restricted to an allowed index; ${NO_INDEX_HINT}`
  }
  for (let s = 0; s < p.segments.length; s++) {
    if (lead && lead.cmd === 'search' && s === lead.seg) continue
    const cmd = firstWord(p.segments[s])
    if (INDEX_READERS.has(cmd)) {
      if (!scoped(lex(p.segments[s]).slice(1), true)) return `"${cmd}" is not restricted to an allowed index; ${NO_INDEX_HINT}`
    } else if (UNSCOPABLE.has(cmd)) {
      return `"${cmd}" cannot be restricted to the allowed indexes; use search or tstats with index=<name>`
    } else if (cmd === 'union' || cmd === 'multisearch') {
      // 只认 [子搜索] 形式（子搜索各自受同样的检查）；数据集参数（datamodel:x 等）范围不可控
      const toks = lex(p.segments[s]).slice(1)
      for (let i = 0; i < toks.length; i++) {
        const tok = toks[i]
        if (tok.t === 'group') continue
        if (tok.t === 'word' && toks[i + 1]?.t === 'op') {
          i += 2
          continue
        }
        return `"${cmd}" may only combine [subsearches] when an index allowlist is set`
      }
    }
    // inputlookup / makeresults / gentimes 不读索引，白名单不约束（见 splPolicyError 的已知局限）
  }
  return null
}

/**
 * 返回拒绝原因；null 表示放行。必须对已展开的 SPL 调用（预检除外）。
 *
 * 已知局限（白名单是纵深防御，硬边界是 Splunk 角色的 srchIndexesAllowed）：
 *  - lookup / inputlookup 读的是 lookup 文件与 KV store，不是索引，白名单管不到；
 *  - 外部 / 脚本型 lookup（如 dnslookup）会在 Splunk 上发起网络请求，`lookup` 命令本身
 *    放行（ES 的 notable 宏离不开它）；
 *  - 数据模型（datamodel / pivot / from datamodel:）范围不可控，白名单生效时直接拒；
 *    `tstats ... from datamodel=X where index=a` 可以。
 */
export function splPolicyError(spl: string, opts: SplPolicyOptions = {}): string | null {
  if (!spl.trim()) return 'Empty SPL'
  const text = textLayerError(spl)
  if (text) return text
  const parsed = parseSplStructure(spl)
  if (!parsed.ok) return parsed.error
  const allowed = opts.allowedIndexes?.length ? new Set(opts.allowedIndexes.map((x) => x.toLowerCase())) : null
  return walk(parsed.root, (p) => pipelineError(p, opts, allowed))
}
