// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 邮件地址校验规则：前后端同一份（零依赖纯 TS，前端直接引，与 enums.ts 同一做法）。
 *
 * 只接受一个干净的裸地址：本地部分与域名都不允许空白、尖括号、括号、引号、逗号、分号、冒号、
 * 反斜杠、方括号 —— 这些字符能把一个地址变成多个收件人或拼出新的邮件头。
 * 比 RFC 5322 严（不收带引号的本地部分），换来的是不用解析就能保证安全。
 */
export const MAIL_ADDRESS_RE = /^[^\s@<>()",;:\\[\]]+@[^\s@<>()",;:\\[\]]+\.[^\s@<>()",;:\\[\]]+$/

/** RFC 5321 地址最长 320 字符 */
export const MAIL_ADDRESS_MAX = 320

export function isMailAddress(value: string): boolean {
  return value.length <= MAIL_ADDRESS_MAX && MAIL_ADDRESS_RE.test(value)
}
