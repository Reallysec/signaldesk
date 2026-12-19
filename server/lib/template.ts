// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 极简 `{{var}}` 占位符渲染（纯函数，无副作用）。
 *
 * 自动化规则的通知正文与通知模板共用同一套语义，抽在这里避免两处各写一份 ——
 * 两份必然漂移，而「模板里写的变量到底怎么取值」是用户直接能看见的行为。
 */

/** 支持 `customFields.aiTriage.confidence` 这类点号路径；任一层缺失返回 undefined。 */
export function readField(vars: Record<string, unknown>, path: string): unknown {
  let cur: unknown = vars
  for (const seg of path.split('.')) {
    if (cur === null || cur === undefined || typeof cur !== 'object') return undefined
    cur = (cur as Record<string, unknown>)[seg]
  }
  return cur
}

export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/**
 * 渲染 `{{var}}`。
 *
 * 缺失字段渲染成空串而不是字面量 `undefined` —— 通知正文里出现 undefined
 * 是最典型的低级事故。
 *
 * `escape: true` 用于把值插进 HTML 正文：模板本体由管理员编写、当 HTML 用，
 * 但**变量值来自工单标题、评论这类用户输入**，不转义就是把用户内容当 HTML 执行。
 */
export function renderTemplate(
  tpl: string,
  vars: Record<string, unknown>,
  opts: { escape?: boolean } = {}
): string {
  return tpl.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_m, path: string) => {
    const v = readField(vars, path)
    if (v === null || v === undefined) return ''
    const s = Array.isArray(v) ? v.join(', ') : String(v)
    return opts.escape ? escapeHtml(s) : s
  })
}
