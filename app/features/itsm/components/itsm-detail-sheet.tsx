// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 问题 / 变更详情抽屉。
 *
 * 壳照 features/tickets/components/ticket-detail-sheet.tsx（Sheet 外壳、头部编号条、
 * 底部动作条）。正文是 ReUI block `form-7`（ticket-details-form.tsx）的移植：
 * `Frame stacked spacing="sm"`，面板里一串 `EditableDetailRow` 用 `Separator` 隔开，
 * 每行点开就地编辑，按对勾保存。EditableDetailRow 直接复用仓库里同源的
 * features/tickets/components/detail-page/editable-detail-row.tsx。
 * Preview: https://reui.io/preview/base/form-7
 *
 * 相对 block 改了什么：
 *   - 行换成问题 / 变更的字段（标题、描述、状态只读、优先级 / 风险 / 类型 Select、
 *     根因、临时规避、实施计划、回退计划、变更授权只读、结果说明、关联工单多选、
 *     创建人 / 创建于 / 更新于只读）。
 *   - 保存走真实 PATCH，block 的 1.8 秒 setTimeout 模拟去掉；一次只编辑一行。
 *   - Tags / Owners 的 Combobox 换成关联工单编辑器：搜索 GET /api/tickets（两个字符起，
 *     同 relations-panel），选中的显示为工单号徽章，可移除。
 *   - 头部「Add note」没有对应接口，去掉；底部动作条放「流转到…」。
 *   - 非写角色：不给 renderEdit，行退化成只读；动作条隐藏。
 */

import { useState, type FormEvent, type ReactNode } from "react"
import { Link } from "@tanstack/react-router"
import {
  CalendarClockIcon,
  ClockIcon,
  PencilIcon,
  SearchIcon,
  ShieldCheckIcon,
  ShieldOffIcon,
  XIcon,
} from "lucide-react"
import { toast } from "sonner"

import { useLanguage } from "@/context/language-provider"
import { cn } from "@/lib/utils"
import { Badge } from "@/components/reui/badge"
import { Frame, FrameDescription, FrameHeader, FramePanel, FrameTitle } from "@/components/reui/frame"
import { Button } from "@/components/ui/button"
import { InputGroupInput, InputGroupTextarea } from "@/components/ui/input-group"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Separator } from "@/components/ui/separator"
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import { Skeleton } from "@/components/ui/skeleton"
import { TooltipProvider } from "@/components/ui/tooltip"
import { formatDateTime, useDateLocale } from "@/features/shared/date-time"
import { SheetCloseButton } from "@/features/shared/sheet-close-button"
import { useTicketSearch, type Ticket, type TicketPriority } from "@/features/tickets/api"
import { EditableDetailRow } from "@/features/tickets/components/detail-page/editable-detail-row"
import { TicketStatusBadge } from "@/features/tickets/components/ticket-columns"

import {
  CHANGE_RISKS,
  CHANGE_TYPES,
  isChange,
  isProblem,
  itemNumber,
  nextStatuses,
  useItsmDetail,
  useTicketRefs,
  useUpdateItsm,
  type ChangeDetail,
  type ChangeRisk,
  type ChangeType,
  type ItsmItem,
  type ItsmKind,
  type ProblemDetail,
} from "../api"
import { ChangeTypeBadge, ItsmStatusBadge, PriorityBadge, RiskBadge } from "./badges"
import { toKey } from "./data"

const PRIORITIES: TicketPriority[] = ["P1", "P2", "P3", "P4"]

type RowId =
  | "title"
  | "description"
  | "priority"
  | "risk"
  | "type"
  | "rootCause"
  | "workaround"
  | "implementationPlan"
  | "rollbackPlan"
  | "outcome"
  | "ticketIds"

interface Draft {
  title: string
  description: string
  priority: TicketPriority
  risk: ChangeRisk
  type: ChangeType
  rootCause: string
  workaround: string
  implementationPlan: string
  rollbackPlan: string
  outcome: string
  ticketIds: string[]
}

