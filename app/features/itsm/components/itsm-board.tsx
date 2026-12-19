// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * Ported from ReUI block `kanban-board-8` (kanban-board.tsx).
 * Preview: https://reui.io/preview/base/kanban-board-8
 *
 * 分栏、卡片、拖拽、覆盖层、滚动区都是 block 的；相对 block 改了什么：
 *
 *   - 分栏 = 后端状态枚举（问题五栏 / 变更九栏），不是 block 的六个演示阶段。
 *   - BoardToolbar 的标题与主按钮进了页面的 PageHeader（同工单看板）；Filters /
 *     Windows 两个没有处理器的按钮去掉。
 *   - 卡片字段：变更 = 风险徽章 / 变更类型 / 实施窗口（有则显示）/ 申请人 /
 *     授权状态 + 关联工单数；问题 = 优先级徽章 / 根因待查徽章 / 提出人 / 关联工单数。
 *     block 的 Checklist 进度条没有对应字段，footer 位换成授权状态与关联工单数。
 *   - 拖到新列不直接 PATCH：流转要填字段（根因 / 结果说明），所以用 Kanban 的
 *     onMove 模式，落下时打开流转对话框并预填目标状态；取消则什么都不发，卡片
 *     因为 value 是从查询结果派生的，自然留在原栏。非法流转在本地先拦一道。
 *   - 点卡片打开详情抽屉（block 的卡片没有处理器）。
 *   - size="sm" / icon-sm 的按钮改成 default / icon（本模板 32px）。
 */

import { useMemo, useState, type ComponentProps, type KeyboardEvent, type ReactNode } from "react"
import { ScrollArea as ScrollAreaPrimitive } from "@base-ui/react/scroll-area"
import {
  CalendarClockIcon,
  GripVerticalIcon,
  LinkIcon,
  PlusIcon,
  ShieldCheckIcon,
  ShieldOffIcon,
} from "lucide-react"
import { toast } from "sonner"

import { Badge } from "@/components/reui/badge"
import { Frame, FrameHeader, FrameTitle } from "@/components/reui/frame"
import {
  Kanban,
  KanbanBoard as KanbanBoardPrimitive,
  KanbanColumn,
  KanbanColumnContent,
  KanbanColumnHandle,
  KanbanItem,
  KanbanItemHandle,
  KanbanOverlay,
  type KanbanMoveEvent,
} from "@/components/reui/kanban"
import { Avatar, AvatarFallback } from "@/components/ui/avatar"
import { Button } from "@/components/ui/button"
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemFooter,
  ItemHeader,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item"
import { useLanguage } from "@/context/language-provider"
import { formatShortDate } from "@/features/shared/date-time"
import { cn } from "@/lib/utils"

import { canTransitionItsm, isChange, itemNumber, type ItsmItem, type ItsmKind } from "../api"
import { ChangeTypeBadge, PriorityBadge, RiskBadge } from "./badges"
import { columnsFor, statusKey, type ItsmColumn } from "./data"

const COLUMN_HEADER_ACTION_BUTTON_CLASSNAME =
  "text-muted-foreground hover:border-border! hover:bg-background! hover:text-foreground border border-transparent bg-transparent"

function BoardScrollArea({ children }: { children: ReactNode }) {
  return (
    <ScrollAreaPrimitive.Root data-slot="scroll-area" className="relative w-full min-w-0 pb-3">
      <ScrollAreaPrimitive.Viewport
        data-slot="scroll-area-viewport"
        className="focus-visible:ring-ring/50 w-full rounded-lg transition-[color,box-shadow] outline-none focus-visible:ring-[3px] focus-visible:outline-1"
      >
        <ScrollAreaPrimitive.Content data-slot="scroll-area-content" className="w-max min-w-full">
          {children}
        </ScrollAreaPrimitive.Content>
      </ScrollAreaPrimitive.Viewport>
      <ScrollAreaPrimitive.Scrollbar
        data-slot="scroll-area-scrollbar"
        data-orientation="horizontal"
        orientation="horizontal"
        className="flex touch-none p-px transition-colors select-none data-horizontal:h-2.5 data-horizontal:flex-col data-horizontal:border-t data-horizontal:border-t-transparent"
      >
        <ScrollAreaPrimitive.Thumb
          data-slot="scroll-area-thumb"
          className="bg-foreground/15 relative flex-1 rounded-full"
        />
      </ScrollAreaPrimitive.Scrollbar>
      <ScrollAreaPrimitive.Corner />
    </ScrollAreaPrimitive.Root>
  )
}

