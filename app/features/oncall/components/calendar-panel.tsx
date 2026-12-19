// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 值班日历：选一张表，按层画从今天 0 点起 14 天的值班条（覆盖段另色，已过去的部分置灰），下面是覆盖列表与「顶班」入口。
 *
 * 条带按真实时刻等比铺开（不是按格子）：12 小时两班倒、夏令时那天 23 / 25 小时的班都按实际长度显示。
 * 时间按界面显示时区（DISPLAY_TIMEZONE）标注；值班表自己的时区写在标题旁。
 */

import { useMemo, useState, type FormEvent } from "react"
import { toast } from "sonner"
import { PlusIcon, Trash2Icon } from "lucide-react"

import { Badge } from "@/components/reui/badge"
import { Frame, FrameHeader, FramePanel, FrameTitle } from "@/components/reui/frame"
import { Button } from "@/components/ui/button"
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Skeleton } from "@/components/ui/skeleton"
import { Textarea } from "@/components/ui/textarea"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { useLanguage } from "@/context/language-provider"
import { DateTimeText, DISPLAY_TIMEZONE, formatDateTime, formatShortDate, fromLocalInput, toLocalInput, useDateLocale } from "@/features/shared/date-time"
import { HelpTip } from "@/features/shared/help-tip"
import { useFormErrors } from "@/features/shared/use-form-errors"
import { DeleteConfirm, EditorSheet } from "@/features/settings/components/settings-dialogs"
import { useAssignableUsers } from "@/features/tickets/api"
import { cn } from "@/lib/utils"

import {
  useCalendar,
  useCreateOverride,
  useDeleteOverride,
  useOverrides,
  type CalendarSegment,
  type OnCallOverride,
  type OnCallSchedule,
} from "../api"
import { levelLabel, pastFraction } from "../labels"

const DAYS = 14
const DAY_MS = 86_400_000

/** 每人一种底色（按参与者在可选色里轮），覆盖段统一用 info 色描边，看得出是临时顶班 */
const PALETTE = ["bg-primary/15", "bg-success/15", "bg-warning/20", "bg-info/15", "bg-focus/15", "bg-destructive/10"]

