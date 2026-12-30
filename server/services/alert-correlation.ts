// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { createHash } from 'crypto'

/**
 * 告警关联/聚合的纯函数逻辑。
 *
 * 解决两个问题（why）：
 * 1. 告警风暴 → 工单风暴：同一主机/IP/用户在短时间内触发大量不同规则的告警，
 *    原逻辑每个新指纹都建一张工单。这里提供 deriveCorrelation 抽出"关联实体"，
 *    调用方据此把新告警归并到该实体近期已存在的活跃工单上，而非总建新单。
 * 2. 动态标题噪声：原兜底指纹 `fp-provider-title-ruleName` 里 title 常含时间戳/随机 ID，
 *    导致每条告警指纹都唯一、精确去重失效。stableFingerprint 只锚定稳定字段
 *    （规则名 + 主实体），把易变的 title 从指纹里剔除。
 *
 * 纯函数、无 IO，便于单测。
 */

/** normalizeAlert 产出的、关联逻辑关心的子集 */
export interface CorrelatableAlert {
  provider: string
  title: string
  ruleName: string
  hostnames: string[]
  sourceIps: string[]
  usernames: string[]
  destIps: string[]
}

/** Alert 上可用于 hasSome 查询的数组字段名，按关联优先级排序 */
export const CORRELATION_FIELDS = ['hostnames', 'sourceIps', 'usernames', 'destIps'] as const
export type CorrelationField = (typeof CORRELATION_FIELDS)[number]

export interface Correlation {
  field: CorrelationField
  key: string
}

/**
 * 抽取用于"同实体归并"的主关联键。
 *
 * 优先级：主机名 > 源 IP > 用户名 > 目标 IP。
 * why 这个顺序：同一台主机的多条不同告警最可能是同一次事件的不同侧面；
 * 源 IP 次之（攻击者视角），用户名再次；目标 IP 兜底。
 * 取第一个非空数组的首个元素；全空返回 null（无法关联，只能各自建单）。
 */
export function deriveCorrelation(a: Pick<CorrelatableAlert, CorrelationField>): Correlation | null {
  for (const field of CORRELATION_FIELDS) {
    const arr = a[field]
    const key = arr?.find((v) => v && v.trim())
    if (key) return { field, key }
  }
  return null
}

/**
 * 生成稳定兜底指纹（仅在 provider 未自带 fingerprint 时调用）。
 *
 * 锚定「规则名 + 主实体」——这两者在同类告警重复出现时保持不变，
 * 从而让精确去重真正生效。只有当规则名与实体全部缺失时，才退回对 title 做哈希
 * （此时无更稳定的信号，哈希至少保证长度可控、不含原始噪声）。
 */
export function stableFingerprint(a: CorrelatableAlert): string {
  const entity = deriveCorrelation(a)?.key ?? ''
  const ruleName = a.ruleName?.trim() ?? ''

  if (ruleName || entity) {
    return `fp-${a.provider}-${ruleName}-${entity}`.slice(0, 255)
  }

  // 无规则名也无实体：title 是唯一信号但可能含动态噪声 → 哈希收敛
  const hash = createHash('sha1').update(a.title || '').digest('hex').slice(0, 16)
  return `fp-${a.provider}-${hash}`
}

/**
 * 工单优先级高低比较：P1 最高、P4 最低。
 * 返回 true 表示 next 比 current 更紧急（应提升工单优先级）。
 * 未知值视为最低，避免误升级。
 */
const PRIORITY_RANK: Record<string, number> = { P1: 4, P2: 3, P3: 2, P4: 1 }
export function isHigherPriority(next: string, current: string): boolean {
  return (PRIORITY_RANK[next] ?? 0) > (PRIORITY_RANK[current] ?? 0)
}

/**
 * 是否把新告警归并进已有活跃工单。
 *
 * 规则（why）：仅当新告警「不比」现有工单更紧急时才归并；更紧急者应另建单、
 * 走正常路径触发"新工单"通知。否则高危告警会被静默并入低优先级工单，
 * 且归并路径不发通知——SOC 不盯看板就会漏掉真事故。
 */
export function shouldMergeIntoParent(newPriority: string, parentPriority: string): boolean {
  return !isHigherPriority(newPriority, parentPriority)
}

/**
 * 攻击链自动关联的上限（why）：同一个 IP 在风暴里可能挂着几十张单，不设上限的话
 * 一张新单会关联成百上千张旧单，关联区块和时间线都没法看。
 * - CHAIN_LINK_MAX：一张新单最多自动关联几张旧单（取最近的）
 * - CHAIN_LINK_TARGET_CAP：旧单身上已有这么多 RELATES_TO 就不再往上挂（风暴里被反复关联的单）
 */
export const CHAIN_LINK_MAX = 5
export const CHAIN_LINK_TARGET_CAP = 20

/**
 * 不拿来串攻击链的泛化实体（小写比较）。
 *
 * why 用黑名单而不是只认 hostnames / sourceIps：提权、外传这类云审计告警常常只有用户名
 * 能把阶段串起来（K2 IAM 提权就是按受害账号），只认主机 / IP 会丢掉这类链。但 root、
 * administrator、localhost、公共 DNS 这些值在毫不相干的告警里都会出现，按它们串会把
 * 整个租户的单连成一条「攻击链」。归并逻辑不受影响（那是原有行为，另行评估）。
 */
export const GENERIC_CHAIN_ENTITIES: readonly string[] = [
  // 账号
  'admin', 'administrator', 'root', 'system', 'nt authority\\system', 'local system', 'localsystem',
  'guest', 'nobody', 'unknown', 'anonymous', 'n/a', '-', 'null', 'none',
  // 本机 / 未指定地址
  'localhost', '127.0.0.1', '::1', '0.0.0.0', '::',
  // 公共 DNS
  '8.8.8.8', '8.8.4.4', '1.1.1.1', '1.0.0.1', '9.9.9.9', '149.112.112.112', '208.67.222.222', '208.67.220.220',
  '114.114.114.114', '223.5.5.5', '223.6.6.6', '119.29.29.29',
]
const GENERIC_SET = new Set(GENERIC_CHAIN_ENTITIES)

export function isGenericEntity(key: string): boolean {
  return GENERIC_SET.has(key.trim().toLowerCase())
}

export interface ChainCandidate {
  id: string
  ticketNumber: string
  priority: string
  /** 该工单作为源的 RELATES_TO 条数 */
  relationCount: number
}

/**
 * 「更紧急另建单」时，挑出新单要自动关联的同实体旧单。
 *
 * 规则（why）：更紧急的告警另建单是为了让高危走自己的 SLA 与通知（见 shouldMergeIntoParent），
 * 但爆破 → 提权 → 外传这样拆成几张单后，分析员得自己去串。这里只挑比新单「不紧急」的旧单
 * （就是被拆开的前序阶段），按调用方给的新近顺序取前 max 张，已被关联太多的旧单跳过。
 */
export function selectChainLinks(
  newPriority: string,
  candidates: ChainCandidate[],
  opts: { max?: number; targetCap?: number } = {}
): ChainCandidate[] {
  const max = opts.max ?? CHAIN_LINK_MAX
  const targetCap = opts.targetCap ?? CHAIN_LINK_TARGET_CAP
  return candidates
    .filter((c) => isHigherPriority(newPriority, c.priority) && c.relationCount < targetCap)
    .slice(0, max)
}
