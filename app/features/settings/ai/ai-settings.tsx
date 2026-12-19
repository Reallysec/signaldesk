// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * /settings/ai 的页面体：上半是 solution-ai-ops-2 的模型配置面板，下半是
 * AI 护栏一张 settings-3 风格的表单卡（付费，从 ee 注册表取，社区版构建里整张不出现）。两块共用一份
 * GET /api/configs/ai 的查询缓存（aiKeys.configs）。
 */

import { useLanguage } from "@/context/language-provider"
import type { AiConfigsResult } from "./api"
import { ee } from "@/ee-registry"
import { EditionGate } from "@/features/shared/edition-badge"
import { ProviderSettings } from "./provider-settings"

// SIEM 查询护栏卡已摘：SIEM 查询是 Splunk 专属的分析师工具，不属于通用工单平台。
export function AiSettings({ initialConfigs }: { initialConfigs?: AiConfigsResult }) {
  const { t } = useLanguage()
  const GuardrailSettings = ee.aiGuardrailSettings
  return (
    <div className="flex w-full flex-col gap-5">
      <ProviderSettings initialConfigs={initialConfigs} />
      {GuardrailSettings && (
        <EditionGate feature="ai_guardrail" title={t("aiGuard.title")} shot="settings-ai">
          <GuardrailSettings initialConfigs={initialConfigs} />
        </EditionGate>
      )}
    </div>
  )
}
