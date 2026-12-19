// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * Ported from ReUI block `settings-8` (webhook-endpoints.tsx), third use.
 * Preview: https://reui.io/preview/base/settings-8
 *
 * Same port as webhooks/webhook-endpoints.tsx and email/email-channels.tsx;
 * the row components (EndpointRow / menu / status / alert dot) are shared
 * from ../components. What differs here:
 *
 *   - Rows are GET /api/inbound-mailboxes. Status badge folds `enabled` with
 *     `lastError` (enabled + lastError = failing); the alert dot carries the
 *     stored lastError, or this session's test / poll result.
 *   - Subline = IMAP host:port / folder + TLS badge; second line is the old
 *     page's total created / last polled (formatDateTime).
 *   - Switch is PATCH enabled; menu is edit / test connection / poll now /
 *     recent log / delete. Poll is disabled while the mailbox is off (the
 *     backend returns 400).
 *   - 403 (non OPS_ADMIN) renders the old page's "只有平台管理员可以配置
 *     收件邮箱" in the template's Alert instead of the list.
 *   - The old page's attachment note sits in the first panel like the email
 *     page's explanation card.
 */

import { useState } from "react"
import {
  DownloadIcon,
  HistoryIcon,
  InboxIcon,
  LockIcon,
  PencilIcon,
  PlugIcon,
  PlusIcon,
  Trash2Icon,
} from "lucide-react"
import { toast } from "sonner"

import { useLanguage } from "@/context/language-provider"
import { Alert, AlertDescription, AlertTitle } from "@/components/reui/alert"
import { Badge } from "@/components/reui/badge"
import { HelpTip } from "@/features/shared/help-tip"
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
import {
  useDeleteInboundMailbox,
  useInboundMailboxes,
  usePollInboundMailbox,
  useSaveInboundMailbox,
  useTestInboundMailbox,
  type InboundMailbox,
  type InboundMailboxesResult,
} from "./api"
import { MailboxLogSheet } from "./mailbox-log-sheet"
import { MailboxSheet } from "./mailbox-sheet"

function DotSeparator() {
  return (
    <span
      className="bg-muted-foreground/40 size-1 shrink-0 rounded-full"
      aria-hidden="true"
    />
  )
}

/** failing = 启用中且上次拉取报错 */
function statusOf(item: InboundMailbox): EndpointStatus {
  if (!item.enabled) return "disabled"
  return item.lastError ? "failing" : "active"
}

/** 本会话里每个邮箱最近一次测试 / 拉取的结果 */
type ActionResult = { ok: boolean; message: string }

