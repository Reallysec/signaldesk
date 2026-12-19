// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 设置 → AI 值班：运行模式、发给模型前的脱敏（社区版）。
 *
 * 读：SOC_MANAGER / OPS_ADMIN；改：只有 OPS_ADMIN（后端 requireRoles 兜底）。
 * 表单是「改了再存」：本地 draft 与服务端值比对，保存时只发改过的项。
 */

import { useState } from "react"
import { toast } from "sonner"

import { useLanguage } from "@/context/language-provider"
import { Frame, FrameFooter, FrameHeader, FramePanel, FrameTitle } from "@/components/reui/frame"
import { Button } from "@/components/ui/button"
import { FieldGroup } from "@/components/ui/field"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { useMe } from "@/features/account/api"
import { SettingField } from "@/features/settings/components/setting-field"

import {
  useAiSocCoreSettings,
  useSaveAiSocCoreSettings,
  type AiSocCoreSettings,
  type AiSocCoreSettingsResult,
  type MaskingMode,
  type SocMode,
} from "./api"

const MODES: SocMode[] = ["OFF", "SHADOW", "LIVE"]
const MASKING_MODES: MaskingMode[] = ["off", "pii", "strict"]

export function AiSocCoreSettingsPanel({ initialData }: { initialData?: AiSocCoreSettingsResult }) {
  const { t } = useLanguage()
  const { data: result, isLoading } = useAiSocCoreSettings(initialData)
  const { data: me } = useMe()
  const save = useSaveAiSocCoreSettings()
  const [draft, setDraft] = useState<Partial<AiSocCoreSettings>>({})

  if (result?.forbidden) {
    return <p className="text-sm text-muted-foreground">{t("socActions.settings.forbidden")}</p>
  }
  const server = result?.data
  if (isLoading || !server) return null

  const canEdit = me?.role === "OPS_ADMIN"
  const view: AiSocCoreSettings = { ...server, ...draft }
  const dirty = Object.keys(draft).length > 0

  function handleSave() {
    save.mutate(draft, {
      onSuccess: () => {
        setDraft({})
        toast.success(t("socActions.settings.saved"))
      },
      onError: (err) => toast.error(err.message),
    })
  }

  return (
    <Frame dense className="w-full">
      <FrameHeader className="gap-0.5">
        <FrameTitle className="text-balance">{t("socActions.settings.title")}</FrameTitle>
      </FrameHeader>

      <FramePanel className="p-0">
        <FieldGroup className="gap-0">
          <SettingField
            title={t("socActions.settings.mode")}
            description={t("socActions.settings.modeHint")}
            badge={
              view.mode === "LIVE"
                ? { label: t("socActions.settings.mode.LIVE"), variant: "warning-light" }
                : undefined
            }
            labelFor="soc-mode"
          >
            <Select
              value={view.mode}
              disabled={!canEdit}
              onValueChange={(next) => next && setDraft((d) => ({ ...d, mode: next as SocMode }))}
            >
              <SelectTrigger id="soc-mode" className="w-full">
                <SelectValue>{t(`socActions.settings.mode.${view.mode}`)}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                {MODES.map((m) => (
                  <SelectItem key={m} value={m}>
                    {t(`socActions.settings.mode.${m}`)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </SettingField>

          <SettingField
            title={t("socActions.settings.masking")}
            description={t(`socActions.settings.masking.${view.masking.mode}Hint`)}
            badge={
              view.masking.mode === "off"
                ? { label: t("socActions.settings.masking.off"), variant: "warning-light" }
                : undefined
            }
            labelFor="soc-masking"
            last
          >
            <Select
              value={view.masking.mode}
              disabled={!canEdit}
              onValueChange={(next) => next && setDraft((d) => ({ ...d, masking: { mode: next as MaskingMode } }))}
            >
              <SelectTrigger id="soc-masking" className="w-full">
                <SelectValue>{t(`socActions.settings.masking.${view.masking.mode}`)}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                {MASKING_MODES.map((m) => (
                  <SelectItem key={m} value={m}>
                    {t(`socActions.settings.masking.${m}`)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </SettingField>
        </FieldGroup>
      </FramePanel>

      {canEdit ? (
        <FrameFooter className="flex flex-row justify-end gap-3">
          <Button variant="outline" disabled={!dirty || save.isPending} onClick={() => setDraft({})}>
            {t("common.reset")}
          </Button>
          <Button disabled={!dirty || save.isPending} onClick={handleSave}>
            {t("common.save")}
          </Button>
        </FrameFooter>
      ) : null}
    </Frame>
  )
}
