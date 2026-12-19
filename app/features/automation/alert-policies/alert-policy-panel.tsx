// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 建单阈值与「全部恢复则自动解决工单」。外壳照 settings/components/general-settings.tsx
 * （Frame + SettingField + 底部「重置 / 保存」），表单是「改了再存」：本地草稿与服务端值比对得出 dirty。
 */

import { useState } from "react"
import { toast } from "sonner"
import { PlusIcon, XIcon } from "lucide-react"

import { Frame, FrameFooter, FrameHeader, FramePanel, FrameTitle } from "@/components/reui/frame"
import { Button } from "@/components/ui/button"
import { FieldDescription, FieldGroup } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import { useLanguage } from "@/context/language-provider"
import { SettingField } from "@/features/settings/components/setting-field"

import {
  SEVERITY_LEVELS,
  splitList,
  useAlertPolicy,
  useSaveAlertPolicy,
  type AlertPolicy,
  type SeverityLevel,
} from "./api"

function SeveritySelect({
  id,
  value,
  disabled,
  onChange,
  className,
}: {
  id?: string
  value: SeverityLevel
  disabled?: boolean
  onChange: (value: SeverityLevel) => void
  className?: string
}) {
  const { t } = useLanguage()
  return (
    <Select
      value={value}
      disabled={disabled}
      onValueChange={(next) => {
        if (next) onChange(next as SeverityLevel)
      }}
    >
      <SelectTrigger id={id} className={className ?? "w-full"}>
        <SelectValue>{t(`severity.${value}`, value)}</SelectValue>
      </SelectTrigger>
      <SelectContent>
        <SelectGroup>
          {SEVERITY_LEVELS.map((s) => (
            <SelectItem key={s} value={s}>
              {t(`severity.${s}`, s)}
            </SelectItem>
          ))}
        </SelectGroup>
      </SelectContent>
    </Select>
  )
}

