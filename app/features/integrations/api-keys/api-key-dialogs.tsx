// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * Ported from ReUI block `form-8`.
 * Source: https://reui.io/r/base-nova/form-8.json (components/api-key-dialogs.tsx)
 * Preview: https://reui.io/preview/base/form-8
 *
 * Dialog shells, ScrollArea body, Field / FieldGroup / FieldSet rows and the
 * ScopeOption checkbox tiles are the block's; class strings verbatim. What
 * changed:
 *
 *   - `"use client"` stripped; `IconPlaceholder` replaced by the lucide icons
 *     it named.
 *   - CreateKeyDialog fields follow server/routes/api-keys.ts createSchema:
 *     name, description, scopes (checkbox tiles, enum from the list response),
 *     expires-at (`<input type="date">` like the old page, empty = never,
 *     stored as that day's 23:59:59), IP allow-list (comma separated). The
 *     block's Stack / Environment selects and the Access owners Combobox have
 *     no backend field and are gone. The same dialog edits (PATCH) when given
 *     a `source` row.
 *   - Validation is the template's useFormErrors + FieldError (error key is
 *     the control id) instead of the block's showNameError flag.
 *   - IssuedKeyDialog is new (from the old page): the plaintext comes back
 *     only in the POST response and is shown exactly once, with copy.
 *   - RevokeKeyDialog copy is the old page's; the key card is the block's.
 *   - Named control-size standards: `icon-sm` close button -> `icon`.
 */

import { useState, type FormEvent } from "react"
import { BanIcon, CopyIcon, KeyRoundIcon, PlusIcon, TriangleAlertIcon, XIcon } from "lucide-react"

import { cn } from "@/lib/utils"
import { useLanguage } from "@/context/language-provider"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
  FieldTitle,
} from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { ScrollArea } from "@/components/ui/scroll-area"
import { fromLocalInput, toDateInput } from "@/features/shared/date-time"
import { useFormErrors } from "@/features/shared/use-form-errors"

import type { ApiKeyInput, ApiKeyRecord } from "./api"

function ScopeOption({
  scope,
  label,
  risk,
  checked,
  onCheckedChange,
}: {
  scope: string
  label: string
  /** 高风险作用域的一句提醒，勾选前就要看得到 */
  risk?: string
  checked: boolean
  onCheckedChange: (checked: boolean) => void
}) {
  const scopeId = `api-key-scope-${scope.replace(":", "-")}`

  return (
    <FieldLabel htmlFor={scopeId} className="cursor-pointer">
      <Field
        orientation="horizontal"
        className={cn(
          "border-input bg-background hover:bg-muted/40 min-h-9 gap-2 rounded-md border px-2.5 py-1.5 transition-colors",
          checked && "border-primary/35 bg-primary/5 hover:bg-primary/5"
        )}
      >
        <Checkbox
          id={scopeId}
          checked={checked}
          onCheckedChange={(nextChecked) => onCheckedChange(Boolean(nextChecked))}
        />
        <FieldContent className="min-w-0 gap-0">
          <FieldTitle className={cn("text-sm font-medium", checked && "text-primary")}>
            {label}
          </FieldTitle>
          <span className="text-muted-foreground font-mono text-xs">{scope}</span>
          {risk ? <span className="text-destructive text-xs">{risk}</span> : null}
        </FieldContent>
      </Field>
    </FieldLabel>
  )
}

const DEFAULT_SCOPES = ["tickets:read"]

/** 需要在勾选框下直接写明风险的作用域（tickets:update 能批量受理、结案整个租户的工单） */
const SCOPE_RISK_KEYS: Record<string, string> = {
  "tickets:update": "apiKey.scopeRisk.tickets:update",
}

