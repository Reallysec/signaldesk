// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 审计日志哈希链 —— 纯逻辑（无 Prisma / Redis），便于单测。
 *
 * 链怎么来的：每条 AuditLog 在库内由 BEFORE INSERT 触发器入链（迁移
 * 20261023000010_audit_hash_chain_triggers）：
 *
 *   seq      = 本租户上一条 seq + 1（租户内单调、连续）
 *   prevHash = 上一条的 hash；链头是 64 个 '0'，被保留期清理截过的链从锚点 hash 接上
 *   hash     = hex(SHA-256(utf8(canonical(row) + prevHash)))
 *
 * canonical(row) 就是 SQL `jsonb_build_object(...)::text` 的输出。服务端的链校验直接在
 * 库里用同一个 SQL 函数重算（与写入逐字同源，不会因为两份实现的细微差异误报断链）。
 * 本文件的 TS 实现是给**导出文件的外部校验**用的：拿到 JSONL 的人不需要数据库，按这里的
 * 规则（或任何语言照抄）就能重算每一行的 hash、核对 prevHash 首尾相接。
 *
 * jsonb 文本输出的规则（PostgreSQL 16 JsonbToCString）：
 *  - 对象键先按 UTF-8 字节长度、再按字节序排序（不是字典序！"z" 排在 "aa" 前）
 *  - 分隔符固定 ", " 与 ": "，没有多余空白
 *  - 字符串只转义 " \ \b \f \n \r \t 和其余 < 0x20 的控制字符（\u00xx 小写），非 ASCII 原样输出
 *  - 数字是 numeric 的十进制展开，不出现指数：1e21 → 1000000000000000000000，1.5e-7 → 0.00000015
 */
import { createHash } from 'node:crypto'

/** 链头的 prevHash */
export const GENESIS_HASH = '0'.repeat(64)

/** 当前规范化版本；canonical 里的 v 字段 */
export const AUDIT_HASH_VERSION = 1

// ---------------------------------------------------------------------------
// jsonb 文本序列化
// ---------------------------------------------------------------------------

/**
 * JS number → PostgreSQL numeric 的输出文本。
 *
 * why 不能直接 String(n)：JSON.stringify 会给出 1e+21、1.5e-7 这类指数写法，
 * 落进 jsonb 后变成 numeric，读出来是完整十进制展开。哈希算的是库里那份文本。
 */
export function pgNumericText(n: number): string {
  if (!Number.isFinite(n)) {
    // JSON.stringify 会把 NaN/Infinity 写成 null，jsonb 里存的也就是 null
    return 'null'
  }
  if (Object.is(n, -0)) return '0'
  const s = String(n)
  const m = /^(-?)(\d+)(?:\.(\d+))?e([+-]\d+)$/.exec(s)
  if (!m) return s
  const [, sign, intPart, fracPart = '', expStr] = m
  const exp = Number(expStr)
  const digits = intPart + fracPart
  // 小数点在 digits 中的位置
  const point = intPart.length + exp
  let out: string
  if (point <= 0) {
    out = '0.' + '0'.repeat(-point) + digits
  } else if (point >= digits.length) {
    out = digits + '0'.repeat(point - digits.length)
  } else {
    out = digits.slice(0, point) + '.' + digits.slice(point)
  }
  return sign + out
}

/** PostgreSQL escape_json 的等价实现 */
export function pgJsonString(s: string): string {
  let out = '"'
  for (const ch of s) {
    const code = ch.codePointAt(0)!
    switch (ch) {
      case '"': out += '\\"'; break
      case '\\': out += '\\\\'; break
      case '\b': out += '\\b'; break
      case '\f': out += '\\f'; break
      case '\n': out += '\\n'; break
      case '\r': out += '\\r'; break
      case '\t': out += '\\t'; break
      default:
        out += code < 0x20 ? '\\u' + code.toString(16).padStart(4, '0') : ch
    }
  }
  return out + '"'
}

/** jsonb 的键序：先比 UTF-8 字节长度，再逐字节比较 */
export function compareJsonbKeys(a: string, b: string): number {
  const ba = Buffer.from(a, 'utf8')
  const bb = Buffer.from(b, 'utf8')
  if (ba.length !== bb.length) return ba.length - bb.length
  return Buffer.compare(ba, bb)
}

/**
 * 任意 JSON 值 → 与 `value::jsonb::text` 逐字相同的文本。
 * 输入先按 JSON.stringify 的语义归一（undefined 键丢弃、Date 变 ISO 字符串），
 * 因为写库时 Prisma 也是这么序列化的。
 */
export function jsonbText(value: unknown): string {
  return serialize(normalizeJson(value))
}

