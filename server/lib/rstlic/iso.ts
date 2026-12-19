// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * ISO-8601 解析帮助。许可证服务端(FastAPI/Pydantic)会发带字面 Z 和微秒的
 * 时间戳,例如 `2027-05-30T06:26:21.603904Z`。JS 的 Date 能直接吃带 Z 的串,
 * 但我们统一归一化以保证跨实现一致(PROTOCOL.md §2 的 ISO-8601 note)。
 */

/** 把 ISO-8601 字符串解析成 epoch 毫秒(UTC)。失败抛 Error。 */
export function parseIsoMs(s: unknown): number {
  if (typeof s !== 'string') throw new Error('not a string')
  const t = s.trim()
  // 归一化:无时区后缀的串按 UTC 处理(与 Python 的 replace(tzinfo=utc) 等价)。
  const hasTz = /[zZ]$|[+-]\d{2}:?\d{2}$/.test(t)
  const ms = Date.parse(hasTz ? t : t + 'Z')
  if (Number.isNaN(ms)) throw new Error(`invalid ISO datetime: ${s}`)
  return ms
}

/** 当前 UTC 时间,格式 `YYYY-MM-DDTHH:MM:SSZ`(与 lifecycle 持久化格式一致)。 */
export function nowIso(d: Date = new Date()): string {
  return d.toISOString().replace(/\.\d{3}Z$/, 'Z')
}