export function CreateKeyDialog({
  open,
  source,
  scopes: scopeOptions,
  onOpenChange,
  onSave,
}: {
  open: boolean
  /** Non-null means edit (PATCH); null means create (POST). */
  source: ApiKeyRecord | null
  scopes: readonly string[]
  onOpenChange: (open: boolean) => void
  /** 抛错表示保存失败，表单留在原地 */
  onSave: (input: { id?: string } & ApiKeyInput) => Promise<void>
}) {
  const { t } = useLanguage()
  const isEdit = source !== null

  const [name, setName] = useState("")
  const [description, setDescription] = useState("")
  const [scopes, setScopes] = useState<string[]>(DEFAULT_SCOPES)
  const [expiresAt, setExpiresAt] = useState("")
  const [allowedIps, setAllowedIps] = useState("")
  const [pending, setPending] = useState(false)
  const { errors, validate, clearError, resetErrors } = useFormErrors()

  // Same load-on-open guard the sheets use: fill from the row once per record.
  const [loadedId, setLoadedId] = useState<string | null>(null)
  if (open && source && loadedId !== source.id) {
    setLoadedId(source.id)
    setName(source.name)
    setDescription(source.description ?? "")
    setScopes(source.permissions)
    setExpiresAt(toDateInput(source.expiresAt))
    setAllowedIps(source.allowedIps.join(", "))
    resetErrors()
  }
  if (open && !source && loadedId !== null) setLoadedId(null)

  const rules = {
    "api-key-name": () => (name.trim() ? undefined : t("validation.nameRequired")),
    "api-key-scopes": () =>
      scopes.length > 0 ? undefined : t("apiKey.scopesRequired"),
  }

  function reset() {
    setName("")
    setDescription("")
    setScopes(DEFAULT_SCOPES)
    setExpiresAt("")
    setAllowedIps("")
    resetErrors()
  }

  function handleOpenChange(next: boolean) {
    if (!next) {
      reset()
      setLoadedId(null)
    }
    onOpenChange(next)
  }

  function handleScopeToggle(scope: string, checked: boolean) {
    clearError("api-key-scopes")
    setScopes((current) =>
      checked
        ? current.includes(scope)
          ? current
          : [...current, scope]
        : current.filter((s) => s !== scope)
    )
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!validate(rules) || pending) return

    setPending(true)
    try {
      await onSave({
        id: source?.id,
        name: name.trim(),
        // 编辑时发空串才能清掉旧值（PATCH 缺省 = 不改），新建留空则不发
        description: isEdit ? description.trim() : description.trim() || undefined,
        permissions: scopes,
        // 到期日按当天 23:59:59 处理：用户选「12 月 31 日到期」不该在当天零点就断
        expiresAt: expiresAt ? fromLocalInput(`${expiresAt}T23:59:59`) : null,
        allowedIps: allowedIps
          .split(/[,\s]+/)
          .map((s) => s.trim())
          .filter(Boolean),
      })
    } catch {
      // 面板那边已经把后端的错误文案弹出来了，表单留在原地让人改
      return
    } finally {
      setPending(false)
    }

    reset()
    setLoadedId(null)
    onOpenChange(false)
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        showCloseButton={false}
        className="flex max-h-[min(90svh,42rem)] max-w-[calc(100vw-1.5rem)] flex-col gap-0 overflow-hidden p-0 sm:max-w-[640px]"
      >
        <form noValidate onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
          <DialogHeader className="flex-row items-center justify-between gap-4 px-5 py-4 text-left">
            <div className="flex min-w-0 flex-col gap-1">
              <DialogTitle>{isEdit ? t("apiKey.dialogEdit") : t("apiKey.dialogCreate")}</DialogTitle>
              <DialogDescription>{t("apiKey.dialogDesc")}</DialogDescription>
            </div>
            <DialogClose
              render={<Button type="button" variant="ghost" size="icon" className="shrink-0" />}
            >
              <XIcon aria-hidden="true" />
              <span className="sr-only">{t("common.close")}</span>
            </DialogClose>
          </DialogHeader>

          <div className="grid min-h-0 flex-1 flex-col">
            <ScrollArea className="max-h-[70vh] min-h-0 flex-1">
              <div className="px-5 pb-4">
                <FieldGroup className="gap-4 py-1">
                  <Field className="gap-2" data-invalid={Boolean(errors["api-key-name"]) || undefined}>
                    <FieldLabel htmlFor="api-key-name">{t("apiKey.name")}</FieldLabel>
                    <FieldContent className="min-w-0 gap-1.5">
                      <Input
                        id="api-key-name"
                        value={name}
                        aria-invalid={Boolean(errors["api-key-name"]) || undefined}
                        placeholder={t("apiKey.namePlaceholder")}
                        onChange={(event) => {
                          setName(event.target.value)
                          clearError("api-key-name")
                        }}
                      />
                      <FieldError>{errors["api-key-name"]}</FieldError>
                    </FieldContent>
                  </Field>

                  <Field className="gap-2">
                    <FieldLabel htmlFor="api-key-description">{t("apiKey.desc")}</FieldLabel>
                    <FieldContent className="min-w-0 gap-1.5">
                      <Input
                        id="api-key-description"
                        value={description}
                        placeholder={t("common.optional")}
                        onChange={(event) => setDescription(event.target.value)}
                      />
                    </FieldContent>
                  </Field>

                  <FieldSet className="gap-2.5" id="api-key-scopes" tabIndex={-1}>
                    <div className="flex items-center justify-between gap-3">
                      <FieldLegend variant="label">{t("apiKey.scopes")}</FieldLegend>
                      <span className="text-muted-foreground text-xs">
                        {t("apiKey.scopesSelected", String(scopes.length))}
                      </span>
                    </div>
                    <div className="grid gap-2 sm:grid-cols-2">
                      {scopeOptions.map((scope) => (
                        <ScopeOption
                          key={scope}
                          scope={scope}
                          label={t(`apiKey.scope.${scope}`, scope)}
                          risk={SCOPE_RISK_KEYS[scope] ? t(SCOPE_RISK_KEYS[scope]) : undefined}
                          checked={scopes.includes(scope)}
                          onCheckedChange={(checked) => handleScopeToggle(scope, checked)}
                        />
                      ))}
                    </div>
                    <FieldDescription className="text-xs">{t("apiKey.scopesHint")}</FieldDescription>
                    <FieldError>{errors["api-key-scopes"]}</FieldError>
                  </FieldSet>

                  <FieldGroup className="grid gap-3 sm:grid-cols-2">
                    <Field className="gap-2">
                      <FieldLabel htmlFor="api-key-expires">{t("apiKey.expiresAtLabel")}</FieldLabel>
                      <FieldContent className="min-w-0 gap-1.5">
                        <Input
                          id="api-key-expires"
                          type="date"
                          value={expiresAt}
                          onChange={(event) => setExpiresAt(event.target.value)}
                        />
                        <FieldDescription className="line-clamp-2 text-xs">
                          {t("apiKey.expiresAtHint")}
                        </FieldDescription>
                      </FieldContent>
                    </Field>
                    <Field className="gap-2">
                      <FieldLabel htmlFor="api-key-ips">{t("apiKey.allowedIps")}</FieldLabel>
                      <FieldContent className="min-w-0 gap-1.5">
                        <Input
                          id="api-key-ips"
                          value={allowedIps}
                          placeholder="10.0.0.1, 10.0.0.2"
                          onChange={(event) => setAllowedIps(event.target.value)}
                        />
                        <FieldDescription className="line-clamp-2 text-xs">
                          {t("apiKey.allowedIpsHint")}
                        </FieldDescription>
                      </FieldContent>
                    </Field>
                  </FieldGroup>
                </FieldGroup>
              </div>
            </ScrollArea>
          </div>

          <DialogFooter className="m-0 flex-row items-center justify-end gap-2 border-t px-5 py-4">
            <DialogClose render={<Button type="button" variant="outline" />}>
              {t("common.cancel")}
            </DialogClose>
            <Button type="submit" disabled={pending}>
              {isEdit ? null : <PlusIcon data-icon="inline-start" aria-hidden="true" />}
              {pending ? t("common.saving") : isEdit ? t("common.save") : t("apiKey.create")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

/** 明文只展示这一次：关掉就没了，库里只有哈希 */
export function IssuedKeyDialog({
  plaintext,
  onOpenChange,
  onCopy,
}: {
  plaintext: string | null
  onOpenChange: (open: boolean) => void
  onCopy: (value: string, label: string) => void
}) {
  const { t } = useLanguage()
  return (
    <Dialog open={Boolean(plaintext)} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t("apiKey.issuedTitle")}</DialogTitle>
          <DialogDescription className="text-destructive flex items-start gap-2">
            <TriangleAlertIcon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            {t("apiKey.issuedWarning")}
          </DialogDescription>
        </DialogHeader>

        {plaintext ? (
          <div className="flex items-center gap-2">
            <code className="bg-muted flex-1 rounded px-3 py-2 font-mono text-xs break-all">
              {plaintext}
            </code>
            <Button
              type="button"
              variant="outline"
              size="icon"
              aria-label={t("common.copy")}
              onClick={() => onCopy(plaintext, "API Key")}
            >
              <CopyIcon aria-hidden="true" />
            </Button>
          </div>
        ) : null}

        <DialogFooter>
          <Button type="button" onClick={() => onOpenChange(false)}>
            {t("apiKey.issuedDone")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export function RevokeKeyDialog({
  apiKey,
  pending,
  onOpenChange,
  onConfirm,
}: {
  apiKey: ApiKeyRecord | null
  pending: boolean
  onOpenChange: (open: boolean) => void
  onConfirm: () => void
}) {
  const { t } = useLanguage()
  return (
    <Dialog open={Boolean(apiKey)} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t("apiKey.revokeTitle")}</DialogTitle>
          <DialogDescription>
            {apiKey ? t("apiKey.revokeConfirm", apiKey.name) : null}
          </DialogDescription>
        </DialogHeader>

        {apiKey ? (
          <div className="bg-muted flex min-w-0 flex-col gap-2 rounded-md px-3 py-3">
            <div className="flex min-w-0 items-center gap-2">
              <KeyRoundIcon className="size-4 shrink-0" aria-hidden="true" />
              <span className="min-w-0 truncate text-sm font-medium">{apiKey.name}</span>
            </div>
            <code className="text-muted-foreground truncate font-mono text-xs">
              {apiKey.keyPrefix}••••••••••••
            </code>
          </div>
        ) : null}

        <DialogFooter>
          <DialogClose render={<Button type="button" variant="outline" />}>
            {t("common.cancel")}
          </DialogClose>
          <Button type="button" variant="destructive" disabled={pending} onClick={onConfirm}>
            <BanIcon data-icon="inline-start" aria-hidden="true" />
            {t("apiKey.revoke")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