export function InboundMailboxes({ initialData }: { initialData?: InboundMailboxesResult }) {
  const { t} = useLanguage()
  const dateLocale = useDateLocale()
  const { data, error } = useInboundMailboxes(initialData)
  const items = data?.items ?? []
  const forbidden =
    data?.forbidden ??
    (error ? (error instanceof Error ? error.message : t("inboundMail.fetchError")) : null)

  const saveMutation = useSaveInboundMailbox()
  const deleteMutation = useDeleteInboundMailbox()
  const testMutation = useTestInboundMailbox()
  const pollMutation = usePollInboundMailbox()

  const [sheetOpen, setSheetOpen] = useState(false)
  const [editing, setEditing] = useState<InboundMailbox | null>(null)
  const [logFor, setLogFor] = useState<InboundMailbox | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<InboundMailbox | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [results, setResults] = useState<Record<string, ActionResult>>({})

  const dismissLabel = t("common.close")

  async function handleToggle(item: InboundMailbox, enabled: boolean) {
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

  async function handleTest(item: InboundMailbox) {
    setBusyId(item.id)
    try {
      const result = await testMutation.mutateAsync(item.id)
      const message = t("inboundMail.testOk", String(result?.total ?? 0))
      setResults((prev) => ({ ...prev, [item.id]: { ok: true, message } }))
      showEndpointToast({
        title: t("inboundMail.test"),
        description: message,
        variant: "success",
        dismissLabel,
      })
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      setResults((prev) => ({ ...prev, [item.id]: { ok: false, message } }))
      toast.error(t("inboundMail.testFailed"), { description: message })
    } finally {
      setBusyId(null)
    }
  }

  async function handlePoll(item: InboundMailbox) {
    setBusyId(item.id)
    try {
      const stats = await pollMutation.mutateAsync(item.id)
      const message = t(
        "inboundMail.polled",
        String(stats?.created ?? 0),
        String(stats?.commented ?? 0),
        String(stats?.ignored ?? 0)
      )
      setResults((prev) => ({ ...prev, [item.id]: { ok: true, message } }))
      showEndpointToast({
        title: t("inboundMail.pollNow"),
        description: message,
        variant: "success",
        dismissLabel,
      })
    } catch (err) {
      // 失败原因同时落在 lastError 上，列表刷新后徽章与告警点会显示出来
      const message = err instanceof Error ? err.message : String(err)
      setResults((prev) => ({ ...prev, [item.id]: { ok: false, message } }))
      toast.error(t("inboundMail.pollError"), { description: message })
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
      toast.error(t("inboundMail.saveError"), {
        description: err instanceof Error ? err.message : String(err),
      })
      throw err
    }
    toast.success(t("inboundMail.saved"))
  }

  function alertsOf(item: InboundMailbox): EndpointAlert[] {
    const last = results[item.id]
    if (last) {
      return [
        {
          id: "last-action",
          tone: last.ok ? "success" : "critical",
          badgeLabel: last.ok ? t("common.success") : t("common.failed"),
          detail: last.message,
        },
      ]
    }
    // 后端存了上次拉取的错误，本会话没测过时显示它
    if (item.lastError) {
      return [
        {
          id: "stored-error",
          tone: "critical",
          badgeLabel: t("inboundMail.lastError"),
          detail: item.lastError,
        },
      ]
    }
    return []
  }

  function actionsOf(item: InboundMailbox): EndpointAction[] {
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
        label: t("inboundMail.test"),
        icon: <PlugIcon aria-hidden="true" />,
        disabled: busy,
        onClick: () => handleTest(item),
      },
      {
        id: "poll",
        label: t("inboundMail.pollNow"),
        icon: <DownloadIcon aria-hidden="true" />,
        disabled: busy || !item.enabled,
        onClick: () => handlePoll(item),
      },
      {
        id: "log",
        label: t("inboundMail.logTitle"),
        icon: <HistoryIcon aria-hidden="true" />,
        onClick: () => setLogFor(item),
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
            {t("inboundMail.title")}
            <HelpTip label={t("inboundMail.title")} text={t("inboundMail.subtitle")} />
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
            {t("inboundMail.new")}
          </Button>
        )}
      </FrameHeader>

      {forbidden ? (
        <Alert variant="warning">
          <LockIcon aria-hidden="true" />
          <AlertTitle>{t("inboundMail.noPermission")}</AlertTitle>
          <AlertDescription>{forbidden}</AlertDescription>
        </Alert>
      ) : (
        <>
          {/* The old page's attachment note */}
          <FramePanel className="p-0">
            <FrameHeader className="px-4! py-3!">
              <FrameDescription className="text-xs">
                {t("inboundMail.attachmentNote")}
              </FrameDescription>
            </FrameHeader>
          </FramePanel>

          {/* Content */}
          <FramePanel className="p-0">
            <FrameHeader className="px-4! py-3!">
              <FrameTitle>{t("inboundMail.listTitle")}</FrameTitle>
              <FrameDescription className="flex items-center gap-1.5 text-xs">
                <span>{`${items.length} ${t("webhook.unitConfigs")}`}</span>
                <DotSeparator />
                <span>{`${enabledCount} ${t("sso.unitEnabled")}`}</span>
              </FrameDescription>
            </FrameHeader>

            <div className="border-t">
              {items.length === 0 ? (
                <div className="text-muted-foreground flex flex-col items-center gap-1 px-4 py-10 text-center text-sm">
                  <span>{t("inboundMail.empty")}</span>
                  <span className="text-xs">{t("inboundMail.emptyHint")}</span>
                </div>
              ) : (
                items.map((item, index) => (
                  <div key={item.id}>
                    {index > 0 ? <Separator /> : null}
                    <EndpointRow
                      icon={<InboxIcon aria-hidden="true" />}
                      name={item.name}
                      status={statusOf(item)}
                      alerts={alertsOf(item)}
                      events={[]}
                      description={
                        <span className="flex min-w-0 items-center gap-1.5">
                          <code className="text-foreground/90 min-w-0 truncate text-xs">
                            {`${item.host}:${item.port}`}
                          </code>
                          <DotSeparator />
                          <span className="min-w-0 truncate">{item.folder}</span>
                          {item.secure ? (
                            <Badge variant="outline" size="default" className="shrink-0">
                              TLS
                            </Badge>
                          ) : null}
                        </span>
                      }
                      secondary={
                        <p className="text-muted-foreground flex min-w-0 items-center gap-1.5 text-xs">
                          <span className="truncate">
                            {t("inboundMail.totalCreated", String(item.totalCreated ?? 0))}
                          </span>
                          <DotSeparator />
                          <span className="truncate">
                            {t(
                              "inboundMail.lastPolled",
                              item.lastPolledAt
                                ? formatDateTime(item.lastPolledAt, dateLocale)
                                : t("inboundMail.never")
                            )}
                          </span>
                        </p>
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

      <MailboxSheet
        open={sheetOpen}
        onOpenChange={setSheetOpen}
        onSave={handleSave}
        source={editing}
      />

      <MailboxLogSheet
        box={logFor}
        onOpenChange={(open) => {
          if (!open) setLogFor(null)
        }}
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