function MetaRow({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <div className="grid min-w-0 grid-cols-[1.25rem_minmax(0,1fr)] items-center gap-2 text-sm leading-5">
      <Item
        render={<span />}
        className="text-muted-foreground flex size-5 items-center justify-center border-0 p-0"
        aria-hidden="true"
      >
        <ItemMedia variant="icon" className="size-auto">
          {icon}
        </ItemMedia>
      </Item>
      <div className="min-w-0">{children}</div>
    </div>
  )
}

function OwnerRow({ name }: { name: string | null }) {
  const { t } = useLanguage()
  const label = name ?? t("detail.system")
  return (
    <MetaRow
      icon={
        <Avatar className="size-5">
          <AvatarFallback className="text-[0.5rem] font-semibold">{label.slice(0, 2)}</AvatarFallback>
        </Avatar>
      }
    >
      <span className="truncate font-medium">{label}</span>
    </MetaRow>
  )
}

/** footer 位：左边授权 / 根因状态，右边关联工单数 */
function CardFooter({ item }: { item: ItsmItem }) {
  const { t } = useLanguage()
  const state = isChange(item) ? (
    item.approvalId ? (
      <Badge variant="success-light">
        <ShieldCheckIcon aria-hidden="true" />
        {t("itsm.approvalLinked")}
      </Badge>
    ) : (
      <Badge variant="secondary">
        <ShieldOffIcon aria-hidden="true" />
        {t("itsm.noApproval")}
      </Badge>
    )
  ) : item.rootCause ? (
    <Badge variant="success-light">{t("itsm.rootCauseKnown")}</Badge>
  ) : (
    <Badge variant="warning-light">{t("itsm.noRootCause")}</Badge>
  )
  return (
    <div className="flex min-w-0 items-center justify-between gap-2">
      {state}
      <span className="text-muted-foreground flex shrink-0 items-center gap-1 text-xs leading-4 tabular-nums">
        <LinkIcon className="size-3.5" aria-hidden="true" />
        {t("itsm.linkedTicketCount", String(item.ticketIds.length))}
      </span>
    </div>
  )
}

interface ItsmCardProps extends Omit<ComponentProps<typeof KanbanItem>, "value" | "children"> {
  item: ItsmItem
  isOverlay?: boolean
  onOpen: (item: ItsmItem) => void
}

