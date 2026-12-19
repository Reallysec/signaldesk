// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 资产台账 / CMDB（5-1）。
 *
 * Asset 表在本次之前是**全库零 Prisma 调用**的空表 —— 建好了从没接过线。
 * 这里把它接起来，并按项目既定约定处理它自带的三个坏列：
 * vulnerabilityCount / openTicketCount / alertCount 已在迁移里删净，
 * 计数一律从事实表实时派生（同 0-3 的 User.currentWip、2-3 的 UserGroup.memberIds）。
 *
 * 两条关联各有各的事实源，**方向不同，不要混**：
 *   - 工单 与 资产：人工/自动写进 `Ticket.assetIds`（数组列 + GIN）。
 *     这是一条**声明**：「这张工单处理的是这些资产」，需要留痕，所以落列。
 *   - 告警 与 资产：**不落任何列**，按 IOC（IP / 主机名）实时匹配。
 *     why：告警的 sourceIps/destIps/hostnames 是 SIEM 给的原始事实，资产的
 *     ipAddresses/hostname/fqdn 是 CMDB 给的原始事实，两边都会变。落一张关联表
 *     意味着任意一边一改，关联就悄悄过期，而且没有任何东西会去修它。
 */

import type { Prisma } from '@prisma/client'

import { prisma } from '../lib/prisma'
import { OPEN_TICKET_STATUSES } from './ticket-state-machine'


// ========== 纯函数层 ==========

/**
 * 主机名归一：小写 + 去掉 FQDN 尾点 + 去空白。
 *
 * why 只在**查询侧**归一、不改写入：告警摄入路径（webhook / SIEM 同步）是热路径，
 * 且 rawPayload 要保持与 SIEM 原文一致以便追溯。在这里做变体匹配的代价只是多一个
 * 数组元素，比在摄入侧改写原始证据小得多。
 */
export function normalizeHostname(value: string): string {
  return value.trim().toLowerCase().replace(/\.$/, '')
}

/**
 * 生成主机名的匹配变体（原样 + 归一化，去重去空）。
 *
 * ponytail: 只做「原样 + 小写去尾点」两种。真实环境里主机名几乎都是小写，
 * 剩下的边角（短名 vs FQDN 互查、大小写混排的 NetBIOS 名）留给同步侧统一，
 * 不在查询里堆更多变体 —— 每多一个变体就是 GIN 多扫一遍。
 */
export function hostnameVariants(values: Array<string | null | undefined>): string[] {
  const out = new Set<string>()
  for (const v of values) {
    if (!v) continue
    const raw = v.trim()
    if (!raw) continue
    out.add(raw)
    out.add(normalizeHostname(raw))
  }
  return [...out]
}

/** 去重去空的 IP 列表 */
export function cleanIps(values: Array<string | null | undefined>): string[] {
  const out = new Set<string>()
  for (const v of values) {
    const s = (v ?? '').trim()
    if (s) out.add(s)
  }
  return [...out]
}

export interface AssetIocs {
  ips: string[]
  hostnames: string[]
}

/** 从一个资产身上取出可用于撞告警的 IOC */
export function assetIocs(asset: {
  ipAddresses: string[]
  hostname: string | null
  fqdn: string | null
}): AssetIocs {
  return {
    ips: cleanIps(asset.ipAddresses),
    hostnames: hostnameVariants([asset.hostname, asset.fqdn]),
  }
}

/** 从一条告警身上取出 IOC —— 与 assetIocs 对称，两边用同一套清洗规则 */
export function alertIocs(alert: {
  sourceIps: string[]
  destIps: string[]
  hostnames: string[]
}): AssetIocs {
  return {
    ips: cleanIps([...alert.sourceIps, ...alert.destIps]),
    hostnames: hostnameVariants(alert.hostnames),
  }
}

/** IOC 全空的资产/告警撞不上任何东西 —— 提前判掉，避免发一条必然空集的查询 */
export function hasIocs(iocs: AssetIocs): boolean {
  return iocs.ips.length > 0 || iocs.hostnames.length > 0
}

// ========== 聚合层 ==========

