// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 可空文本字段的清空值。
 *
 * 空串和纯空白不是「无」：界面用 `??` 判断时会显示成空白，搜索也匹配不到「未填」。
 * 调用方传入 null 表示明确清空，空白字符串同样收成 null。
 */
export function blankToNull(value: string | null): string | null {
  if (value === null) return null
  const trimmed = value.trim()
  return trimmed ? trimmed : null
}
