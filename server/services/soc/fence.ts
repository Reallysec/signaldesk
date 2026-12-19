// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 不可信数据的边界标记。Telegram 口语化改写（核心）与企业版的调查 Agent 共用。
 */
import { TICKET_CONTENT_BEGIN, TICKET_CONTENT_END } from '../triage'

/**
 * 把一段不可信数据框进边界标记。数据里出现同样的标记串会提前闭合边界，先替换掉 ——
 * 与 triage.ts 的 fence 同一做法。
 */
export function fenceData(text: string): string {
  const inner = text
    .split(TICKET_CONTENT_BEGIN)
    .join('<ticket_content>')
    .split(TICKET_CONTENT_END)
    .join('</ticket_content>')
  return `${TICKET_CONTENT_BEGIN}\n${inner}\n${TICKET_CONTENT_END}`
}
