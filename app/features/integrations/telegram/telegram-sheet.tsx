// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 新建 / 编辑 Telegram 渠道的抽屉。外壳与字段写法照 email/email-sheet.tsx。
 *
 * 字段：名称、描述、Bot Token、群组 Chat ID、话题模式开关、指定话题 ID、订阅的通知事件。
 * 话题模式与指定话题互斥（后端校验同时设置直接 400）：开关打开时输入框禁用、提交时不带这个字段。
 * 编辑时 Token 留空 = 不改：提交时把后端打过码的值原样送回，mergePreservingMasked
 * 保留库里原 token。通知事件可以一个都不选 —— 工单话题通报不依赖事件订阅。
 */

import { useState, type FormEvent } from "react"
import { Radio } from "@base-ui/react/radio"
import { RadioGroup } from "@base-ui/react/radio-group"
import { HashIcon, KeyRoundIcon, MessagesSquareIcon, TagIcon } from "lucide-react"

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

import type { NotificationChannel } from "../email/api"
import { NOTIFICATION_EVENTS } from "../email/data"
import {
  TELEGRAM_CHANNEL_ROLES,
  telegramConfigOf,
  type TelegramChannelPatch,
  type TelegramChannelRole,
} from "./api"

const FORM_ID = "telegram-channel-form"
const DEFAULT_EVENTS = ["SLA_BREACHED"]

// 与 server/services/soc/telegram/config.ts 同一口径
const CHAT_ID_RE = /^-?\d{1,20}$/
const TOKEN_RE = /^\d{5,15}:[A-Za-z0-9_-]{30,64}$/
const TOPIC_ID_MAX = 2_147_483_647

function isValidTopicId(value: string) {
  return /^[1-9]\d{0,9}$/.test(value) && Number(value) <= TOPIC_ID_MAX
}

