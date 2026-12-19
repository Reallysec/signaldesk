// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 新建 / 编辑 SMTP 邮件配置的抽屉。外壳用 settings/components/settings-dialogs.tsx
 * 的 EditorSheet，字段写法照 settings/ai/ai-config-sheet.tsx。
 *
 * 字段跟旧页 src/features/integrations/components/email-tab.tsx 的 formSchema：
 * 配置名称、描述、SMTP 服务器、端口、用户名、密码、发件地址、发件人名称、
 * TLS/SSL、通知事件（至少一个）。
 *
 * 编辑时密码框留空 = 不改：提交时把后端打过码的值（abcd****wxyz）原样送回，
 * mergePreservingMasked 会保留库里原密码；输入了新值才覆盖。新建时密码必填。
 */

import { useState, type FormEvent } from "react"
import { KeyRoundIcon, MailIcon, ServerIcon, TagIcon } from "lucide-react"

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

import type { ChannelPatch, NotificationChannel } from "./api"
import { NOTIFICATION_EVENTS } from "./data"

const FORM_ID = "email-channel-form"
const DEFAULT_EVENTS = ["TICKET_CREATED", "SLA_BREACHED"]
const DEFAULT_PORT = "465"

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export function EmailSheet({
  open,
  onOpenChange,
  onSave,
  source,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** 带 id 是 PATCH，不带是 POST；抛错表示保存失败，表单留在原地 */
  onSave: (input: { id?: string } & ChannelPatch) => Promise<void>
  /** Non-null means edit; null means create. */
  source: NotificationChannel | null
}) {
  const { t } = useLanguage()
  const isEdit = source !== null

  const [name, setName] = useState("")
  const [description, setDescription] = useState("")
  const [host, setHost] = useState("")
  const [port, setPort] = useState(DEFAULT_PORT)
  const [secure, setSecure] = useState(true)
  const [username, setUsername] = useState("")
  const [password, setPassword] = useState("")
  const [fromAddress, setFromAddress] = useState("")
  const [fromName, setFromName] = useState("")
  const [events, setEvents] = useState<string[]>(DEFAULT_EVENTS)
  const [pending, setPending] = useState(false)

  const { errors, validate, clearError, resetErrors } = useFormErrors()

  // Same load-on-open guard the other sheets use: fill from the record the
  // row menu passed in, once per record.
  const [loadedId, setLoadedId] = useState<string | null>(null)
  if (open && source && loadedId !== source.id) {
    setLoadedId(source.id)
    setName(source.name)
    setDescription(source.description ?? "")
    setHost(source.config?.host ?? "")
    setPort(String(source.config?.port ?? DEFAULT_PORT))
    setSecure(source.config?.secure ?? true)
    setUsername(source.config?.username ?? "")
    setPassword("")
    setFromAddress(source.config?.fromAddress ?? "")
    setFromName(source.config?.fromName ?? "")
    setEvents(source.events)
    resetErrors()
  }
  if (open && !source && loadedId !== null) setLoadedId(null)

  const rules = {
    "email-name": () => (name.trim() ? undefined : t("validation.nameRequired")),
    "email-host": () => (host.trim() ? undefined : t("validation.smtpHostRequired")),
    "email-port": () => {
      const n = Number(port)
      return Number.isInteger(n) && n >= 1 && n <= 65535
        ? undefined
        : t("validation.portInvalid")
    },
    "email-username": () =>
      username.trim() ? undefined : t("validation.usernameRequired"),
    "email-password": () =>
      isEdit || password.trim() ? undefined : t("validation.passwordRequired"),
    "email-from-address": () =>
      EMAIL_RE.test(fromAddress.trim()) ? undefined : t("validation.emailInvalid"),
    "email-events": () =>
      events.length > 0 ? undefined : t("validation.notifyEventRequired"),
  }

  function reset() {
    setName("")
    setDescription("")
    setHost("")
    setPort(DEFAULT_PORT)
    setSecure(true)
    setUsername("")
    setPassword("")
    setFromAddress("")
    setFromName("")
    setEvents(DEFAULT_EVENTS)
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
    setEvents((prev) => (checked ? [...prev, value] : prev.filter((v) => v !== value)))
    clearError("email-events")
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!validate(rules) || pending) return

    setPending(true)
    try {
      await onSave({
        id: source?.id,
        type: "EMAIL",
        name: name.trim(),
        // 编辑时发空串才能清掉旧值（PATCH 缺省 = 不改），新建留空则不发
        description: isEdit ? description.trim() : description.trim() || undefined,
        events,
        config: {
          host: host.trim(),
          port: Number(port),
          secure,
          username: username.trim(),
          // 编辑留空回传掩码值，后端识别为未改动
          password: password || source?.config?.password || "",
          fromAddress: fromAddress.trim(),
          fromName: isEdit ? fromName.trim() : fromName.trim() || undefined,
        },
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
      title={isEdit ? t("email.dialogEdit") : t("email.dialogCreate")}
      description={t("email.dialogDesc")}
      formId={FORM_ID}
      onSubmit={handleSubmit}
      pending={pending}
    >
      <Field className="gap-1.5">
        <FieldLabel htmlFor="email-name">{t("email.name")}</FieldLabel>
        <InputGroup>
          <InputGroupAddon>
            <InputGroupText>
              <TagIcon aria-hidden="true" />
            </InputGroupText>
          </InputGroupAddon>
          <InputGroupInput
            id="email-name"
            value={name}
            placeholder={t("email.namePlaceholder")}
            aria-invalid={Boolean(errors["email-name"])}
            onChange={(event) => {
              setName(event.target.value)
              clearError("email-name")
            }}
          />
        </InputGroup>
        <FieldError>{errors["email-name"]}</FieldError>
      </Field>

      <Field className="gap-1.5">
        <FieldLabel htmlFor="email-description">{t("webhook.desc")}</FieldLabel>
        <Input
          id="email-description"
          value={description}
          placeholder={t("common.optional")}
          onChange={(event) => setDescription(event.target.value)}
        />
      </Field>

      {/* ── SMTP 服务器 ── */}
      <p className="text-sm font-medium">{t("email.smtp")}</p>

      <div className="grid gap-3 sm:grid-cols-[2fr_1fr]">
        <Field className="gap-1.5">
          <FieldLabel htmlFor="email-host">{t("email.host")}</FieldLabel>
          <InputGroup>
            <InputGroupAddon>
              <InputGroupText>
                <ServerIcon aria-hidden="true" />
              </InputGroupText>
            </InputGroupAddon>
            <InputGroupInput
              id="email-host"
              value={host}
              placeholder="smtp.example.com"
              aria-invalid={Boolean(errors["email-host"])}
              onChange={(event) => {
                setHost(event.target.value)
                clearError("email-host")
              }}
            />
          </InputGroup>
          <FieldError>{errors["email-host"]}</FieldError>
        </Field>

        <Field className="gap-1.5">
          <FieldLabel htmlFor="email-port">{t("email.port")}</FieldLabel>
          <Input
            id="email-port"
            type="number"
            min={1}
            max={65535}
            value={port}
            aria-invalid={Boolean(errors["email-port"])}
            onChange={(event) => {
              setPort(event.target.value)
              clearError("email-port")
            }}
          />
          <FieldError>{errors["email-port"]}</FieldError>
        </Field>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <Field className="gap-1.5">
          <FieldLabel htmlFor="email-username">{t("email.username")}</FieldLabel>
          <Input
            id="email-username"
            autoComplete="off"
            value={username}
            aria-invalid={Boolean(errors["email-username"])}
            onChange={(event) => {
              setUsername(event.target.value)
              clearError("email-username")
            }}
          />
          <FieldError>{errors["email-username"]}</FieldError>
        </Field>

        <Field className="gap-1.5">
          <FieldLabel htmlFor="email-password">{t("email.password")}</FieldLabel>
          <InputGroup>
            <InputGroupAddon>
              <InputGroupText>
                <KeyRoundIcon aria-hidden="true" />
              </InputGroupText>
            </InputGroupAddon>
            <InputGroupInput
              id="email-password"
              type="password"
              autoComplete="new-password"
              value={password}
              placeholder={isEdit ? t("email.passwordKeepPlaceholder") : undefined}
              aria-invalid={Boolean(errors["email-password"])}
              onChange={(event) => {
                setPassword(event.target.value)
                clearError("email-password")
              }}
            />
          </InputGroup>
          {isEdit ? (
            <FieldDescription>
              {t("email.passwordKeepHint")}
            </FieldDescription>
          ) : null}
          <FieldError>{errors["email-password"]}</FieldError>
        </Field>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <Field className="gap-1.5">
          <FieldLabel htmlFor="email-from-address">{t("email.fromAddress")}</FieldLabel>
          <InputGroup>
            <InputGroupAddon>
              <InputGroupText>
                <MailIcon aria-hidden="true" />
              </InputGroupText>
            </InputGroupAddon>
            <InputGroupInput
              id="email-from-address"
              type="email"
              value={fromAddress}
              placeholder="noreply@example.com"
              aria-invalid={Boolean(errors["email-from-address"])}
              onChange={(event) => {
                setFromAddress(event.target.value)
                clearError("email-from-address")
              }}
            />
          </InputGroup>
          <FieldError>{errors["email-from-address"]}</FieldError>
        </Field>

        <Field className="gap-1.5">
          <FieldLabel htmlFor="email-from-name">{t("email.fromName")}</FieldLabel>
          <Input
            id="email-from-name"
            value={fromName}
            placeholder={t("common.optional")}
            onChange={(event) => setFromName(event.target.value)}
          />
        </Field>
      </div>

      <Field orientation="horizontal" className="gap-2">
        <Switch
          id="email-secure"
          checked={secure}
          onCheckedChange={(checked: boolean) => setSecure(checked)}
        />
        <FieldLabel htmlFor="email-secure" className="font-normal">
          {t("email.tls")}
        </FieldLabel>
      </Field>

      {/* ── 通知事件 ── */}
      <Field className="gap-1.5">
        <FieldLabel>{t("email.events")}</FieldLabel>
        <FieldDescription>{t("email.eventsHint")}</FieldDescription>
        <div className="grid gap-2 sm:grid-cols-2">
          {NOTIFICATION_EVENTS.map((value) => (
            <label
              key={value}
              className="flex cursor-pointer items-center gap-2 text-sm font-normal"
            >
              <Checkbox
                checked={events.includes(value)}
                aria-invalid={Boolean(errors["email-events"])}
                onCheckedChange={(checked) => toggleEvent(value, checked === true)}
              />
              <span>{t(`email.event.${value}`)}</span>
            </label>
          ))}
        </div>
        <FieldError>{errors["email-events"]}</FieldError>
      </Field>
    </EditorSheet>
  )
}