function ItsmCard({ item, isOverlay, onOpen, ...props }: ItsmCardProps) {
  const { t, language } = useLanguage()
  const change = isChange(item) ? item : null
  const window =
    change && (change.plannedStart || change.plannedEnd)
      ? `${formatShortDate(change.plannedStart, language)} - ${formatShortDate(change.plannedEnd, language)}`
      : null

  const card = (
    <Item
      variant="outline"
      size="sm"
      className={cn("bg-card hover:bg-muted/20 items-stretch gap-3 transition-colors", isOverlay && "shadow-lg")}
    >
      <ItemHeader className="min-w-0 items-start gap-2.5">
        <ItemContent className="min-w-0 gap-1">
          <ItemDescription className="text-muted-foreground text-xs leading-4 font-medium tracking-normal tabular-nums">
            {itemNumber(item)}
          </ItemDescription>
          <ItemTitle className="line-clamp-2 text-[0.9375rem] leading-5 font-medium" title={item.title}>
            {item.title}
          </ItemTitle>
        </ItemContent>
        <ItemActions className="shrink-0">
          {isChange(item) ? <RiskBadge risk={item.risk} /> : <PriorityBadge priority={item.priority} t={t} />}
        </ItemActions>
      </ItemHeader>

      <ItemContent className="min-w-0 gap-2.5">
        {change ? (
          <MetaRow icon={<CalendarClockIcon className="size-4" aria-hidden="true" />}>
            <div className="flex min-w-0 items-center gap-2">
              <ChangeTypeBadge type={change.type} />
              {window ? <span className="truncate tabular-nums">{window}</span> : null}
            </div>
          </MetaRow>
        ) : null}
        <OwnerRow name={item.createdByName} />
      </ItemContent>

      <ItemFooter className="min-w-0 flex-col items-stretch gap-2">
        <CardFooter item={item} />
      </ItemFooter>
    </Item>
  )

  return (
    <KanbanItem value={item.id} {...props}>
      {isOverlay ? (
        card
      ) : (
        <KanbanItemHandle
          className="block cursor-pointer text-left"
          onClick={() => onOpen(item)}
          onKeyDown={(event: KeyboardEvent) => {
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault()
              onOpen(item)
            }
          }}
        >
          {card}
        </KanbanItemHandle>
      )}
    </KanbanItem>
  )
}

function EmptyColumn({ addLabel, onAdd }: { addLabel: string; onAdd?: () => void }) {
  const { t } = useLanguage()
  if (!onAdd) {
    return (
      <div className="text-muted-foreground bg-background/70 flex h-20 w-full items-center justify-center rounded-md border border-dashed text-sm">
        {t("itsm.empty")}
      </div>
    )
  }
  return (
    <Button
      type="button"
      variant="outline"
      className="text-muted-foreground hover:text-foreground bg-background/70 h-20 w-full border-dashed text-sm"
      aria-label={addLabel}
      onClick={onAdd}
    >
      <PlusIcon data-icon="inline-start" aria-hidden="true" />
      {addLabel}
    </Button>
  )
}

function ColumnHeaderActions({
  title,
  addLabel,
  isOverlay,
  onAdd,
}: {
  title: string
  addLabel: string
  isOverlay?: boolean
  onAdd?: () => void
}) {
  const { t } = useLanguage()
  return (
    <div
      className={cn(
        "ml-auto flex shrink-0 items-center gap-1 opacity-0 transition-opacity group-focus-within/kanban-column:opacity-100 group-hover/kanban-column:opacity-100",
        isOverlay && "hidden"
      )}
    >
      {onAdd ? (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className={COLUMN_HEADER_ACTION_BUTTON_CLASSNAME}
          aria-label={addLabel}
          title={addLabel}
          onClick={onAdd}
        >
          <PlusIcon aria-hidden="true" />
        </Button>
      ) : null}

      <KanbanColumnHandle
        className="group-focus-within/kanban-column:opacity-100"
        render={({ className, ...handleProps }) => (
          <Button
            {...handleProps}
            type="button"
            variant="ghost"
            size="icon"
            aria-label={t("board.moveColumn", title)}
            title={t("board.moveColumn", title)}
            className={cn(COLUMN_HEADER_ACTION_BUTTON_CLASSNAME, className)}
          >
            <GripVerticalIcon aria-hidden="true" />
          </Button>
        )}
      />
    </div>
  )
}

interface ItsmColumnProps extends Omit<ComponentProps<typeof KanbanColumn>, "value" | "children"> {
  column: ItsmColumn
  items: ItsmItem[]
  isOverlay?: boolean
  onOpen: (item: ItsmItem) => void
  onAdd?: () => void
}

