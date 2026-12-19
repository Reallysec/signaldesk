// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * Markdown 渲染与文件大小两个小工具，知识库文章抽屉与工单详情抽屉共用。
 */
import type { ComponentProps } from "react"
import Markdown from "react-markdown"

export function formatBytes(size: number) {
  if (size < 1024) return `${size} B`
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(0)} KB`
  return `${(size / 1024 / 1024).toFixed(1)} MB`
}

const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})/
const FENCE_CLOSE = /^ {0,3}(`{3,}|~{3,})\s*$/

/**
 * 单个换行按硬换行渲染（行尾补两个空格），等价于 replace(/(?<!\n)\n(?!\n)/g, "  \n")，
 * 但跳过围栏代码块里的行 —— 否则复制出来的 JSON / 日志每行末尾都多两个空格。
 * 只认顶格（缩进不超过 3 格）的围栏，列表 / 引用里嵌套的围栏不识别，按普通文本处理。
 */
export function hardLineBreaks(text: string): string {
  const lines = text.split("\n")
  // 当前所在围栏的字符与长度；null 表示不在围栏里
  let fence: { ch: string; len: number } | null = null
  for (let i = 0; i < lines.length - 1; i++) {
    const line = lines[i]
    let inFence = fence !== null
    if (fence) {
      const m = FENCE_CLOSE.exec(line)
      // 闭合围栏：同种字符、不短于开头；闭合行本身之后的换行按围栏外处理
      if (m && m[1][0] === fence.ch && m[1].length >= fence.len) {
        fence = null
        inFence = false
      }
    } else {
      const m = FENCE_OPEN.exec(line)
      // 反引号围栏的信息串里不能再有反引号（CommonMark）
      if (m && !(m[1][0] === "`" && line.slice(m[0].length).includes("`"))) {
        fence = { ch: m[1][0], len: m[1].length }
        inFence = true
      }
    }
    if (inFence) continue
    const next = lines[i + 1]
    const isLast = i + 1 === lines.length - 1
    if ((line !== "" || i === 0) && (next !== "" || isLast)) lines[i] = `${line}  `
  }
  return lines.join("\n")
}

/**
 * Markdown 元素到模板类名的映射。段落、有序列表、代码块三组类名是模板原来给
 * paragraph / steps / code 三种 block 的，一个字不改；其余（标题、无序列表、
 * 行内代码、链接）模板没有对应物，按同一套字号与颜色补齐。
 */
export const MARKDOWN_COMPONENTS: NonNullable<
  ComponentProps<typeof Markdown>["components"]
> = {
  h1: ({ children }) => (
    <h3 className="scroll-mt-4 text-[0.9375rem] font-semibold text-foreground">
      {children}
    </h3>
  ),
  h2: ({ children }) => (
    <h3 className="scroll-mt-4 text-[0.9375rem] font-semibold text-foreground">
      {children}
    </h3>
  ),
  h3: ({ children }) => (
    <h4 className="text-sm font-semibold text-foreground">{children}</h4>
  ),
  p: ({ children }) => (
    <p className="text-sm leading-relaxed text-pretty text-foreground/85">
      {children}
    </p>
  ),
  ol: ({ children }) => (
    <ol className="flex list-decimal flex-col gap-2.5 ps-5 text-sm leading-relaxed text-foreground/85">
      {children}
    </ol>
  ),
  ul: ({ children }) => (
    <ul className="flex list-disc flex-col gap-2.5 ps-5 text-sm leading-relaxed text-foreground/85">
      {children}
    </ul>
  ),
  pre: ({ children }) => (
    <pre className="overflow-x-auto rounded-lg bg-muted px-4 py-3 font-mono text-[0.8125rem] leading-relaxed text-foreground">
      {children}
    </pre>
  ),
  code: ({ children, className }) =>
    // 有 language-* 类名的是围栏代码块里的 code，样式由外层 pre 承担
    className ? (
      <code className={className}>{children}</code>
    ) : (
      <code className="rounded bg-muted px-1 py-0.5 font-mono text-[0.75rem]">
        {children}
      </code>
    ),
  a: ({ children, href }) => (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="text-primary underline-offset-4 hover:underline"
    >
      {children}
    </a>
  ),
  blockquote: ({ children }) => (
    <blockquote className="border-s-2 border-border ps-4 text-sm text-muted-foreground">
      {children}
    </blockquote>
  ),
  table: ({ children }) => (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">{children}</table>
    </div>
  ),
}
