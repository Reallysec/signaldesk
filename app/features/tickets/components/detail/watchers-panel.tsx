// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 关注人面板：旧页 watchers-section.tsx 的移植。自己关注 / 取消关注一键，
 * 拉别人进来走下拉加「添加」，每行可移除。
 */

import { useState } from "react"
import { EyeIcon, EyeOffIcon, XIcon } from "lucide-react"
import { toast } from "sonner"

import { useLanguage } from "@/context/language-provider"
import { Button } from "@/components/ui/button"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Skeleton } from "@/components/ui/skeleton"

import {
  useAddWatcher,
  useAssignableUsers,
  useRemoveWatcher,
  useWatchers,
} from "../../api"
import { PanelEmpty, Section } from "./section"

export function WatchersPanel({
  ticketId,
  currentUserId,
  frame,
}: {
  ticketId: string
  currentUserId: string | null
  /** 详情页用：渲染成 Frame 卡片 */
  frame?: boolean
}) {
  const { t } = useLanguage()
  const { data: watchers, isLoading, error } = useWatchers(ticketId)
  const { data: users = [] } = useAssignableUsers()
  const addWatcher = useAddWatcher(ticketId)
  const removeWatcher = useRemoveWatcher(ticketId)
  const [picked, setPicked] = useState("")

  const list = watchers ?? []
  const watching = currentUserId ? list.some((w) => w.userId === currentUserId) : false
  const candidates = users.filter((u) => !list.some((w) => w.userId === u.id))

  function add(userId: string) {
    addWatcher.mutate(userId, {
      onSuccess: () => {
        toast.success(t("watcher.added"))
        setPicked("")
      },
      onError: (e) => toast.error(e instanceof Error ? e.message : t("common.saveFailed")),
    })
  }

  function remove(userId: string) {
    removeWatcher.mutate(userId, {
      onSuccess: () => toast.success(t("watcher.removed")),
      onError: (e) => toast.error(e instanceof Error ? e.message : t("common.saveFailed")),
    })
  }

  const selfAction = currentUserId ? (
    <Button
      type="button"
      size="default"
      variant="outline"
      disabled={addWatcher.isPending || removeWatcher.isPending}
      onClick={() => (watching ? remove(currentUserId) : add(currentUserId))}
    >
      {watching ? <EyeOffIcon aria-hidden /> : <EyeIcon aria-hidden />}
      {watching ? t("watcher.unwatch") : t("watcher.watch")}
    </Button>
  ) : null

  return (
    <Section frame={frame} label={`${t("watcher.title")} (${list.length})`} action={selfAction}>
      {error ? (
        <p className="text-sm text-destructive">{t("watcher.loadError")}</p>
      ) : isLoading ? (
        <Skeleton className="h-8 w-full" />
      ) : list.length === 0 ? (
        <PanelEmpty>{t("watcher.empty")}</PanelEmpty>
      ) : (
        <ul className="flex flex-col gap-1">
          {list.map((w) => (
            <li key={w.id} className="flex items-center justify-between gap-2 text-sm">
              <div className="min-w-0">
                <span className="font-medium">{w.user.name}</span>
                <span className="ms-2 text-xs text-muted-foreground">{w.user.email}</span>
                {w.addedById === w.userId ? (
                  <span className="ms-2 text-xs text-muted-foreground">
                    {t("watcher.addedBySelf")}
                  </span>
                ) : null}
              </div>
              <Button
                type="button"
                size="icon"
                variant="ghost"
                className="size-7 shrink-0"
                aria-label={t("watcher.remove")}
                onClick={() => remove(w.userId)}
              >
                <XIcon aria-hidden />
              </Button>
            </li>
          ))}
        </ul>
      )}

      <div className="flex items-center gap-2">
        <Select value={picked} onValueChange={(next) => setPicked(next ?? "")}>
          <SelectTrigger className="flex-1">
            <SelectValue placeholder={t("watcher.selectUser")}>
              {picked ? (users.find((u) => u.id === picked)?.name ?? picked) : null}
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            {candidates.map((u) => (
              <SelectItem key={u.id} value={u.id}>
                {u.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Button
          type="button"
          size="default"
          variant="outline"
          disabled={!picked || addWatcher.isPending}
          onClick={() => add(picked)}
        >
          {t("watcher.add")}
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">{t("watcher.hint")}</p>
    </Section>
  )
}