function draftFrom(item: ItsmItem): Draft {
  const change = isChange(item) ? item : null
  const problem = isProblem(item) ? item : null
  return {
    title: item.title,
    description: item.description,
    priority: problem?.priority ?? "P3",
    risk: change?.risk ?? "MEDIUM",
    type: change?.type ?? "NORMAL",
    rootCause: problem?.rootCause ?? "",
    workaround: problem?.workaround ?? "",
    implementationPlan: change?.implementationPlan ?? "",
    rollbackPlan: change?.rollbackPlan ?? "",
    outcome: change?.outcome ?? "",
    ticketIds: [...item.ticketIds],
  }
}

function DetailValue({ icon, children, className }: { icon?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <span className={cn("text-foreground flex min-h-8 min-w-0 items-center gap-2 text-sm font-medium", className)}>
      {icon ? <span className="text-muted-foreground flex shrink-0 items-center">{icon}</span> : null}
      <span className="min-w-0 truncate">{children}</span>
    </span>
  )
}

/** 多行字段的只读显示：block 的 DetailValue 是单行截断，长文本要能换行 */
function LongText({ value, none }: { value: string | null | undefined; none: string }) {
  return value ? (
    <span className="text-foreground min-w-0 py-1.5 text-sm font-medium whitespace-pre-wrap">{value}</span>
  ) : (
    <span className="text-muted-foreground flex min-h-8 items-center text-sm">{none}</span>
  )
}

function SelectEditor<TValue extends string>({
  id,
  value,
  options,
  disabled,
  renderValue,
  onValueChange,
}: {
  id: string
  value: TValue
  options: readonly TValue[]
  disabled: boolean
  renderValue: (value: TValue) => ReactNode
  onValueChange: (value: TValue) => void
}) {
  return (
    <Select value={value} disabled={disabled} onValueChange={(next) => next && onValueChange(next as TValue)}>
      <SelectTrigger
        id={id}
        disabled={disabled}
        className="h-8 min-w-0 flex-1 border-0 px-2.5 shadow-none focus:ring-0 focus-visible:ring-0"
      >
        <SelectValue>{renderValue(value)}</SelectValue>
      </SelectTrigger>
      <SelectContent className="w-(--anchor-width)">
        <SelectGroup>
          {options.map((option) => (
            <SelectItem key={option} value={option}>
              {renderValue(option)}
            </SelectItem>
          ))}
        </SelectGroup>
      </SelectContent>
    </Select>
  )
}

