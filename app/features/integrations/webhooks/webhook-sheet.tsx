// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 新建 / 编辑 Webhook 配置的抽屉。外壳用 settings/components/settings-dialogs.tsx
 * 的 EditorSheet，字段写法照 settings/ai/ai-config-sheet.tsx。
 *
 * 字段跟旧页 src/features/integrations/components/webhook-tab.tsx 的 formSchema：
 * 名称、描述、事件类型（至少一个）、验证请求签名。签名算法与请求头后端有默认值
 * （HMAC_SHA256 / X-Webhook-Signature），旧页没暴露，这里也不。
 */

import { useState, type FormEvent } from "react"
import { TagIcon } from "lucide-react"

import { useLanguage } from "@/context/language-provider"
import { Checkbox } from "@/components/ui/checkbox"
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  InputGroupText,
} from "@/components/ui/input-group"
import { Switch } from "@/components/ui/switch"
import { EditorSheet } from "@/features/settings/components/settings-dialogs"
import { useFormErrors } from "@/features/shared/use-form-errors"

import type { WebhookConfig, WebhookPatch } from "./api"
import { WEBHOOK_EVENT_TYPES } from "./data"

const FORM_ID = "webhook-form"
const DEFAULT_EVENTS = ["ALERT_RECEIVED"]

export function WebhookSheet({
  open,
  onOpenChange,
  onSave,
  source,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** 带 id 是 PATCH，不带是 POST；抛错表示保存失败，表单留在原地 */
  onSave: (input: { id?: string } & WebhookPatch) => Promise<void>
  /** Non-null means edit; null means create. */
  source: WebhookConfig | null
}) {
  const { t } = useLanguage()
  const isEdit = source !== null

  const [name, setName] = useState("")
  const [description, setDescription] = useState("")
  const [eventTypes, setEventTypes] = useState<string[]>(DEFAULT_EVENTS)
  const [verifySignature, setVerifySignature] = useState(false)
  const [pending, setPending] = useState(false)

  const { errors, validate, clearError, resetErrors } = useFormErrors()

  // Same load-on-open guard the other sheets use: fill from the record the
  // row menu passed in, once per record.
  const [loadedId, setLoadedId] = useState<string | null>(null)
  if (open && source && loadedId !== source.id) {
    setLoadedId(source.id)
    setName(source.name)
    setDescription(source.description ?? "")
    setEventTypes(source.eventTypes)
    setVerifySignature(source.verifySignature)
    resetErrors()
  }
  if (open && !source && loadedId !== null) setLoadedId(null)

  const rules = {
    "webhook-name": () => (name.trim() ? undefined : t("validation.nameRequired")),
    "webhook-events": () =>
      eventTypes.length > 0 ? undefined : t("validation.eventTypeRequired"),
  }

  function reset() {
    setName("")
    setDescription("")
    setEventTypes(DEFAULT_EVENTS)
    setVerifySignature(false)
    resetErrors()
  }

  function handleOpenChange(next: boolean) {
    if (!next) {
      reset()
      setLoadedId(null)
    }
    onOpenChange(next)
  }

  function toggleEvent(value: string, checked: boolean) {
    setEventTypes((prev) =>
      checked ? [...prev, value] : prev.filter((v) => v !== value)
    )
    clearError("webhook-events")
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
        eventTypes,
        verifySignature,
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
    <EditorSheet
      open={open}
      onOpenChange={handleOpenChange}
      title={isEdit ? t("webhook.dialogEdit") : t("webhook.dialogCreate")}
      description={t("webhook.dialogDesc")}
      formId={FORM_ID}
      onSubmit={handleSubmit}
      pending={pending}
    >
      <Field className="gap-1.5">
        <FieldLabel htmlFor="webhook-name">{t("webhook.name")}</FieldLabel>
        <InputGroup>
          <InputGroupAddon>
            <InputGroupText>
              <TagIcon aria-hidden="true" />
            </InputGroupText>
          </InputGroupAddon>
          <InputGroupInput
            id="webhook-name"
            value={name}
            placeholder={t("webhook.namePlaceholder")}
            aria-invalid={Boolean(errors["webhook-name"])}
            onChange={(event) => {
              setName(event.target.value)
              clearError("webhook-name")
            }}
          />
        </InputGroup>
        <FieldError>{errors["webhook-name"]}</FieldError>
      </Field>

      <Field className="gap-1.5">
        <FieldLabel htmlFor="webhook-description">{t("webhook.desc")}</FieldLabel>
        <Input
          id="webhook-description"
          value={description}
          placeholder={t("common.optional")}
          onChange={(event) => setDescription(event.target.value)}
        />
      </Field>

      <Field className="gap-1.5">
        <FieldLabel>{t("webhook.events")}</FieldLabel>
        <div className="flex flex-col gap-2">
          {WEBHOOK_EVENT_TYPES.map((value) => (
            <label
              key={value}
              className="flex cursor-pointer items-center gap-2 text-sm font-normal"
            >
              <Checkbox
                checked={eventTypes.includes(value)}
                aria-invalid={Boolean(errors["webhook-events"])}
                onCheckedChange={(checked) => toggleEvent(value, checked === true)}
              />
              <span>{t(`webhook.event.${value}`)}</span>
            </label>
          ))}
        </div>
        <FieldError>{errors["webhook-events"]}</FieldError>
      </Field>

      <Field orientation="horizontal" className="gap-2">
        <Switch
          id="webhook-verify-signature"
          checked={verifySignature}
          onCheckedChange={(checked: boolean) => setVerifySignature(checked)}
        />
        <FieldLabel htmlFor="webhook-verify-signature" className="font-normal">
          {t("webhook.verifySign")}
        </FieldLabel>
      </Field>
      <FieldDescription className="-mt-2">
        {t("webhook.verifySignHint")}
      </FieldDescription>
    </EditorSheet>
  )
}
