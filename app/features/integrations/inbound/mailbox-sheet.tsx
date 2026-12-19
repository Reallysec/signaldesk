// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 新建 / 编辑收件邮箱的抽屉。外壳用 settings/components/settings-dialogs.tsx 的
 * EditorSheet，字段写法照 settings/ai/ai-config-sheet.tsx（Select 用
 * `<SelectValue>{label}</SelectValue>` 显示标签而不是原始值）。
 *
 * 字段跟旧页 src/features/integrations/components/inbound-mail-tab.tsx 的
 * formSchema 与 server/routes/inbound-mailboxes.ts 的 mailboxSchema：名称、IMAP
 * 服务器、端口、使用 TLS、用户名、密码、文件夹、默认优先级、工单模板、启用。
 *
 * 密码：后端 strip 只回 hasPassword，编辑时留空即不改（PATCH 不带 password），
 * 新建时必填。
 */

import { useState, type FormEvent } from "react"
import { KeyRoundIcon, ServerIcon, TagIcon } from "lucide-react"

import { useLanguage } from "@/context/language-provider"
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import { EditorSheet } from "@/features/settings/components/settings-dialogs"
import { useFormErrors } from "@/features/shared/use-form-errors"
// 与后端回信收件人 / Reply-To 校验同一条规则（server/services/mail-reply.ts safeMailAddress）
import { isMailAddress } from "../../../../server/domain/mail-address"

import {
  useTemplateOptions,
  type InboundMailbox,
  type InboundMailboxInput,
  type MailPriority,
} from "./api"

const FORM_ID = "inbound-mailbox-form"
const PRIORITIES: MailPriority[] = ["P1", "P2", "P3", "P4"]
/** Base UI Select 的 value 不能是空串，「不使用模板」用哨兵值 */
const NO_TEMPLATE = "__none__"
const TLS_PORT = "993"
const PLAIN_PORT = "143"

