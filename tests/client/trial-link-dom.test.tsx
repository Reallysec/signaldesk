// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, act, waitFor } from '@testing-library/react'

import { LanguageProvider } from '@/context/language-provider'
import en from '@/locales/en'
import zh from '@/locales/zh'

/**
 * 「到官网申请试用」外链：中文不带前缀、英文带 /en，新标签页打开且不带 opener / referrer；
 * 升级弹窗里「可先申请 14 天试用」那一行要带上这个去处。
 */
vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
  useNavigate: () => vi.fn(),
}))
vi.mock('@/features/shared/edition-badge', () => ({
  PAID_FEATURES: [],
  useCanManageLicense: () => true,
}))

const { TrialLink } = await import('@/features/shared/trial-link')
const { UpgradeHost } = await import('@/features/shared/upgrade-dialog')
const { UPGRADE_EVENT } = await import('@/lib/api')

afterEach(cleanup)

describe('TrialLink（jsdom）', () => {
  it('中文：官网产品试用地址，不带 /en', () => {
    render(<LanguageProvider initialLanguage="zh"><TrialLink /></LanguageProvider>)
    const link = screen.getByRole('link', { name: zh['upgrade.applyTrial'] })
    expect(link.getAttribute('href')).toBe('https://reallysec.com/products/signaldesk/trial')
    expect(link.getAttribute('target')).toBe('_blank')
    expect(link.getAttribute('rel')).toBe('noopener noreferrer')
  })

  it('英文：带 /en 前缀', () => {
    render(<LanguageProvider initialLanguage="en"><TrialLink /></LanguageProvider>)
    const link = screen.getByRole('link', { name: en['upgrade.applyTrial'] })
    expect(link.getAttribute('href')).toBe('https://reallysec.com/en/products/signaldesk/trial')
  })

  it('升级弹窗：试用整行是官网外链，打开时焦点在主操作「导入许可证」上', async () => {
    render(<LanguageProvider initialLanguage="zh"><UpgradeHost /></LanguageProvider>)
    await act(async () => {
      window.dispatchEvent(new CustomEvent(UPGRADE_EVENT, { detail: { code: 'feature_not_licensed' } }))
    })
    // 整行是链接：可访问名称 = 标题 + 说明
    const link = screen.getByRole('link', { name: new RegExp(`^${zh['upgrade.applyTrial']}`) })
    expect(link.getAttribute('href')).toBe('https://reallysec.com/products/signaldesk/trial')
    expect(link.getAttribute('target')).toBe('_blank')
    expect(link.textContent).toContain(zh['upgrade.noteTrialDesc'])
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('button', { name: zh['edition.importLicense'] })),
    )
  })
})
