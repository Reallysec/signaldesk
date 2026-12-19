// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 个人设置 → 偏好设置 → 工作区。
 * 原是模板 settings-3 通用页里的「坐席工作区」四个演示开关，2026-09-15 搬到这儿并接真实存储
 * （User.preferences.workspace）。紧凑模式没做（要给 DataGrid 加密度变体），先不列。
 *
 *  - keyboardShortcuts  ⌘K 搜索、⌘P / ⇧⌘Q 用户菜单快捷键的总开关（useWorkspacePrefs）
 *  - spellcheck         评论框 / 门户提交框的 spellCheck 属性
 *  - emailSignature     对外评论的通知邮件末尾追加（server/routes/tickets.ts）
 */

import { Card, CardContent } from "@/components/ui/card"
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
import { useLanguage } from "@/context/language-provider"

export interface WorkspacePrefs {
  keyboardShortcuts: boolean
  spellcheck: boolean
  emailSignature: string
}

export const WORKSPACE_DEFAULTS: WorkspacePrefs = {
  keyboardShortcuts: true,
  spellcheck: true,
  emailSignature: "",
}

/** 从 preferences.workspace 读，缺什么补默认；类型不对的值当没设 */
export function workspacePrefsFrom(raw: unknown): WorkspacePrefs {
  const w = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>
  return {
    keyboardShortcuts:
      typeof w.keyboardShortcuts === "boolean" ? w.keyboardShortcuts : WORKSPACE_DEFAULTS.keyboardShortcuts,
    spellcheck: typeof w.spellcheck === "boolean" ? w.spellcheck : WORKSPACE_DEFAULTS.spellcheck,
    emailSignature: typeof w.emailSignature === "string" ? w.emailSignature : "",
  }
}

export function WorkspaceCard({
  value,
  onChange,
}: {
  value: WorkspacePrefs
  onChange: (next: WorkspacePrefs) => void
}) {
  const { t } = useLanguage()
  const toggles: Array<{ id: "keyboardShortcuts" | "spellcheck"; label: string; hint: string }> = [
    {
      id: "keyboardShortcuts",
      label: t("account.workspace.keyboardShortcuts"),
      hint: t("account.workspace.keyboardShortcutsHint"),
    },
    { id: "spellcheck", label: t("account.workspace.spellcheck"), hint: t("account.workspace.spellcheckHint") },
  ]
  return (
    <Card className="gap-0 p-0">
      <CardContent className="p-0">
        <FieldGroup className="gap-0">
          {toggles.map((item) => (
            <Field key={item.id} orientation="horizontal" className="gap-3 border-b px-5 py-4 last:border-b-0">
              <Switch
                id={`workspace-${item.id}`}
                checked={value[item.id]}
                onCheckedChange={(checked) => onChange({ ...value, [item.id]: checked })}
                className="mt-0.5"
              />
              <FieldContent className="gap-0.5">
                <FieldLabel htmlFor={`workspace-${item.id}`}>{item.label}</FieldLabel>
                <FieldDescription className="text-xs">{item.hint}</FieldDescription>
              </FieldContent>
            </Field>
          ))}
          <Field className="gap-2 border-t px-5 py-4">
            <FieldLabel htmlFor="workspace-signature">{t("account.workspace.signature")}</FieldLabel>
            <FieldDescription className="text-xs">{t("account.workspace.signatureHint")}</FieldDescription>
            <Textarea
              id="workspace-signature"
              className="min-h-24"
              maxLength={500}
              value={value.emailSignature}
              onChange={(event) => onChange({ ...value, emailSignature: event.target.value })}
            />
          </Field>
        </FieldGroup>
      </CardContent>
    </Card>
  )
}
