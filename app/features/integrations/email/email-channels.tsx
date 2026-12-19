// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * Ported from ReUI block `settings-8` (webhook-endpoints.tsx), second use.
 * Preview: https://reui.io/preview/base/settings-8
 *
 * Same port as webhooks/webhook-endpoints.tsx; what differs here:
 *
 *   - Rows are the EMAIL entries of GET /api/configs/channels (the table also
 *     holds IM / webhook channels, which belong to other pages). Status
 *     badge folds `enabled` with `lastTestResult`; the alert dot is the
 *     stored last test error, or this session's test result.
 *   - The first panel is the old page's "邮件通知说明" text.
 *   - Subline = SMTP host:port, from address, TLS badge; event badges are
 *     the subscribed notification events.
 *   - Switch is PATCH enabled; menu is edit / send test mail / delete. The
 *     test mail goes to the signed-in user, the backend takes no recipient.
 *   - 402 / 403 from the backend renders the Alert instead of the list.
 */

import { useState } from "react"
import {
  LockIcon,
  MailIcon,
  PencilIcon,
  PlusIcon,
  SendIcon,
  Trash2Icon,
} from "lucide-react"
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

import type {
  EndpointAction,
  EndpointAlert,
  EndpointStatus,
} from "../components/endpoint-data"
import { EndpointRow } from "../components/endpoint-row"
import { showEndpointToast } from "../components/endpoint-toast"
import { EndpointUrlCopy } from "../components/endpoint-url-copy"
import {
  useChannels,
  useDeleteChannel,
  useSaveChannel,
  useTestChannel,
  type ChannelsResult,
  type NotificationChannel,
} from "./api"
import { EmailSheet } from "./email-sheet"

function DotSeparator() {
  return (
    <span
      className="bg-muted-foreground/40 size-1 shrink-0 rounded-full"
      aria-hidden="true"
    />
  )
}

/** failing = 启用中且最近一次测试失败 */
function statusOf(item: NotificationChannel): EndpointStatus {
  if (!item.enabled) return "disabled"
  return item.lastTestResult === false ? "failing" : "active"
}

/** 本会话里每条配置最近一次测试的结果 */
type TestResult = { ok: boolean; message: string }

export function EmailChannels({ initialData }: { initialData?: ChannelsResult }) {
  const { t} = useLanguage()
  const dateLocale = useDateLocale()
  const { data, error } = useChannels(initialData)
  const items = (data?.items ?? []).filter((c) => c.type === "EMAIL")
  const forbidden =
    data?.forbidden ??
    (error ? (error instanceof Error ? error.message : t("email.fetchError")) : null)

  const saveMutation = useSaveChannel()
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
        title: t("email.testSuccess"),
        description: message,
        variant: "success",
        dismissLabel,
      })
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      setTestResults((prev) => ({ ...prev, [item.id]: { ok: false, message } }))
      toast.error(t("email.testFailed"), { description: message })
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
          badgeLabel: lastTest.ok ? t("email.testSuccess") : t("email.testFailed"),
          detail: lastTest.message,
        },
      ]
    }
    // 后端存了上次测试结果，本会话没测过时显示它
    if (item.lastTestedAt && item.lastTestResult !== null) {
      const when = formatDateTime(item.lastTestedAt, dateLocale)
      return [
        {
          id: "stored-test",
          tone: item.lastTestResult ? "success" : "critical",
          badgeLabel: item.lastTestResult ? t("email.testSuccess") : t("email.testFailed"),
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
        label: busy ? t("email.testSending") : t("email.test"),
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
      {/* Header */}
      <FrameHeader className="flex-row items-center justify-between gap-4">
        <div className="space-y-px">
          <FrameTitle className="flex items-center gap-2 text-balance">
            {t("email.listTitle")}
          </FrameTitle>
        </div>

        {forbidden ? null : (
          // template standard: block ships size="sm" (28px), this template's default is 32px
          <Button
            size="default"
            onClick={() => {
              setEditing(null)
              setSheetOpen(true)
            }}
          >
            <PlusIcon aria-hidden="true" />
            {t("email.create")}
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
          {/* The old page's explanation card */}
          <FramePanel className="p-0">
            <FrameHeader className="px-4! py-3!">
              <FrameTitle className="flex items-center gap-2">
                {t("email.sectionTitle")}
              </FrameTitle>
            </FrameHeader>
          </FramePanel>

          {/* Content */}
          <FramePanel className="p-0">
            <FrameHeader className="px-4! py-3!">
              <FrameTitle>{t("email.listTitle")}</FrameTitle>
              <FrameDescription className="flex items-center gap-1.5 text-xs">
                <span>{`${items.length} ${t("webhook.unitConfigs")}`}</span>
                <DotSeparator />
                <span>{`${enabledCount} ${t("sso.unitEnabled")}`}</span>
              </FrameDescription>
            </FrameHeader>

            <div className="border-t">
              {items.length === 0 ? (
                <div className="text-muted-foreground flex flex-col items-center gap-1 px-4 py-10 text-center text-sm">
                  <span>{t("email.empty")}</span>
                  <span className="text-xs">{t("email.emptyHint")}</span>
                </div>
              ) : (
                items.map((item, index) => (
                  <div key={item.id}>
                    {index > 0 ? <Separator /> : null}
                    <EndpointRow
                      icon={<MailIcon aria-hidden="true" />}
                      name={item.name}
                      status={statusOf(item)}
                      alerts={alertsOf(item)}
                      events={item.events.map((e) => t(`email.event.${e}`, e))}
                      description={
                        <span className="flex min-w-0 items-center gap-1.5">
                          <EndpointUrlCopy
                            label={t("email.host")}
                            value={`${item.config?.host ?? ""}:${item.config?.port ?? ""}`}
                          />
                          {item.config?.fromAddress ? (
                            <>
                              <DotSeparator />
                              <span className="min-w-0 truncate">
                                {item.config.fromAddress}
                              </span>
                            </>
                          ) : null}
                          {item.config?.secure ? (
                            <Badge variant="outline" size="default" className="shrink-0">
                              TLS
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
                ))
              )}
            </div>
          </FramePanel>
        </>
      )}

      <EmailSheet
        open={sheetOpen}
        onOpenChange={setSheetOpen}
        onSave={handleSave}
        source={editing}
      />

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
