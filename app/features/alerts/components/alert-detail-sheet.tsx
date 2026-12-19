// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 告警详情抽屉。
 *
 * 结构照工单那份（features/tickets/components/ticket-detail-sheet.tsx）逐段搬：
 * 同一个 SheetContent 外壳、同一个 Section、同一个 FactRow 与两列 dl 栅格、
 * 同一条 `bg-muted border-t` 动作条（破坏性动作靠左 `me-auto`，主动作靠右）。
 * 换掉的只有里面的事实：告警没有负责人与 SLA，取而代之的是 IOC、规则与 MITRE。
 */

import { useState, type ReactElement, type ReactNode } from "react"
import { Link } from "@tanstack/react-router"
import { BellOffIcon, PencilIcon, ShieldAlertIcon, Trash2Icon } from "lucide-react"
import { toast } from "sonner"

import { Badge } from "@/components/reui/badge"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Separator } from "@/components/ui/separator"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet"
import { useLanguage } from "@/context/language-provider"
import { formatDateTime, useDateLocale } from "@/features/shared/date-time"
import { SheetCloseButton } from "@/features/shared/sheet-close-button"
import { cn } from "@/lib/utils"

import {
  ALERT_RECOVERY_RESOLVER,
  alertTicketRoute,
  useAlert,
  useUpdateAlert,
  VALID_ALERT_TRANSITIONS,
  type Alert,
  type AlertStatus,
} from "../api"
import { drawerLiveStatus } from "@/features/shared/drawer-status"
import { AlertSeverityBadge, AlertStatusBadge, AlertSuppressBadge } from "./alert-columns"
import { SilenceAlertDialog } from "./silence-alert-dialog"

// @reui/sheet-11 `Section`, verbatim.
function Section({ label, children }: { label?: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-3 px-5 py-4">
      {label ? (
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
            {label}
          </h3>
        </div>
      ) : null}
      {children}
    </div>
  )
}

// @reui/sheet-11 `FactRow`, verbatim.
function FactRow({
  label,
  value,
  mono,
}: {
  label: string
  value: ReactNode
  mono?: boolean
}) {
  return (
    <div className="contents">
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd
        className={cn(
          "min-w-0 text-sm text-foreground",
          mono && "font-mono text-xs"
        )}
      >
        {value}
      </dd>
    </div>
  )
}

/** 后端的数组字段可能是 null 或压根没这个 key，逐个判空太吵，统一在这里兜 */
function listValue(values: string[] | null | undefined, none: string) {
  return Array.isArray(values) && values.length > 0 ? values.join(", ") : none
}


