// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * Ported from ReUI block `solution-agents-3`.
 * Source: https://reui.io/r/base-nova/solution-agents-3.json (components/run-facts.tsx)
 * Preview: https://reui.io/preview/base/solution-agents-3
 *
 * The block's Run Settings: a `Frame stacked spacing="sm"` whose panel is a
 * stack of `EditableDetailRow`s separated by `Separator`, each row editing in
 * place with a Select / Input and saving on the check button. Classes and the
 * draft / editing / saving row model are the block's.
 *
 * 数据换成工单属性，旧页「编辑」「指派」两个弹窗就是这几行：
 *   Status        -> 状态（只列状态机允许的目标，走 PATCH /status）
 *   Priority      -> 优先级
 *   Owners        -> 处理人（单选，可清空为未分配）
 *   Retry Policy  -> 分类（文本）
 *   Max Retries / On Failure -> 删，没有对应字段
 *   Started / Last Activity -> 层级、来源、SLA、客户、创建人、创建于、更新于（只读）
 * 保存走真实 mutation，block 里那个 1.8 秒的 setTimeout 模拟自然不要了。
 */

import { useState, type FormEvent, type ReactNode } from "react"
import {
  ClockIcon,
  FlagIcon,
  LayersIcon,
  TagIcon,
  UserIcon,
  ZapIcon,
} from "lucide-react"
import { toast } from "sonner"

import { useLanguage } from "@/context/language-provider"
import { cn } from "@/lib/utils"
import { Badge } from "@/components/reui/badge"
import { HelpTip } from "@/features/shared/help-tip"
import {
  Frame,
  FrameHeader,
  FramePanel,
  FrameTitle,
} from "@/components/reui/frame"
import { Avatar, AvatarFallback } from "@/components/ui/avatar"
import { AvatarImage } from "@/features/shared/avatar-image"
import { InputGroupAddon, InputGroupInput, InputGroupText } from "@/components/ui/input-group"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Separator } from "@/components/ui/separator"
import { TooltipProvider } from "@/components/ui/tooltip"
import { formatDateTime, useDateLocale } from "@/features/shared/date-time"

import {
  needsClosure,
  useAssignableUsers,
  useUpdateTicket,
  useUpdateTicketStatus,
  VALID_TRANSITIONS,
  type AssignableUser,
  type TicketDetail,
  type TicketPriority,
  type TicketStatus,
} from "../../api"
import { TicketPriorityBadge, TicketStatusBadge } from "../ticket-columns"
import { useClosureGate } from "../close-ticket-dialog"
import { EditableDetailRow } from "./editable-detail-row"
import { blankToNull } from "../../../../../server/lib/blank-to-null"

const PRIORITIES: TicketPriority[] = ["P1", "P2", "P3", "P4"]
const UNASSIGNED = "__unassigned__"

type EditableRowId = "status" | "priority" | "assigneeId" | "category"

interface Draft {
  status: TicketStatus
  priority: TicketPriority
  assigneeId: string
  category: string
}

function draftFrom(ticket: TicketDetail): Draft {
  return {
    status: ticket.status,
    priority: ticket.priority,
    assigneeId: ticket.assigneeId ?? UNASSIGNED,
    category: ticket.category ?? "",
  }
}

function DetailValue({
  icon,
  children,
  className,
}: {
  icon?: ReactNode
  children: ReactNode
  className?: string
}) {
  return (
    <span
      className={cn(
        "text-foreground flex min-h-8 min-w-0 items-center gap-2 text-sm font-medium",
        className
      )}
    >
      {icon ? (
        <span className="text-muted-foreground flex shrink-0 items-center">{icon}</span>
      ) : null}
      <span className="min-w-0 truncate">{children}</span>
    </span>
  )
}

function AssigneeValue({ user, none }: { user: AssignableUser | null; none: string }) {
  if (!user) {
    return (
      <DetailValue icon={<UserIcon className="size-4" aria-hidden="true" />}>
        <span className="text-muted-foreground">{none}</span>
      </DetailValue>
    )
  }
  return (
    <span className="flex min-h-8 min-w-0 items-center gap-2 text-sm font-medium">
      <Avatar className="size-5">
        <AvatarImage src={user.avatar ?? ""} alt="" />
        <AvatarFallback className="text-[9px]">{user.name.slice(0, 2)}</AvatarFallback>
      </Avatar>
      <span className="min-w-0 truncate">{user.name}</span>
    </span>
  )
}

function SelectEditor<TValue extends string>({
  id,
  value,
  options,
  disabled,
  renderValue,
  renderOption,
  onValueChange,
}: {
  id: string
  value: TValue
  options: TValue[]
  disabled: boolean
  renderValue: (value: TValue) => ReactNode
  renderOption?: (value: TValue) => ReactNode
  onValueChange: (value: TValue) => void
}) {
  return (
    <Select
      value={value}
      disabled={disabled}
      onValueChange={(nextValue) => nextValue && onValueChange(nextValue as TValue)}
    >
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
              {renderOption ? renderOption(option) : renderValue(option)}
            </SelectItem>
          ))}
        </SelectGroup>
      </SelectContent>
    </Select>
  )
}

