// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { Hono } from 'hono'
import { timingSafeEqual } from 'node:crypto'
import { prisma } from '../lib/prisma'
import { logger } from '../lib/logger'
import { overduePageCount } from '../services/oncall/paging'
import { ALERT_STATUSES, TICKET_PRIORITIES, TICKET_STATUSES } from '../domain/enums'
import {
  slaAttachQueue,
  slaCheckQueue,
  notificationQueue,
  aiTriageQueue,
  ldapSyncQueue,
  retentionQueue,
  automationQueue,
  reportQueue,
} from '../lib/queue'

/**
 * GET /api/metrics —— Prometheus 抓取端点。
 *
 * why 不引 prom-client：需要的只是 exposition 文本格式（几行 HELP/TYPE + 样本行），
 * 没有直方图、没有 exemplar、没有多进程聚合。为一个字符串拼接引一个依赖不划算。
 *
 * why 默认关闭：指标里有工单量、告警量、租户数 —— 对竞争对手和攻击者都是情报
 * （工单量看得出客户规模，SLA 违约率看得出运维水平）。自托管实例常常直接挂公网，
 * 默认开放等于免认证泄露。未设 METRICS_TOKEN 时返回 404 而不是 403：
 * 403 等于告诉扫描器「这里有个端点，只是你没令牌」。
 *
 * why 不做许可门禁：可观测性是运维底线，不是商业特征。企业 SRE 接不进监控
 * 就不会让这个系统进生产 —— 把它锁进企业版等于拿运维安全当筹码。
 */
export const metricsRoutes = new Hono()

/** 抓取结果缓存窗口。防抓取间隔配错（1s）把工单表的聚合查询打成持续负载。 */
const CACHE_MS = 10_000
let cache: { at: number; body: string } | null = null

function tokenMatches(header: string | undefined, expected: string): boolean {
  const got = header?.replace(/^Bearer\s+/i, '') ?? ''
  const a = Buffer.from(got)
  const b = Buffer.from(expected)
  // 长度不等时 timingSafeEqual 会抛，先比长度；长度本身不是秘密
  return a.length === b.length && timingSafeEqual(a, b)
}

metricsRoutes.get('/', async (c) => {
  const expected = process.env.METRICS_TOKEN?.trim()
  if (!expected) return c.notFound()
  if (!tokenMatches(c.req.header('Authorization'), expected)) return c.notFound()

  if (cache && Date.now() - cache.at < CACHE_MS) {
    return c.text(cache.body, 200, { 'Content-Type': 'text/plain; version=0.0.4' })
  }

  const body = await collect()
  cache = { at: Date.now(), body }
  return c.text(body, 200, { 'Content-Type': 'text/plain; version=0.0.4' })
})

// ================================================================
// 采集
// ================================================================

const QUEUES = [
  ['sla-attach', slaAttachQueue],
  ['sla-check', slaCheckQueue],
  ['notification', notificationQueue],
  ['ai-triage', aiTriageQueue],
  ['ldap-sync', ldapSyncQueue],
  ['retention', retentionQueue],
  ['automation', automationQueue],
  ['report', reportQueue],
] as const

