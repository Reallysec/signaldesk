// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, act } from '@testing-library/react'

import { LanguageProvider, useLanguage } from '@/context/language-provider'

/**
 * <html lang> 跟着界面语言走：服务端首屏按 loader 写对了，但左下角菜单切语言只改
 * LanguageProvider 的 state、不重跑根 loader，lang 得由 provider 自己跟上。
 */
function Toggle() {
  const { language, setLanguage } = useLanguage()
  return (
    <button type="button" onClick={() => setLanguage(language === 'zh' ? 'en' : 'zh')}>
      {language}
    </button>
  )
}

afterEach(() => {
  cleanup()
  document.documentElement.removeAttribute('lang')
})

describe('<html lang>', () => {
  // 取值与 __root.tsx 服务端首屏一致：zh → zh-CN，en → en
  it('手动切换语言后立即更新，切回来也跟着变', async () => {
    document.documentElement.lang = 'zh-CN'
    render(<LanguageProvider initialLanguage="zh"><Toggle /></LanguageProvider>)
    expect(document.documentElement.lang).toBe('zh-CN')

    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'zh' })))
    expect(document.documentElement.lang).toBe('en')

    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'en' })))
    expect(document.documentElement.lang).toBe('zh-CN')
  })
})
