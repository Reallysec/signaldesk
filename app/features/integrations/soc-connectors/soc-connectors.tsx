// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 外部连接器（AWS / Splunk）列表。同 inbound/inbound-mailboxes.tsx 的 settings-8 移植写法，
 * 行组件共用 ../components。
 *
 *   - 状态徽章：enabled + lastTestResult=false = failing；告警点显示本会话的测试结果，
 *     没测过时显示库里的 lastTestError。
 *   - 副行：AWS 是账号 / Region / 是否配了处置角色；Splunk 是地址 / TLS / ES。
 *   - 写操作（新建、开关、编辑、测试、删除）只给 OPS_ADMIN，其他角色只读、不出按钮，
 *     免得点完吃 403。
 */

import { useState } from "react"
import { CloudIcon, LockIcon, PencilIcon, PlugIcon, PlusIcon, SearchIcon, Trash2Icon } from "lucide-react"
import { getRouteApi } from "@tanstack/react-router"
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
import { HelpTip } from "@/features/shared/help-tip"
import { DeleteConfirm } from "@/features/settings/components/settings-dialogs"
import { formatDateTime, useDateLocale } from "@/features/shared/date-time"

import type { EndpointAction, EndpointAlert, EndpointStatus } from "../components/endpoint-data"
import { EndpointRow } from "../components/endpoint-row"
import { showEndpointToast } from "../components/endpoint-toast"
import {
  useDeleteSocConnector,
  useSaveSocConnector,
  useSocConnectors,
  useTestSocConnector,
  type SocConnector,
  type SocConnectorsResult,
} from "./api"
import { ConnectorSheet, type ConnectorSaveInput } from "./connector-sheet"

const appRoute = getRouteApi("/_app")

function DotSeparator() {
  return <span className="bg-muted-foreground/40 size-1 shrink-0 rounded-full" aria-hidden="true" />
}

function statusOf(item: SocConnector): EndpointStatus {
  if (!item.enabled) return "disabled"
  return item.lastTestResult === false ? "failing" : "active"
}

type ActionResult = { ok: boolean; message: string }