async function collect(): Promise<string> {
  const out: string[] = []

  // —— 进程 ——
  const mem = process.memoryUsage()
  out.push(
    gauge('signaldesk_up', '始终为 1；抓不到即实例不可达', [[{}, 1]]),
    gauge('signaldesk_uptime_seconds', '进程运行时长', [[{}, Math.round(process.uptime())]]),
    gauge('signaldesk_process_resident_memory_bytes', '常驻内存', [[{}, mem.rss]]),
    gauge('signaldesk_process_heap_used_bytes', '已用堆内存', [[{}, mem.heapUsed]])
  )

  // —— 依赖健康 ——
  // 每次抓取两个轻查询。放进来是因为 /health 只有人去看，指标才会触发告警。
  const [dbUp, redisUp] = await Promise.all([probeDb(), probeRedis()])
  out.push(
    gauge('signaldesk_dependency_up', '依赖是否可达（1 可达 / 0 不可达）', [
      [{ dependency: 'database' }, dbUp],
      [{ dependency: 'redis' }, redisUp],
    ])
  )

  // —— 队列积压 ——
  // 队列堆积是最早暴露「worker 挂了」的信号，比工单指标更该先接告警。
  const queueSamples: Sample[] = []
  for (const [name, q] of QUEUES) {
    try {
      const counts = await q.getJobCounts('waiting', 'active', 'delayed', 'failed')
      for (const state of ['waiting', 'active', 'delayed', 'failed'] as const) {
        queueSamples.push([{ queue: name, state }, counts[state] ?? 0])
      }
    } catch (err) {
      // Redis 抖动不该让整个抓取失败 —— 少几条样本好过 500
      logger.warn({ queue: name, err: (err as Error).message }, '[metrics] 队列计数失败')
    }
  }
  if (queueSamples.length) {
    out.push(gauge('signaldesk_queue_jobs', '队列任务数（按状态）', queueSamples))
  }

  // —— 业务 ——
  // why 不带 tenant 标签：标签值会进 Prometheus 的时间序列名，租户名/ID 就此
  // 落进监控系统并被无限期保留 —— 既是数据外泄面，也让基数随租户数增长。
  // 需要按租户看的场景走产品内报表，不走 /metrics。
  try {
    const [byStatus, byPriority, alerts, breaches, tenants] = await Promise.all([
      prisma.ticket.groupBy({ by: ['status'], where: { isDeleted: false }, _count: true }),
      prisma.ticket.groupBy({
        by: ['priority'],
        where: { isDeleted: false, status: { notIn: ['RESOLVED', 'CLOSED'] } },
        _count: true,
      }),
      prisma.alert.groupBy({ by: ['status'], _count: true }),
      prisma.slaBreach.count(),
      prisma.tenant.count(),
    ])
    // 值班巡检停摆时呼叫不会推进、也不报错：超期未推进的 OPEN 呼叫数 > 0 就该告警
    const overduePages = await overduePageCount()

    out.push(
      gauge(
        'signaldesk_tickets',
        '工单数（按状态，不含已删除）',
        withZeros(TICKET_STATUSES, 'status', byStatus, (r) => r.status)
      ),
      gauge(
        'signaldesk_tickets_open',
        '未结工单数（按优先级）',
        withZeros(TICKET_PRIORITIES, 'priority', byPriority, (r) => r.priority)
      ),
      gauge(
        'signaldesk_alerts',
        '告警数（按状态）',
        withZeros(ALERT_STATUSES, 'status', alerts, (r) => r.status)
      ),
      counter('signaldesk_sla_breaches_total', 'SLA 违约累计条数', [[{}, breaches]]),
      gauge('signaldesk_tenants', '租户数', [[{}, tenants]]),
      gauge('signaldesk_oncall_overdue_pages', '到点 2 分钟以上仍未推进的值班呼叫数（> 0 说明值班巡检停摆）', [[{}, overduePages]])
    )
  } catch (err) {
    logger.warn({ err: (err as Error).message }, '[metrics] 业务指标采集失败')
  }

  return out.join('\n') + '\n'
}

async function probeDb(): Promise<number> {
  try {
    await prisma.$queryRaw`SELECT 1`
    return 1
  } catch {
    return 0
  }
}

async function probeRedis(): Promise<number> {
  try {
    const { getRedisConnection } = await import('../lib/redis')
    const redis = getRedisConnection()
    // 断连时 ping() 会一直等重连，抓取超时反而看不到「Redis 挂了」
    if (redis.status !== 'ready') return 0
    await redis.ping()
    return 1
  } catch {
    return 0
  }
}

// ================================================================
// exposition 格式
// ================================================================

type Labels = Record<string, string>
type Sample = [Labels, number]

/**
 * 把 groupBy 的结果补齐成「枚举全集 × 计数」，缺的补 0。
 *
 * why 必须补零：groupBy 只返回有数据的那几档。计数掉到 0 的那一档会**整条样本
 * 消失**，Prometheus 里表现为时间序列断掉 —— 「这个状态没有工单」和「采集挂了」
 * 从此无法区分，而基于它的告警规则（比如 P1 未结数为 0 才算健康）会跟着静默失效。
 * 一条永远存在、值可以是 0 的 gauge，才是能拿来告警的 gauge。
 */
function withZeros<T>(
  all: readonly string[],
  label: string,
  rows: T[],
  keyOf: (row: T) => string
): Sample[] {
  const counts = new Map<string, number>(all.map((v) => [v, 0]))
  for (const row of rows) {
    const key = keyOf(row)
    // 枚举外的值（迁移中新增、代码还没跟上）照样输出，不能悄悄吞掉
    counts.set(key, (counts.get(key) ?? 0) + (row as { _count: number })._count)
  }
  return [...counts].map(([value, count]) => [{ [label]: value }, count])
}

function gauge(name: string, help: string, samples: Sample[]): string {
  return block(name, help, 'gauge', samples)
}

function counter(name: string, help: string, samples: Sample[]): string {
  return block(name, help, 'counter', samples)
}

function block(name: string, help: string, type: string, samples: Sample[]): string {
  const lines = [`# HELP ${name} ${help}`, `# TYPE ${name} ${type}`]
  for (const [labels, value] of samples) {
    lines.push(`${name}${renderLabels(labels)} ${value}`)
  }
  return lines.join('\n')
}

function renderLabels(labels: Labels): string {
  const keys = Object.keys(labels)
  if (!keys.length) return ''
  // 标签值全部来自枚举与内部常量，仍按规范转义 —— 免得日后有人塞进自由文本
  const body = keys.map((k) => `${k}="${escapeLabel(labels[k])}"`).join(',')
  return `{${body}}`
}

function escapeLabel(v: string): string {
  return v.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n')
}
