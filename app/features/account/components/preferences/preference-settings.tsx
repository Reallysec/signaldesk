// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * Ported from ReUI block `profile-5`.
 * Source: https://reui.io/r/base-nova/profile-5.json (components/profile.tsx)
 * Preview: https://reui.io/preview/base/profile-5
 *
 * Structure verbatim: the heading row with its "Synced" Badge and trailing
 * outline Button, and the two `SettingsSection`s — Daily Briefing (summary card
 * over digest card in a `flex flex-col gap-3`) and Collaboration Alerts. No
 * class string touched. Same shadcn `Card` surface as the Profile and Billing
 * tabs, so the whole /account section reads as one thing.
 *
 * Mechanical
 *   1. `"use client"` stripped — `components.json` has `rsc: false`.
 *   2. `IconPlaceholder` resolved to its `lucide` prop.
 *
 * Behaviour — the block ships "Back to Profile" with no handler.
 *   3. It is a real `Link` to the sibling tab, matching the Billing tab's.
 *
 * The block has no save control, so every toggle saves as it changes: one
 * PATCH /api/auth/me carrying the two column switches (emailNotifications /
 * pushNotifications) plus the whole preferences.notifications object (digest
 * and the per-row matrix), debounced so a burst of clicks is one request.
 * 旧页 src/features/settings/notifications 只有邮件 / 推送两个 Switch，对应表头
 * 的两个列开关。
 *
 * Width: the block caps its own panel because it ships as a standalone demo
 * page. Design decision: full width here, like the other six pages
 * in this app.

 * Design decision: page and section titles one step down from what
 * the block ships (text-xl -> text-lg for the page title, text-base ->
 * text-sm for a section). Each block sizes for a standalone demo page;
 * inside this app they sit under a tab bar in a fixed content column.
 */

import { useEffect, useRef, useState } from "react"
import { Link, useRouter } from "@tanstack/react-router"
import { toast } from "sonner"
import { Badge } from "@/components/reui/badge"

import { Button } from "@/components/ui/button"
import { TooltipProvider } from "@/components/ui/tooltip"
import {
  NotificationMatrixCard,
  type MatrixState,
} from "./notification-matrix-card"
import { SettingsSection } from "./settings-section"
import { WorkspaceCard, workspacePrefsFrom, type WorkspacePrefs } from "./workspace-card"
import type { NotificationChannelId } from "./data"
import { useLanguage } from "@/context/language-provider"
import { ArrowLeftIcon } from "lucide-react"
import { useQueryClient } from "@tanstack/react-query"
import { accountKeys, updateMe, useMe, type Me } from "../../api"

interface PrefsState {
  channels: Record<NotificationChannelId, boolean>
  matrix: MatrixState
  workspace: WorkspacePrefs
}

function fromMe(me: Me): PrefsState {
  const notif = me.preferences.notifications ?? {}
  return {
    channels: {
      email: me.emailNotifications ?? true,
      inApp: me.pushNotifications ?? true,
    },
    matrix: notif.matrix ?? {},
    workspace: workspacePrefsFrom(me.preferences.workspace),
  }
}

const SAVE_DELAY_MS = 600

export function PreferenceSettings({ initialMe }: { initialMe: Me }) {
  const { data: me = initialMe } = useMe(initialMe)
  const { t } = useLanguage()
  const [state, setState] = useState<PrefsState>(() => fromMe(initialMe))
  const [synced, setSynced] = useState(true)
  const queryClient = useQueryClient()
  const router = useRouter()
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  // 防抖窗口内还没发出去的那次保存；卸载时直接发掉，改动不能因为用户点快了就丢
  const pendingSave = useRef<(() => Promise<void>) | null>(null)

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current)
      // 卸载时静默 flush：请求照发，但不在别的页面上弹 toast
      void pendingSave.current?.().catch(() => {})
      pendingSave.current = null
    },
    []
  )

  function commit(next: PrefsState) {
    setState(next)
    setSynced(false)
    if (timer.current) clearTimeout(timer.current)
    const save = async () => {
      pendingSave.current = null
      await updateMe({
        emailNotifications: next.channels.email,
        pushNotifications: next.channels.inApp,
        preferences: {
          ...me.preferences,
          notifications: {
            ...me.preferences.notifications,
            matrix: next.matrix,
          },
          workspace: next.workspace,
        },
      })
      void queryClient.invalidateQueries({ queryKey: accountKeys.me })
      // 快捷键开关与拼写检查从 /_app loader 的 user 读，得让路由重拉 /me
      await router.invalidate()
    }
    pendingSave.current = save
    timer.current = setTimeout(async () => {
      try {
        await save()
        setSynced(true)
      } catch (error) {
        toast.error((error as Error).message)
      }
    }, SAVE_DELAY_MS)
  }

  return (
    <TooltipProvider delay={200}>
      {/* Heading */}
      <div className="flex w-full flex-col gap-7">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex max-w-xl flex-col gap-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-lg font-semibold tracking-tight">
                {t("settings.notif.title")}
              </h1>
              <Badge
                size="default"
                variant={synced ? "success-light" : "warning-light"}
              >
                {synced
                  ? t("account.prefs.synced")
                  : t("account.prefs.saving")}
              </Badge>
            </div>
            <p className="text-sm leading-5 text-muted-foreground">
              {t("account.prefs.desc")}
            </p>
          </div>

          {/* `nativeButton={false}` because this renders an anchor, not a
              button: Base UI's Button defaults the prop to true and logs a
              console error otherwise. `type="button"` went with it, since it
              is meaningless on an <a>. */}
          <Button
            variant="outline"
            nativeButton={false}
            className="shrink-0 self-start sm:self-center"
            render={<Link to="/account/profile" search={true} />}
          >
            <ArrowLeftIcon aria-hidden="true" />
            {t("account.prefs.backToProfile")}
          </Button>
        </div>

        <SettingsSection
          title={t("account.workspace.title")}
          description={t("account.workspace.desc")}
        >
          <WorkspaceCard
            value={state.workspace}
            onChange={(workspace) => commit({ ...state, workspace })}
          />
        </SettingsSection>

        <SettingsSection
          title={t("account.prefs.collabAlerts")}
        >
          <NotificationMatrixCard
            channels={state.channels}
            onChannelChange={(channel, on) =>
              commit({
                ...state,
                channels: { ...state.channels, [channel]: on },
              })
            }
            matrix={state.matrix}
            onCellChange={(itemId, channel, on) =>
              commit({
                ...state,
                matrix: {
                  ...state.matrix,
                  [itemId]: { ...state.matrix[itemId], [channel]: on },
                },
              })
            }
          />
        </SettingsSection>
      </div>
    </TooltipProvider>
  )
}
