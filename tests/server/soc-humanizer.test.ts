// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, beforeEach, vi } from 'vitest'

/**
 * Telegram 通报的口语化改写（server/services/soc/telegram/humanizer.ts，社区版功能）。
 * 从调查测试拆出：调查 Agent 迁入企业版后，改写留在核心。模型与 prisma 全部 mock。
 */

process.env.JWT_SECRET ||= 'test-jwt-secret-at-least-32-chars-long-xxxx'

const aiConfig = {
  id: 'cfg', tenantId: 't1', provider: 'OPENAI',
  auth: { apiKey: 'k' }, modelParams: { model: 'gpt', maxTokens: 100, temperature: 0, topP: 1 },
  endpoint: {}, features: { sensitiveWords: ['secret.corp'] },
}
let hasAiConfig = true
const callAi = vi.fn()
vi.mock('../../server/services/ai', async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>
  return { ...actual, callAi, getActiveAiConfig: vi.fn(async () => (hasAiConfig ? aiConfig : null)) }
})

const db = { aiSoc: {} as Record<string, unknown>, audits: [] as any[] }
vi.mock('../../server/lib/prisma', () => ({
  prisma: {
    tenant: { findUnique: vi.fn(async () => ({ settings: { aiSoc: db.aiSoc } })) },
    aIAudit: { create: vi.fn(async (args: any) => db.audits.push(args)) },
  },
}))

const registry = await import('../../server/services/soc/registry')
const { humanizeText, entitiesPreserved, extractEntities, textHumanizer } = await import('../../server/services/soc/telegram/humanizer')
const { TICKET_CONTENT_BEGIN } = await import('../../server/services/triage')

beforeEach(() => {
  registry.resetRegistry()
  hasAiConfig = true
  db.aiSoc = {}
  db.audits = []
  callAi.mockReset()
})

describe('humanizer', () => {
  const facts = 'sg-api（10.30.1.5）凌晨 2:14 开始往 185.220.101.7 打 443，Tor 出口节点，一共 37 次。TKT-202610-000123'

  it('实体一致 → 用改写版本', async () => {
    const rewritten = 'sg-api 那台（10.30.1.5）凌晨 02:14 起一直往 185.220.101.7 打 443，是 Tor 出口，前后 37 次。TKT-202610-000123'
    callAi.mockResolvedValueOnce({ content: rewritten, tokensUsed: 5, durationMs: 1 })
    expect(await humanizeText('t1', facts)).toBe(rewritten)
    // 送进模型的原文框在边界标记里
    expect(callAi.mock.calls[0][2]).toContain(TICKET_CONTENT_BEGIN)
  })

  it('IP 被改 / 数字被改 / 加了新事实 → 原文', async () => {
    for (const bad of [
      facts.replace('185.220.101.7', '185.220.101.8'),
      facts.replace('37 次', '三十七次'),
      facts + ' 另外 sg-db 也中招了。',
    ]) {
      callAi.mockResolvedValueOnce({ content: bad, tokensUsed: 1, durationMs: 1 })
      expect(await humanizeText('t1', facts)).toBe(facts)
    }
  })

  it('模型失败 / 没配模型 / 空输出 → 原文', async () => {
    callAi.mockRejectedValueOnce(new Error('timeout'))
    expect(await humanizeText('t1', facts)).toBe(facts)
    callAi.mockResolvedValueOnce({ content: '', tokensUsed: 0, durationMs: 1 })
    expect(await humanizeText('t1', facts)).toBe(facts)
    hasAiConfig = false
    expect(await humanizeText('t1', facts)).toBe(facts)
  })

  it('extractEntities / entitiesPreserved', () => {
    const e = extractEntities('host i-0abc123 at 2026-10-21T02:14:00Z hit evil.example.com from 10.0.0.1 x5')
    expect(e.ip.has('10.0.0.1')).toBe(true)
    expect(e.domain.has('evil.example.com')).toBe(true)
    expect(e.ident.has('i-0abc123')).toBe(true)
    expect(e.time.has('2026-10-21t02:14:00z')).toBe(true)
    expect(entitiesPreserved('10.30.x.x 打了 3 次', '10.30.x.x 一共 3 次')).toBe(true)
    expect(entitiesPreserved('10.30.x.x 打了 3 次', '10.31.x.x 一共 3 次')).toBe(false)
  })

  it('脱敏：送进模型的是占位符，改写结果换回原值', async () => {
    const withPhone = '联系人手机 13800138000，主机 10.30.1.5'
    callAi.mockImplementationOnce(async (_cfg: any, _sys: any, user: string) => ({
      content: user.includes('[PHONE#1]') ? '找了手机 [PHONE#1] 的人，主机 10.30.1.5' : 'leaked',
      tokensUsed: 5,
      durationMs: 1,
    }))
    const out = await humanizeText('t1', withPhone)
    expect(callAi.mock.calls[0][2]).not.toContain('13800138000')
    expect(out).toBe('找了手机 13800138000 的人，主机 10.30.1.5')
    // 审计里记的是发出去的那份
    expect(JSON.stringify(db.audits)).not.toContain('13800138000')
  })

  it('注册后经 registry 取到的就是它；没注册时原样返回', async () => {
    expect(await registry.getTextHumanizer().humanize('t1', 'abc')).toBe('abc')
    registry.setTextHumanizer(textHumanizer)
    callAi.mockResolvedValueOnce({ content: 'sg-api 往 10.0.0.1 打了 37 次', tokensUsed: 1, durationMs: 1 })
    const out = await registry.getTextHumanizer().humanize('t1', 'sg-api 向 10.0.0.1 发起 37 次连接')
    expect(out).toBe('sg-api 往 10.0.0.1 打了 37 次')
  })
})
