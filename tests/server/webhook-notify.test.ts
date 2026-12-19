// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect } from 'vitest'
import crypto from 'node:crypto'
import { buildRequest, isWebhookChannelType, type ChannelMessage } from '../../server/services/webhook-notify'

const msg: ChannelMessage = { title: '新工单 SD-1024', text: '钓鱼邮件（P1）', url: 'https://sd.example/tickets/abc' }

describe('webhook-notify buildRequest', () => {
  it('Slack/Teams use plain { text } with title, body and link', () => {
    const { body } = buildRequest('SLACK', 'https://hooks.slack/x', msg)
    const text = (body as { text: string }).text
    expect(text).toContain('新工单 SD-1024')
    expect(text).toContain('钓鱼邮件（P1）')
    expect(text).toContain(msg.url!)
    // Teams shares the same shape
    expect(buildRequest('TEAMS', 'https://t', msg).body).toEqual(body)
  })

  it('WeCom sends markdown payload', () => {
    const { body } = buildRequest('WECOM', 'https://qyapi', msg)
    expect((body as any).msgtype).toBe('markdown')
    expect((body as any).markdown.content).toContain('[查看工单](https://sd.example/tickets/abc)')
  })

  it('generic WEBHOOK sends structured JSON', () => {
    const { body } = buildRequest('WEBHOOK', 'https://x', msg)
    expect(body).toEqual({ title: msg.title, text: msg.text, url: msg.url })
  })

  it('unknown type falls back to structured JSON', () => {
    expect(buildRequest('MYSTERY', 'https://x', msg).body).toEqual({ title: msg.title, text: msg.text, url: msg.url })
  })

  it('DingTalk without secret leaves url untouched', () => {
    const { url } = buildRequest('DINGTALK', 'https://oapi/robot?access_token=t', msg)
    expect(url).toBe('https://oapi/robot?access_token=t')
  })

  it('DingTalk with secret appends a verifiable timestamp+sign', () => {
    const secret = 'SEC123'
    const { url } = buildRequest('DINGTALK', 'https://oapi/robot?access_token=t', msg, secret)
    const q = new URL(url).searchParams
    const ts = q.get('timestamp')!
    const sign = q.get('sign')!
    expect(ts).toBeTruthy()
    // recompute the DingTalk signature and confirm it matches
    const expected = crypto.createHmac('sha256', secret).update(`${ts}\n${secret}`).digest('base64')
    expect(sign).toBe(expected)
  })

  it('Feishu with secret puts a verifiable sign in the body', () => {
    const secret = 'FEI'
    const { body } = buildRequest('FEISHU', 'https://open.feishu/hook', msg, secret)
    const ts = (body as any).timestamp as string
    const expected = crypto.createHmac('sha256', `${ts}\n${secret}`).update('').digest('base64')
    expect((body as any).sign).toBe(expected)
    expect((body as any).msg_type).toBe('text')
  })

  it('isWebhookChannelType covers IM types but not EMAIL/SMS', () => {
    for (const t of ['SLACK', 'TEAMS', 'WECOM', 'DINGTALK', 'FEISHU', 'WEBHOOK']) {
      expect(isWebhookChannelType(t)).toBe(true)
    }
    expect(isWebhookChannelType('EMAIL')).toBe(false)
    expect(isWebhookChannelType('SMS')).toBe(false)
  })
})