function ItsmColumnView({ column, items, isOverlay, onOpen, onAdd, ...props }: ItsmColumnProps) {
  const { t } = useLanguage()
  const title = t(column.titleKey)
  const addLabel = t("itsm.addTo").replace("{0}", title)
  return (
    <KanbanColumn value={column.id} className="w-[calc(100vw-3rem)] max-w-[19rem] shrink-0 sm:w-[19rem]" {...props}>
      <Frame spacing="sm" className={cn("group/column", isOverlay && "shadow-lg")} aria-label={title}>
        <FrameHeader className="flex min-h-10 flex-row items-center gap-2 px-2 py-1.5">
          <span className={cn("size-2.5 shrink-0 rounded-full", column.dotClassName)} aria-hidden="true" />
          <FrameTitle className="truncate text-sm leading-5" title={title}>
            {title}
          </FrameTitle>
          <span className="text-muted-foreground shrink-0 text-sm font-medium tabular-nums">{items.length}</span>
          <ColumnHeaderActions title={title} addLabel={addLabel} isOverlay={isOverlay} onAdd={onAdd} />
        </FrameHeader>

        <KanbanColumnContent value={column.id} className="gap-2 p-0.5">
          {items.map((item) => (
            <ItsmCard key={item.id} item={item} onOpen={onOpen} />
          ))}
          {items.length === 0 ? <EmptyColumn addLabel={addLabel} onAdd={onAdd} /> : null}
        </KanbanColumnContent>
      </Frame>
    </KanbanColumn>
  )
}

export function ItsmBoard({
  kind,
  items,
  canWrite,
  onOpen,
  onAdd,
  onMove,
}: {
  kind: ItsmKind
  items: ItsmItem[]
  canWrite: boolean
  onOpen: (item: ItsmItem) => void
  onAdd: () => void
  /** 卡片拖进另一栏：由页面打开流转对话框，这里不发请求 */
  onMove: (item: ItsmItem, toStatus: string) => void
}) {
  const { t } = useLanguage()
  const columns = columnsFor(kind)
  // 栏的顺序可以拖着换，只是本地偏好；内容永远从查询结果派生
  const [order, setOrder] = useState<string[] | null>(null)

  const byColumn = useMemo(() => {
    const next: Record<string, ItsmItem[]> = {}
    const ids = order ?? columns.map((c) => c.id)
    for (const id of ids) next[id] = []
    for (const item of items) (next[item.status] ??= []).push(item)
    return next
  }, [items, columns, order])

  const columnById = useMemo(() => new Map(columns.map((c) => [c.id, c])), [columns])

  function handleMove({ activeContainer, overContainer, event }: KanbanMoveEvent) {
    if (activeContainer === overContainer) return
    const item = items.find((it) => it.id === String(event.active.id))
    if (!item) return
    if (!canWrite) return
    if (!canTransitionItsm(kind, item.status, overContainer)) {
      toast.error(
        t("board.invalidTransition", t(statusKey(kind, item.status)), t(statusKey(kind, overContainer)))
      )
      return
    }
    onMove(item, overContainer)
  }

  return (
    <Kanban
      value={byColumn}
      // 只有列重排会走到这里（卡片走 onMove）；记下新顺序即可
      onValueChange={(next) => setOrder(Object.keys(next))}
      onMove={handleMove}
      getItemValue={(item) => item.id}
      className="w-full"
    >
      <BoardScrollArea>
        <KanbanBoardPrimitive className="grid min-w-max auto-cols-[19rem] grid-flow-col grid-cols-none items-start gap-3 p-1">
          {Object.entries(byColumn).map(([columnId, columnItems]) => {
            const column = columnById.get(columnId)
            if (!column) return null
            return (
              <ItsmColumnView
                key={columnId}
                column={column}
                items={columnItems}
                onOpen={onOpen}
                onAdd={canWrite ? onAdd : undefined}
              />
            )
          })}
        </KanbanBoardPrimitive>
      </BoardScrollArea>

      <KanbanOverlay>
        {({ value, variant }) => {
          if (variant === "column") {
            const column = columnById.get(String(value))
            if (!column) return null
            return (
              <ItsmColumnView column={column} items={byColumn[column.id] ?? []} isOverlay onOpen={onOpen} />
            )
          }
          const item = items.find((it) => it.id === String(value))
          return item ? <ItsmCard item={item} isOverlay onOpen={() => {}} /> : null
        }}
      </KanbanOverlay>
    </Kanban>
  )
}
