// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect } from 'vitest'
import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'

import { errorHandler } from '../../server/middleware/error-handler'

/**
 * 请求语言判定 + errorHandler 的本地化出口。
 *
 * 这条链路是「英文客户看到中文报错」这个问题的唯一修复点，且它很安静 ——
 * 判定错了不会报错，只会默默回中文。所以两头都要钉：判定顺序、以及错误真的被翻。
 */

const app = new Hono()
app.onError(errorHandler)
app.get('/boom', () => {
  throw new HTTPException(404, { message: '工单不存在' })
})
app.get('/interp', () => {
  throw new HTTPException(400, { message: `不允许从 NEW 转换到 CLOSED` })
})

async function messageOf(headers: Record<string, string>): Promise<string> {
  const res = await app.request('/boom', { headers })
  const body = (await res.json()) as { error: { message: string } }
  return body.error.message
}

describe('请求语言判定', () => {
  it('cookie app-language=en → 英文', async () => {
    expect(await messageOf({ cookie: 'app-language=en' })).toBe('Ticket not found')
  })

  it('cookie app-language=zh → 中文', async () => {
    expect(await messageOf({ cookie: 'app-language=zh' })).toBe('工单不存在')
  })

  it('没有任何语言信号 → 中文（API Key 集成、webhook 调用方行为不变）', async () => {
    expect(await messageOf({})).toBe('工单不存在')
  })

  it('没有 cookie 时看 Accept-Language', async () => {
    expect(await messageOf({ 'accept-language': 'en-US,en;q=0.9' })).toBe('Ticket not found')
  })

  it('cookie 优先于 Accept-Language —— 用户显式选的语言说了算', async () => {
    expect(
      await messageOf({ cookie: 'app-language=zh', 'accept-language': 'en-US' })
    ).toBe('工单不存在')
  })

  it('Accept-Language 按 q 权重取最高的那个可识别标签', async () => {
    expect(await messageOf({ 'accept-language': 'fr;q=0.9,en;q=0.8,de;q=0.1' })).toBe(
      'Ticket not found'
    )
  })

  it('认不出来的语言 → 回落中文，不报错', async () => {
    expect(await messageOf({ cookie: 'app-language=de' })).toBe('工单不存在')
    expect(await messageOf({ 'accept-language': 'de-DE,fr' })).toBe('工单不存在')
  })

  it('cookie 里有别的键也能取对', async () => {
    expect(
      await messageOf({ cookie: 'theme=dark; app-language=en; sidebar=collapsed' })
    ).toBe('Ticket not found')
  })

  it('不会把 other-app-language 之类的键当成自己的', async () => {
    expect(await messageOf({ cookie: 'other-app-language=en' })).toBe('工单不存在')
  })
})

describe('带插值的文案', () => {
  it('英文下按模式翻，状态名原样保留', async () => {
    const res = await app.request('/interp', { headers: { cookie: 'app-language=en' } })
    const body = (await res.json()) as { error: { message: string } }
    expect(body.error.message).toBe('Transition from NEW to CLOSED is not allowed')
  })
})