export function SocConnectors({ initialData }: { initialData?: SocConnectorsResult }) {
  const { t } = useLanguage()
  const dateLocale = useDateLocale()
  const { user } = appRoute.useLoaderData()
  const canWrite = user?.role === "OPS_ADMIN"

  const { data, error } = useSocConnectors(initialData)
  const items = data?.items ?? []
  const forbidden =
    data?.forbidden ?? (error ? (error instanceof Error ? error.message : t("socConn.fetchError")) : null)

  const saveMutation = useSaveSocConnector()
  const deleteMutation = useDeleteSocConnector()
  const testMutation = useTestSocConnector()

  const [sheetOpen, setSheetOpen] = useState(false)
  const [editing, setEditing] = useState<SocConnector | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<SocConnector | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [results, setResults] = useState<Record<string, ActionResult>>({})

  const dismissLabel = t("common.close")

  /** 后端的失败分类码转成本地化文案，原始错误放在后面 */
  function testMessage(code: string | undefined, message: string) {
    const key = code ? `socConn.err.${code}` : ""
    const label = key && t(key) !== key ? t(key) : null
    return label ? `${label} — ${message}` : message
  }

  async function handleToggle(item: SocConnector, enabled: boolean) {
    setBusyId(item.id)
    try {
      await saveMutation.mutateAsync({ id: item.id, patch: { enabled } })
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

  async function handleTest(item: SocConnector) {
    setBusyId(item.id)
    try {
      const result = await testMutation.mutateAsync(item.id)
      if (result?.ok) {
        const message = t("socConn.testOk", result.message)
        setResults((prev) => ({ ...prev, [item.id]: { ok: true, message } }))
        showEndpointToast({ title: t("socConn.test"), description: message, variant: "success", dismissLabel })
      } else {
        const message = testMessage(result?.code, result?.message ?? "")
        setResults((prev) => ({ ...prev, [item.id]: { ok: false, message } }))
        toast.error(t("socConn.testFailed"), { description: message })
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      setResults((prev) => ({ ...prev, [item.id]: { ok: false, message } }))
      toast.error(t("socConn.testFailed"), { description: message })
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

  async function handleSave(input: ConnectorSaveInput) {
    try {
      await saveMutation.mutateAsync(input)
    } catch (err) {
      toast.error(t("socConn.saveError"), {
        description: err instanceof Error ? err.message : String(err),
      })
      throw err
    }
    toast.success(t("socConn.saved"))
  }

  function alertsOf(item: SocConnector): EndpointAlert[] {
    const last = results[item.id]
    if (last) {
      return [
        {
          id: "last-test",
          tone: last.ok ? "success" : "critical",
          badgeLabel: last.ok ? t("common.success") : t("common.failed"),
          detail: last.message,
        },
      ]
    }
    if (item.lastTestResult === false && item.lastTestError) {
      return [{ id: "stored-error", tone: "critical", badgeLabel: t("socConn.lastError"), detail: item.lastTestError }]
    }
    return []
  }

  function actionsOf(item: SocConnector): EndpointAction[] {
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
        label: t("socConn.test"),
        icon: <PlugIcon aria-hidden="true" />,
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

  function describe(item: SocConnector) {
    if (item.kind === "AWS") {
      return (
        <span className="flex min-w-0 items-center gap-1.5">
          <code className="text-foreground/90 shrink-0 text-xs">{item.config.accountId}</code>
          <DotSeparator />
          <span className="min-w-0 truncate">{item.config.regions.join(", ")}</span>
          <Badge variant="outline" size="default" className="shrink-0">
            {item.config.respondRoleArn ? t("socConn.respondConfigured") : t("socConn.readOnly")}
          </Badge>
        </span>
      )
    }
    return (
      <span className="flex min-w-0 items-center gap-1.5">
        <code className="text-foreground/90 min-w-0 truncate text-xs">{item.config.baseUrl}</code>
        {item.config.verifyTls ? null : (
          <Badge variant="warning-outline" size="default" className="shrink-0">
            {t("socConn.tlsUnverified")}
          </Badge>
        )}
        {item.config.enterpriseSecurity ? (
          <Badge variant="outline" size="default" className="shrink-0">
            ES
          </Badge>
        ) : null}
      </span>
    )
  }

  const enabledCount = items.filter((i) => i.enabled).length

  return (
    <Frame dense className="w-full">
      <FrameHeader className="flex-row items-center justify-between gap-4">
        <div className="space-y-px">
          <FrameTitle className="flex items-center gap-2 text-balance">
            {t("socConn.title")}
            <HelpTip label={t("socConn.title")} text={t("socConn.subtitle")} />
          </FrameTitle>
        </div>

        {forbidden || !canWrite ? null : (
          <Button
            size="default"
            onClick={() => {
              setEditing(null)
              setSheetOpen(true)
            }}
          >
            <PlusIcon aria-hidden="true" />
            {t("socConn.new")}
          </Button>
        )}
      </FrameHeader>

      {forbidden ? (
        <Alert variant="warning">
          <LockIcon aria-hidden="true" />
          <AlertTitle>{t("socConn.noPermission")}</AlertTitle>
          <AlertDescription>{forbidden}</AlertDescription>
        </Alert>
      ) : (
        <>
          <FramePanel className="p-0">
            <FrameHeader className="px-4! py-3!">
              <FrameDescription className="text-xs">
                {canWrite ? t("socConn.readOnlyNote") : t("socConn.viewOnlyNote")}
              </FrameDescription>
            </FrameHeader>
          </FramePanel>

          <FramePanel className="p-0">
            <FrameHeader className="px-4! py-3!">
              <FrameTitle>{t("socConn.listTitle")}</FrameTitle>
              <FrameDescription className="flex items-center gap-1.5 text-xs">
                <span>{`${items.length} ${t("webhook.unitConfigs")}`}</span>
                <DotSeparator />
                <span>{`${enabledCount} ${t("sso.unitEnabled")}`}</span>
              </FrameDescription>
            </FrameHeader>

            <div className="border-t">
              {items.length === 0 ? (
                <div className="text-muted-foreground flex flex-col items-center gap-1 px-4 py-10 text-center text-sm">
                  <span>{t("socConn.empty")}</span>
                  <span className="text-xs">{t("socConn.emptyHint")}</span>
                </div>
              ) : (
                items.map((item, index) => (
                  <div key={item.id}>
                    {index > 0 ? <Separator /> : null}
                    <EndpointRow
                      icon={
                        item.kind === "AWS" ? <CloudIcon aria-hidden="true" /> : <SearchIcon aria-hidden="true" />
                      }
                      name={item.name}
                      status={statusOf(item)}
                      alerts={alertsOf(item)}
                      events={[t(`socConn.kind.${item.kind}`)]}
                      description={describe(item)}
                      secondary={
                        <p className="text-muted-foreground flex min-w-0 items-center gap-1.5 text-xs">
                          <span className="truncate">
                            {t(
                              "socConn.lastTested",
                              item.lastTestedAt ? formatDateTime(item.lastTestedAt, dateLocale) : t("socConn.never")
                            )}
                          </span>
                        </p>
                      }
                      enabled={item.enabled}
                      busy={busyId === item.id || !canWrite}
                      onToggle={(enabled) => handleToggle(item, enabled)}
                      actions={canWrite ? actionsOf(item) : []}
                    />
                  </div>
                ))
              )}
            </div>
          </FramePanel>
        </>
      )}

      <ConnectorSheet open={sheetOpen} onOpenChange={setSheetOpen} onSave={handleSave} source={editing} />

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
