// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'

/**
 * /api/metrics 的门禁与输出格式。
 *
 * 三条不变式：
 *  1. 未设 METRICS_TOKEN 时端点不存在；令牌不对也是 404，不是 403 ——
 *     403 等于告诉扫描器「这里有个端点，只是你没令牌」。
 *  2. 输出是合法的 Prometheus exposition 文本（每个指标都有 HELP/TYPE）。
 *  3. **不带任何租户维度的标签** —— 标签值会进时间序列名，租户名/ID 就此落进
 *     监控系统并被无限期保留，既是外泄面，基数也随租户数增长。
 */

process.env.JWT_SECRET ||= 'test-jwt-secret-at-least-32-chars-long-xxxx'

vi.mock('../../server/lib/queue', () => {
  const fake = {
    getJobCounts: vi.fn(async () => ({ waiting: 1, active: 2, delayed: 3, failed: 4 })),
  }
  return {
    slaAttachQueue: fake, slaCheckQueue: fake, notificationQueue: fake,
    aiTriageQueue: fake, ldapSyncQueue: fake, retentionQueue: fake,
    automationQueue: fake, reportQueue: fake,
  }
})

const { metricsRoutes } = await import('../../server/routes/metrics')
const { prisma } = await import('../../server/lib/prisma')

const TOKEN = 'metrics-token-for-test'
const prev = process.env.METRICS_TOKEN

function get(headers: Record<string, string> = {}) {
  return metricsRoutes.request('/', { headers })
}

afterAll(async () => {
  if (prev === undefined) delete process.env.METRICS_TOKEN
  else process.env.METRICS_TOKEN = prev
  await prisma.$disconnect()
})

describe('/metrics 门禁', () => {
  it('未设 METRICS_TOKEN：端点不存在', async () => {
    delete process.env.METRICS_TOKEN
    expect((await get()).status).toBe(404)
  })

  it('令牌不对：也是 404，不暴露端点存在', async () => {
    process.env.METRICS_TOKEN = TOKEN
    expect((await get({ Authorization: 'Bearer wrong' })).status).toBe(404)
    // 长度相同但内容不同 —— 常量时间比对的另一半
    expect((await get({ Authorization: 'Bearer ' + 'x'.repeat(TOKEN.length) })).status).toBe(404)
    // 缺 Authorization 头
    expect((await get()).status).toBe(404)
  })

  it('令牌正确：200 + Prometheus 内容类型', async () => {
    process.env.METRICS_TOKEN = TOKEN
    const res = await get({ Authorization: `Bearer ${TOKEN}` })
    expect(res.status).toBe(200)
    expect(res.headers.get('Content-Type')).toContain('text/plain')
  })
})

describe('/metrics 输出', () => {
  let body = ''

  beforeAll(async () => {
    process.env.METRICS_TOKEN = TOKEN
    body = await (await get({ Authorization: `Bearer ${TOKEN}` })).text()
  })

  it('每个指标都带 HELP 与 TYPE', () => {
    const names = [...body.matchAll(/^# TYPE (\S+) /gm)].map((m) => m[1])
    expect(names.length).toBeGreaterThan(0)
    for (const n of names) {
      expect(body).toContain(`# HELP ${n} `)
      // 至少有一条样本行，否则这个指标等于没暴露
      expect(body).toMatch(new RegExp(`^${n}(\\{[^}]*\\})? -?\\d`, 'm'))
    }
  })

  it('覆盖到进程、依赖、队列、业务四类', () => {
    expect(body).toMatch(/^signaldesk_up\{?\}? 1$/m)
    expect(body).toContain('signaldesk_uptime_seconds')
    expect(body).toContain('signaldesk_dependency_up{dependency="database"}')
    expect(body).toContain('signaldesk_queue_jobs{queue="sla-attach",state="waiting"} 1')
    expect(body).toContain('signaldesk_tenants')
  })

  it('不带租户维度 —— 标签只允许这几个枚举维度', () => {
    const labelKeys = new Set(
      [...body.matchAll(/\{([^}]*)\}/g)]
        .flatMap((m) => m[1].split(','))
        .map((kv) => kv.split('=')[0].trim())
        .filter(Boolean)
    )
    expect([...labelKeys].sort()).toEqual(
      ['dependency', 'priority', 'queue', 'state', 'status'].filter((k) => labelKeys.has(k)).sort()
    )
    expect(labelKeys.has('tenant')).toBe(false)
    expect(labelKeys.has('tenantId')).toBe(false)
  })

  it('样本值都是数字，没有 NaN / undefined 漏进去', () => {
    const values = [...body.matchAll(/^signaldesk_\S+(?:\{[^}]*\})? (.+)$/gm)].map((m) => m[1])
    expect(values.length).toBeGreaterThan(0)
    for (const v of values) expect(Number.isFinite(Number(v))).toBe(true)
  })
})
