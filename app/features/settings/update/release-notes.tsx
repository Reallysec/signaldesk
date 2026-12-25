// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 更新说明的渲染：更新前、确认窗口、更新后提示、更新记录四处共用。
 * 「升级前请注意」从各版说明里抽出来合并放最上面，其余按版本列出，新的在前。
 * 说明来自签名清单或镜像，仍按不可信文本处理：skipHtml，不执行其中的 HTML。
 */
import { TriangleAlertIcon } from "lucide-react"
import Markdown from "react-markdown"

import { useLanguage, type Language } from "@/context/language-provider"
import { Alert, AlertDescription, AlertTitle } from "@/components/reui/alert"
import { MARKDOWN_COMPONENTS } from "@/features/shared/markdown"

import type { ReleaseNote } from "./api"

/** 「升级须知」是 1.3.2 及以前中文说明用的标题 */
const ATTENTION = new Set(["升级前请注意", "升级须知", "Before you upgrade"])

export interface SplitNote {
  version: string
  attention: string
  body: string
}

/** 按界面语言取说明（缺一种用另一种），并拆成「升级前请注意」与其余内容 */
export function splitNote(note: ReleaseNote, lang: Language): SplitNote {
  const text = lang === "zh" ? note.notes_zh || note.notes_en : note.notes_en || note.notes_zh
  const attention: string[] = []
  const body: string[] = []
  for (const part of text.split(/^(?=### )/m)) {
    const heading = /^### (.+?)\s*$/m.exec(part)?.[1]
    if (part.startsWith("### ") && heading && ATTENTION.has(heading)) {
      attention.push(part.replace(/^### .*\n?/, "").trim())
    } else {
      body.push(part.trim())
    }
  }
  return {
    version: note.version,
    attention: attention.join("\n\n"),
    body: body.filter(Boolean).join("\n\n"),
  }
}

function Md({ children }: { children: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-3 break-words">
      <Markdown components={MARKDOWN_COMPONENTS} skipHtml>
        {children}
      </Markdown>
    </div>
  )
}

/** 各版「升级前请注意」合并显示；一版都没有就不渲染 */
export function UpgradeAttention({ notes }: { notes: ReleaseNote[] }) {
  const { language, t } = useLanguage()
  const items = notes.map((n) => splitNote(n, language)).filter((n) => n.attention)
  if (!items.length) return null
  return (
    <Alert variant="warning" role="note" data-testid="upgrade-attention">
      <TriangleAlertIcon aria-hidden="true" />
      <AlertTitle>{t("settings.update.attention")}</AlertTitle>
      <AlertDescription className="flex min-w-0 flex-col gap-4 pt-1">
        {items.map((n) => (
          <div key={n.version} className="flex min-w-0 flex-col gap-2">
            {items.length > 1 ? (
              <span className="font-mono text-xs font-medium text-foreground">{n.version}</span>
            ) : null}
            <Md>{n.attention}</Md>
          </div>
        ))}
      </AlertDescription>
    </Alert>
  )
}

export function ReleaseNotes({ notes }: { notes: ReleaseNote[] }) {
  const { language, t } = useLanguage()
  if (!notes.length) {
    return <p className="text-sm text-muted-foreground">{t("settings.update.notesMissing")}</p>
  }
  return (
    <div className="flex min-w-0 flex-col gap-5">
      <UpgradeAttention notes={notes} />
      {notes
        .map((n) => splitNote(n, language))
        .filter((n) => n.body)
        .map((n) => (
          <section key={n.version} aria-label={n.version} className="flex min-w-0 flex-col gap-3">
            <h3 className="font-mono text-sm font-semibold text-foreground">{n.version}</h3>
            <Md>{n.body}</Md>
          </section>
        ))}
    </div>
  )
}
