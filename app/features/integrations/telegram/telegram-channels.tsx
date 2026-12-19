// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * Telegram 渠道列表。照 email/email-channels.tsx 的同一个 ReUI `settings-8` 移植：
 *
 *   - 行是 GET /api/configs/channels 里 type=TELEGRAM 的条目
 *   - 第一块面板是接入说明（BotFather 建 bot、拉进群设管理员、开话题模式、绑定账号）
 *   - 副行 = Chat ID + 话题模式徽章；事件徽章是订阅的通知事件
 *   - 开关是 PATCH enabled；菜单是编辑 / 发测试消息 / 删除
 */

import { useState } from "react"
import { BotIcon, LockIcon, PencilIcon, PlusIcon, SendIcon, Trash2Icon } from "lucide-react"
import { toast } from "sonner"

import { useLanguage } from "@/context/language-provider"
import { Alert, AlertDescription, AlertTitle } from "@/components/reui/alert"
import { Badge } from "@/components/reui/badge"
import {
  Frame,
  FrameDescription,
  FrameHeader,
  FramePanel,
  FrameTitle,
} from "@/components/reui/frame"
import { Button } from "@/components/ui/button"
import { Separator } from "@/components/ui/separator"
import { DeleteConfirm } from "@/features/settings/components/settings-dialogs"
import { formatDateTime, useDateLocale } from "@/features/shared/date-time"

import type { EndpointAction, EndpointAlert, EndpointStatus } from "../components/endpoint-data"
import { EndpointRow } from "../components/endpoint-row"
import { showEndpointToast } from "../components/endpoint-toast"
import { EndpointUrlCopy } from "../components/endpoint-url-copy"
import {
  useChannels,
  useDeleteChannel,
  useTestChannel,
  type ChannelsResult,
  type NotificationChannel,
} from "../email/api"
import { telegramConfigOf, useSaveTelegramChannel } from "./api"
import { TelegramSheet } from "./telegram-sheet"

function DotSeparator() {
  return (
    <span className="bg-muted-foreground/40 size-1 shrink-0 rounded-full" aria-hidden="true" />
  )
}

function statusOf(item: NotificationChannel): EndpointStatus {
  if (!item.enabled) return "disabled"
  return item.lastTestResult === false ? "failing" : "active"
}

type TestResult = { ok: boolean; message: string }

