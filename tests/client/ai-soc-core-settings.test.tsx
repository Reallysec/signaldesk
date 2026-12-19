// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

import { LanguageProvider } from '@/context/language-provider'
import zh from '@/locales/zh'
import type { AiSocCoreSettingsResult } from '@/features/settings/ai-soc/api'

/**
 * 设置 → AI 值班的社区版部分：只有运行模式与脱敏，没有处置设置；只有平台管理员看得到保存按钮。
 */

const state = vi.hoisted(() => ({ result: null as unknown, role: 'OPS_ADMIN' }))

vi.mock('@/features/settings/ai-soc/api', () => ({
  useAiSocCoreSettings: () => ({ data: state.result, isLoading: false }),
  useSaveAiSocCoreSettings: () => ({ mutate: vi.fn(), isPending: false }),
}))
vi.mock('@/features/account/api', () => ({
  useMe: () => ({ data: { id: 'u1', role: state.role } }),
}))

const { AiSocCoreSettingsPanel } = await import('@/features/settings/ai-soc/ai-soc-core-settings')

const render = () =>
  renderToStaticMarkup(
    <LanguageProvider initialLanguage="zh">
      <AiSocCoreSettingsPanel />
    </LanguageProvider>
  )

beforeEach(() => {
  state.role = 'OPS_ADMIN'
  state.result = { data: { mode: 'SHADOW', masking: { mode: 'pii' } }, forbidden: null } satisfies AiSocCoreSettingsResult
})

describe('AiSocCoreSettingsPanel', () => {
  it('只有运行模式与脱敏两项，不带处置设置', () => {
    const html = render()
    expect(html).toContain(zh['socActions.settings.mode'])
    expect(html).toContain(zh['socActions.settings.masking'])
    expect(html).not.toContain(zh['socActions.settings.paused'])
    expect(html).not.toContain(zh['socActions.settings.breaker'])
  })

  it('平台管理员有保存按钮，主管只读', () => {
    expect(render()).toContain(zh['common.save'])
    state.role = 'SOC_MANAGER'
    expect(render()).not.toContain(zh['common.save'])
  })

  it('403 显示说明', () => {
    state.result = { data: null, forbidden: '403' }
    expect(render()).toContain(zh['socActions.settings.forbidden'])
  })
})
