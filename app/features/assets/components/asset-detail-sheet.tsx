// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * Ported from ReUI block `solution-inventory-2` (components/stock-detail-sheet.tsx).
 * Preview: https://reui.io/preview/base/solution-inventory-2
 *
 * 改了什么：
 *   1. 数据换成 GET /api/assets/:id、/:id/tickets、/:id/alerts 三个查询（../api.ts）。
 *   2. 分段按旧页三页签摞成 block 的分段：Hero（在办工单数）、基本信息（block 的
 *      Details dl）、历史工单（block 的 Movements Timeline，每条 Link 到
 *      /tickets/$ticketId）、关联告警（block 的 Lots 行）。
 *   3. block 的 Lots 段挪到最后放告警；头部关闭按钮换 SheetCloseButton
 *      （features/shared/sheet-close-button.tsx）；IconPlaceholder 换 lucide 直引。
 *   4. 底部加动作条（编辑 / 删除），同 ticket-detail-sheet 的写法；只给管理员。
 *   5. 文案走 useLanguage()；时间走 formatDateTime。
 */
import { type ReactNode } from "react"
import { Link } from "@tanstack/react-router"
import { TicketIcon } from "lucide-react"

import { Badge } from "@/components/reui/badge"
import {
  Timeline,
  TimelineContent,
  TimelineHeader,
  TimelineIndicator,
  TimelineItem,
  TimelineSeparator,
  TimelineTitle,
} from "@/components/reui/timeline"
import { Button } from "@/components/ui/button"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Separator } from "@/components/ui/separator"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet"
import { Skeleton } from "@/components/ui/skeleton"
import { useLanguage } from "@/context/language-provider"
import { AlertSeverityBadge, AlertStatusBadge } from "@/features/alerts/components/alert-columns"
import { SheetCloseButton } from "@/features/shared/sheet-close-button"
import { formatDateTime, useDateLocale } from "@/features/shared/date-time"
import {
  TicketPriorityBadge,
  TicketStatusBadge,
} from "@/features/tickets/components/ticket-columns"
import { cn } from "@/lib/utils"

import {
  useAsset,
  useAssetAlerts,
  useAssetTickets,
  type AssetAlert,
  type AssetDetail,
  type AssetTicket,
} from "../api"
import { TYPE_ICON, critLabelKey, typeLabelKey } from "../data"
import { AssetStatusBadge, CriticalityBadge } from "./ledger-columns"

// Section wrapper: the px-5 rhythm and Separator between blocks from sheet-11.
function Section({ label, children }: { label?: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-3 px-5 py-4">
      {label ? (
        <h3 className="text-muted-foreground text-xs font-medium tracking-wide uppercase">
          {label}
        </h3>
      ) : null}
      {children}
    </div>
  )
}

// FactRow: definition facts as a label/value dl, the grammar from sheet-11.
function FactRow({ label, value, mono }: { label: string; value: ReactNode; mono?: boolean }) {
  return (
    <div className="contents">
      <dt className="text-muted-foreground text-sm">{label}</dt>
      <dd className={cn("text-foreground min-w-0 text-sm", mono && "font-mono text-xs")}>
        {value}
      </dd>
    </div>
  )
}

// AlertRow: block 的 LotRow，告警标题 + 命中的 IOC，右侧严重度 / 状态徽章。
function AlertRow({ alert, t }: { alert: AssetAlert; t: (k: string, ...a: string[]) => string }) {
  return (
    <div className="flex items-start justify-between gap-3">
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="text-foreground truncate text-xs font-medium">{alert.title}</span>
        <span className="text-muted-foreground truncate font-mono text-xs">
          {[...alert.sourceIps, ...alert.hostnames].join(", ")}
        </span>
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        <AlertSeverityBadge severity={alert.severity} t={t} />
        <AlertStatusBadge status={alert.status} t={t} />
      </div>
    </div>
  )
}

