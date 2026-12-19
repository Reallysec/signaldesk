// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 处置剧本：旧页 playbook-section.tsx 的移植。未套用时选一个已发布剧本套用；
 * 套用后步骤变成可勾选清单加进度条，步骤是套用时的快照（见后端注释）。
 * 外壳换成 solution-agents-3 的 `Frame stacked spacing="sm"`。
 */

import { useState } from "react"
import { BookOpenIcon, ListChecksIcon, PlusIcon, XIcon } from "lucide-react"
import { toast } from "sonner"

import { useLanguage } from "@/context/language-provider"
import { cn } from "@/lib/utils"
import {
  Frame,
  FrameDescription,
  FrameHeader,
  FramePanel,
  FrameTitle,
} from "@/components/reui/frame"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"

import {
  useApplyPlaybook,
  usePublishedPlaybooks,
  useRemovePlaybook,
  useTogglePlaybookStep,
  type PlaybookRun,
} from "../../api"

export function PlaybookFrame({ ticketId, run }: { ticketId: string; run?: PlaybookRun }) {
  const { t } = useLanguage()
  const [picking, setPicking] = useState(false)
  const [confirmRemove, setConfirmRemove] = useState(false)
  const { data: playbooks = [] } = usePublishedPlaybooks(picking && !run)
  const apply = useApplyPlaybook(ticketId)
  const toggle = useTogglePlaybookStep(ticketId)
  const remove = useRemovePlaybook(ticketId)

  const doneCount = run ? run.steps.filter((s) => s.done).length : 0
  const pct = run && run.steps.length ? Math.round((doneCount / run.steps.length) * 100) : 0

  return (
    <Frame stacked spacing="sm" className="w-full">
      <FrameHeader className="flex-row items-center justify-between gap-2">
        <div className="flex min-w-0 flex-col gap-0.5">
          <FrameTitle className="flex items-center gap-2">
            {run ? (
              <BookOpenIcon className="size-4 text-muted-foreground" aria-hidden />
            ) : (
              <ListChecksIcon className="size-4 text-muted-foreground" aria-hidden />
            )}
            {run ? run.title : t("pb.sectionTitle")}
          </FrameTitle>
          {run ? (
            <FrameDescription className="hidden truncate sm:block">
              {t("pb.progress")}: {doneCount}/{run.steps.length} · {pct}%
              {run.appliedByName ? ` · ${t("pb.appliedBy")}: ${run.appliedByName}` : ""}
            </FrameDescription>
          ) : null}
        </div>
        {run ? (
          <Button
            type="button"
            size="default"
            variant="ghost"
            className="text-muted-foreground"
            onClick={() => setConfirmRemove(true)}
          >
            {t("pb.remove")}
          </Button>
        ) : !picking ? (
          <Button type="button" size="default" variant="outline" onClick={() => setPicking(true)}>
            <PlusIcon aria-hidden />
            {t("pb.applyBtn")}
          </Button>
        ) : null}
      </FrameHeader>

      <FramePanel className="flex flex-col gap-3">
        {!run ? (
          picking ? (
            <div className="flex items-center gap-2">
              <Select
                onValueChange={(value) => {
                  if (typeof value !== "string" || !value) return
                  apply.mutate(value, {
                    onSuccess: () => {
                      toast.success(t("pb.appliedToast"))
                      setPicking(false)
                    },
                    onError: (e) =>
                      toast.error(e instanceof Error ? e.message : t("common.saveFailed")),
                  })
                }}
              >
                <SelectTrigger className="flex-1">
                  <SelectValue placeholder={t("pb.selectPlaceholder")} />
                </SelectTrigger>
                <SelectContent>
                  {playbooks.length === 0 ? (
                    <div className="px-2 py-1.5 text-xs text-muted-foreground">
                      {t("pb.noPublished")}
                    </div>
                  ) : (
                    playbooks.map((p) => (
                      <SelectItem key={p.id} value={p.id}>
                        {p.title} · {p.steps?.length ?? 0} {t("pb.stepsUnit")}
                      </SelectItem>
                    ))
                  )}
                </SelectContent>
              </Select>
              <Button
                type="button"
                size="icon"
                variant="ghost"
                aria-label={t("common.cancel")}
                onClick={() => setPicking(false)}
              >
                <XIcon aria-hidden />
              </Button>
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">{t("pb.notApplied", "尚未套用剧本")}</p>
          )
        ) : (
          <>
            <div className="h-1.5 overflow-hidden rounded-full bg-muted">
              <div className="h-full rounded-full bg-primary transition-all" style={{ width: `${pct}%` }} />
            </div>
            <ol className="flex flex-col gap-2">
              {run.steps.map((step, index) => (
                <li key={index} className="flex gap-2">
                  <Checkbox
                    id={`playbook-step-${index}`}
                    checked={step.done}
                    className="mt-0.5"
                    disabled={toggle.isPending}
                    onCheckedChange={(checked) =>
                      toggle.mutate(
                        { index, done: checked === true },
                        {
                          onError: (e) =>
                            toast.error(e instanceof Error ? e.message : t("common.saveFailed")),
                        }
                      )
                    }
                  />
                  <label htmlFor={`playbook-step-${index}`} className="min-w-0 flex-1 cursor-pointer">
                    <p className={cn("text-sm", step.done && "text-muted-foreground line-through")}>
                      {index + 1}. {step.title}
                    </p>
                    {step.description ? (
                      <p className="text-xs whitespace-pre-wrap text-muted-foreground">
                        {step.description}
                      </p>
                    ) : null}
                  </label>
                </li>
              ))}
            </ol>
          </>
        )}
      </FramePanel>

      <AlertDialog open={confirmRemove} onOpenChange={setConfirmRemove}>
        <AlertDialogContent size="sm">
          <AlertDialogHeader>
            <AlertDialogTitle>{t("common.deleteTitle")}</AlertDialogTitle>
            <AlertDialogDescription>
              {run ? t("common.deleteConfirmName", run.title) : null}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={remove.isPending}
              onClick={() =>
                remove.mutate(undefined, {
                  onSuccess: () => {
                    toast.success(t("pb.removedToast"))
                    setConfirmRemove(false)
                  },
                  onError: (e) =>
                    toast.error(e instanceof Error ? e.message : t("common.deleteFailed")),
                })
              }
            >
              {t("pb.remove")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Frame>
  )
}
