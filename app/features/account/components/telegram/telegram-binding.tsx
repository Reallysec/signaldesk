// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 个人设置里的「绑定 Telegram」卡：生成一次性绑定码、显示绑定状态、解绑。
 * 接口：GET/DELETE /api/soc/telegram/identity、POST /api/soc/telegram/bind-code
 * （server/services/soc/telegram/routes.ts）。
 *
 * why 要绑定：群里的「批准 / 驳回」按钮与 /ai_pause 只认绑定过的 Telegram 账号，
 * 权限跟着 SignalDesk 账号走。卡片外壳照同页 2FA 卡（Frame + Item 行）。
 */

import { useEffect, useState } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { CopyIcon } from "lucide-react"
import { toast } from "sonner"

import { useLanguage } from "@/context/language-provider"
import { Badge } from "@/components/reui/badge"
import {
  Frame,
  FrameDescription,
  FrameHeader,
  FramePanel,
  FrameTitle,
} from "@/components/reui/frame"
import { Button } from "@/components/ui/button"
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item"
import { formatDateTime, useDateLocale } from "@/features/shared/date-time"
import { apiJson } from "@/lib/api"
import { errorMessage, mutate } from "@/features/integrations/mutate"
import { copyText } from "@/lib/clipboard"

interface TelegramIdentity {
  bound: boolean
  externalName: string | null
  boundAt: string | null
  channelConfigured: boolean
}

interface BindCode {
  code: string
  expiresInSec: number
}

const identityKey = ["soc", "telegram", "identity"] as const

async function fetchIdentity(): Promise<TelegramIdentity> {
  const { ok, data, raw } = await apiJson<TelegramIdentity>("/api/soc/telegram/identity")
  if (!ok || !data) throw new Error(errorMessage(raw, "GET /api/soc/telegram/identity 失败"))
  return data
}

function formatRemaining(sec: number): string {
  const m = Math.floor(sec / 60)
  const s = sec % 60
  return `${m}:${String(s).padStart(2, "0")}`
}

export function TelegramBinding() {
  const { t } = useLanguage()
  const dateLocale = useDateLocale()
  const queryClient = useQueryClient()
  const { data, error } = useQuery({ queryKey: identityKey, queryFn: fetchIdentity })

  const [code, setCode] = useState<{ value: string; expiresAt: number } | null>(null)
  const [now, setNow] = useState(() => Date.now())

  // 绑定码倒计时；同时每 5 秒查一次状态，用户在群里发完 /bind 这边自动变成「已绑定」
  useEffect(() => {
    if (!code) return
    const tick = setInterval(() => setNow(Date.now()), 1000)
    const poll = setInterval(() => {
      void queryClient.invalidateQueries({ queryKey: identityKey })
    }, 5000)
    return () => {
      clearInterval(tick)
      clearInterval(poll)
    }
  }, [code, queryClient])

  const remaining = code ? Math.max(0, Math.round((code.expiresAt - now) / 1000)) : 0
  const activeCode = code && remaining > 0 && !data?.bound ? code.value : null

  const generate = useMutation({
    mutationFn: () => mutate<BindCode>("/api/soc/telegram/bind-code", "POST"),
    onSuccess: (res) => {
      if (res) setCode({ value: res.code, expiresAt: Date.now() + res.expiresInSec * 1000 })
      setNow(Date.now())
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : String(err)),
  })

  const unbind = useMutation({
    mutationFn: () => mutate<{ removed: number }>("/api/soc/telegram/identity", "DELETE"),
    onSuccess: () => {
      setCode(null)
      toast.success(t("soc.telegram.unbindSuccess"))
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : String(err)),
    onSettled: () => queryClient.invalidateQueries({ queryKey: identityKey }),
  })

  const command = activeCode ? `/bind ${activeCode}` : ""

  return (
    <Frame>
      <FrameHeader>
        <FrameTitle>{t("soc.telegram.bindTitle")}</FrameTitle>
        <FrameDescription>{t("soc.telegram.bindDesc")}</FrameDescription>
      </FrameHeader>
      <FramePanel className="p-0!">
        <Item className="px-4">
          <ItemContent>
            <ItemTitle>{t("soc.telegram.bindRowTitle")}</ItemTitle>
            <ItemDescription>
              {error
                ? error instanceof Error
                  ? error.message
                  : String(error)
                : data?.bound
                  ? t(
                      "soc.telegram.boundAs",
                      data.externalName ?? "",
                      data.boundAt ? formatDateTime(data.boundAt, dateLocale) : ""
                    )
                  : data && !data.channelConfigured
                    ? t("soc.telegram.noChannel")
                    : t("soc.telegram.bindRowDesc")}
            </ItemDescription>
          </ItemContent>

          <ItemActions>
            <Badge variant={data?.bound ? "success-outline" : "secondary"}>
              {data?.bound ? t("soc.telegram.bound") : t("soc.telegram.unbound")}
            </Badge>
            {data?.bound ? (
              <Button
                variant="outline"
                disabled={unbind.isPending}
                onClick={() => unbind.mutate()}
              >
                {t("soc.telegram.unbind")}
              </Button>
            ) : (
              <Button
                variant="outline"
                disabled={generate.isPending || !data}
                onClick={() => generate.mutate()}
              >
                {activeCode ? t("soc.telegram.regenerate") : t("soc.telegram.generate")}
              </Button>
            )}
          </ItemActions>
        </Item>

        {activeCode ? (
          <div className="flex flex-col gap-2 border-t px-4 py-3">
            <p className="text-muted-foreground text-xs">{t("soc.telegram.codeHint")}</p>
            <div className="flex items-center gap-2">
              <code className="bg-muted/40 min-w-0 flex-1 truncate rounded-md border px-3 py-2 font-mono text-sm">
                {command}
              </code>
              <Button
                type="button"
                variant="outline"
                size="icon"
                aria-label={t("soc.telegram.copyCommand")}
                onClick={() => {
                  void copyText(command)
                  toast.success(t("soc.telegram.copied"))
                }}
              >
                <CopyIcon />
              </Button>
            </div>
            <p className="text-muted-foreground text-xs">
              {t("soc.telegram.codeExpires", formatRemaining(remaining))}
            </p>
          </div>
        ) : null}
      </FramePanel>
    </Frame>
  )
}
