// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 更新说明：docs/RELEASE-NOTES.md 的解析，以及签名清单 release_notes 字段的校验。
 *
 * 同一份 md 用在三处：GitHub Release、签名清单（scripts/sign-release.sh）、镜像内（离线可看）。
 * scripts/release-notes.mjs 也直接 import 本文件（Node 原生剥类型），所以只写可擦除的 TS 语法，
 * 不 import 带副作用的模块。
 */
import { readFileSync } from 'node:fs'

export interface ReleaseNote {
  version: string
  /** ISO 时间；md 里没写日期时为空串 */
  published_at: string
  notes_zh: string
  notes_en: string
}

const ZH_MARK = '<!-- zh -->'
const HEADING = /^## (\d+(?:\.\d+){1,3})(?![\w.]).*$/gm
const VERSION = /^\d+(\.\d+){1,3}$/
/** 单个版本单种语言的上限；清单整体另有 60,000 字节上限（签名脚本把关） */
const MAX_TEXT = 40_000

/** 解析整份 RELEASE-NOTES.md，新的在前（文件本身就是这个顺序） */
export function parseReleaseNotes(md: string): ReleaseNote[] {
  const text = md.replace(/\r\n/g, '\n')
  return [...text.matchAll(HEADING)].map((m) => {
    const rest = text.slice(m.index + m[0].length)
    const stop = /^(---\s*$|## )/m.exec(rest)
    const body = (stop ? rest.slice(0, stop.index) : rest).trim()
    const i = body.indexOf(ZH_MARK)
    const date = /\d{4}-\d{2}-\d{2}/.exec(m[0])?.[0]
    return {
      version: m[1],
      published_at: date ? `${date}T00:00:00Z` : '',
      notes_zh: i < 0 ? '' : body.slice(i + ZH_MARK.length).trim(),
      notes_en: (i < 0 ? body : body.slice(0, i)).trim(),
    }
  })
}

/** 清单 / 数据库里读回来的说明：形状不对的条目丢掉，不影响更新本身 */
export function sanitizeReleaseNotes(raw: unknown): ReleaseNote[] {
  if (!Array.isArray(raw)) return []
  const str = (v: unknown) => (typeof v === 'string' ? v.slice(0, MAX_TEXT) : '')
  return raw.slice(0, 100).flatMap((item) => {
    const r = (item ?? {}) as Record<string, unknown>
    if (typeof r.version !== 'string' || !VERSION.test(r.version)) return []
    const note = {
      version: r.version,
      published_at: str(r.published_at).slice(0, 40),
      notes_zh: str(r.notes_zh),
      notes_en: str(r.notes_en),
    }
    return note.notes_zh || note.notes_en ? [note] : []
  })
}

function compare(a: string, b: string): number {
  const pa = a.split('.').map(Number)
  const pb = b.split('.').map(Number)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0)
    if (d) return d
  }
  return 0
}

/** (from, to] 之间每一版的说明，新的在前。from 不合法（未知）时只取 to 这一版 */
export function notesBetween(notes: ReleaseNote[], from: string | null | undefined, to: string): ReleaseNote[] {
  const known = !!from && VERSION.test(from)
  return notes
    .filter((n) => (known ? compare(n.version, from) > 0 && compare(n.version, to) <= 0 : n.version === to))
    .sort((a, b) => compare(b.version, a.version))
}

let packaged: ReleaseNote[] | null = null

/** 随镜像发布的说明，离线可看。镜像里在 dist-server/RELEASE-NOTES.md，开发时读 docs/ */
export function packagedReleaseNotes(): ReleaseNote[] {
  if (packaged) return packaged
  for (const rel of ['./RELEASE-NOTES.md', '../../docs/RELEASE-NOTES.md']) {
    try {
      packaged = parseReleaseNotes(readFileSync(new URL(rel, import.meta.url), 'utf-8'))
      return packaged
    } catch {
      /* 换下一个位置 */
    }
  }
  return (packaged = [])
}