export function CalendarPanel({
  schedules,
  currentUserId,
  canManage,
}: {
  schedules: OnCallSchedule[]
  currentUserId?: string
  canManage: boolean
}) {
  const { t, language } = useLanguage()
  const [picked, setPicked] = useState<string | null>(null)
  const scheduleId = picked ?? schedules[0]?.id ?? null
  const schedule = schedules.find((s) => s.id === scheduleId) ?? null

  // 起点取今天 0 点并定住：每次渲染都算一个新的 from，缓存键会跟着抖
  const [from] = useState(() => {
    const d = new Date()
    d.setHours(0, 0, 0, 0)
    return d.toISOString()
  })
  const to = useMemo(() => new Date(new Date(from).getTime() + DAYS * DAY_MS).toISOString(), [from])
  // 「此刻」竖线的位置：挂载时取一次，刷新数据时不跟着动也无妨（精度是天级的条带）
  const [nowMs] = useState(() => Date.now())
  const { data, isLoading } = useCalendar(scheduleId, from, to)
  const [overrideOpen, setOverrideOpen] = useState(false)

  const colorOf = useMemo(() => {
    const ids = [...new Set((data?.segments ?? []).map((s) => s.userId).filter(Boolean) as string[])]
    return (id: string | null) => (id ? PALETTE[ids.indexOf(id) % PALETTE.length] : "bg-muted")
  }, [data])

  const start = new Date(from).getTime()
  const span = DAYS * DAY_MS

  return (
    <Frame dense>
      <FrameHeader className="flex-row flex-wrap items-center justify-between gap-3 pb-[calc(var(--frame-panel-header-py)+2px)]">
        <FrameTitle className="flex items-center gap-2 text-balance">
          {t("oncall.calendar.title")}
          <HelpTip label={t("oncall.calendar.title")} text={t("oncall.calendar.desc", DISPLAY_TIMEZONE)} />
          {schedule ? <Badge variant="outline">{schedule.timezone}</Badge> : null}
        </FrameTitle>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {schedules.length > 1 ? (
            <Select value={scheduleId ?? ""} onValueChange={(v) => v && setPicked(v)}>
              <SelectTrigger className="h-8 w-48" aria-label={t("oncall.calendar.pickSchedule")}>
                <SelectValue>{schedule?.name ?? "—"}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                {schedules.map((s) => (
                  <SelectItem key={s.id} value={s.id}>
                    {s.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : null}
          {schedule && schedule.layers.length > 0 ? (
            <Button type="button" variant="outline" size="sm" onClick={() => setOverrideOpen(true)}>
              <PlusIcon aria-hidden="true" />
              {t("oncall.override.new")}
            </Button>
          ) : null}
        </div>
      </FrameHeader>
      <FramePanel className="flex flex-col gap-4">
        {!schedule ? (
          <p className="text-sm text-muted-foreground">{t("oncall.now.empty")}</p>
        ) : isLoading || !data ? (
          <Skeleton className="h-16 w-full" />
        ) : (
          <div className="flex flex-col gap-3 overflow-x-auto">
            {/* 日期刻度 */}
            <div className="relative ms-16 h-4 min-w-[42rem] text-[0.65rem] text-muted-foreground">
              {Array.from({ length: DAYS }, (_, i) => (
                <span key={i} className="absolute top-0" style={{ left: `${(i / DAYS) * 100}%` }}>
                  {formatShortDate(start + i * DAY_MS, language)}
                </span>
              ))}
            </div>
            {data.layers.map((layer) => (
              <div key={layer.id} className="flex min-w-[46rem] items-center gap-2">
                <span className="w-14 shrink-0 truncate text-xs text-muted-foreground" title={layer.name}>
                  {levelLabel(layer.level, t)}
                </span>
                <div className="relative h-8 flex-1 overflow-hidden rounded-md border bg-muted/40">
                  {data.segments
                    .filter((s) => s.layerId === layer.id)
                    .map((s, i) => (
                      <Segment key={`${s.start}-${i}`} seg={s} left={(new Date(s.start).getTime() - start) / span} width={(new Date(s.end).getTime() - new Date(s.start).getTime()) / span} color={colorOf(s.userId)} />
                    ))}
                  {/* 今天已过去的部分盖一层灰（不挡悬停提示） */}
                  <span className="pointer-events-none absolute inset-y-0 left-0 bg-background/60" style={{ width: `${pastFraction(nowMs, start, span) * 100}%` }} aria-hidden="true" />
                  {/* 此刻 */}
                  <span className="absolute inset-y-0 w-px bg-destructive" style={{ left: `${((nowMs - start) / span) * 100}%` }} aria-hidden="true" />
                </div>
              </div>
            ))}
          </div>
        )}

        {schedule ? <OverridesList schedule={schedule} currentUserId={currentUserId} canManage={canManage} /> : null}
      </FramePanel>

      {schedule ? (
        <OverrideSheet open={overrideOpen} onOpenChange={setOverrideOpen} schedule={schedule} currentUserId={currentUserId} canManage={canManage} />
      ) : null}
    </Frame>
  )
}

function Segment({ seg, left, width, color }: { seg: CalendarSegment; left: number; width: number; color: string }) {
  const { t } = useLanguage()
  const dateLocale = useDateLocale()
  const label = seg.userName ?? t("oncall.now.nobody")
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <div
            className={cn(
              "absolute inset-y-0 flex items-center overflow-hidden border-e border-background px-1.5 text-xs whitespace-nowrap text-foreground",
              color,
              seg.source === "OVERRIDE" && "ring-1 ring-info ring-inset"
            )}
            style={{ left: `${left * 100}%`, width: `${width * 100}%` }}
          >
            {width > 0.03 ? label : null}
          </div>
        }
      />
      <TooltipContent>
        {label}
        {seg.source === "OVERRIDE" ? ` · ${t("oncall.override.badge")}` : ""}
        <br />
        {formatDateTime(seg.start, dateLocale)} – {formatDateTime(seg.end, dateLocale)}
      </TooltipContent>
    </Tooltip>
  )
}

function OverridesList({ schedule, currentUserId, canManage }: { schedule: OnCallSchedule; currentUserId?: string; canManage: boolean }) {
  const { t } = useLanguage()
  const { data: overrides = [] } = useOverrides(schedule.id)
  const remove = useDeleteOverride()
  const [target, setTarget] = useState<OnCallOverride | null>(null)
  const layerName = new Map(schedule.layers.map((l) => [l.id, levelLabel(l.level, t)]))
  if (overrides.length === 0) return null
  return (
    <div className="flex flex-col gap-2 border-t pt-3">
      <span className="text-xs font-medium tracking-wide text-muted-foreground uppercase">{t("oncall.override.title")}</span>
      <ul className="flex flex-col gap-1.5">
        {overrides.map((o) => (
          <li key={o.id} className="flex flex-wrap items-center justify-between gap-2 text-sm">
            <span className="flex flex-wrap items-center gap-2">
              <Badge variant="info-light" size="sm">
                {layerName.get(o.layerId) ?? o.layerId}
              </Badge>
              <span className="font-medium text-foreground">{o.userName ?? o.userId}</span>
              <span className="text-xs text-muted-foreground">
                <DateTimeText value={o.startsAt} /> – <DateTimeText value={o.endsAt} />
              </span>
              {o.reason ? <span className="text-xs text-muted-foreground">· {o.reason}</span> : null}
            </span>
            {canManage || o.createdById === currentUserId ? (
              <Button type="button" variant="ghost" size="icon" aria-label={t("common.delete")} onClick={() => setTarget(o)}>
                <Trash2Icon aria-hidden="true" />
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
      <DeleteConfirm
        name={target ? (target.userName ?? target.userId) : null}
        description={target ? t("oncall.override.deleteDesc") : null}
        pending={remove.isPending}
        onOpenChange={(next) => {
          if (!next) setTarget(null)
        }}
        onConfirm={() => {
          if (!target) return
          remove.mutate(target.id, {
            onSuccess: () => {
              toast.success(t("common.deleted"))
              setTarget(null)
            },
            onError: (e) => toast.error(e instanceof Error ? e.message : t("common.deleteFailed")),
          })
        }}
      />
    </div>
  )
}

/** 覆盖 / 顶班。分析员只能把自己填成值班人（后端同样校验），管理层可以任意指定 */
function OverrideSheet({
  open,
  onOpenChange,
  schedule,
  currentUserId,
  canManage,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  schedule: OnCallSchedule
  currentUserId?: string
  canManage: boolean
}) {
  const { t } = useLanguage()
  const create = useCreateOverride()
  const { data: users = [] } = useAssignableUsers()
  const { errors, validate, clearError, resetErrors } = useFormErrors()
  const [layerId, setLayerId] = useState("")
  const [userId, setUserId] = useState("")
  const [startsAt, setStartsAt] = useState("")
  const [endsAt, setEndsAt] = useState("")
  const [reason, setReason] = useState("")
  const [loaded, setLoaded] = useState(false)
  if (open && !loaded) {
    setLoaded(true)
    setLayerId(schedule.layers[0]?.id ?? "")
    setUserId(currentUserId ?? "")
    const now = new Date()
    setStartsAt(toLocalInput(now.toISOString()))
    setEndsAt(toLocalInput(new Date(now.getTime() + 4 * 3600_000).toISOString()))
    setReason("")
    resetErrors()
  }
  const userName = new Map(users.map((u) => [u.id, u.name]))
  const layer = schedule.layers.find((l) => l.id === layerId)

  const rules = {
    "ov-user": () => (userId ? undefined : t("validation.required")),
    "ov-end": () => (startsAt && endsAt && endsAt > startsAt ? undefined : t("alertPolicy.window.endBeforeStart")),
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!validate(rules) || create.isPending) return
    create.mutate(
      { scheduleId: schedule.id, layerId, userId, startsAt: fromLocalInput(startsAt), endsAt: fromLocalInput(endsAt), reason: reason.trim() || null },
      {
        onSuccess: () => {
          toast.success(t("common.updated"))
          setLoaded(false)
          onOpenChange(false)
        },
        onError: (e) => toast.error(e instanceof Error ? e.message : String(e)),
      }
    )
  }

  return (
    <EditorSheet
      open={open}
      onOpenChange={(next) => {
        if (!next) setLoaded(false)
        onOpenChange(next)
      }}
      title={t("oncall.override.new")}
      description={t("oncall.override.desc")}
      formId="oncall-override-form"
      onSubmit={handleSubmit}
      pending={create.isPending}
    >
      <Field className="gap-1.5">
        <FieldLabel htmlFor="ov-layer">{t("oncall.override.layer")}</FieldLabel>
        <Select value={layerId} onValueChange={(v) => v && setLayerId(v)}>
          <SelectTrigger id="ov-layer">
            <SelectValue>{layer ? `${levelLabel(layer.level, t)} · ${layer.name}` : "—"}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            {schedule.layers.map((l) => (
              <SelectItem key={l.id} value={l.id}>
                {levelLabel(l.level, t)} · {l.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>
      <Field className="gap-1.5">
        <FieldLabel htmlFor="ov-user">{t("oncall.override.user")}</FieldLabel>
        <Select
          value={userId}
          disabled={!canManage}
          onValueChange={(v) => {
            if (!v) return
            setUserId(v)
            clearError("ov-user")
          }}
        >
          <SelectTrigger id="ov-user" aria-invalid={Boolean(errors["ov-user"])}>
            <SelectValue>{userName.get(userId) ?? "—"}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            {users.map((u) => (
              <SelectItem key={u.id} value={u.id}>
                {u.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <FieldError>{errors["ov-user"]}</FieldError>
        {!canManage ? <FieldDescription className="m-0">{t("oncall.override.selfOnly")}</FieldDescription> : null}
      </Field>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field className="gap-1.5">
          <FieldLabel htmlFor="ov-start">{t("alertPolicy.window.fieldStartsAt")}</FieldLabel>
          <Input id="ov-start" type="datetime-local" value={startsAt} onChange={(e) => setStartsAt(e.target.value)} />
        </Field>
        <Field className="gap-1.5">
          <FieldLabel htmlFor="ov-end">{t("alertPolicy.window.fieldEndsAt")}</FieldLabel>
          <Input
            id="ov-end"
            type="datetime-local"
            value={endsAt}
            aria-invalid={Boolean(errors["ov-end"])}
            onChange={(e) => {
              setEndsAt(e.target.value)
              clearError("ov-end")
            }}
          />
          <FieldError>{errors["ov-end"]}</FieldError>
        </Field>
      </div>
      <FieldDescription className="m-0">{t("alertPolicy.window.timeHint", DISPLAY_TIMEZONE)}</FieldDescription>
      <Field className="gap-1.5">
        <FieldLabel htmlFor="ov-reason">{t("oncall.override.reason")}</FieldLabel>
        <Textarea id="ov-reason" rows={2} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />
      </Field>
    </EditorSheet>
  )
}
