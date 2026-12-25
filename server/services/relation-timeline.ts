// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 工单关联类时间线（RELATION_ADDED / RELATION_REMOVED）按查看人可见范围收窄（纯函数）。
 *
 * why：手工关联、复发关联、攻击链自动关联都会把对端单号写进本单时间线。GROUP 可见范围下，
 * 关联区块已经按范围过滤了对端，时间线若原样返回，范围外工单的单号仍能从这里读到。
 * 这里统一：查看人看不到的对端，单号从 description 和 metadata 里摘掉，描述改成计数。
 * 对端从两处认：metadata 里的工单 id（新记录都写），以及 description 里的单号（老记录只有它）。
 */

export const RELATION_TIMELINE_ACTIONS = ['RELATION_ADDED', 'RELATION_REMOVED'] as const

/** 工单编号格式见 lib/ticket-number.ts（TKT-YYYYMM-NNNNNN） */
const TICKET_NUMBER_RE = /TKT-\d{6}-\d+/g

/** metadata 里指向对端工单的 id 字段（复发：previous / next；手工：target；攻击链：relatedTicketIds） */
const PEER_ID_KEYS = ['previousTicketId', 'nextTicketId', 'targetTicketId'] as const

export interface RelationTimelineEntry {
  action: string
  description: string
  metadata: unknown
}

export interface PeerRefs {
  ids: string[]
  numbers: string[]
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null
}

export function isRelationEntry(e: { action: string }): boolean {
  return (RELATION_TIMELINE_ACTIONS as readonly string[]).includes(e.action)
}

/** 一条关联记录引用到的对端工单（id 与单号，可能只有其一） */
export function peerRefsOf(e: RelationTimelineEntry): PeerRefs {
  if (!isRelationEntry(e)) return { ids: [], numbers: [] }
  const m = asRecord(e.metadata)
  const ids = new Set<string>()
  const numbers = new Set<string>(e.description.match(TICKET_NUMBER_RE) ?? [])
  if (m) {
    for (const k of PEER_ID_KEYS) if (typeof m[k] === 'string') ids.add(m[k] as string)
    if (Array.isArray(m.relatedTicketIds)) for (const id of m.relatedTicketIds) if (typeof id === 'string') ids.add(id)
    if (Array.isArray(m.relatedTicketNumbers)) for (const n of m.relatedTicketNumbers) if (typeof n === 'string') numbers.add(n)
  }
  return { ids: [...ids], numbers: [...numbers] }
}

/**
 * 收窄一条记录。hidden 是查看人看不到的对端（id 与单号两套，调用方按同一批工单填）。
 * 不是关联记录、或没引用到看不到的对端：原样返回。
 */
export function redactRelationEntry<E extends RelationTimelineEntry>(
  entry: E,
  hidden: { ids: Set<string>; numbers: Set<string> }
): E {
  if (!isRelationEntry(entry)) return entry
  const m = asRecord(entry.metadata) ?? {}

  // 攻击链记录：可见的对端保留，总数记 linkedCount（前端按个数显示）
  if (m.attackChain === true && Array.isArray(m.relatedTicketIds)) {
    const ids = m.relatedTicketIds as string[]
    const numbers = Array.isArray(m.relatedTicketNumbers) ? (m.relatedTicketNumbers as string[]) : []
    const keep = ids
      .map((id, i) => [id, numbers[i]] as const)
      .filter(([id, n]) => !hidden.ids.has(id) && !(n && hidden.numbers.has(n)))
    if (keep.length === ids.length) return entry
    const entity = `${String(m.correlationField)}=${String(m.correlationKey)}`.slice(0, 200)
    return {
      ...entry,
      description: tr(
        `因同一实体 ${entity} 的更高严重度告警自动关联了 ${ids.length} 张同实体工单`,
        `Linked automatically to ${ids.length} tickets on the same entity ${entity} after a more severe alert`
      ),
      metadata: {
        ...m,
        relatedTicketIds: keep.map(([id]) => id),
        relatedTicketNumbers: keep.map(([, n]) => n),
        linkedCount: ids.length,
      },
    }
  }

  // 手工关联、复发关联：引用到看不到的对端就整条改成计数，对端 id / 单号全部摘掉
  const refs = peerRefsOf(entry)
  // id 与单号通常指同一张：按 id、单号各自命中数取较大者作张数（一条记录通常只指一张）
  const count = Math.max(
    refs.ids.filter((id) => hidden.ids.has(id)).length,
    refs.numbers.filter((n) => hidden.numbers.has(n)).length
  )
  if (count === 0) return entry
  const rest: Record<string, unknown> = { ...m }
  for (const k of PEER_ID_KEYS) delete rest[k]
  delete rest.relatedTicketIds
  delete rest.relatedTicketNumbers
  return {
    ...entry,
    description:
      entry.action === 'RELATION_REMOVED'
        ? `移除了与 ${count} 张你无权查看的工单的关联`
        : `关联了 ${count} 张你无权查看的工单`,
    metadata: { ...rest, hiddenLinkedCount: count },
  }
}import { tr } from '../lib/locale'