export function TelegramSheet({
  open,
  onOpenChange,
  onSave,
  source,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** 带 id 是 PATCH，不带是 POST；抛错表示保存失败，表单留在原地 */
  onSave: (input: { id?: string } & TelegramChannelPatch) => Promise<void>
  /** Non-null means edit; null means create. */
  source: NotificationChannel | null
}) {
  const { t } = useLanguage()
  const isEdit = source !== null

  const [name, setName] = useState("")
  const [description, setDescription] = useState("")
  const [token, setToken] = useState("")
  const [chatId, setChatId] = useState("")
  const [forumTopics, setForumTopics] = useState(true)
  const [topicThreadId, setTopicThreadId] = useState("")
  const [role, setRole] = useState<TelegramChannelRole>("interactive")
  const [events, setEvents] = useState<string[]>(DEFAULT_EVENTS)
  const [pending, setPending] = useState(false)

  const { errors, validate, clearError, resetErrors } = useFormErrors()

  const [loadedId, setLoadedId] = useState<string | null>(null)
  if (open && source && loadedId !== source.id) {
    const cfg = telegramConfigOf(source)
    setLoadedId(source.id)
    setName(source.name)
    setDescription(source.description ?? "")
    setToken("")
    setChatId(cfg.chatId ?? "")
    setForumTopics(cfg.forumTopics ?? false)
    setTopicThreadId(cfg.topicThreadId ? String(cfg.topicThreadId) : "")
    setRole(cfg.role === "notify" ? "notify" : "interactive")
    setEvents(source.events)
    resetErrors()
  }
  if (open && !source && loadedId !== null) setLoadedId(null)

  const rules = {
    "tg-name": () => (name.trim() ? undefined : t("validation.nameRequired")),
    "tg-token": () => {
      if (isEdit && !token.trim()) return undefined
      return TOKEN_RE.test(token.trim()) ? undefined : t("soc.telegram.tokenInvalid")
    },
    "tg-chat-id": () =>
      CHAT_ID_RE.test(chatId.trim()) ? undefined : t("soc.telegram.chatIdInvalid"),
    "tg-topic-id": () => {
      const v = topicThreadId.trim()
      if (forumTopics || !v) return undefined
      if (!isValidTopicId(v)) return t("soc.telegram.topicIdInvalid")
      // 1 是 General：发到 General 不需要带话题 id，后端同样拒收
      return v === "1" ? t("soc.telegram.topicIdGeneral") : undefined
    },
  }

  function reset() {
    setName("")
    setDescription("")
    setToken("")
    setChatId("")
    setForumTopics(true)
    setTopicThreadId("")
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
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!validate(rules) || pending) return

    setPending(true)
    try {
      await onSave({
        id: source?.id,
        type: "TELEGRAM",
        name: name.trim(),
        description: isEdit ? description.trim() : description.trim() || undefined,
        // 仅通知渠道不接收事件通知（后端也会跳过），订阅清空，免得界面上勾着却收不到
        events: role === "notify" ? [] : events,
        config: {
          chatId: chatId.trim(),
          forumTopics,
          // 留空 = 不用指定话题；话题模式打开时一律不带（输入框已禁用）
          topicThreadId:
            !forumTopics && topicThreadId.trim() ? Number(topicThreadId.trim()) : undefined,
          role,
          // 编辑留空回传掩码值，后端识别为未改动
          secret: token.trim() || (source ? telegramConfigOf(source).secret : "") || "",
        },
      })
    } catch {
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
      title={isEdit ? t("soc.telegram.dialogEdit") : t("soc.telegram.dialogCreate")}
      description={t("soc.telegram.dialogDesc")}
      formId={FORM_ID}
      onSubmit={handleSubmit}
      pending={pending}
    >
      <Field className="gap-1.5">
        <FieldLabel htmlFor="tg-name">{t("soc.telegram.name")}</FieldLabel>
        <InputGroup>
          <InputGroupAddon>
            <InputGroupText>
              <TagIcon aria-hidden="true" />
            </InputGroupText>
          </InputGroupAddon>
          <InputGroupInput
            id="tg-name"
            value={name}
            placeholder={t("soc.telegram.namePlaceholder")}
            aria-invalid={Boolean(errors["tg-name"])}
            onChange={(event) => {
              setName(event.target.value)
              clearError("tg-name")
            }}
          />
        </InputGroup>
        <FieldError>{errors["tg-name"]}</FieldError>
      </Field>

      <Field className="gap-1.5">
        <FieldLabel htmlFor="tg-description">{t("webhook.desc")}</FieldLabel>
        <Input
          id="tg-description"
          value={description}
          placeholder={t("common.optional")}
          onChange={(event) => setDescription(event.target.value)}
        />
      </Field>

      <Field className="gap-1.5">
        <FieldLabel htmlFor="tg-token">{t("soc.telegram.token")}</FieldLabel>
        <InputGroup>
          <InputGroupAddon>
            <InputGroupText>
              <KeyRoundIcon aria-hidden="true" />
            </InputGroupText>
          </InputGroupAddon>
          <InputGroupInput
            id="tg-token"
            type="password"
            autoComplete="off"
            value={token}
            placeholder={isEdit ? t("soc.telegram.tokenKeepPlaceholder") : "123456789:AA…"}
            aria-invalid={Boolean(errors["tg-token"])}
            onChange={(event) => {
              setToken(event.target.value)
              clearError("tg-token")
            }}
          />
        </InputGroup>
        <FieldDescription>{t("soc.telegram.tokenHint")}</FieldDescription>
        <FieldError>{errors["tg-token"]}</FieldError>
      </Field>

      <Field className="gap-1.5">
        <FieldLabel htmlFor="tg-chat-id">{t("soc.telegram.chatId")}</FieldLabel>
        <InputGroup>
          <InputGroupAddon>
            <InputGroupText>
              <HashIcon aria-hidden="true" />
            </InputGroupText>
          </InputGroupAddon>
          <InputGroupInput
            id="tg-chat-id"
            inputMode="numeric"
            value={chatId}
            placeholder="-1001234567890"
            aria-invalid={Boolean(errors["tg-chat-id"])}
            onChange={(event) => {
              setChatId(event.target.value)
              clearError("tg-chat-id")
            }}
          />
        </InputGroup>
        <FieldDescription>{t("soc.telegram.chatIdHint")}</FieldDescription>
        <FieldError>{errors["tg-chat-id"]}</FieldError>
      </Field>

      <Field className="gap-1.5">
        <FieldLabel id="tg-role-label">{t("soc.telegram.role")}</FieldLabel>
        {/* 仓库里没有 components/ui/radio-group，直接用 Base UI（同 playbooks/template-category-rail.tsx） */}
        <RadioGroup
          value={role}
          onValueChange={(next) => (next === "notify" || next === "interactive") && setRole(next)}
          aria-labelledby="tg-role-label"
          className="grid gap-2 sm:grid-cols-2"
        >
          {TELEGRAM_CHANNEL_ROLES.map((value) => (
            <label
              key={value}
              className="has-data-checked:border-primary has-data-checked:bg-primary/5 flex cursor-pointer items-start gap-2.5 rounded-lg border p-3 transition-colors"
            >
              <Radio.Root
                value={value}
                className="border-input data-checked:border-primary mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border"
              >
                <Radio.Indicator className="bg-primary size-2 rounded-full" />
              </Radio.Root>
              <span className="flex min-w-0 flex-col gap-0.5">
                <span className="text-sm font-medium">{t(`soc.telegram.role.${value}`)}</span>
                <span className="text-muted-foreground text-xs">{t(`soc.telegram.role.${value}Hint`)}</span>
              </span>
            </label>
          ))}
        </RadioGroup>
      </Field>

      <Field orientation="horizontal" className="gap-2">
        <Switch
          id="tg-forum"
          checked={forumTopics}
          onCheckedChange={(checked: boolean) => {
            setForumTopics(checked)
            clearError("tg-topic-id")
          }}
        />
        <div className="flex flex-col gap-0.5">
          <FieldLabel htmlFor="tg-forum" className="font-normal">
            {t("soc.telegram.forumTopics")}
          </FieldLabel>
          <FieldDescription>{t("soc.telegram.forumTopicsHint")}</FieldDescription>
        </div>
      </Field>

      <Field className="gap-1.5" data-disabled={forumTopics}>
        <FieldLabel htmlFor="tg-topic-id">{t("soc.telegram.topicId")}</FieldLabel>
        <InputGroup>
          <InputGroupAddon>
            <InputGroupText>
              <MessagesSquareIcon aria-hidden="true" />
            </InputGroupText>
          </InputGroupAddon>
          <InputGroupInput
            id="tg-topic-id"
            inputMode="numeric"
            value={topicThreadId}
            disabled={forumTopics}
            placeholder={t("common.optional")}
            aria-invalid={Boolean(errors["tg-topic-id"])}
            onChange={(event) => {
              setTopicThreadId(event.target.value)
              clearError("tg-topic-id")
            }}
          />
        </InputGroup>
        <FieldDescription>
          {forumTopics ? t("soc.telegram.topicIdDisabledHint") : t("soc.telegram.topicIdHint")}
        </FieldDescription>
        <FieldError>{errors["tg-topic-id"]}</FieldError>
      </Field>

      <Field className="gap-1.5" data-disabled={role === "notify"}>
        <FieldLabel>{t("email.events")}</FieldLabel>
        <FieldDescription>
          {role === "notify" ? t("soc.telegram.eventsNotifyHint") : t("soc.telegram.eventsHint")}
        </FieldDescription>
        <div className="grid gap-2 sm:grid-cols-2">
          {NOTIFICATION_EVENTS.map((value) => (
            <label
              key={value}
              className="flex cursor-pointer items-center gap-2 text-sm font-normal"
            >
              <Checkbox
                disabled={role === "notify"}
                checked={role !== "notify" && events.includes(value)}
                onCheckedChange={(checked) => toggleEvent(value, checked === true)}
              />
              <span>{t(`email.event.${value}`)}</span>
            </label>
          ))}
        </div>
      </Field>
    </EditorSheet>
  )
}
