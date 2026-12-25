// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect } from 'vitest'

import { notesBetween, packagedReleaseNotes, parseReleaseNotes } from '../../server/lib/release-notes'
import { splitNote } from '../../app/features/settings/update/release-notes'

/** 更新说明的解析与取段：RELEASE-NOTES.md 是清单、镜像、Release 共用的唯一来源。 */

const MD = `# Release Notes

## 1.10.0 — 2027-01-03

Ten.

### Before you upgrade

- back up

### Fixes

- fixed

<!-- zh -->

十。

### 升级前请注意

- 先备份

---

## 1.9.0

Only English.
`

describe('parseReleaseNotes', () => {
  it('按版本拆成中英文，日期取自标题，没有日期 / 中文时为空', () => {
    const [a, b] = parseReleaseNotes(MD.replace(/\n/g, '\r\n'))
    expect(a).toMatchObject({ version: '1.10.0', published_at: '2027-01-03T00:00:00Z' })
    expect(a.notes_en).toMatch(/^Ten\.[\s\S]*- fixed$/)
    expect(a.notes_zh).toMatch(/^十。[\s\S]*- 先备份$/)
    expect(b).toEqual({ version: '1.9.0', published_at: '', notes_zh: '', notes_en: 'Only English.' })
  })

  it('仓库里的 RELEASE-NOTES.md 每一版都有中英文和日期', () => {
    const all = packagedReleaseNotes()
    expect(all.length).toBeGreaterThan(10)
    for (const n of all) {
      expect(n.notes_zh, n.version).not.toBe('')
      expect(n.notes_en, n.version).not.toBe('')
      expect(n.published_at, n.version).not.toBe('')
    }
  })
})

describe('notesBetween', () => {
  const all = ['1.8.0', '1.10.0', '1.9.0', '1.9.1'].map((version) => ({
    version,
    published_at: '',
    notes_zh: 'x',
    notes_en: 'x',
  }))
  const pick = (from: string | null, to: string) => notesBetween(all, from, to).map((n) => n.version)

  it('不含起点、含终点，新的在前，按数字比较', () => {
    expect(pick('1.8.0', '1.10.0')).toEqual(['1.10.0', '1.9.1', '1.9.0'])
  })
  it('起点未知只取目标版本；降级没有内容', () => {
    expect(pick(null, '1.9.0')).toEqual(['1.9.0'])
    expect(pick('1.10.0', '1.9.0')).toEqual([])
  })
})

describe('splitNote', () => {
  const [a, b] = parseReleaseNotes(MD)
  it('抽出「升级前请注意」，其余留在正文；缺中文时显示英文', () => {
    expect(splitNote(a, 'zh')).toEqual({ version: '1.10.0', attention: '- 先备份', body: '十。' })
    expect(splitNote(a, 'en').attention).toBe('- back up')
    expect(splitNote(a, 'en').body).toContain('### Fixes')
    expect(splitNote(b, 'zh').body).toBe('Only English.')
  })
})
