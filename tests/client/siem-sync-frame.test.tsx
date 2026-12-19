// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

import { LanguageProvider } from '@/context/language-provider'
import zh from '@/locales/zh'
import { SiemSyncFrame } from '@/features/tickets/components/detail-page/siem-sync-frame'
import type { RelatedAlert } from '@/features/tickets/api'

/**
 * 详情页「SIEM 同步」（E2E D8c）：每条 Splunk 告警显示是否已在 SIEM 关闭、最近一次回写错误；
 * 没有 Splunk 告警就整块不渲染。
 */
function alert(over: Partial<RelatedAlert>): RelatedAlert {
  return {
    id: 'a',
    alertId: 'ALT',
    sourcePlatform: 'SPLUNK',
    title: 'notable',
    severity: 'HIGH',
    rawPayload: {},
    alertTime: '2026-10-01T00:00:00Z',
    ...over,
  }
}

const render = (alerts: RelatedAlert[]) =>
  renderToStaticMarkup(
    <LanguageProvider initialLanguage="zh">
      <SiemSyncFrame alerts={alerts} />
    </LanguageProvider>
  )

describe('SiemSyncFrame', () => {
  it('没有 Splunk 告警：不渲染', () => {
    expect(render([])).toBe('')
    expect(render([alert({ sourcePlatform: 'WAZUH' })])).toBe('')
  })

  it('逐条显示：已关闭 / 未关闭 / 回写失败 + 错误原文', () => {
    const html = render([
      alert({ id: 'a1', title: '已关的', closedInSiem: true, closedInSiemAt: '2026-10-02T00:00:00Z' }),
      alert({ id: 'a2', title: '没关的', closedInSiem: false }),
      alert({ id: 'a3', title: '失败的', siemCloseError: 'notable 未找到' }),
      alert({ id: 'a4', title: '别家的', sourcePlatform: 'ELK' }),
    ])
    expect(html).toContain(zh['siemSync.title'])
    expect(html).toContain(zh['siemSync.closed'])
    expect(html).toContain(zh['siemSync.closedAt'].trim())
    expect(html).toContain(zh['siemSync.open'])
    expect(html).toContain(zh['siemSync.failed'])
    expect(html).toContain('notable 未找到')
    expect(html).not.toContain('别家的')
  })
})