// TicketRow: block 的 EventRow（timeline-1 的 TimelineItem / Header / Indicator 语法）
// 换成一张历史工单，标题是到详情页的 Link。
function TicketRow({
  ticket,
  step,
  t,
  timeLabel,
}: {
  ticket: AssetTicket
  step: number
  t: (k: string, ...a: string[]) => string
  timeLabel: string
}) {
  return (
    <TimelineItem
      step={step}
      className="has-[+[data-completed]]:[&_[data-slot=timeline-separator]]:bg-border group-data-[orientation=vertical]/timeline:ms-8 group-data-[orientation=vertical]/timeline:not-last:pb-6"
    >
      <TimelineHeader className="flex min-w-0 items-start justify-between gap-2.5">
        <TimelineSeparator className="bg-border group-data-[orientation=vertical]/timeline:-left-6 group-data-[orientation=vertical]/timeline:h-[calc(100%-1.25rem-0.5rem)] group-data-[orientation=vertical]/timeline:translate-y-5" />
        <TimelineIndicator className="group-data-completed/timeline-item:border-border bg-muted text-muted-foreground flex size-5 items-center justify-center rounded-full border group-data-[orientation=vertical]/timeline:-left-6 [&_svg]:size-3">
          <TicketIcon aria-hidden="true" />
        </TimelineIndicator>

        <TimelineTitle className="min-w-0 text-sm leading-5">
          <Link
            to="/tickets/$ticketId"
            params={{ ticketId: ticket.id }}
            className="text-foreground font-medium hover:underline"
          >
            <span className="text-muted-foreground me-2 font-mono text-xs">
              {ticket.ticketNumber}
            </span>
            {ticket.title}
          </Link>
        </TimelineTitle>

        <span className="text-muted-foreground shrink-0 text-xs tabular-nums">{timeLabel}</span>
      </TimelineHeader>

      <TimelineContent className="flex min-w-0 flex-col items-start gap-2 pb-1">
        <div className="flex items-center gap-1.5">
          <TicketPriorityBadge priority={ticket.priority} t={t} />
          <TicketStatusBadge status={ticket.status} t={t} />
        </div>
      </TimelineContent>
    </TimelineItem>
  )
}

function join(parts: Array<string | null | undefined>, sep: string) {
  return parts.filter(Boolean).join(sep) || "-"
}