function DeleteConfirm({
  alert,
  onDelete,
  children,
}: {
  alert: Alert
  onDelete: () => void
  children: ReactNode
}) {
  const { t } = useLanguage()
  return (
    <AlertDialog>
      <AlertDialogTrigger render={children as ReactElement} />
      <AlertDialogContent size="sm">
        <AlertDialogHeader>
          <AlertDialogTitle>{t("common.deleteTitle")}</AlertDialogTitle>
          <AlertDialogDescription>
            {t("common.deleteConfirmName", alert.alertId || alert.title || "")}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={onDelete}>
            {t("common.delete")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

export function AlertDetailSheet({
  alert,
  canDelete,
  canSilence = false,
  onOpenChange,
  onDelete,
}: {
  alert: Alert | null
  /** 后端只放 SOC_MANAGER / OPS_ADMIN 删告警，分析师不给按钮，免得点完吃 403 */
  canDelete: boolean
  /** 「静默此类」只给 L2 以上（同后端 SILENCE_ROLES） */
  canSilence?: boolean
  onOpenChange: (open: boolean) => void
  onDelete: (alert: Alert) => void
}) {
  const { t} = useLanguage()
  const dateLocale = useDateLocale()
  const updateAlert = useUpdateAlert()
  const { data: detail } = useAlert(alert?.id ?? null)
  const none = t("common.none")
  const [silenceOpen, setSilenceOpen] = useState(false)
  // 菜单和徽章跟列表行。详情缓存会在抽屉关上后留下来，比刚刷新的列表旧。
  const liveStatus = drawerLiveStatus(detail?.status, alert?.status)

  /**
   * 能转到哪几个状态由后端那张转移表说了算，不是把六个状态都列出来让人试。
   *
   * 非法目标不显示比显示了再报错好：菜单本身就是规则的说明书，一个点了必定
   * 被 400 打回来的选项等于在教用户一条不存在的路。
   */
  const nextStates = liveStatus ? (VALID_ALERT_TRANSITIONS[liveStatus] ?? []) : []
  const ticketRoute = alert ? alertTicketRoute(alert) : null

  function moveTo(status: AlertStatus) {
    if (!alert) return
    updateAlert.mutate(
      { id: alert.id, status },
      {
        onSuccess: () =>
          toast.success(t("alerts.bulkUpdated", "1")),
        onError: (error: unknown) =>
          toast.error(t("alerts.updateFailed"), {
            description:
              error instanceof Error ? error.message : String(error),
          }),
      }
    )
  }

  return (
    <Sheet open={alert !== null} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        showCloseButton={false}
        initialFocus={false}
        className="inset-y-4! right-4! left-auto z-50 flex h-[calc(100svh-2rem)]! w-[min(30rem,calc(100vw-2rem))]! max-w-[30rem]! flex-col gap-0 overflow-hidden rounded-xl border-0! bg-popover p-0 outline-none"
      >
        {/* Header - @reui/sheet-11's `min-h-11 px-5` bar. */}
        <SheetHeader className="shrink-0 gap-0 border-b p-0">
          <div className="flex min-h-10 items-center justify-between gap-2 px-5">
            <span className="inline-flex items-center gap-2 font-mono text-xs text-muted-foreground">
              <ShieldAlertIcon className="size-3.5" aria-hidden="true" />
              {alert?.alertId ?? ""}
            </span>
            <SheetCloseButton label={t("common.close")} />
          </div>
        </SheetHeader>

        {alert ? (
          <>
            <div className="min-h-0 flex-1">
              <ScrollArea className="h-full">
                <Section>
                  <div className="flex min-w-0 flex-col gap-2">
                    <SheetTitle className="min-w-0 text-base font-semibold">
                      {alert.title || "-"}
                    </SheetTitle>
                    <div className="flex flex-wrap items-center gap-2">
                      <AlertSeverityBadge severity={alert.severity} t={t} />
                      <AlertStatusBadge status={liveStatus ?? alert.status} t={t} />
                      {/* 已建单的告警，链接放在最显眼的一行，直接打开这张工单 */}
                      {ticketRoute ? (
                        <Badge
                          variant="primary-outline"
                          render={
                            <Link
                              to={ticketRoute.to}
                              params={{ ticketId: ticketRoute.ticketId }}
                              aria-label={`${t("alerts.viewTicket")} ${alert.ticketNumber}`}
                            />
                          }
                        >
                          {alert.ticketNumber}
                        </Badge>
                      ) : alert.ticketNumber ? (
                        <span className="font-mono text-xs">{alert.ticketNumber}</span>
                      ) : null}
                      <AlertSuppressBadge alert={alert} t={t} />
                    </div>
                    <SheetDescription className="line-clamp-6 whitespace-pre-wrap">
                      {alert.description || none}
                    </SheetDescription>
                  </div>
                </Section>

                <Separator className="opacity-60" />

                <Section label={t("alerts.sectionAlert", "告警信息")}>
                  <dl className="grid grid-cols-[7.5rem_1fr] gap-x-4 gap-y-2.5">
                    <FactRow
                      label={t("alerts.colSource", "来源平台")}
                      value={alert.sourcePlatform || none}
                    />
                    <FactRow
                      label={t("alerts.fieldExternalId", "外部编号")}
                      value={alert.externalAlertId || none}
                      mono
                    />
                    <FactRow
                      label={t("alerts.fieldRule", "命中规则")}
                      value={alert.ruleName || alert.ruleId || none}
                    />
                    <FactRow
                      label={t("alerts.colCount", "重复次数")}
                      value={
                        typeof alert.occurrenceCount === "number"
                          ? String(alert.occurrenceCount)
                          : none
                      }
                    />
                    <FactRow
                      label={t("alerts.fieldCategory", "分类")}
                      value={alert.category || none}
                    />
                    <FactRow
                      label={t("alerts.fieldTags", "标签")}
                      value={listValue(alert.tags, none)}
                    />
                    {/* 压制中的告警说明为什么没建单、被哪条规则压、从什么时候开始 */}
                    {alert.suppressReason ? (
                      <>
                        <FactRow
                          label={t("alertSuppress.fieldReason")}
                          value={`${t(`alertSuppress.${alert.suppressReason}`)}${alert.suppressRuleName ? ` · ${alert.suppressRuleName}` : ""}`}
                        />
                        <FactRow
                          label={t("alertSuppress.fieldSince")}
                          value={formatDateTime(alert.suppressedAt, dateLocale, none)}
                        />
                      </>
                    ) : null}
                  </dl>
                </Section>

                <Separator className="opacity-60" />

                <Section label={t("alerts.sectionIoc", "关联指标")}>
                  <dl className="grid grid-cols-[7.5rem_1fr] gap-x-4 gap-y-2.5">
                    <FactRow
                      label={t("alerts.fieldSourceIps", "源 IP")}
                      value={listValue(alert.sourceIps, none)}
                      mono
                    />
                    <FactRow
                      label={t("alerts.fieldDestIps", "目的 IP")}
                      value={listValue(alert.destIps, none)}
                      mono
                    />
                    <FactRow
                      label={t("alerts.fieldHostnames", "主机")}
                      value={listValue(alert.hostnames, none)}
                      mono
                    />
                    <FactRow
                      label={t("alerts.fieldUsernames", "账号")}
                      value={listValue(alert.usernames, none)}
                      mono
                    />
                    <FactRow
                      label={t("alerts.fieldMitre", "MITRE")}
                      value={listValue(
                        [
                          ...(alert.mitreTactics ?? []),
                          ...(alert.mitreTechniques ?? []),
                        ],
                        none
                      )}
                    />
                  </dl>
                </Section>

                <Separator className="opacity-60" />

                <Section label={t("alerts.sectionTimeline", "处置进度")}>
                  <dl className="grid grid-cols-[7.5rem_1fr] gap-x-4 gap-y-2.5">
                    <FactRow
                      label={t("alerts.colTime", "告警时间")}
                      value={formatDateTime(alert.alertTime, dateLocale, none)}
                    />
                    <FactRow
                      label={t("alerts.fieldFirstOccurrence", "首次出现")}
                      value={formatDateTime(alert.firstOccurrence, dateLocale, none)}
                    />
                    <FactRow
                      label={t("alerts.fieldLastOccurrence", "最近出现")}
                      value={formatDateTime(alert.lastOccurrence, dateLocale, none)}
                    />
                    <FactRow
                      label={t("alerts.fieldAcknowledgedAt", "确认时间")}
                      value={formatDateTime(alert.acknowledgedAt, dateLocale, none)}
                    />
                    <FactRow
                      label={t("alerts.fieldResolvedAt", "处置时间")}
                      value={formatDateTime(alert.resolvedAt, dateLocale, none)}
                    />
                    <FactRow
                      label={t("alerts.fieldResolution", "处置说明")}
                      value={
                        // 来源发来恢复事件自动解决的，按界面语言显示，不露后端写进库里的中文说明
                        alert.resolvedBy === ALERT_RECOVERY_RESOLVER
                          ? t("alertSuppress.recovered")
                          : alert.resolution || none
                      }
                    />
                  </dl>
                </Section>
              </ScrollArea>
            </div>

            {/* @reui/event-calendar-2's action bar：破坏性动作靠左 `me-auto`，主动作靠右 */}
            <div className="flex shrink-0 items-center gap-2 border-t bg-muted px-5 py-3">
              {canDelete ? (
                <DeleteConfirm alert={alert} onDelete={() => onDelete(alert)}>
                  <Button type="button" variant="outline" className="me-auto">
                    <Trash2Icon className="size-4" aria-hidden="true" />
                    {t("common.delete")}
                  </Button>
                </DeleteConfirm>
              ) : (
                <span className="me-auto" />
              )}
              {canSilence ? (
                <Button type="button" variant="outline" onClick={() => setSilenceOpen(true)}>
                  <BellOffIcon className="size-4" aria-hidden="true" />
                  {t("alertPolicy.silence.fromAlert")}
                </Button>
              ) : null}
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={
                    <Button
                      type="button"
                      disabled={nextStates.length === 0 || updateAlert.isPending}
                    >
                      <PencilIcon className="size-4" aria-hidden="true" />
                      {t("alerts.changeStatus", "变更状态")}
                    </Button>
                  }
                />
                <DropdownMenuContent align="end" className="w-44">
                  {/* Base UI 要求 Label 与 Item 包在 Group 里，缺了会抛
                      MenuGroupContext is missing，类型检查与 lint 都发现不了 */}
                  <DropdownMenuGroup>
                    <DropdownMenuLabel>
                      {t("alerts.changeStatus", "变更状态")}
                    </DropdownMenuLabel>
                    {nextStates.map((next) => (
                      <DropdownMenuItem key={next} onClick={() => moveTo(next)}>
                        {t(`alertStatus.${next}`, next)}
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuGroup>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
            <SilenceAlertDialog
              alert={alert}
              open={silenceOpen}
              onOpenChange={setSilenceOpen}
              canManage={canDelete}
            />
          </>
        ) : null}
      </SheetContent>
    </Sheet>
  )
}
