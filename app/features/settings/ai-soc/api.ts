// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 设置 → AI 值班的社区版部分：/api/soc/settings（运行模式、发给模型前的脱敏）。
 *
 * 只有 SOC_MANAGER / OPS_ADMIN 能读，非管理员 403 吞成 forbidden，页面显示说明。
 * 企业版的处置设置（总开关、白名单、上限、审批、熔断）在 app/ee/features/soc-actions。
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"

import { apiFetch, apiJson } from "@/lib/api"

export type SocMode = "OFF" | "SHADOW" | "LIVE"
export type MaskingMode = "off" | "pii" | "strict"

export interface AiSocCoreSettings {
  mode: SocMode
  /** 发给模型前的脱敏，见 server/services/soc/masking.ts */
  masking: { mode: MaskingMode }
}

export interface AiSocCoreSettingsResult {
  data: AiSocCoreSettings | null
  forbidden: string | null
}

export const aiSocCoreKeys = {
  settings: ["soc-settings"] as const,
}

type Body = { data?: unknown; message?: string; error?: { message?: string } } | null

function errorMessage(raw: Body, fallback: string): string {
  return raw?.error?.message || raw?.message || fallback
}

export async function fetchAiSocCoreSettings(): Promise<AiSocCoreSettingsResult> {
  const { ok, status, data, raw } = await apiJson<AiSocCoreSettings>("/api/soc/settings")
  if (status === 403) return { data: null, forbidden: errorMessage(raw, "403") }
  if (!ok || data === null) throw new Error(errorMessage(raw, "GET /api/soc/settings 失败"))
  return { data, forbidden: null }
}

export function useAiSocCoreSettings(initialData?: AiSocCoreSettingsResult) {
  return useQuery({ queryKey: aiSocCoreKeys.settings, queryFn: fetchAiSocCoreSettings, initialData })
}

export function useSaveAiSocCoreSettings() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (patch: Partial<AiSocCoreSettings>) => {
      const res = await apiFetch("/api/soc/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      })
      const text = await res.text()
      let parsed: Body = null
      try {
        parsed = text ? JSON.parse(text) : null
      } catch {
        parsed = { message: text }
      }
      if (!res.ok) throw new Error(errorMessage(parsed, "PATCH /api/soc/settings 失败"))
      return (parsed?.data ?? null) as AiSocCoreSettings | null
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: aiSocCoreKeys.settings })
      // 企业版处置设置页的「实时模式但白名单为空」提示读的是模式，一并刷新（社区版没有这个查询，无副作用）
      queryClient.invalidateQueries({ queryKey: ["soc-actions", "settings"] })
    },
  })
}