export function AssetDetailSheet({
  id,
  open,
  onOpenChange,
  canManage,
  onEdit,
  onDelete,
}: {
  id: string | null
  open: boolean
  onOpenChange: (open: boolean) => void
  canManage: boolean
  onEdit: (asset: AssetDetail) => void
  onDelete: (asset: AssetDetail) => void
}) {
  const { t} = useLanguage()
  const dateLocale = useDateLocale()
  const { data: asset } = useAsset(id)
  const { data: tickets } = useAssetTickets(id)
  const { data: alerts } = useAssetAlerts(id)

  const Icon = asset ? (TYPE_ICON[asset.type] ?? TYPE_ICON.OTHER) : TYPE_ICON.OTHER

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      {/* Content */}
      <SheetContent
        side="right"
        showCloseButton={false}
        initialFocus={false}
        className="inset-y-4! right-4! left-auto z-50 flex h-[calc(100svh-2rem)]! w-[min(30rem,calc(100vw-2rem))]! max-w-[30rem]! flex-col gap-0 overflow-hidden rounded-xl border-0! bg-popover p-0 outline-none"
      >
        {/* Header */}
        <SheetHeader className="shrink-0 gap-0 border-b p-0">
          <div className="flex min-h-11 items-center justify-between gap-2 px-5">
            <span className="text-muted-foreground inline-flex items-center gap-2 font-mono text-xs">
              <Icon className="size-3.5" aria-hidden="true" />
              {asset?.hostname || asset?.ipAddresses[0] || "-"}
            </span>
            <SheetCloseButton label={t("asset.closeDetail")} />
          </div>
          <div className="flex min-w-0 flex-col gap-2 px-5 pt-1 pb-4">
            <div className="flex min-w-0 items-center gap-2">
              <SheetTitle className="min-w-0 flex-1 truncate text-lg font-semibold tracking-tight">
                {asset?.name ?? <Skeleton className="h-6 w-40" />}
              </SheetTitle>
              {asset ? <AssetStatusBadge value={asset.status} t={t} /> : null}
            </div>
            <SheetDescription className="text-muted-foreground text-xs">
              {asset
                ? `${t(typeLabelKey(asset.type), asset.type)} · ${t("asset.colCriticality")}: ${t(critLabelKey(asset.criticality), asset.criticality)}`
                : t("common.loading")}
            </SheetDescription>
          </div>
        </SheetHeader>

        {/* Body */}
        <div className="min-h-0 flex-1">
          <ScrollArea className="h-full min-h-0">
            {/* Hero: open tickets */}
            <Section>
              <div className="flex items-end justify-between gap-3">
                <span className="text-foreground text-4xl font-semibold tracking-tight tabular-nums">
                  {asset?.openTicketCount ?? 0}
                </span>
                <span className="text-muted-foreground pb-1 text-xs tabular-nums">
                  {t("asset.colOpenTickets")}
                </span>
              </div>
              <div className="text-muted-foreground flex items-center justify-between gap-2 text-xs tabular-nums">
                <span>
                  {t("asset.tabTickets")} {tickets?.total ?? 0}
                </span>
                <span>
                  {t("asset.tabAlerts")} {alerts?.total ?? 0}
                </span>
                {asset ? <CriticalityBadge value={asset.criticality} t={t} /> : null}
              </div>
            </Section>

            <Separator className="opacity-60" />

            {/* Facts */}
            <Section label={t("asset.tabInfo")}>
              {asset ? (
                <dl className="grid grid-cols-[7.5rem_1fr] gap-x-4 gap-y-2.5">
                  <FactRow label={t("asset.fieldIps")} value={join(asset.ipAddresses, ", ")} mono />
                  <FactRow label={t("asset.fieldHostname")} value={asset.hostname || "-"} mono />
                  <FactRow label={t("asset.fieldFqdn")} value={asset.fqdn || "-"} mono />
                  <FactRow
                    label={t("asset.fieldOs")}
                    value={join([asset.operatingSystem, asset.osVersion], " ")}
                  />
                  <FactRow
                    label={t("asset.fieldOwner")}
                    value={join([asset.owner, asset.department], " · ")}
                  />
                  <FactRow
                    label={t("asset.fieldLocation")}
                    value={join([asset.datacenter, asset.rack, asset.location], " / ")}
                  />
                  <FactRow label={t("asset.fieldSerial")} value={asset.serialNumber || "-"} mono />
                  <FactRow
                    label={t("asset.fieldCloud")}
                    value={join(
                      [asset.cloudProvider, asset.cloudRegion, asset.cloudResourceId],
                      " / "
                    )}
                  />
                  <FactRow
                    label={t("asset.fieldLastScan")}
                    value={formatDateTime(asset.lastScanDate, dateLocale)}
                  />
                  <FactRow
                    label={t("asset.fieldTags")}
                    value={
                      asset.tags.length > 0 ? (
                        <span className="flex flex-wrap gap-1">
                          {asset.tags.map((tag) => (
                            <Badge key={tag} variant="outline">
                              {tag}
                            </Badge>
                          ))}
                        </span>
                      ) : (
                        "-"
                      )
                    }
                  />
                </dl>
              ) : (
                <Skeleton className="h-48 w-full" />
              )}
            </Section>

            <Separator className="opacity-60" />

            {/* Ticket timeline */}
            <Section label={t("asset.tabTickets")}>
              {!tickets ? (
                <Skeleton className="h-24 w-full" />
              ) : tickets.items.length === 0 ? (
                <p className="text-muted-foreground text-sm">{t("asset.noTickets")}</p>
              ) : (
                <Timeline defaultValue={0}>
                  {tickets.items.map((ticket, index) => (
                    <TicketRow
                      key={ticket.id}
                      ticket={ticket}
                      step={index + 1}
                      t={t}
                      timeLabel={formatDateTime(ticket.createdAt, dateLocale)}
                    />
                  ))}
                </Timeline>
              )}
            </Section>

            <Separator className="opacity-60" />

            {/* Matched alerts */}
            <Section label={t("asset.tabAlerts")}>
              {!alerts ? (
                <Skeleton className="h-24 w-full" />
              ) : alerts.items.length === 0 ? (
                <p className="text-muted-foreground text-sm">{t("asset.noAlerts")}</p>
              ) : (
                <div className="flex flex-col gap-3">
                  {/* 说清楚这里没有「关联表」，免得有人去找一个不存在的绑定操作 */}
                  <p className="text-muted-foreground text-xs">{t("asset.alertsHint")}</p>
                  {alerts.items.map((alert) => (
                    <AlertRow key={alert.id} alert={alert} t={t} />
                  ))}
                </div>
              )}
            </Section>
          </ScrollArea>
        </div>

        {canManage && asset ? (
          <SheetFooter className="grid min-w-0 shrink-0 grid-cols-2 gap-3 border-t bg-muted px-5 py-4">
            <Button type="button" variant="outline" className="w-full" onClick={() => onEdit(asset)}>
              {t("common.edit")}
            </Button>
            <Button
              type="button"
              variant="destructive"
              className="w-full"
              onClick={() => onDelete(asset)}
            >
              {t("common.delete")}
            </Button>
          </SheetFooter>
        ) : null}
      </SheetContent>
    </Sheet>
  )
}
