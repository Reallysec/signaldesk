// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
// @vitest-environment jsdom
/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react'

import { LanguageProvider } from '@/context/language-provider'
import zh from '@/locales/zh'

/**
 * 评论默认内部的交互（M2）：客户报的单子停在「内部」时有醒目提示；发送后开关回到「内部」；
 * AI 结案报告默认存成内部评论。
 */
const { addComment, commentPending } = vi.hoisted(() => {
  let pending = false
  const listeners = new Set<() => void>()
  return {
    addComment: vi.fn(),
    commentPending: {
      get: () => pending,
      set(next: boolean) {
        pending = next
        for (const listener of listeners) listener()
      },
      subscribe(listener: () => void) {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
    },
  }
})
const closingReport = vi.fn()
vi.mock('@/features/account/workspace-prefs', () => ({ useWorkspacePrefs: () => ({ spellcheck: false }) }))
vi.mock('@/features/tickets/api', async () => {
  const React = await import('react')
  return {
    useAddComment: () => ({
      mutate: addComment,
      isPending: React.useSyncExternalStore(commentPending.subscribe, commentPending.get, commentPending.get),
    }),
    useAssignableUsers: () => ({ data: [] }),
    useClosingReport: () => ({ mutate: closingReport, isPending: false }),
  }
})
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

const { CommentsPanel } = await import('@/features/tickets/components/detail/comments-panel')
const { ClosingReportFrame } = await import('@/features/tickets/components/detail-page/closing-report-frame')

const wrap = (node: React.ReactNode) => render(<LanguageProvider initialLanguage="zh">{node}</LanguageProvider>)
const internalSwitch = () => screen.getByRole('switch')

beforeEach(() => {
  addComment.mockReset()
  closingReport.mockReset()
  commentPending.set(false)
})
afterEach(cleanup)

describe('评论框（jsdom）', () => {
  it('客户报的单子、停在内部：显示「客户看不到、不计首响」提示；切到对外后提示消失', () => {
    wrap(<CommentsPanel ticketId="t1" comments={[]} customerTicket />)
    expect(screen.getByText(zh['detail.internalNotVisibleHint'])).toBeTruthy()
    fireEvent.click(internalSwitch())
    expect(screen.queryByText(zh['detail.internalNotVisibleHint'])).toBeNull()
    expect(screen.getByText(zh['detail.customerVisibleHint'])).toBeTruthy()
  })

  it('不是客户报的单子：不显示提示', () => {
    wrap(<CommentsPanel ticketId="t1" comments={[]} />)
    expect(screen.queryByText(zh['detail.internalNotVisibleHint'])).toBeNull()
  })

  it('发送成功时只清掉已提交的草稿；请求在途时仍能写下一条并改开关', async () => {
    wrap(<CommentsPanel ticketId="t1" comments={[]} customerTicket />)
    const box = screen.getByRole('textbox', { name: zh['detail.tabComments'] })
    fireEvent.change(box, { target: { value: '第一条' } })
    fireEvent.click(screen.getByRole('button', { name: zh['detail.commentSend'] }))
    const handlers = (addComment.mock.calls[0] as any)[1]
    await act(async () => {
      commentPending.set(true)
    })
    expect(box.hasAttribute('disabled')).toBe(false)
    expect(internalSwitch().getAttribute('aria-disabled')).not.toBe('true')
    expect(internalSwitch().hasAttribute('data-disabled')).toBe(false)
    box.focus()
    expect(document.activeElement).toBe(box)
    expect(screen.getByRole('button', { name: zh['detail.commentSending'] }).hasAttribute('disabled')).toBe(true)
    fireEvent.change(box, { target: { value: '第二条还在写' } })
    fireEvent.click(internalSwitch())
    expect(internalSwitch().getAttribute('aria-checked')).toBe('false')
    await act(async () => handlers.onSuccess())
    expect((box as HTMLTextAreaElement).value).toBe('第二条还在写')
    expect(internalSwitch().getAttribute('aria-checked')).toBe('false')
  })

  it('Ctrl+Enter 提交当前评论', () => {
    wrap(<CommentsPanel ticketId="t1" comments={[]} />)
    const box = screen.getByRole('textbox', { name: zh['detail.tabComments'] })
    fireEvent.change(box, { target: { value: '键盘发送' } })
    fireEvent.keyDown(box, { key: 'Enter', ctrlKey: true })
    expect(addComment).toHaveBeenCalledTimes(1)
    expect((addComment.mock.calls[0] as any)[0]).toMatchObject({ content: '键盘发送', isInternal: true })
  })

  it('切到对外发一条：按对外提交；发送成功后开关回到「内部」', async () => {
    wrap(<CommentsPanel ticketId="t1" comments={[]} customerTicket />)
    fireEvent.click(internalSwitch())
    expect(internalSwitch().getAttribute('aria-checked')).toBe('false')
    fireEvent.change(screen.getByPlaceholderText(zh['detail.commentPlaceholder']), { target: { value: '已收到，在处理' } })
    fireEvent.click(screen.getByText(zh['detail.commentSend']))
    expect(addComment).toHaveBeenCalledTimes(1)
    const [input, handlers] = addComment.mock.calls[0] as any
    expect(input).toMatchObject({ content: '已收到，在处理', isInternal: false })
    await act(async () => handlers.onSuccess())
    expect(internalSwitch().getAttribute('aria-checked')).toBe('true')
  })

  it('对外发出后，在途时写的下一条草稿保留，开关仍回到「内部」', async () => {
    wrap(<CommentsPanel ticketId="t1" comments={[]} customerTicket />)
    const box = screen.getByRole('textbox', { name: zh['detail.tabComments'] })
    fireEvent.click(internalSwitch())
    fireEvent.change(box, { target: { value: '已收到，在处理' } })
    fireEvent.click(screen.getByRole('button', { name: zh['detail.commentSend'] }))
    const [input, handlers] = addComment.mock.calls[0] as any
    expect(input).toMatchObject({ isInternal: false })
    await act(async () => {
      commentPending.set(true)
    })
    fireEvent.change(box, { target: { value: '内部：先别告诉客户根因' } })
    await act(async () => handlers.onSuccess())
    expect((box as HTMLTextAreaElement).value).toBe('内部：先别告诉客户根因')
    expect(internalSwitch().getAttribute('aria-checked')).toBe('true')
  })
})

describe('AI 结案报告（jsdom）', () => {
  it('生成后直接保存：存为内部评论；打开「对客户可见」才对外', async () => {
    wrap(<ClosingReportFrame ticketId="t1" status="RESOLVED" />)
    fireEvent.click(screen.getByText(zh['detail.reportBtn']))
    const [, gen] = closingReport.mock.calls[0] as any
    await act(async () => gen.onSuccess({ content: '结案报告正文' }))
    fireEvent.click(screen.getByText(zh['detail.reportSaveComment']))
    expect((addComment.mock.calls[0] as any)[0]).toMatchObject({ isInternal: true })

    fireEvent.click(screen.getByRole('switch'))
    fireEvent.click(screen.getByText(zh['detail.reportSaveComment']))
    expect((addComment.mock.calls[1] as any)[0]).toMatchObject({ isInternal: false })
  })
})
