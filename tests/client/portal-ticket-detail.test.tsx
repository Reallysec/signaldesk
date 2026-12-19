// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

import { LanguageProvider } from '@/context/language-provider'
import zh from '@/locales/zh'
import en from '@/locales/en'
import { PortalCommentList } from '@/features/portal/components/portal-ticket-detail'
import type { PortalComment } from '@/features/portal/api'

/** 门户工单详情的对话列表（D8）：报单人看得到服务台的公开回复，署名只有「我 / 服务台 / 系统」 */
const comment = (over: Partial<PortalComment>): PortalComment => ({
  id: 'c',
  content: 'x',
  author: 'service_desk',
  createdAt: '2026-10-01T00:00:00Z',
  ...over,
})

const render = (comments: PortalComment[], lang: 'zh' | 'en' = 'zh') =>
  renderToStaticMarkup(
    <LanguageProvider initialLanguage={lang}>
      <PortalCommentList comments={comments} />
    </LanguageProvider>
  )

describe('PortalCommentList', () => {
  it('没有回复：空状态文案', () => {
    expect(render([])).toContain(zh['portal.conversationEmpty'])
  })

  it('自己的标「我」，服务台的标「服务台」，系统评论显示「系统」；没有「内部评论」标记', () => {
    const html = render([
      comment({ id: 'a', content: '我的电脑弹窗', author: 'me' }),
      comment({ id: 'b', content: '我们已隔离主机', author: 'service_desk' }),
      comment({ id: 'c', content: '自动回复', author: 'system' }),
    ])
    expect(html).toContain('我的电脑弹窗')
    expect(html).toContain('我们已隔离主机')
    expect(html).toContain(zh['portal.you'])
    expect(html).toContain(zh['portal.serviceDesk'])
    expect(html).toContain(zh['detail.system'])
    expect(html).not.toContain(zh['detail.commentInternal'])
  })

  it('英文界面用英文标签', () => {
    const html = render([comment({ author: 'me' }), comment({ id: 'd', author: 'service_desk' })], 'en')
    expect(html).toContain(en['portal.you'])
    expect(html).toContain(en['portal.serviceDesk'])
  })
})
