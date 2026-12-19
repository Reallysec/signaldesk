// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * Ported from ReUI block `settings-8` (webhook-endpoints.tsx).
 * Preview: https://reui.io/preview/base/settings-8
 *
 * Structure, row order and class strings are the block's. What changed:
 *
 *   - `"use client"` stripped; the block's `page.tsx` wrapper dropped, the
 *     route supplies the page.
 *   - `<Frame>` is `dense` like every other card in this template, so the
 *     block's `px-2! py-2.5!` header override goes with it. The list sits in
 *     its own FramePanel with a sub-header (count line) the way
 *     settings/sso/sso-security.tsx does, and a first panel carries the old
 *     page's endpoint explanation with the copyable POST URL.
 *   - Rows are GET /api/configs/webhooks. Status badge folds ACTIVE /
 *     INACTIVE with the last delivery result; the alert dot is the last
 *     request error (from the record) or this session's test result (the
 *     backend has no column for it).
 *   - URL line is the shared ingest endpoint, same as the old page. The
 *     secret line (masked, eye toggle, copy) and the request / success /
 *     failure counts are the old page's.
 *   - Switch is PATCH status; menu is edit / send test / rotate secret /
 *     delete. "View deliveries" has no backend and is gone. Add opens the
 *     sheet; the block's toast helper announces results, the rotated secret
 *     rides in the toast with a copy button.
 *   - 402 / 403 from the backend renders the Alert instead of the list.
 */

import { useState } from "react"
import {
  EyeIcon,
  EyeOffIcon,
  LockIcon,
  PencilIcon,
  PlusIcon,
  RefreshCwIcon,
  SendIcon,
  Trash2Icon,
  WebhookIcon,
} from "lucide-react"
import { toast } from "sonner"

import { useLanguage } from "@/context/language-provider"
import { useMounted } from "@/hooks/use-mounted"
import { Alert, AlertDescription, AlertTitle } from "@/components/reui/alert"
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

import type { EndpointAction, EndpointAlert } from "../components/endpoint-data"
import { EndpointRow } from "../components/endpoint-row"
import { showEndpointToast } from "../components/endpoint-toast"
import { EndpointUrlCopy } from "../components/endpoint-url-copy"
import {
  useDeleteWebhook,
  useRegenerateWebhookSecret,
  useSaveWebhook,
  useTestWebhook,
  useWebhooks,
  type WebhookConfig,
  type WebhooksResult,
} from "./api"
import { statusOf, WEBHOOK_ENDPOINT_PATH } from "./data"
import { WebhookSheet } from "./webhook-sheet"
import { copyText } from "@/lib/clipboard"

function DotSeparator() {
  return (
    <span
      className="bg-muted-foreground/40 size-1 shrink-0 rounded-full"
      aria-hidden="true"
    />
  )
}

/** 本会话里每条配置最近一次测试的结果 */
type TestResult = { ok: boolean; message: string }