export function MailboxSheet({
  open,
  onOpenChange,
  onSave,
  source,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** 带 id 是 PATCH，不带是 POST；抛错表示保存失败，表单留在原地 */
  onSave: (input: { id?: string } & Partial<InboundMailboxInput>) => Promise<void>
  /** Non-null means edit; null means create. */
  source: InboundMailbox | null
}) {
  const { t } = useLanguage()
  const isEdit = source !== null
  const templates = useTemplateOptions(open)

  const [name, setName] = useState("")
  const [host, setHost] = useState("")
  const [port, setPort] = useState(TLS_PORT)
  const [secure, setSecure] = useState(true)
  const [username, setUsername] = useState("")
  const [password, setPassword] = useState("")
  const [folder, setFolder] = useState("INBOX")
  const [priority, setPriority] = useState<MailPriority>("P3")
  const [templateId, setTemplateId] = useState(NO_TEMPLATE)
  const [enabled, setEnabled] = useState(true)
  const [replyEnabled, setReplyEnabled] = useState(true)
  const [replyTo, setReplyTo] = useState("")
  const [authservId, setAuthservId] = useState("")
  const [pending, setPending] = useState(false)

  const { errors, validate, clearError, resetErrors } = useFormErrors()

  // Same load-on-open guard the other sheets use: fill from the record the
  // row menu passed in, once per record.
  const [loadedId, setLoadedId] = useState<string | null>(null)
  if (open && source && loadedId !== source.id) {
    setLoadedId(source.id)
    setName(source.name)
    setHost(source.host)
    setPort(String(source.port))
    setSecure(source.secure)
    setUsername(source.username)
    setPassword("")
    setFolder(source.folder)
    setPriority(source.defaultPriority)
    setTemplateId(source.templateId ?? NO_TEMPLATE)
    setEnabled(source.enabled)
    setReplyEnabled(source.replyEnabled)
    setReplyTo(source.replyToAddress ?? "")
    setAuthservId(source.trustedAuthservId ?? "")
    resetErrors()
  }
  if (open && !source && loadedId !== null) setLoadedId(null)

  const rules = {
    "mailbox-name": () => (name.trim() ? undefined : t("validation.nameRequired")),
    "mailbox-host": () =>
      host.trim() ? undefined : t("validation.imapHostRequired"),
    "mailbox-port": () => {
      const n = Number(port)
      return Number.isInteger(n) && n >= 1 && n <= 65535
        ? undefined
        : t("validation.portInvalid")
    },
    "mailbox-username": () =>
      username.trim() ? undefined : t("validation.usernameRequired"),
    // 编辑时留空 = 不改密码
    "mailbox-password": () =>
      isEdit || password ? undefined : t("validation.passwordRequired"),
    "mailbox-folder": () =>
      folder.trim() ? undefined : t("validation.folderRequired"),
    "mailbox-reply-to": () => {
      if (replyTo.trim()) return isMailAddress(replyTo.trim()) ? undefined : t("validation.emailInvalid")
      // 与后端同一口径（server/services/mail-reply.ts mailboxReplyAddress）：没填 Reply-To 时
      // 用户名得是邮箱地址，否则客户的回复回不到收件箱
      return replyEnabled && !isMailAddress(username.trim()) ? t("inboundMail.replyToRequired") : undefined
    },
    "mailbox-authserv": () =>
      /^[^\s;()]*$/.test(authservId.trim()) ? undefined : t("inboundMail.authservInvalid"),
  }

  function reset() {
    setName("")
    setHost("")
    setPort(TLS_PORT)
    setSecure(true)
    setUsername("")
    setPassword("")
    setFolder("INBOX")
    setPriority("P3")
    setTemplateId(NO_TEMPLATE)
    setEnabled(true)
    setReplyEnabled(true)
    setReplyTo("")
    setAuthservId("")
    resetErrors()
  }

  function handleOpenChange(next: boolean) {
    if (!next) {
      reset()
      setLoadedId(null)
    }
    onOpenChange(next)
  }

  /** 勾 TLS 时端口跟着切 993 / 143，用户改过别的端口就不动 */
  function handleSecureChange(checked: boolean) {
    setSecure(checked)
    if (checked && port === PLAIN_PORT) setPort(TLS_PORT)
    if (!checked && port === TLS_PORT) setPort(PLAIN_PORT)
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!validate(rules) || pending) return

    setPending(true)
    try {
      await onSave({
        id: source?.id,
        name: name.trim(),
        host: host.trim(),
        port: Number(port),
        secure,
        username: username.trim(),
        ...(password ? { password } : {}),
        folder: folder.trim(),
        templateId: templateId === NO_TEMPLATE ? null : templateId,
        defaultPriority: priority,
        enabled,
        replyEnabled,
        replyToAddress: replyTo.trim() || null,
        trustedAuthservId: authservId.trim() || null,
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

  const templateLabel =
    templateId === NO_TEMPLATE
      ? t("inboundMail.selectTemplate")
      : (templates.data?.find((x) => x.id === templateId)?.name ?? templateId)

  return (
    <EditorSheet
      open={open}
      onOpenChange={handleOpenChange}
      title={isEdit ? t("inboundMail.dialogEdit") : t("inboundMail.dialogCreate")}
      description={t("inboundMail.dialogDesc")}
      formId={FORM_ID}
      onSubmit={handleSubmit}
      pending={pending}
    >
      <Field className="gap-1.5">
        <FieldLabel htmlFor="mailbox-name">{t("inboundMail.fieldName")}</FieldLabel>
        <InputGroup>
          <InputGroupAddon>
            <InputGroupText>
              <TagIcon aria-hidden="true" />
            </InputGroupText>
          </InputGroupAddon>
          <InputGroupInput
            id="mailbox-name"
            value={name}
            placeholder={t("inboundMail.namePlaceholder")}
            aria-invalid={Boolean(errors["mailbox-name"])}
            onChange={(event) => {
              setName(event.target.value)
              clearError("mailbox-name")
            }}
          />
        </InputGroup>
        <FieldError>{errors["mailbox-name"]}</FieldError>
      </Field>

      {/* ── IMAP 服务器 ── */}
      <div className="grid gap-3 sm:grid-cols-[2fr_1fr]">
        <Field className="gap-1.5">
          <FieldLabel htmlFor="mailbox-host">{t("inboundMail.fieldHost")}</FieldLabel>
          <InputGroup>
            <InputGroupAddon>
              <InputGroupText>
                <ServerIcon aria-hidden="true" />
              </InputGroupText>
            </InputGroupAddon>
            <InputGroupInput
              id="mailbox-host"
              value={host}
              placeholder="imap.example.com"
              aria-invalid={Boolean(errors["mailbox-host"])}
              onChange={(event) => {
                setHost(event.target.value)
                clearError("mailbox-host")
              }}
            />
          </InputGroup>
          <FieldError>{errors["mailbox-host"]}</FieldError>
        </Field>

        <Field className="gap-1.5">
          <FieldLabel htmlFor="mailbox-port">{t("inboundMail.fieldPort")}</FieldLabel>
          <Input
            id="mailbox-port"
            type="number"
            min={1}
            max={65535}
            value={port}
            aria-invalid={Boolean(errors["mailbox-port"])}
            onChange={(event) => {
              setPort(event.target.value)
              clearError("mailbox-port")
            }}
          />
          <FieldError>{errors["mailbox-port"]}</FieldError>
        </Field>
      </div>

      <Field orientation="horizontal" className="gap-2">
        <Switch
          id="mailbox-secure"
          checked={secure}
          onCheckedChange={(checked: boolean) => handleSecureChange(checked)}
        />
        <FieldLabel htmlFor="mailbox-secure" className="font-normal">
          {t("inboundMail.fieldSecure")}
        </FieldLabel>
      </Field>

      <div className="grid gap-3 sm:grid-cols-2">
        <Field className="gap-1.5">
          <FieldLabel htmlFor="mailbox-username">{t("inboundMail.fieldUsername")}</FieldLabel>
          <Input
            id="mailbox-username"
            autoComplete="off"
            value={username}
            aria-invalid={Boolean(errors["mailbox-username"])}
            onChange={(event) => {
              setUsername(event.target.value)
              clearError("mailbox-username")
            }}
          />
          <FieldError>{errors["mailbox-username"]}</FieldError>
        </Field>

        <Field className="gap-1.5">
          <FieldLabel htmlFor="mailbox-password">{t("inboundMail.fieldPassword")}</FieldLabel>
          <InputGroup>
            <InputGroupAddon>
              <InputGroupText>
                <KeyRoundIcon aria-hidden="true" />
              </InputGroupText>
            </InputGroupAddon>
            <InputGroupInput
              id="mailbox-password"
              type="password"
              autoComplete="new-password"
              value={password}
              placeholder={isEdit && source?.hasPassword ? "••••••••" : undefined}
              aria-invalid={Boolean(errors["mailbox-password"])}
              onChange={(event) => {
                setPassword(event.target.value)
                clearError("mailbox-password")
              }}
            />
          </InputGroup>
          {isEdit ? <FieldDescription>{t("inboundMail.passwordHint")}</FieldDescription> : null}
          <FieldError>{errors["mailbox-password"]}</FieldError>
        </Field>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <Field className="gap-1.5">
          <FieldLabel htmlFor="mailbox-folder">{t("inboundMail.fieldFolder")}</FieldLabel>
          <Input
            id="mailbox-folder"
            value={folder}
            placeholder="INBOX"
            aria-invalid={Boolean(errors["mailbox-folder"])}
            onChange={(event) => {
              setFolder(event.target.value)
              clearError("mailbox-folder")
            }}
          />
          <FieldError>{errors["mailbox-folder"]}</FieldError>
        </Field>

        <Field className="gap-1.5">
          <FieldLabel htmlFor="mailbox-priority">{t("inboundMail.fieldPriority")}</FieldLabel>
          <Select
            value={priority}
            onValueChange={(value) => {
              if (value) setPriority(value as MailPriority)
            }}
          >
            <SelectTrigger id="mailbox-priority" className="w-full">
              <SelectValue>{t(`priority.${priority}`)}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              {PRIORITIES.map((p) => (
                <SelectItem key={p} value={p}>
                  {t(`priority.${p}`)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
      </div>

      <Field className="gap-1.5">
        <FieldLabel htmlFor="mailbox-template">{t("inboundMail.fieldTemplate")}</FieldLabel>
        <Select
          value={templateId}
          onValueChange={(value) => {
            if (value) setTemplateId(value)
          }}
        >
          <SelectTrigger id="mailbox-template" className="w-full">
            <SelectValue>{templateLabel}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={NO_TEMPLATE}>{t("inboundMail.selectTemplate")}</SelectItem>
            {(templates.data ?? []).map((x) => (
              <SelectItem key={x.id} value={x.id}>
                {x.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <FieldDescription>{t("inboundMail.templateHint")}</FieldDescription>
      </Field>

      <Field orientation="horizontal" className="gap-2">
        <Switch
          id="mailbox-enabled"
          checked={enabled}
          onCheckedChange={(checked: boolean) => setEnabled(checked)}
        />
        <FieldLabel htmlFor="mailbox-enabled" className="font-normal">
          {t("inboundMail.fieldEnabled")}
        </FieldLabel>
      </Field>

      {/* ── 出站回信 ── */}
      <Field className="gap-1.5">
        <div className="flex items-center gap-2">
          <Switch
            id="mailbox-reply-enabled"
            checked={replyEnabled}
            onCheckedChange={(checked: boolean) => {
              setReplyEnabled(checked)
              clearError("mailbox-reply-to")
            }}
          />
          <FieldLabel htmlFor="mailbox-reply-enabled" className="font-normal">
            {t("inboundMail.fieldReplyEnabled")}
          </FieldLabel>
        </div>
        <FieldDescription>{t("inboundMail.replyEnabledHint")}</FieldDescription>
      </Field>

      {replyEnabled ? (
        <Field className="gap-1.5">
          <FieldLabel htmlFor="mailbox-reply-to">{t("inboundMail.fieldReplyTo")}</FieldLabel>
          <Input
            id="mailbox-reply-to"
            type="email"
            autoComplete="off"
            value={replyTo}
            placeholder="support@example.com"
            aria-invalid={Boolean(errors["mailbox-reply-to"])}
            onChange={(event) => {
              setReplyTo(event.target.value)
              clearError("mailbox-reply-to")
            }}
          />
          <FieldDescription>{t("inboundMail.replyToHint")}</FieldDescription>
          <FieldError>{errors["mailbox-reply-to"]}</FieldError>
        </Field>
      ) : null}

      {replyEnabled ? (
        <Field className="gap-1.5">
          <FieldLabel htmlFor="mailbox-authserv">{t("inboundMail.fieldAuthserv")}</FieldLabel>
          <Input
            id="mailbox-authserv"
            autoComplete="off"
            value={authservId}
            placeholder="mx.example.com"
            aria-invalid={Boolean(errors["mailbox-authserv"])}
            onChange={(event) => {
              setAuthservId(event.target.value)
              clearError("mailbox-authserv")
            }}
          />
          <FieldDescription>{t("inboundMail.authservHint")}</FieldDescription>
          <FieldError>{errors["mailbox-authserv"]}</FieldError>
        </Field>
      ) : null}
    </EditorSheet>
  )
}