function normalizeJson(value: unknown): unknown {
  if (value === undefined) return null
  return JSON.parse(JSON.stringify(value) ?? 'null')
}

function serialize(v: unknown): string {
  if (v === null) return 'null'
  if (typeof v === 'boolean') return v ? 'true' : 'false'
  if (typeof v === 'number') return pgNumericText(v)
  if (typeof v === 'string') return pgJsonString(v)
  if (Array.isArray(v)) return '[' + v.map(serialize).join(', ') + ']'
  if (typeof v === 'object') {
    const obj = v as Record<string, unknown>
    const keys = Object.keys(obj).sort(compareJsonbKeys)
    return '{' + keys.map((k) => pgJsonString(k) + ': ' + serialize(obj[k])).join(', ') + '}'
  }
  return 'null'
}

// ---------------------------------------------------------------------------
// 审计记录的规范化与哈希
// ---------------------------------------------------------------------------

/** 参与哈希的字段（与 SQL audit_log_canonical 一一对应） */
export interface AuditHashFields {
  id: string
  tenantId: string
  seq: number
  createdAt: Date | string
  userId: string | null
  userName: string | null
  type: string
  action: string
  description: string | null
  severity: string
  resourceType: string | null
  resourceId: string | null
  resourceName: string | null
  before: unknown
  after: unknown
  ipAddress: string | null
  userAgent: string | null
  method: string | null
  path: string | null
  statusCode: number | null
  duration: number | null
  success: boolean
  errorMessage: string | null
  metadata: unknown
}

/** 与 SQL to_char(createdAt, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') 一致（库里存的就是 UTC） */
function isoMillis(d: Date | string): string {
  return (d instanceof Date ? d : new Date(d)).toISOString()
}

const nn = <T>(v: T | undefined): T | null => (v === undefined ? null : v)

/** 规范化序列化（v1） */
export function auditCanonical(r: AuditHashFields): string {
  return jsonbText({
    v: AUDIT_HASH_VERSION,
    id: r.id,
    tenantId: r.tenantId,
    seq: r.seq,
    createdAt: isoMillis(r.createdAt),
    userId: nn(r.userId),
    userName: nn(r.userName),
    type: r.type,
    action: r.action,
    description: nn(r.description),
    severity: r.severity,
    resourceType: nn(r.resourceType),
    resourceId: nn(r.resourceId),
    resourceName: nn(r.resourceName),
    before: nn(r.before),
    after: nn(r.after),
    ipAddress: nn(r.ipAddress),
    userAgent: nn(r.userAgent),
    method: nn(r.method),
    path: nn(r.path),
    statusCode: nn(r.statusCode),
    duration: nn(r.duration),
    success: r.success,
    errorMessage: nn(r.errorMessage),
    metadata: nn(r.metadata),
  })
}

export function sha256Hex(s: string): string {
  return createHash('sha256').update(s, 'utf8').digest('hex')
}

/** hash = SHA-256(canonical + prevHash) */
export function computeAuditHash(r: AuditHashFields, prevHash: string): string {
  return sha256Hex(auditCanonical(r) + prevHash)
}

// ---------------------------------------------------------------------------
// 链结构与校验
// ---------------------------------------------------------------------------
//
// 每个租户的链分两段，按 seq 升序首尾相接（见迁移 20261023000010 顶部说明）：
//   存量段 seq = -L .. -1：迁移前已有的 L 条记录，由后台回填入链，首条 prevHash = GENESIS
//   新段   seq = 1, 2, ...：迁移后写入，首条 prevHash 同样是 GENESIS
// 衔接规则：-1 之后必须是 1、其 prevHash 为 GENESIS，且 -1 那条的 hash 必须等于回填完成时
// 记下的 legacyTailHash。L = 0（全新安装）时只有新段，链头视为 seq 0。

/** 链头之前的虚拟位置：存量段从 -L 开始，所以链头前是 -L-1；没有存量时是 0 */
export function chainStartSeq(legacyCount: number): number {
  return legacyCount > 0 ? -legacyCount - 1 : 0
}

/** 某 seq 之后应出现的 seq（跨过 0：-1 的下一条是 1） */
export function nextSeq(seq: number): number {
  return seq === -1 ? 1 : seq + 1
}

export type ChainBreakReason =
  /** seq 不连续：中间有记录被删（或被插入了伪造记录） */
  | 'SEQ_GAP'
  /** prevHash 与上一条的 hash 不符：前一条被改过/替换过，或链被拼接 */
  | 'PREV_HASH_MISMATCH'
  /** 按记录内容重算的 hash 与存储值不符：这一条本身被改过 */
  | 'HASH_MISMATCH'
  /** 区间起点的前一条不存在、又没有锚点覆盖：链头被删 */
  | 'MISSING_PREDECESSOR'
  /** 存量段链尾与回填完成时记下的 hash 不符：存量段被整段替换 */
  | 'LEGACY_TAIL_MISMATCH'