export function TicketFacts({ ticket }: { ticket: TicketDetail }) {
  const { t} = useLanguage()
  const dateLocale = useDateLocale()
  const { data: users = [] } = useAssignableUsers()
  const updateTicket = useUpdateTicket()
  const updateStatus = useUpdateTicketStatus()
  const closureGate = useClosureGate()

  const [draft, setDraft] = useState<Draft>(() => draftFrom(ticket))
  const [editingRows, setEditingRows] = useState<EditableRowId[]>([])
  const [savingRow, setSavingRow] = useState<EditableRowId | null>(null)
  const isSaving = savingRow !== null

  const assignee = users.find((u) => u.id === ticket.assigneeId) ?? null
  // 当前状态放在第一个，后面是状态机允许去的地方
  const statusOptions: TicketStatus[] = [
    ticket.status,
    ...(VALID_TRANSITIONS[ticket.status] ?? []),
  ]
  const assigneeOptions = [UNASSIGNED, ...users.map((u) => u.id)]

  function beginRowEditing(rowId: EditableRowId) {
    if (isSaving) return
    setDraft((current) => ({ ...current, [rowId]: draftFrom(ticket)[rowId] }))
    setEditingRows((rows) => (rows.includes(rowId) ? rows : [...rows, rowId]))
  }

  function cancelRowEditing(rowId: EditableRowId) {
    if (isSaving) return
    setDraft((current) => ({ ...current, [rowId]: draftFrom(ticket)[rowId] }))
    setEditingRows((rows) => rows.filter((row) => row !== rowId))
  }

  function updateDraft<TKey extends EditableRowId>(key: TKey, value: Draft[TKey]) {
    setDraft((current) => ({ ...current, [key]: value }))
  }

  function saveRowEditing(rowId: EditableRowId) {
    if (isSaving) return
    setSavingRow(rowId)
    const done = () => {
      setEditingRows((rows) => rows.filter((row) => row !== rowId))
      setSavingRow(null)
      toast.success(t("detail.editSuccess"))
    }
    const fail = (error: unknown) => {
      setSavingRow(null)
      toast.error(error instanceof Error ? error.message : t("detail.editFailed"))
    }
    if (rowId === "status") {
      if (draft.status === ticket.status) {
        setEditingRows((rows) => rows.filter((row) => row !== rowId))
        setSavingRow(null)
        return
      }
      // 去 RESOLVED / CLOSED 先弹结案对话框；取消时把行退回非保存态，草稿保留
      closureGate.request(
        { status: draft.status, subject: ticket.ticketNumber, defaultCode: ticket.closureCode },
        (closure) => {
          setSavingRow(rowId)
          updateStatus.mutate(
            { id: ticket.id, status: draft.status, closure },
            { onSuccess: done, onError: fail }
          )
        }
      )
      if (needsClosure(draft.status)) setSavingRow(null)
      return
    }
    const patch =
      rowId === "priority"
        ? { priority: draft.priority }
        : rowId === "assigneeId"
          ? { assigneeId: draft.assigneeId === UNASSIGNED ? null : draft.assigneeId }
          : { category: blankToNull(draft.category) }
    updateTicket.mutate(
      { id: ticket.id, ...patch } as { id: string } & Partial<TicketDetail>,
      { onSuccess: done, onError: fail }
    )
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    // 一次只会有一行在编辑（每行自带保存键），Enter 保存最先打开的那行
    const rowId = editingRows[0]
    if (rowId) saveRowEditing(rowId)
  }

  function getEditableRowProps(rowId: EditableRowId) {
    return {
      editing: editingRows.includes(rowId),
      actionsDisabled: isSaving,
      saving: savingRow === rowId,
      onEdit: () => beginRowEditing(rowId),
      onCancel: () => cancelRowEditing(rowId),
      onSave: () => saveRowEditing(rowId),
    }
  }

  return (
    <TooltipProvider delay={180}>
      <form id="ticket-facts" onSubmit={handleSubmit} className="w-full">
        <Frame stacked spacing="sm" className="group w-full">
          <FrameHeader>
            <div className="flex min-w-0 flex-col gap-0.5">
              <FrameTitle className="flex items-center gap-2">
                {t("detail.facts", "工单属性")}
                <HelpTip
                  label={t("detail.facts", "工单属性")}
                  text={t("detail.factsDesc", "点一行就地修改，改完按对勾保存。")}
                />
              </FrameTitle>
            </div>
          </FrameHeader>

          <FramePanel className="p-0">
            <EditableDetailRow
              label={t("tickets.colStatus")}
              {...getEditableRowProps("status")}
              display={<TicketStatusBadge status={ticket.status} t={t} />}
              renderEdit={(active) => (
                <SelectEditor
                  id="ticket-facts-status"
                  value={draft.status}
                  options={statusOptions}
                  disabled={!active}
                  renderValue={(value) => <TicketStatusBadge status={value} t={t} />}
                  onValueChange={(value) => updateDraft("status", value)}
                />
              )}
            />
            <Separator />

            {/* 结案码只读：随状态一起改（结案对话框），重开时清空 */}
            {ticket.closureCode ? (
              <>
                <EditableDetailRow
                  label={t("closure.code")}
                  display={
                    <span className="flex min-w-0 flex-col gap-0.5 py-1">
                      <span className="text-sm font-medium">{t(`closure.codes.${ticket.closureCode}`)}</span>
                      {ticket.closureNote ? (
                        <span className="text-xs whitespace-pre-wrap text-muted-foreground">{ticket.closureNote}</span>
                      ) : null}
                    </span>
                  }
                />
                <Separator />
              </>
            ) : null}

            <EditableDetailRow
              label={t("tickets.colPriority")}
              {...getEditableRowProps("priority")}
              display={<TicketPriorityBadge priority={ticket.priority} t={t} />}
              renderEdit={(active) => (
                <SelectEditor
                  id="ticket-facts-priority"
                  value={draft.priority}
                  options={PRIORITIES}
                  disabled={!active}
                  renderValue={(value) => <TicketPriorityBadge priority={value} t={t} />}
                  onValueChange={(value) => updateDraft("priority", value)}
                />
              )}
            />
            <Separator />

            <EditableDetailRow
              label={t("tickets.colAssignee")}
              {...getEditableRowProps("assigneeId")}
              display={<AssigneeValue user={assignee} none={t("tickets.unassigned")} />}
              renderEdit={(active) => (
                <SelectEditor
                  id="ticket-facts-assignee"
                  value={draft.assigneeId}
                  options={assigneeOptions}
                  disabled={!active}
                  renderValue={(value) => (
                    <AssigneeValue
                      user={users.find((u) => u.id === value) ?? null}
                      none={t("tickets.unassigned")}
                    />
                  )}
                  onValueChange={(value) => updateDraft("assigneeId", value)}
                />
              )}
            />
            <Separator />

            <EditableDetailRow
              label={t("tickets.colCategory")}
              {...getEditableRowProps("category")}
              display={
                <DetailValue icon={<TagIcon className="size-4" aria-hidden="true" />}>
                  {ticket.category ?? <span className="text-muted-foreground">{t("common.none")}</span>}
                </DetailValue>
              }
              renderEdit={(active) => (
                <>
                  <InputGroupAddon>
                    <InputGroupText>
                      <TagIcon className="text-muted-foreground size-4" aria-hidden="true" />
                    </InputGroupText>
                  </InputGroupAddon>
                  <InputGroupInput
                    id="ticket-facts-category"
                    value={draft.category}
                    disabled={!active}
                    onChange={(event) => updateDraft("category", event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault()
                        saveRowEditing("category")
                      }
                      if (event.key === "Escape") {
                        event.preventDefault()
                        cancelRowEditing("category")
                      }
                    }}
                    className="h-8 min-w-0 bg-transparent text-left text-sm font-medium focus-visible:ring-0!"
                  />
                </>
              )}
            />
            <Separator />

            <EditableDetailRow
              label={t("tickets.fieldLevel")}
              display={
                <DetailValue icon={<LayersIcon className="size-4" aria-hidden="true" />}>
                  {ticket.currentLevel ?? t("common.none")}
                </DetailValue>
              }
            />
            <Separator />

            <EditableDetailRow
              label={t("tickets.fieldSource")}
              display={
                <DetailValue icon={<ZapIcon className="size-4" aria-hidden="true" />}>
                  {t(`source.${ticket.source}`)}
                </DetailValue>
              }
            />
            <Separator />

            <EditableDetailRow
              label={t("tickets.fieldSla")}
              display={
                ticket.slaStatus?.breached ? (
                  <Badge variant="destructive-light">{t("tickets.slaOverdue")}</Badge>
                ) : (
                  <DetailValue icon={<FlagIcon className="size-4" aria-hidden="true" />}>
                    {ticket.slaStatus?.slaRuleName ?? t("common.none")}
                  </DetailValue>
                )
              }
            />
            <Separator />

            <EditableDetailRow
              label={t("tickets.fieldCustomer")}
              display={<DetailValue>{ticket.customerName ?? t("common.none")}</DetailValue>}
            />
            <Separator />

            <EditableDetailRow
              label={t("detail.creator")}
              display={<DetailValue>{ticket.createdBy?.name ?? t("detail.system")}</DetailValue>}
            />
            <Separator />

            <EditableDetailRow
              label={t("tickets.fieldCreated")}
              display={
                <DetailValue icon={<ClockIcon className="size-4" aria-hidden="true" />}>
                  {formatDateTime(ticket.createdAt, dateLocale)}
                </DetailValue>
              }
            />
            <Separator />

            <EditableDetailRow
              label={t("detail.updateTime")}
              display={
                <DetailValue icon={<ClockIcon className="size-4" aria-hidden="true" />}>
                  {formatDateTime(ticket.updatedAt, dateLocale)}
                </DetailValue>
              }
            />
          </FramePanel>
        </Frame>
      </form>
      {closureGate.dialog}
    </TooltipProvider>
  )
}
