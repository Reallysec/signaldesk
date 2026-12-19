// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 把光标处的 @查询 换成 @姓名，并保留查询词后面的句子。
 * 光标已经停在查询词末尾时，不能再把查询长度加一次，否则会吃掉后面的字。
 */
export function spliceMention(content: string, mentionPos: number, mentionQuery: string, name: string): string {
  const queryEnd = mentionPos + 1 + mentionQuery.length
  const after = content.slice(queryEnd)
  // 查询词后面已经有空格时不再补一个，否则句子里会出现双空格
  const spacer = after.startsWith(" ") ? "" : " "
  return `${content.slice(0, mentionPos)}@${name}${spacer}${after}`
}