export function TelegramChannels({ initialData }: { initialData?: ChannelsResult }) {
  const { t } = useLanguage()
  const dateLocale = useDateLocale()
  const { data, error } = useChannels(initialData)
  const items = (data?.items ?? []).filter((c) => c.type === "TELEGRAM")
  const forbidden =
    data?.forbidden ??
    (error ? (error instanceof Error ? error.message : t("email.fetchError")) : null)

  const saveMutation = useSaveTelegramChannel()
  const deleteMutation = useDeleteChannel()
  const testMutation = useTestChannel()

  const [sheetOpen, setSheetOpen] = useState(false)
  const [editing, setEditing] = useState<NotificationChannel | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<NotificationChannel | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [testResults, setTestResults] = useState<Record<string, TestResult>>({})

  const dismissLabel = t("common.close")

  async function handleToggle(item: NotificationChannel, enabled: boolean) {
    setBusyId(item.id)
    try {
      await saveMutation.mutateAsync({ id: item.id, enabled })
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err))
      return
    } finally {
      setBusyId(null)
    }
    showEndpointToast({
      title: enabled ? t("common.enabled") : t("common.disabled"),
      description: item.name,
      variant: enabled ? "success" : "info",
      dismissLabel,
    })
  }

  async function handleTest(item: NotificationChannel) {
    setBusyId(item.id)
    try {
      const result = await testMutation.mutateAsync(item.id)
      const message = result?.message ?? ""
      setTestResults((prev) => ({ ...prev, [item.id]: { ok: true, message } }))
      showEndpointToast({
        title: t("soc.telegram.testSuccess"),
        description: message,
        variant: "success",
        dismissLabel,
      })
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      setTestResults((prev) => ({ ...prev, [item.id]: { ok: false, message } }))
      toast.error(t("soc.telegram.testFailed"), { description: message })
    } finally {
      setBusyId(null)
    }
  }

  async function handleDelete() {
    if (!deleteTarget) return
    const target = deleteTarget
    setDeleteTarget(null)
    try {
      await deleteMutation.mutateAsync(target.id)
      toast.success(t("common.deleted"))
    } catch (err) {
      toast.error(t("common.deleteFailed"), {
        description: err instanceof Error ? err.message : String(err),
      })
    }
  }

  async function handleSave(input: Parameters<typeof saveMutation.mutateAsync>[0]) {
    try {
      await saveMutation.mutateAsync(input)
    } catch (err) {
      toast.error(t("common.saveFailed"), {
        description: err instanceof Error ? err.message : String(err),
      })
      throw err
    }
    toast.success(input.id ? t("common.updated") : t("common.created"))
  }

  function alertsOf(item: NotificationChannel): EndpointAlert[] {
    const lastTest = testResults[item.id]
    if (lastTest) {
      return [
        {
          id: "last-test",
          tone: lastTest.ok ? "success" : "critical",
          badgeLabel: lastTest.ok ? t("soc.telegram.testSuccess") : t("soc.telegram.testFailed"),
          detail: lastTest.message,
        },
      ]
    }
    if (item.lastTestedAt && item.lastTestResult !== null) {
      const when = formatDateTime(item.lastTestedAt, dateLocale)
      return [
        {
          id: "stored-test",
          tone: item.lastTestResult ? "success" : "critical",
          badgeLabel: item.lastTestResult ? t("soc.telegram.testSuccess") : t("soc.telegram.testFailed"),
          detail: item.lastTestResult ? when : `${when}: ${item.lastTestError ?? ""}`,
        },
      ]
    }
    return []
  }

  function actionsOf(item: NotificationChannel): EndpointAction[] {
    const busy = busyId === item.id
    return [
      {
        id: "edit",
        label: t("common.edit"),
        icon: <PencilIcon aria-hidden="true" />,
        onClick: () => {
          setEditing(item)
          setSheetOpen(true)
        },
      },
      {
        id: "test",
        label: busy ? t("email.testSending") : t("soc.telegram.test"),
        icon: <SendIcon aria-hidden="true" />,
        disabled: busy,
        onClick: () => handleTest(item),
      },
      {
        id: "delete",
        label: t("common.delete"),
        icon: <Trash2Icon aria-hidden="true" />,
        destructive: true,
        onClick: () => setDeleteTarget(item),
      },
    ]
  }

  const enabledCount = items.filter((i) => i.enabled).length

  return (
    <Frame dense className="w-full">
      <FrameHeader className="flex-row items-center justify-between gap-4">
        <div className="space-y-px">
          <FrameTitle className="flex items-center gap-2 text-balance">
            {t("soc.telegram.title")}
          </FrameTitle>
        </div>

        {forbidden ? null : (
          <Button
            size="default"
            onClick={() => {
              setEditing(null)
              setSheetOpen(true)
            }}
          >
            <PlusIcon aria-hidden="true" />
            {t("soc.telegram.create")}
          </Button>
        )}
      </FrameHeader>

      {forbidden ? (
        <Alert variant="warning">
          <LockIcon aria-hidden="true" />
          <AlertTitle>{t("email.unavailable")}</AlertTitle>
          <AlertDescription>{forbidden}</AlertDescription>
        </Alert>
      ) : (
        <>
          <FramePanel className="p-0">
            <FrameHeader className="px-4! py-3!">
              <FrameTitle>{t("soc.telegram.setupTitle")}</FrameTitle>
              <FrameDescription className="text-xs">{t("soc.telegram.setupDesc")}</FrameDescription>
            </FrameHeader>
          </FramePanel>

          <FramePanel className="p-0">
            <FrameHeader className="px-4! py-3!">
              <FrameTitle>{t("soc.telegram.listTitle")}</FrameTitle>
              <FrameDescription className="flex items-center gap-1.5 text-xs">
                <span>{`${items.length} ${t("webhook.unitConfigs")}`}</span>
                <DotSeparator />
                <span>{`${enabledCount} ${t("sso.unitEnabled")}`}</span>
              </FrameDescription>
            </FrameHeader>

            <div className="border-t">
              {items.length === 0 ? (
                <div className="text-muted-foreground flex flex-col items-center gap-1 px-4 py-10 text-center text-sm">
                  <span>{t("soc.telegram.empty")}</span>
                  <span className="text-xs">{t("soc.telegram.emptyHint")}</span>
                </div>
              ) : (
                items.map((item, index) => {
                  const cfg = telegramConfigOf(item)
                  return (
                    <div key={item.id}>
                      {index > 0 ? <Separator /> : null}
                      <EndpointRow
                        icon={<BotIcon aria-hidden="true" />}
                        name={item.name}
                        status={statusOf(item)}
                        alerts={alertsOf(item)}
                        events={item.events.map((e) => t(`email.event.${e}`, e))}
                        description={
                          <span className="flex min-w-0 items-center gap-1.5">
                            <EndpointUrlCopy label={t("soc.telegram.chatId")} value={cfg.chatId ?? ""} />
                            {cfg.role === "notify" ? (
                              <Badge variant="outline" size="default" className="shrink-0">
                                {t("soc.telegram.role.notify")}
                              </Badge>
                            ) : null}
                            {cfg.forumTopics ? (
                              <Badge variant="outline" size="default" className="shrink-0">
                                {t("soc.telegram.forumBadge")}
                              </Badge>
                            ) : cfg.topicThreadId ? (
                              <Badge variant="outline" size="default" className="shrink-0">
                                {t("soc.telegram.topicBadge", String(cfg.topicThreadId))}
                              </Badge>
                            ) : null}
                          </span>
                        }
                        secondary={
                          item.description ? (
                            <p className="text-muted-foreground min-w-0 truncate text-xs">
                              {item.description}
                            </p>
                          ) : null
                        }
                        enabled={item.enabled}
                        busy={busyId === item.id}
                        onToggle={(enabled) => handleToggle(item, enabled)}
                        actions={actionsOf(item)}
                      />
                    </div>
                  )
                })
              )}
            </div>
          </FramePanel>
        </>
      )}

      <TelegramSheet open={sheetOpen} onOpenChange={setSheetOpen} onSave={handleSave} source={editing} />

      <DeleteConfirm
        name={deleteTarget?.name ?? null}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null)
        }}
        onConfirm={handleDelete}
        pending={deleteMutation.isPending}
      />
    </Frame>
  )
}