export function WebhookEndpoints({ initialData }: { initialData?: WebhooksResult }) {
  const { t } = useLanguage()
  const mounted = useMounted()
  const { data, error } = useWebhooks(initialData)
  const items = data?.items ?? []
  const forbidden =
    data?.forbidden ??
    (error ? (error instanceof Error ? error.message : t("webhook.fetchError")) : null)

  const saveMutation = useSaveWebhook()
  const deleteMutation = useDeleteWebhook()
  const testMutation = useTestWebhook()
  const regenerateMutation = useRegenerateWebhookSecret()

  const [sheetOpen, setSheetOpen] = useState(false)
  const [editing, setEditing] = useState<WebhookConfig | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<WebhookConfig | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [testResults, setTestResults] = useState<Record<string, TestResult>>({})
  const [secretVisible, setSecretVisible] = useState<Record<string, boolean>>({})

  const dismissLabel = t("common.close")
  // window.origin 只有客户端有；SSR 先出路径，挂载后补全，同旧页显示完整地址
  const endpointUrl = mounted
    ? `${window.location.origin}${WEBHOOK_ENDPOINT_PATH}`
    : WEBHOOK_ENDPOINT_PATH

  async function run<T>(item: WebhookConfig, task: () => Promise<T>): Promise<T | null> {
    setBusyId(item.id)
    try {
      return await task()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err))
      return null
    } finally {
      setBusyId(null)
    }
  }

  async function handleToggle(item: WebhookConfig, enabled: boolean) {
    const next = enabled ? "ACTIVE" : "INACTIVE"
    const result = await run(item, () =>
      saveMutation.mutateAsync({ id: item.id, status: next })
    )
    if (!result) return
    showEndpointToast({
      title: enabled ? t("common.enabled") : t("common.disabled"),
      description: item.name,
      variant: enabled ? "success" : "info",
      dismissLabel,
    })
  }

  async function handleTest(item: WebhookConfig) {
    setBusyId(item.id)
    try {
      const result = await testMutation.mutateAsync(item.id)
      const message = result?.message ?? ""
      setTestResults((prev) => ({ ...prev, [item.id]: { ok: true, message } }))
      showEndpointToast({
        title: t("webhook.testSuccess"),
        description: message,
        variant: "success",
        dismissLabel,
      })
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      setTestResults((prev) => ({ ...prev, [item.id]: { ok: false, message } }))
      toast.error(t("webhook.testFailed"), { description: message })
    } finally {
      setBusyId(null)
    }
  }

  async function handleRotate(item: WebhookConfig) {
    const result = await run(item, () => regenerateMutation.mutateAsync(item.id))
    if (!result) return
    showEndpointToast({
      title: t("webhook.secretRotated"),
      description: result.secret,
      variant: "success",
      dismissLabel,
      action: {
        label: t("common.copy"),
        onClick: () => {
          void copyText(result.secret)
          toast.success(t("webhook.copied", "Secret"))
        },
      },
    })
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

  function alertsOf(item: WebhookConfig): EndpointAlert[] {
    const alerts: EndpointAlert[] = []
    if (statusOf(item) === "failing" && item.lastError) {
      alerts.push({
        id: "last-error",
        tone: "critical",
        badgeLabel: t("webhook.lastError"),
        detail: item.lastError,
      })
    }
    const lastTest = testResults[item.id]
    if (lastTest) {
      alerts.push({
        id: "last-test",
        tone: lastTest.ok ? "success" : "critical",
        badgeLabel: lastTest.ok ? t("webhook.testSuccess") : t("webhook.testFailed"),
        detail: lastTest.message,
      })
    }
    return alerts
  }

  function actionsOf(item: WebhookConfig): EndpointAction[] {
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
        label: busy ? t("webhook.testing") : t("webhook.test"),
        icon: <SendIcon aria-hidden="true" />,
        disabled: busy,
        onClick: () => handleTest(item),
      },
      {
        id: "rotate",
        label: t("webhook.rotateSecret"),
        icon: <RefreshCwIcon aria-hidden="true" />,
        disabled: busy,
        onClick: () => handleRotate(item),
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

  const enabledCount = items.filter((i) => i.status === "ACTIVE").length

  return (
    <Frame dense className="w-full">
      {/* Header */}
      <FrameHeader className="flex-row items-center justify-between gap-4">
        <div className="space-y-px">
          <FrameTitle className="flex items-center gap-2 text-balance">
            {t("webhook.listTitle")}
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
            {t("webhook.create")}
          </Button>
        )}
      </FrameHeader>

      {forbidden ? (
        <Alert variant="warning">
          <LockIcon aria-hidden="true" />
          <AlertTitle>{t("webhook.unavailable")}</AlertTitle>
          <AlertDescription>{forbidden}</AlertDescription>
        </Alert>
      ) : (
        <>
          {/* Ingest endpoint (the old page's explanation card) */}
          <FramePanel className="p-0">
            <FrameHeader className="px-4! py-3!">
              <FrameTitle className="flex items-center gap-2">
                {t("webhook.endpointTitle")}
                <HelpTip label={t("webhook.endpointTitle")} text={t("webhook.endpointDesc")} />
              </FrameTitle>
            </FrameHeader>
            <div className="border-t px-4 py-3">
              <EndpointUrlCopy
                label={t("webhook.endpointTitle")}
                value={endpointUrl}
                display={`POST ${endpointUrl}`}
              />
            </div>
          </FramePanel>

          {/* Content */}
          <FramePanel className="p-0">
            <FrameHeader className="px-4! py-3!">
              <FrameTitle>{t("webhook.listTitle")}</FrameTitle>
              <FrameDescription className="flex items-center gap-1.5 text-xs">
                <span>{`${items.length} ${t("webhook.unitConfigs")}`}</span>
                <DotSeparator />
                <span>{`${enabledCount} ${t("sso.unitEnabled")}`}</span>
              </FrameDescription>
            </FrameHeader>

            <div className="border-t">
              {items.length === 0 ? (
                <div className="text-muted-foreground flex flex-col items-center gap-1 px-4 py-10 text-center text-sm">
                  <span>{t("webhook.empty")}</span>
                  <span className="text-xs">{t("webhook.emptyHint")}</span>
                </div>
              ) : (
                items.map((item, index) => (
                  <div key={item.id}>
                    {index > 0 ? <Separator /> : null}
                    <EndpointRow
                      icon={<WebhookIcon aria-hidden="true" />}
                      name={item.name}
                      status={statusOf(item)}
                      alerts={alertsOf(item)}
                      events={item.eventTypes.map((e) => t(`webhook.event.${e}`, e))}
                      /* 端点 URL 对所有配置都是同一条（上面的卡片已给出），行里不再重复，
                         这一行放配置自己的说明 */
                      description={item.description || t("webhook.noDescription")}
                      secondary={
                        <>
                          <p className="text-muted-foreground flex min-w-0 items-center gap-1 text-xs">
                            <span className="shrink-0">Secret:</span>
                            <EndpointUrlCopy
                              label="Secret"
                              value={item.secret}
                              display={
                                secretVisible[item.id]
                                  ? item.secret
                                  : "••••••••••••••••"
                              }
                            />
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon-xs"
                              className="text-muted-foreground shrink-0"
                              aria-label={
                                secretVisible[item.id]
                                  ? t("webhook.hideSecret")
                                  : t("webhook.showSecret")
                              }
                              onClick={() =>
                                setSecretVisible((prev) => ({
                                  ...prev,
                                  [item.id]: !prev[item.id],
                                }))
                              }
                            >
                              {secretVisible[item.id] ? (
                                <EyeOffIcon aria-hidden="true" />
                              ) : (
                                <EyeIcon aria-hidden="true" />
                              )}
                            </Button>
                          </p>
                          {item.requestCount > 0 ? (
                            <p className="text-muted-foreground flex items-center gap-1.5 text-xs">
                              <span>{t("webhook.requests", String(item.requestCount))}</span>
                              <DotSeparator />
                              <span className="text-green-600">
                                {t("webhook.success", String(item.successCount))}
                              </span>
                              <DotSeparator />
                              <span className="text-destructive">
                                {t("webhook.failure", String(item.failureCount))}
                              </span>
                            </p>
                          ) : null}
                        </>
                      }
                      enabled={item.status === "ACTIVE"}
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

      <WebhookSheet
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
