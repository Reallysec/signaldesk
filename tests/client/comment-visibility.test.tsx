// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

import { LanguageProvider } from '@/context/language-provider'
import zh from '@/locales/zh'
import en from '@/locales/en'
import type { TicketComment } from '@/features/tickets/api'

/**
 * D8 追加：分析员别无意把内部讨论暴露给客户。
 * 评论框默认「内部」；已有的对外评论标「客户可见」；AI 结案报告默认存成内部评论。
 */
const mutate = vi.fn()
vi.mock('@/features/account/workspace-prefs', () => ({ useWorkspacePrefs: () => ({ spellcheck: false }) }))
vi.mock('@/features/tickets/api', () => ({
  useAddComment: () => ({ mutate, isPending: false }),
  useAssignableUsers: () => ({ data: [] }),
  useClosingReport: () => ({ mutate: vi.fn(), isPending: false }),
}))

const { CommentsPanel, CustomerVisibleBadge } = await import('@/features/tickets/components/detail/comments-panel')
const { spliceMention } = await import('@/features/tickets/components/detail/mention')
const { ClosingReportFrame } = await import('@/features/tickets/components/detail-page/closing-report-frame')

const comment = (over: Partial<TicketComment>): TicketComment => ({
  id: 'c', content: 'x', authorId: 'u', authorName: 'Analyst', isInternal: false, createdAt: '2026-10-01T00:00:00Z', ...over,
})

const render = (node: React.ReactNode, lang: 'zh' | 'en' = 'zh') =>
  renderToStaticMarkup(<LanguageProvider initialLanguage={lang}>{node}</LanguageProvider>)

describe('评论可见性', () => {
  it('评论框默认是「内部」：开关打开，不亮「客户可见」提示', () => {
    const html = render(<CommentsPanel ticketId="t1" comments={[]} />)
    // 面板里只有这一个开关（Base UI Switch 渲染成 role=switch 的元素）
    const switchTag = html.match(/<[^>]*role="switch"[^>]*>/)?.[0] ?? ''
    expect(switchTag).toContain('aria-checked="true"')
    expect(html).not.toContain(zh['detail.customerVisibleHint'])
  })

  it('已有评论：对外的标「客户可见」，内部的标「内部评论」', () => {
    const html = render(
      <CommentsPanel
        ticketId="t1"
        comments={[comment({ id: 'a', content: '给客户的回复' }), comment({ id: 'b', content: '内部讨论', isInternal: true })]}
      />
    )
    expect(html.split(zh['detail.customerVisible']).length - 1).toBeGreaterThanOrEqual(1)
    expect(html).toContain(zh['detail.commentInternal'])
  })

  it('邮件回信落成的评论标「来自邮件：地址」（显示名是信里自报的，地址才是来源）', () => {
    const html = render(
      <CommentsPanel
        ticketId="t1"
        comments={[comment({ id: 'm1', content: '冒充的信', authorId: null, authorName: '同事张三', isInternal: true }), comment({ id: 'n1' })]}
        emailFrom={{ m1: 'evil@attacker.test' }}
      />
    )
    expect(html).toContain(zh['detail.viaEmail'])
    expect(html).toContain('evil@attacker.test')
    expect(html.split(zh['detail.viaEmail']).length - 1).toBe(1)
  })

  it('「客户可见」提示中英文都有', () => {
    expect(render(<CustomerVisibleBadge hint />)).toContain(zh['detail.customerVisibleHint'])
    expect(render(<CustomerVisibleBadge />, 'en')).toContain(en['detail.customerVisible'])
  })

  it('选中 @ 之后，查询词后面的句子还在', () => {
    expect(spliceMention('请 @al 看一下日志', 2, 'al', 'alice')).toBe('请 @alice 看一下日志')
    expect(spliceMention('@li', 0, 'li', 'lisa')).toBe('@lisa ')
  })

  it('评论框拒绝超过正文上限的输入', () => {
    const html = render(<CommentsPanel ticketId="t1" comments={[]} />)
    expect(html).toContain('maxLength="20000"')
  })

  it('AI 结案报告：未生成时不渲染保存区；只在已解决 / 关闭时出现', () => {
    expect(render(<ClosingReportFrame ticketId="t1" status="IN_PROGRESS" />)).toBe('')
    expect(render(<ClosingReportFrame ticketId="t1" status="RESOLVED" />)).toContain(zh['detail.reportTitle'])
  })
})