/** 关联工单：已选的显示为工单号徽章（可移除），下面是搜索框与命中列表 */
function TicketPicker({
  selected,
  refs,
  disabled,
  onChange,
}: {
  selected: string[]
  refs: Pick<Ticket, "id" | "ticketNumber" | "title" | "status">[]
  disabled: boolean
  onChange: (ids: string[]) => void
}) {
  const { t } = useLanguage()
  const [search, setSearch] = useState("")
  const { data: hits = [] } = useTicketSearch(search, "")
  const candidates = hits.filter((hit) => !selected.includes(hit.id))

  return (
    <div className="flex min-w-0 flex-1 flex-col gap-1.5 px-2 py-1">
      {selected.length > 0 ? (
        <span className="flex min-w-0 flex-wrap items-center gap-1.5">
          {selected.map((id) => {
            const ref = refs.find((r) => r.id === id)
            return (
              <Badge key={id} variant="outline" className="min-w-0 gap-1 font-mono">
                {ref?.ticketNumber ?? id.slice(0, 8)}
                <button
                  type="button"
                  disabled={disabled}
                  aria-label={t("common.delete")}
                  className="text-muted-foreground hover:text-foreground -me-1 rounded p-0.5"
                  onClick={() => onChange(selected.filter((x) => x !== id))}
                >
                  <XIcon className="size-3" aria-hidden="true" />
                </button>
              </Badge>
            )
          })}
        </span>
      ) : null}
      <span className="flex items-center gap-2">
        <SearchIcon className="text-muted-foreground size-4 shrink-0" aria-hidden="true" />
        <InputGroupInput
          value={search}
          disabled={disabled}
          placeholder={t("detail.relSearch")}
          onChange={(event) => setSearch(event.target.value)}
          className="h-7 min-w-0 bg-transparent px-0 text-left text-sm focus-visible:ring-0!"
        />
      </span>
      {candidates.length > 0 ? (
        <ul className="flex max-h-40 flex-col overflow-y-auto rounded-md border">
          {candidates.map((hit) => (
            <li key={hit.id}>
              <button
                type="button"
                className="hover:bg-accent flex w-full items-center gap-2 px-2 py-1.5 text-left text-sm transition-colors"
                onClick={() => {
                  onChange([...selected, hit.id])
                  setSearch("")
                }}
              >
                <span className="text-muted-foreground shrink-0 font-mono text-xs">{hit.ticketNumber}</span>
                <span className="min-w-0 flex-1 truncate">{hit.title}</span>
                <TicketStatusBadge status={hit.status} t={t} />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}

function TicketLinks({
  refs,
  ids,
  none,
}: {
  refs: Pick<Ticket, "id" | "ticketNumber" | "title" | "status">[]
  ids: string[]
  none: string
}) {
  if (ids.length === 0) return <span className="text-muted-foreground flex min-h-8 items-center text-sm">{none}</span>
  return (
    <span className="flex min-h-8 min-w-0 flex-wrap items-center gap-1.5 overflow-visible py-1">
      {ids.map((id) => {
        const ref = refs.find((r) => r.id === id)
        return (
          <Link
            key={id}
            to="/tickets/$ticketId"
            params={{ ticketId: id }}
            title={ref?.title}
            onClick={(event) => event.stopPropagation()}
            className="hover:underline"
          >
            <Badge variant="outline" className="font-mono">
              {ref?.ticketNumber ?? id.slice(0, 8)}
            </Badge>
          </Link>
        )
      })}
    </span>
  )
}

export function ItsmDetailSheet({
  kind,
  item,
  canWrite,
  onOpenChange,
  onTransition,
}: {
  kind: ItsmKind
  item: ItsmItem | null
  canWrite: boolean
  onOpenChange: (open: boolean) => void
  onTransition: (item: ItsmItem) => void
}) {
  const { t } = useLanguage()
  return (
    <Sheet open={item !== null} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        showCloseButton={false}
        initialFocus={false}
        className="inset-y-4! right-4! left-auto z-50 flex h-[calc(100svh-2rem)]! w-[min(32rem,calc(100vw-2rem))]! max-w-[32rem]! flex-col gap-0 overflow-hidden rounded-xl border-0! bg-popover p-0 outline-none"
      >
        <SheetHeader className="shrink-0 gap-0 border-b p-0">
          <div className="flex min-h-10 items-center justify-between gap-2 px-5">
            <span className="text-muted-foreground inline-flex items-center gap-2 font-mono text-xs">
              {item ? itemNumber(item) : ""}
            </span>
            <SheetCloseButton label={t("common.close")} />
          </div>
          <SheetTitle className="sr-only">{item?.title ?? ""}</SheetTitle>
          <SheetDescription className="sr-only">{item?.description ?? ""}</SheetDescription>
        </SheetHeader>
        {/* key 按记录 id：换一条记录就整个重挂，草稿与编辑状态跟着清零 */}
        {item ? (
          <DetailBody key={item.id} kind={kind} item={item} canWrite={canWrite} onTransition={onTransition} />
        ) : null}
      </SheetContent>
    </Sheet>
  )
}

function DetailBody({
  kind,
  item,
  canWrite,
  onTransition,
}: {
  kind: ItsmKind
  item: ItsmItem
  canWrite: boolean
  onTransition: (item: ItsmItem) => void
}) {
  const { t} = useLanguage()
  const dateLocale = useDateLocale()
  const update = useUpdateItsm(kind)
  const { data: detail } = useItsmDetail(kind, item.id)

  const [draft, setDraft] = useState<Draft>(() => draftFrom(item))
  const [editing, setEditing] = useState<RowId | null>(null)
  const [saving, setSaving] = useState<RowId | null>(null)
  const isSaving = saving !== null

  const change = isChange(item) ? item : null
  const changeDetail = detail && isChange(detail) ? (detail as ChangeDetail) : null
  const problemDetail = detail && !isChange(detail) ? (detail as ProblemDetail) : null
  // 问题详情自带工单摘要；变更只有 id，逐个取
  const { refs: fetchedRefs } = useTicketRefs(change ? change.ticketIds : [])
  const refs = problemDetail?.tickets ?? fetchedRefs
  const nextStates = nextStatuses(kind, item.status)
  const none = t("common.none")

  function begin(row: RowId) {
    if (isSaving) return
    setDraft((d) => ({ ...d, [row]: draftFrom(item)[row] }))
    setEditing(row)
  }

  function cancel(row: RowId) {
    if (isSaving) return
    setDraft((d) => ({ ...d, [row]: draftFrom(item)[row] }))
    setEditing(null)
  }

  function set<K extends RowId>(key: K, value: Draft[K]) {
    setDraft((d) => ({ ...d, [key]: value }))
  }

  function save(row: RowId) {
    if (isSaving) return
    const text = (v: string) => (v.trim() ? v.trim() : null)
    const patch: Record<string, unknown> =
      row === "title"
        ? { title: draft.title.trim() }
        : row === "description"
          ? { description: draft.description.trim() }
          : row === "ticketIds"
            ? { ticketIds: draft.ticketIds }
            : row === "priority" || row === "risk" || row === "type"
              ? { [row]: draft[row] }
              : { [row]: text(draft[row]) }
    if ((row === "title" || row === "description") && !(patch[row] as string)) {
      toast.error(row === "title" ? t("tickets.titleRequired") : t("tickets.descriptionRequired"))
      return
    }
    setSaving(row)
    update.mutate(
      { id: item.id, ...patch },
      {
        onSuccess: () => {
          setEditing(null)
          setSaving(null)
          toast.success(t("common.updated"))
        },
        onError: (error: unknown) => {
          setSaving(null)
          toast.error(error instanceof Error ? error.message : t("common.saveFailed"))
        },
      }
    )
  }

  function rowProps(row: RowId) {
    if (!canWrite) return {}
    return {
      editing: editing === row,
      actionsDisabled: isSaving,
      saving: saving === row,
      onEdit: () => begin(row),
      onCancel: () => cancel(row),
      onSave: () => save(row),
    }
  }

  /** 多行文本行：只读显示换行文本，编辑用 InputGroupTextarea */
  function textRow(row: Exclude<RowId, "priority" | "risk" | "type" | "ticketIds">, label: string, hint?: string) {
    const value = item ? ((item as unknown as Record<string, string | null>)[row] ?? "") : ""
    return (
      <EditableDetailRow
        label={label}
        hint={hint}
        align="start"
        {...rowProps(row)}
        display={<LongText value={value} none={none} />}
        renderEdit={
          canWrite
            ? (active) => (
                <InputGroupTextarea
                  id={`itsm-detail-${row}`}
                  rows={row === "title" ? 1 : 3}
                  value={draft[row]}
                  disabled={!active}
                  onChange={(event) => set(row, event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Escape") {
                      event.preventDefault()
                      cancel(row)
                    }
                  }}
                  className="min-w-0 bg-transparent text-left text-sm font-medium focus-visible:ring-0!"
                />
              )
            : undefined
        }
      />
    )
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (editing) save(editing)
  }

  return (
    <>
            <div className="min-h-0 flex-1">
              <ScrollArea className="h-full">
                <div className="px-4 py-4">
                  <TooltipProvider delay={180}>
                    <form id="itsm-detail-form" onSubmit={handleSubmit} className="w-full">
                      <Frame stacked spacing="sm" className="group w-full">
                        <FrameHeader className="flex-row items-start justify-between gap-3 sm:items-center">
                          <div className="flex min-w-0 flex-col gap-0.5">
                            <FrameTitle>
                              {kind === "problems" ? t("itsm.tabProblems") : t("itsm.tabChanges")}
                            </FrameTitle>
                            <FrameDescription className="hidden truncate sm:block">
                              {canWrite ? t("detail.factsDesc") : itemNumber(item)}
                            </FrameDescription>
                          </div>
                          <ItsmStatusBadge kind={kind} status={item.status} />
                        </FrameHeader>

                        <FramePanel className="p-0">
                          {textRow("title", t("itsm.fieldTitle"))}
                          <Separator />
                          {textRow("description", t("itsm.fieldDescription"))}
                          <Separator />

                          <EditableDetailRow
                            label={t("itsm.fieldStatus")}
                            display={<ItsmStatusBadge kind={kind} status={item.status} />}
                          />
                          <Separator />

                          {change ? (
                            <>
                              <EditableDetailRow
                                label={t("itsm.fieldRisk")}
                                {...rowProps("risk")}
                                display={<RiskBadge risk={change.risk} />}
                                renderEdit={
                                  canWrite
                                    ? (active) => (
                                        <SelectEditor
                                          id="itsm-detail-risk"
                                          value={draft.risk}
                                          options={CHANGE_RISKS}
                                          disabled={!active}
                                          renderValue={(value) => <RiskBadge risk={value} />}
                                          onValueChange={(value) => set("risk", value)}
                                        />
                                      )
                                    : undefined
                                }
                              />
                              <Separator />
                              <EditableDetailRow
                                label={t("itsm.fieldType")}
                                {...rowProps("type")}
                                display={<ChangeTypeBadge type={change.type} />}
                                renderEdit={
                                  canWrite
                                    ? (active) => (
                                        <SelectEditor
                                          id="itsm-detail-type"
                                          value={draft.type}
                                          options={CHANGE_TYPES}
                                          disabled={!active}
                                          renderValue={(value) => <ChangeTypeBadge type={value} />}
                                          onValueChange={(value) => set("type", value)}
                                        />
                                      )
                                    : undefined
                                }
                              />
                              <Separator />
                              {textRow("implementationPlan", t("itsm.fieldImplementation"))}
                              <Separator />
                              {textRow("rollbackPlan", t("itsm.fieldRollback"), t("itsm.rollbackHint"))}
                              <Separator />
                              {change.plannedStart || change.plannedEnd ? (
                                <>
                                  <EditableDetailRow
                                    label={t("itsm.fieldWindow")}
                                    display={
                                      <DetailValue icon={<CalendarClockIcon className="size-4" aria-hidden="true" />}>
                                        {formatDateTime(change.plannedStart, dateLocale)} -{" "}
                                        {formatDateTime(change.plannedEnd, dateLocale)}
                                      </DetailValue>
                                    }
                                  />
                                  <Separator />
                                </>
                              ) : null}
                              <EditableDetailRow
                                label={t("itsm.fieldApproval")}
                                hint={t("itsm.changeHint")}
                                display={
                                  changeDetail?.approvalStatus ? (
                                    <Badge
                                      variant={
                                        changeDetail.approvalStatus === "APPROVED" ? "success-light" : "warning-light"
                                      }
                                    >
                                      <ShieldCheckIcon aria-hidden="true" />
                                      {t(`approval.status${toKey(changeDetail.approvalStatus)}`, changeDetail.approvalStatus)}
                                    </Badge>
                                  ) : change.approvalId && !changeDetail ? (
                                    <Skeleton className="h-5 w-20 rounded-full" />
                                  ) : (
                                    <Badge variant="secondary">
                                      <ShieldOffIcon aria-hidden="true" />
                                      {t("itsm.noApproval")}
                                    </Badge>
                                  )
                                }
                              />
                              <Separator />
                              {textRow("outcome", t("itsm.fieldOutcome"))}
                              <Separator />
                            </>
                          ) : (
                            <>
                              <EditableDetailRow
                                label={t("itsm.fieldPriority")}
                                {...rowProps("priority")}
                                display={<PriorityBadge priority={isProblem(item) ? item.priority : "P3"} t={t} />}
                                renderEdit={
                                  canWrite
                                    ? (active) => (
                                        <SelectEditor
                                          id="itsm-detail-priority"
                                          value={draft.priority}
                                          options={PRIORITIES}
                                          disabled={!active}
                                          renderValue={(value) => <PriorityBadge priority={value} t={t} />}
                                          onValueChange={(value) => set("priority", value)}
                                        />
                                      )
                                    : undefined
                                }
                              />
                              <Separator />
                              {textRow("rootCause", t("itsm.fieldRootCause"), t("itsm.rootCausePlaceholder"))}
                              <Separator />
                              {textRow("workaround", t("itsm.fieldWorkaround"))}
                              <Separator />
                              {problemDetail && problemDetail.changes.length > 0 ? (
                                <>
                                  <EditableDetailRow
                                    label={t("itsm.tabChanges")}
                                    align="start"
                                    display={
                                      <span className="flex min-h-8 min-w-0 flex-wrap items-center gap-1.5 py-1">
                                        {problemDetail.changes.map((c) => (
                                          <Badge key={c.id} variant="outline" className="font-mono" title={c.title}>
                                            {c.changeNumber}
                                          </Badge>
                                        ))}
                                      </span>
                                    }
                                  />
                                  <Separator />
                                </>
                              ) : null}
                            </>
                          )}

                          <EditableDetailRow
                            label={t("itsm.relatedTickets")}
                            align="start"
                            {...rowProps("ticketIds")}
                            display={<TicketLinks refs={refs} ids={item.ticketIds} none={none} />}
                            renderEdit={
                              canWrite
                                ? (active) => (
                                    <TicketPicker
                                      selected={draft.ticketIds}
                                      refs={refs}
                                      disabled={!active}
                                      onChange={(ids) => set("ticketIds", ids)}
                                    />
                                  )
                                : undefined
                            }
                          />
                          <Separator />

                          <EditableDetailRow
                            label={t("detail.creator")}
                            display={<DetailValue>{item.createdByName ?? t("detail.system")}</DetailValue>}
                          />
                          <Separator />
                          <EditableDetailRow
                            label={t("tickets.fieldCreated")}
                            display={
                              <DetailValue icon={<ClockIcon className="size-4" aria-hidden="true" />}>
                                {formatDateTime(item.createdAt, dateLocale)}
                              </DetailValue>
                            }
                          />
                          <Separator />
                          <EditableDetailRow
                            label={t("detail.updateTime")}
                            display={
                              <DetailValue icon={<ClockIcon className="size-4" aria-hidden="true" />}>
                                {formatDateTime(item.updatedAt, dateLocale)}
                              </DetailValue>
                            }
                          />
                        </FramePanel>
                      </Frame>
                    </form>
                  </TooltipProvider>
                </div>
              </ScrollArea>
            </div>

            {canWrite ? (
              <div className="flex shrink-0 items-center justify-end gap-2 border-t bg-muted px-5 py-3">
                <Button type="button" disabled={nextStates.length === 0} onClick={() => onTransition(item)}>
                  <PencilIcon className="size-4" aria-hidden="true" />
                  {t("itsm.moveTo")}
                </Button>
              </div>
            ) : null}
    </>
  )
}