export function AlertPolicyPanel({ canManage }: { canManage: boolean }) {
  const { t } = useLanguage()
  const { data: saved, isLoading, error } = useAlertPolicy()
  const save = useSaveAlertPolicy()
  const [edited, setEdited] = useState<AlertPolicy | null>(null)
  // 运维类分类单独存输入框原文：逗号还没打完就按列表回写，光标会跳
  const [opsText, setOpsText] = useState<string | null>(null)
  const [opsSourcesText, setOpsSourcesText] = useState<string | null>(null)
  const draft = edited ?? saved ?? null
  const disabled = !draft || !canManage

  const dirty = Boolean(saved && edited && JSON.stringify(saved) !== JSON.stringify(edited))
  const update = (fn: (p: AlertPolicy) => AlertPolicy) =>
    setEdited((cur) => {
      const base = cur ?? saved
      return base ? fn(structuredClone(base)) : cur
    })

  const overrides = Object.entries(draft?.sourceMinSeverity ?? {})

  return (
    <Frame dense className="w-full">
      <FrameHeader className="gap-0.5">
        <FrameTitle className="text-balance">{t("alertPolicy.policy.title")}</FrameTitle>
        {/* 安全 / 运维怎么分直接写在页上：运维告警漏声明 sd_class 就压不了，配置的人得一眼看到 */}
        <FieldDescription className="text-xs">{t("alertPolicy.policy.classificationHint")}</FieldDescription>
      </FrameHeader>

      <FramePanel className="p-0">
        <FieldGroup className="gap-0">
          {error ? (
            <FieldDescription className="px-4 py-4 text-destructive">
              {error instanceof Error ? error.message : String(error)}
            </FieldDescription>
          ) : null}

          <SettingField
            title={t("alertPolicy.policy.minSeverity")}
            description={t("alertPolicy.policy.minSeverityHint")}
            labelFor="ap-min-severity"
          >
            <SeveritySelect
              id="ap-min-severity"
              value={draft?.minSeverity ?? "LOW"}
              disabled={disabled}
              onChange={(v) => update((p) => ({ ...p, minSeverity: v }))}
            />
          </SettingField>

          <SettingField
            title={t("alertPolicy.policy.sourceOverride")}
            description={t("alertPolicy.policy.sourceOverrideHint")}
          >
            <div className="flex flex-col gap-2">
              {overrides.map(([source, level], index) => (
                <div key={index} className="flex items-center gap-2">
                  <Input
                    aria-label={t("alertPolicy.policy.source")}
                    value={source}
                    maxLength={40}
                    disabled={disabled}
                    placeholder="zabbix"
                    onChange={(e) => {
                      const next = e.target.value
                      update((p) => {
                        const entries = Object.entries(p.sourceMinSeverity)
                        entries[index] = [next, level]
                        return { ...p, sourceMinSeverity: Object.fromEntries(entries) }
                      })
                    }}
                  />
                  <SeveritySelect
                    value={level}
                    disabled={disabled}
                    className="w-32 shrink-0"
                    onChange={(v) =>
                      update((p) => ({ ...p, sourceMinSeverity: { ...p.sourceMinSeverity, [source]: v } }))
                    }
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    disabled={disabled}
                    aria-label={t("common.delete")}
                    onClick={() =>
                      update((p) => {
                        const rest = { ...p.sourceMinSeverity }
                        delete rest[source]
                        return { ...p, sourceMinSeverity: rest }
                      })
                    }
                  >
                    <XIcon aria-hidden="true" />
                  </Button>
                </div>
              ))}
              <Button
                type="button"
                variant="outline"
                disabled={disabled || overrides.some(([s]) => s.trim() === "")}
                onClick={() => update((p) => ({ ...p, sourceMinSeverity: { ...p.sourceMinSeverity, "": "INFO" } }))}
              >
                <PlusIcon aria-hidden="true" />
                {t("alertPolicy.policy.addOverride")}
              </Button>
            </div>
          </SettingField>

          <SettingField
            title={t("alertPolicy.policy.countThreshold")}
            description={t("alertPolicy.policy.countThresholdHint")}
          >
            <div className="flex flex-col gap-2">
              <div className="flex items-center gap-2">
                <Switch
                  id="ap-count-enabled"
                  checked={draft?.countThreshold.enabled ?? false}
                  disabled={disabled}
                  onCheckedChange={(checked) =>
                    update((p) => ({ ...p, countThreshold: { ...p.countThreshold, enabled: checked === true } }))
                  }
                />
                <label htmlFor="ap-count-enabled" className="text-sm">
                  {t("common.enable")}
                </label>
              </div>
              <div className="flex items-center gap-2 text-sm text-muted-foreground">
                <Input
                  type="number"
                  className="w-20"
                  min={1}
                  max={1440}
                  aria-label={t("alertPolicy.policy.windowMinutes")}
                  value={draft?.countThreshold.windowMinutes ?? 10}
                  disabled={disabled || !draft?.countThreshold.enabled}
                  onChange={(e) =>
                    update((p) => ({
                      ...p,
                      countThreshold: { ...p.countThreshold, windowMinutes: Number(e.target.value) || 1 },
                    }))
                  }
                />
                <span>{t("alertPolicy.policy.minutesWithin")}</span>
                <Input
                  type="number"
                  className="w-20"
                  min={2}
                  max={100}
                  aria-label={t("alertPolicy.policy.count")}
                  value={draft?.countThreshold.count ?? 3}
                  disabled={disabled || !draft?.countThreshold.enabled}
                  onChange={(e) =>
                    update((p) => ({
                      ...p,
                      countThreshold: { ...p.countThreshold, count: Number(e.target.value) || 2 },
                    }))
                  }
                />
                <span>{t("alertPolicy.policy.timesThenTicket")}</span>
              </div>
              <div className="flex items-center gap-2 text-sm text-muted-foreground">
                <span className="shrink-0">{t("alertPolicy.policy.exemptFrom")}</span>
                <SeveritySelect
                  value={draft?.countThreshold.exemptFrom ?? "HIGH"}
                  disabled={disabled || !draft?.countThreshold.enabled}
                  className="w-32"
                  onChange={(v) => update((p) => ({ ...p, countThreshold: { ...p.countThreshold, exemptFrom: v } }))}
                />
              </div>
              <FieldDescription className="text-xs">{t("alertPolicy.policy.exemptFromHint")}</FieldDescription>
            </div>
          </SettingField>

          <SettingField
            title={t("alertPolicy.policy.securityRecovery")}
            description={t("alertPolicy.policy.securityRecoveryHint")}
          >
            <div className="flex items-center gap-2">
              <Switch
                id="ap-security-recovery"
                checked={draft?.acceptSecurityRecovery ?? false}
                disabled={disabled}
                onCheckedChange={(checked) => update((p) => ({ ...p, acceptSecurityRecovery: checked === true }))}
              />
              <label htmlFor="ap-security-recovery" className="text-sm">
                {t("common.enable")}
              </label>
            </div>
          </SettingField>

          <SettingField
            title={t("alertPolicy.policy.autoResolve")}
            description={t("alertPolicy.policy.autoResolveHint")}
            last
          >
            <div className="flex flex-col gap-2">
              <div className="flex items-center gap-2">
                <Switch
                  id="ap-auto-resolve"
                  checked={draft?.autoResolve.enabled ?? false}
                  disabled={disabled}
                  onCheckedChange={(checked) =>
                    update((p) => ({ ...p, autoResolve: { ...p.autoResolve, enabled: checked === true } }))
                  }
                />
                <label htmlFor="ap-auto-resolve" className="text-sm">
                  {t("common.enable")}
                </label>
              </div>
              <Input
                aria-label={t("alertPolicy.policy.opsCategories")}
                placeholder={t("alertPolicy.policy.opsCategoriesPlaceholder")}
                value={opsText ?? (draft?.autoResolve.opsCategories ?? []).join(", ")}
                disabled={disabled}
                onChange={(e) => {
                  setOpsText(e.target.value)
                  const list = splitList(e.target.value)
                  update((p) => ({ ...p, autoResolve: { ...p.autoResolve, opsCategories: list } }))
                }}
              />
              <FieldDescription className="text-xs">{t("alertPolicy.policy.opsCategoriesHint")}</FieldDescription>
              <Input
                aria-label={t("alertPolicy.policy.opsSources")}
                placeholder={t("alertPolicy.policy.opsSourcesPlaceholder")}
                value={opsSourcesText ?? (draft?.autoResolve.opsSources ?? []).join(", ")}
                disabled={disabled}
                onChange={(e) => {
                  setOpsSourcesText(e.target.value)
                  const list = splitList(e.target.value)
                  update((p) => ({ ...p, autoResolve: { ...p.autoResolve, opsSources: list } }))
                }}
              />
              <FieldDescription className="text-xs">{t("alertPolicy.policy.opsSourcesHint")}</FieldDescription>
            </div>
          </SettingField>
        </FieldGroup>
      </FramePanel>

      {canManage ? (
        <FrameFooter className="flex flex-row justify-end gap-3">
          <Button
            variant="outline"
            disabled={!dirty || save.isPending}
            onClick={() => {
              setEdited(null)
              setOpsText(null)
              setOpsSourcesText(null)
            }}
          >
            {t("common.reset")}
          </Button>
          <Button
            disabled={!dirty || save.isPending || isLoading}
            onClick={() => {
              if (!edited) return
              // 来源名空着的覆盖行不发：后端会按校验失败整单拒掉
              const payload: AlertPolicy = {
                ...edited,
                sourceMinSeverity: Object.fromEntries(
                  Object.entries(edited.sourceMinSeverity).filter(([s]) => s.trim() !== "")
                ),
              }
              save.mutate(payload, {
                onSuccess: () => {
                  setEdited(null)
                  setOpsText(null)
                  setOpsSourcesText(null)
                  toast.success(t("common.updated"))
                },
                onError: (e) => toast.error(e instanceof Error ? e.message : String(e)),
              })
            }}
          >
            {t("settings.general.saveChanges")}
          </Button>
        </FrameFooter>
      ) : null}
    </Frame>
  )
}