/**
 * 每个资产的在办工单数（替代删掉的 Asset.openTicketCount）。
 *
 * Ticket.assetIds 是数组列，Prisma 的 groupBy 按不了数组元素，所以走 raw：
 * `unnest` 把数组摊平再 GROUP BY。一条查询算完所有资产，与资产数无关。
 */
export async function countOpenTicketsByAsset(
  tenantId: string,
  assetIds: string[]
): Promise<Map<string, number>> {
  if (assetIds.length === 0) return new Map()
  const rows = await prisma.$queryRaw<Array<{ id: string; count: number }>>`
    SELECT a AS id, COUNT(*)::int AS count
    FROM "Ticket" t, unnest(t."assetIds") AS a
    WHERE t."tenantId" = ${tenantId}
      AND t."isDeleted" = false
      AND t."status" = ANY(${OPEN_TICKET_STATUSES as unknown as string[]}::"TicketStatus"[])
      AND a = ANY(${assetIds})
    GROUP BY a
  `
  return new Map(rows.map((r) => [r.id, Number(r.count)]))
}

/** 按 IOC 反查资产：给一条告警找出它打到了哪些资产 */
export async function matchAssetsByIocs(tenantId: string, iocs: AssetIocs) {
  if (!hasIocs(iocs)) return []
  const or: Array<Record<string, unknown>> = []
  if (iocs.ips.length > 0) or.push({ ipAddresses: { hasSome: iocs.ips } })
  if (iocs.hostnames.length > 0) {
    or.push({ hostname: { in: iocs.hostnames, mode: 'insensitive' } })
    or.push({ fqdn: { in: iocs.hostnames, mode: 'insensitive' } })
  }
  return prisma.asset.findMany({
    where: { tenantId, status: { not: 'DECOMMISSIONED' }, OR: or },
    select: { id: true, name: true, hostname: true, type: true, criticality: true },
    // 关键资产排在前面：自动关联要截断时，先保住重要的
    orderBy: [{ criticality: 'asc' }, { name: 'asc' }],
    take: 50,
  })
}

/**
 * 按资产查关联告警。
 *
 * 走 Alert 的三个 GIN 索引（sourceIps / destIps / hostnames）。
 * 主机名用变体列表做等值匹配而不是 `contains`：`contains` 用不了 GIN，
 * 且 "web-01" 会误撞 "web-011"。
 */
export async function listAlertsForAsset(
  tenantId: string,
  iocs: AssetIocs,
  opts: { skip: number; take: number }
) {
  if (!hasIocs(iocs)) return { items: [], total: 0 }

  const or: Array<Record<string, unknown>> = []
  if (iocs.ips.length > 0) {
    or.push({ sourceIps: { hasSome: iocs.ips } })
    or.push({ destIps: { hasSome: iocs.ips } })
  }
  if (iocs.hostnames.length > 0) or.push({ hostnames: { hasSome: iocs.hostnames } })

  const where = { tenantId, OR: or }
  const [items, total] = await Promise.all([
    prisma.alert.findMany({
      where,
      select: {
        id: true, alertId: true, title: true, severity: true, status: true,
        sourcePlatform: true, sourceIps: true, destIps: true, hostnames: true,
        ticketId: true, ticketNumber: true, alertTime: true,
      },
      orderBy: { alertTime: 'desc' },
      skip: opts.skip,
      take: opts.take,
    }),
    prisma.alert.count({ where }),
  ])
  return { items, total }
}

/** 按资产查历史工单（走 Ticket.assetIds 的 GIN 索引） */
export async function listTicketsForAsset(
  tenantId: string,
  assetId: string,
  opts: { skip: number; take: number }
) {
  const where = { tenantId, isDeleted: false, assetIds: { has: assetId } }
  const [items, total] = await Promise.all([
    prisma.ticket.findMany({
      where,
      select: {
        id: true, ticketNumber: true, title: true, status: true, priority: true,
        assigneeId: true, category: true, createdAt: true, resolvedAt: true,
      },
      orderBy: { createdAt: 'desc' },
      skip: opts.skip,
      take: opts.take,
    }),
    prisma.ticket.count({ where }),
  ])
  return { items, total }
}