export interface ChainBreak {
  reason: ChainBreakReason
  seq: number
  id: string | null
  createdAt: string | null
  expected: string
  actual: string
}

export interface ChainRow {
  id: string
  seq: number
  prevHash: string
  hash: string
  /** 按内容重算的 hash（服务端由 SQL 函数给出，外部校验由 computeAuditHash 给出） */
  recomputed: string
  createdAt?: Date | string
}

/**
 * 有状态的逐行校验器：可以跨批次喂行（服务端按 seq 分批读，大租户一次读不完）。
 * start 是区间之前那一条（或锚点、或链头虚拟位置）的 seq 与 hash。
 * legacyTailHash：存量段回填完成时记下的链尾 hash；跨过 -1 → 1 时核对。
 */
export function createChainVerifier(
  start: { seq: number; hash: string },
  opts: { legacyTailHash?: string | null } = {}
) {
  let lastSeq = start.seq
  let lastHash = start.hash
  let checked = 0

  function brk(row: ChainRow, reason: ChainBreakReason, expected: string, actual: string): ChainBreak {
    return {
      reason,
      seq: row.seq,
      id: row.id,
      createdAt: row.createdAt ? isoMillis(row.createdAt) : null,
      expected,
      actual,
    }
  }

  return {
    /** 返回第一处断链；返回 null 表示这一行没问题 */
    push(row: ChainRow): ChainBreak | null {
      const expectSeq = nextSeq(lastSeq)
      // 新段自成一条：跨段处 prevHash 是创世值，而不是存量链尾
      const crossing = lastSeq === -1
      const expectPrev = crossing ? GENESIS_HASH : lastHash
      if (row.seq !== expectSeq) return brk(row, 'SEQ_GAP', String(expectSeq), String(row.seq))
      if (crossing && opts.legacyTailHash && lastHash !== opts.legacyTailHash) {
        return brk(row, 'LEGACY_TAIL_MISMATCH', opts.legacyTailHash, lastHash)
      }
      if (row.prevHash !== expectPrev) return brk(row, 'PREV_HASH_MISMATCH', expectPrev, row.prevHash)
      if (row.hash !== row.recomputed) return brk(row, 'HASH_MISMATCH', row.recomputed, row.hash)
      checked++
      lastSeq = row.seq
      lastHash = row.hash
      return null
    },
    get checked() {
      return checked
    },
    get last() {
      return { seq: lastSeq, hash: lastHash }
    },
  }
}

/** 一次性校验一段已按 seq 升序排好的行 */
export function verifyChainRows(
  rows: ChainRow[],
  start: { seq: number; hash: string },
  opts: { legacyTailHash?: string | null } = {}
): { ok: boolean; checked: number; break: ChainBreak | null } {
  const v = createChainVerifier(start, opts)
  for (const row of rows) {
    const b = v.push(row)
    if (b) return { ok: false, checked: v.checked, break: b }
  }
  return { ok: true, checked: v.checked, break: null }
}

// ---------------------------------------------------------------------------
// 保留期
// ---------------------------------------------------------------------------

/** PCI DSS 10.5.1：审计日志至少保留 12 个月 */
export const AUDIT_RETENTION_MIN_DAYS = 365
export const AUDIT_RETENTION_DEFAULT_DAYS = 365
/** 上限只是防手滑（输错一位数），十年足够任何合规要求 */
export const AUDIT_RETENTION_MAX_DAYS = 3650
/** 与锚点触发器的硬下限一致（cutoff 至少 30 天前），任何版本、任何配置都不会删得更近 */
export const AUDIT_RETENTION_HARD_FLOOR_DAYS = 30

/**
 * 租户审计保留天数（已授权时）：租户设置 > 环境变量 > 默认 365，结果不低于 365。
 * 返回 0 表示永久保留（只能由环境变量 RETENTION_AUDIT_LOG_DAYS<=0 打开）。
 *
 * why 下限钉死而不是信任配置：保留期过短等于删证据，配置一旦写错（或被人改小）
 * 就是一次不可逆的合规事故；宁可多存。
 */
export function resolveAuditRetentionDays(tenantSetting: unknown, envDays: number): number {
  if (typeof tenantSetting === 'number' && Number.isInteger(tenantSetting) && tenantSetting > 0) {
    return Math.min(Math.max(tenantSetting, AUDIT_RETENTION_MIN_DAYS), AUDIT_RETENTION_MAX_DAYS)
  }
  if (envDays <= 0) return 0
  return Math.max(envDays, AUDIT_RETENTION_MIN_DAYS)
}