// ========== CMDB / SIEM 同步 ==========

/** 同步时用哪个字段认「同一台机器」 */
export const SYNC_MATCH_FIELDS = ['hostname', 'cloudResourceId', 'serialNumber'] as const
export type SyncMatchField = (typeof SYNC_MATCH_FIELDS)[number]

export interface SyncResult {
  created: number
  updated: number
  skipped: Array<{ index: number; reason: string }>
}

/**
 * 批量幂等 upsert —— 外部 CMDB / SIEM 把资产推进来的入口。
 *
 * why 不写 CMDB 连接器：没有一个真实的目标系统可对接、可测试，写出来的只能是
 * 一个凭想象拼的 HTTP 客户端。反过来做成「推」的入口，任何 CMDB 用一个 cron +
 * curl 就能接上，而且这条路径是能真跑通、能测的（与 3-1 拒绝实现
 * siem_close_alerts 是同一个判断：宁可不做，也不要一个永远「成功」的假功能）。
 *
 * why 不用 Prisma upsert：Asset 上没有除主键外的唯一约束，upsert 无从下手。
 * 而加唯一约束是错的 —— hostname 在真实环境里合法重复（不同环境同名机器），
 * 加上去会让第二个环境的资产入不了库。
 *
 * ponytail: 因此这里是「查—分—写」，并发调用同一批数据会插出重复行。同步接口
 * 按单实例串行设计（cron 拉一次推一次），够用。真要并发，正解是让调用方带一个
 * 稳定的外部 id 并加 (tenantId, externalId) 唯一约束，而不是在这里加锁。
 */
export async function upsertAssetsFromSync(
  tenantId: string,
  rows: Array<Record<string, unknown>>,
  matchBy: SyncMatchField,
  actor: { id?: string; name?: string }
): Promise<SyncResult> {
  const result: SyncResult = { created: 0, updated: 0, skipped: [] }
  if (rows.length === 0) return result

  // 先把批内的匹配键收齐，一次查出已存在的资产 —— 逐条 findFirst 就是 N+1
  const keyed = rows.map((r, index) => {
    const raw = r[matchBy]
    const key = typeof raw === 'string' ? raw.trim() : ''
    return { index, row: r, key }
  })

  const keys = [...new Set(keyed.filter((k) => k.key).map((k) => k.key))]
  const existing =
    keys.length > 0
      ? await prisma.asset.findMany({
          where: { tenantId, [matchBy]: { in: keys } },
          select: { id: true, [matchBy]: true },
        })
      : []
  // 显式声明泛型：matchBy 是计算属性名，select 出来的行在类型上没有那个键，
  // 让 TS 从 map() 里反推会得到 Map<never, never>
  const idByKey = new Map<string, string>()
  for (const e of existing as Array<Record<string, unknown>>) {
    const k = e[matchBy]
    if (typeof k === 'string' && typeof e.id === 'string') idByKey.set(k, e.id)
  }

  for (const { index, row, key } of keyed) {
    if (!key) {
      result.skipped.push({ index, reason: `缺少匹配字段 ${matchBy}` })
      continue
    }
    const id = idByKey.get(key)
    if (id) {
      // 同步只覆盖本次带来的字段，不把没提到的字段清空 ——
      // CMDB 通常只管硬件属性，把人工在这里补的 owner / tags 抹掉是净损失
      await prisma.asset.update({
        where: { id },
        data: { ...row, lastScanDate: new Date() } as Prisma.AssetUncheckedUpdateInput,
      })
      result.updated += 1
    } else {
      const created = await prisma.asset.create({
        data: {
          ...row,
          tenantId,
          // 同步方没给名字就用匹配键兜底 —— name 是必填列，缺了整批都落不了库
          name: typeof row.name === 'string' && row.name.trim() ? row.name : key,
          lastScanDate: new Date(),
          createdById: actor.id ?? null,
          createdByName: actor.name ?? null,
        } as Prisma.AssetUncheckedCreateInput,
        select: { id: true },
      })
      idByKey.set(key, created.id) // 同一批里重复出现的键，后一条走 update
      result.created += 1
    }
  }
  return result
}
