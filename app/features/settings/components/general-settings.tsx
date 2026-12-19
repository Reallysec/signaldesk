// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 设置 → 通用。
 *
 * 模板 settings-3 的壳；字段 2026-09-15 起全部接真实接口
 * （GET/PATCH /api/tenants/current/settings，见 server/services/tenant-settings.ts）。
 * 模板里的「区域（数据存储地）」删了：本地部署产品没有可选的数据区域；
 * 「坐席工作区」四个开关是个人偏好，搬到 个人设置 → 偏好设置。
 *
 * 关单审批与工单按组隔离两个开关 2026-12 从租户管理页（企业版多租户）挪来：单租户也要能设。
 *
 * 表单是「改了再存」：本地 draft 与服务端值比对得出 dirty，保存只发改过的键。
 */

import { useRef, useState, type ChangeEvent } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useRouter } from "@tanstack/react-router"
import { toast } from "sonner"
import {
  Frame,
  FrameFooter,
  FrameHeader,
  FramePanel,
  FrameTitle,
} from "@/components/reui/frame"

import { Badge } from "@/components/reui/badge"
import { Button } from "@/components/ui/button"
import { FieldDescription, FieldGroup } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { AddDomainDialog, DOMAIN_PATTERN } from "./add-domain-dialog"
import { ColorPicker } from "./color-picker"
import { useLanguage } from "@/context/language-provider"
import { tenantKeys } from "@/features/settings/tenants/api"
import { apiJson } from "@/lib/api"
import { LANGUAGES } from "./data"
import { BrandLogoField } from "./brand-logo-field"
import { SettingField } from "./setting-field"
import { PlusIcon, UploadIcon, LanguagesIcon, XIcon } from "lucide-react"

export interface TenantSettings {
  displayName: string
  portalUrl: string
  allowedEmailDomains: string[]
  brandColor: string
  portalLanguage: "" | "zh" | "en"
  dateFormat: "auto" | "ymd" | "dmy" | "mdy"
  requireCloseApproval: boolean
  enforce2FA: boolean
  ticketVisibility: "TENANT" | "GROUP"
}

const settingsKey = ["tenants", "current", "settings"] as const

async function fetchSettings(): Promise<TenantSettings> {
  const { ok, data, raw } = await apiJson<TenantSettings>("/api/tenants/current/settings")
  if (!ok || !data) throw new Error(raw?.error?.message || raw?.message || "load failed")
  return data
}

async function patchSettings(patch: Partial<TenantSettings>): Promise<TenantSettings> {
  const { ok, data, raw } = await apiJson<TenantSettings>("/api/tenants/current/settings", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(patch),
  })
  if (!ok || !data) throw new Error(raw?.error?.message || raw?.message || "save failed")
  return data
}

function diff(saved: TenantSettings, draft: TenantSettings): Partial<TenantSettings> {
  const out: Partial<TenantSettings> = {}
  for (const key of Object.keys(draft) as (keyof TenantSettings)[]) {
    const a = saved[key]
    const b = draft[key]
    const same = Array.isArray(a) && Array.isArray(b) ? a.join("\n") === b.join("\n") : a === b
    if (!same) (out as Record<string, unknown>)[key] = b
  }
  return out
}

export function GeneralSettings() {
  const { t } = useLanguage()
  const router = useRouter()
  const queryClient = useQueryClient()
  const { data: saved, isLoading, error } = useQuery({ queryKey: settingsKey, queryFn: fetchSettings })
  // 草稿只存「用户改过之后」的整份值；没改过就直接显示服务端值，不用 effect 同步
  const [edited, setEdited] = useState<TenantSettings | null>(null)
  const draft = edited ?? saved ?? null
  const [domainDialogOpen, setDomainDialogOpen] = useState(false)
  const fileInputRef = useRef<HTMLInputElement | null>(null)

  const save = useMutation({
    mutationFn: patchSettings,
    onSuccess: async (next) => {
      queryClient.setQueryData(settingsKey, next)
      setEdited(null)
      // 租户列表缓存里也有关单审批 / 可见范围 / 名称：不刷新的话，企业版租户编辑抽屉会拿旧值回填，
      // 下一次保存把刚改的开关写回去。exact：别把上面刚写好的 settingsKey 也打成过期
      void queryClient.invalidateQueries({ queryKey: tenantKeys.list, exact: true })
      // /me 带 tenantSettings（日期格式、品牌色）与 tenantName，顶栏和全站时间戳要跟着变
      await router.invalidate()
      toast.success(t("settings.general.savedOk"))
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : String(err)),
  })

  const patch = saved && draft ? diff(saved, draft) : {}
  const dirty = Object.keys(patch).length > 0
  const set = <K extends keyof TenantSettings>(key: K, value: TenantSettings[K]) =>
    setEdited((cur) => {
      const base = cur ?? saved
      return base ? { ...base, [key]: value } : cur
    })

  const domains = draft?.allowedEmailDomains ?? []

  /**
   * 从文件合并域名：一行一个或逗号分隔，忽略 `domain` 表头，小写，丢掉不像域名的，跳过重复。
   */
  async function handleImportFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    event.target.value = ""
    if (!file) return
    const text = await file.text()
    const candidates = text
      .split(/[\r\n,]+/)
      .map((entry) => entry.trim().toLowerCase())
      .filter((entry) => entry && entry !== "domain")
    const valid = candidates.filter((entry) => DOMAIN_PATTERN.test(entry))
    const fresh = [...new Set(valid)].filter((entry) => !domains.includes(entry))
    const rejected = candidates.length - valid.length
    if (fresh.length === 0) {
      toast.success(t("settings.general.importNothing"), {
        description: rejected
          ? t("settings.general.importNothingRejected", file.name, String(rejected))
          : t("settings.general.importAllAllowed", file.name),
      })
      return
    }
    set("allowedEmailDomains", [...domains, ...fresh])
    toast.success(t("settings.general.importedCount", String(fresh.length)), {
      description: rejected
        ? t("settings.general.importedFromSkipped", file.name, String(rejected))
        : t("settings.general.importedFrom", file.name),
    })
  }

  return (
    <Frame dense className="w-full">
      <FrameHeader className="gap-0.5">
        <FrameTitle className="text-balance">{t("settings.general.title")}</FrameTitle>
      </FrameHeader>

      <FramePanel className="p-0">
        <FieldGroup className="gap-0">
          <BrandLogoField />

          {error ? (
            <FieldDescription className="px-4 py-4 text-destructive">
              {error instanceof Error ? error.message : String(error)}
            </FieldDescription>
          ) : null}

          {/* ── 服务台名称 ── */}
          <SettingField
            title={t("settings.general.deskName")}
            description={t("settings.general.deskNameHint")}
            labelFor="settings-desk-name"
          >
            <Input
              id="settings-desk-name"
              value={draft?.displayName ?? ""}
              disabled={!draft}
              maxLength={100}
              onChange={(event) => set("displayName", event.target.value)}
            />
          </SettingField>

          {/* ── 支持门户地址 ── */}
          <SettingField
            title={t("settings.general.portalUrl")}
            description={t("settings.general.portalUrlHint")}
            labelFor="settings-portal-url"
          >
            <Input
              id="settings-portal-url"
              type="url"
              placeholder="https://"
              value={draft?.portalUrl ?? ""}
              disabled={!draft}
              maxLength={300}
              onChange={(event) => set("portalUrl", event.target.value)}
            />
          </SettingField>

          {/* ── 允许的邮箱域名 ── */}
          <SettingField
            title={t("settings.general.allowedDomains")}
            description={t("settings.general.allowedDomainsHint")}
          >
            <div className="flex flex-col gap-3">
              {domains.length === 0 ? (
                <FieldDescription className="text-xs sm:text-end">
                  {t("settings.general.noRestriction")}
                </FieldDescription>
              ) : null}

              <div className="flex flex-wrap gap-1.5 sm:justify-end">
                {domains.map((domain) => (
                  <Badge key={domain} variant="outline" size="default">
                    {domain}
                    <button
                      type="button"
                      aria-label={t("settings.general.removeDomain", domain)}
                      onClick={() =>
                        set(
                          "allowedEmailDomains",
                          domains.filter((item) => item !== domain)
                        )
                      }
                      className="ms-0.5 -me-0.5 cursor-pointer text-muted-foreground hover:text-foreground"
                    >
                      <XIcon className="size-3" aria-hidden="true" />
                    </button>
                  </Badge>
                ))}
              </div>

              <div className="flex flex-col gap-2 sm:flex-row sm:justify-end">
                <Button
                  variant="outline"
                  size="default"
                  disabled={!draft}
                  onClick={() => setDomainDialogOpen(true)}
                >
                  <PlusIcon aria-hidden="true" />
                  {t("settings.general.addDomain")}
                </Button>
                <Button
                  variant="outline"
                  size="default"
                  disabled={!draft}
                  onClick={() => fileInputRef.current?.click()}
                >
                  <UploadIcon aria-hidden="true" />
                  {t("settings.general.importFromFile")}
                </Button>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".csv,text/csv,text/plain"
                  className="hidden"
                  onChange={handleImportFile}
                />
              </div>
            </div>
          </SettingField>

          {/* ── 品牌色（只作用门户与邮件页眉，不改后台主色） ── */}
          <SettingField
            title={t("settings.general.brandColor")}
            description={t("settings.general.brandColorHint")}
          >
            <ColorPicker
              value={draft?.brandColor ?? ""}
              onChange={(value) => set("brandColor", value)}
            />
          </SettingField>

          {/* ── 邮件与门户语言 ── */}
          <SettingField
            title={t("settings.general.language")}
            description={t("settings.general.languageHint")}
            labelFor="settings-language"
          >
            <Select
              value={draft?.portalLanguage ?? ""}
              onValueChange={(value) => {
                if (value !== null) set("portalLanguage", value as TenantSettings["portalLanguage"])
              }}
            >
              <SelectTrigger id="settings-language" className="w-full">
                <LanguagesIcon aria-hidden="true" />
                <SelectValue>
                  {LANGUAGES.find((o) => o.value === draft?.portalLanguage)?.label ??
                    t("settings.general.languageFollowInstance")}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  <SelectItem value="">{t("settings.general.languageFollowInstance")}</SelectItem>
                  {LANGUAGES.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          </SettingField>

          {/* ── 日期显示格式 ── */}
          <SettingField
            title={t("settings.general.dateFormat")}
            description={t("settings.general.dateFormatHint")}
          >
            <ToggleGroup
              multiple={false}
              value={[draft?.dateFormat ?? "auto"]}
              onValueChange={(value) => {
                if (value.length > 0) set("dateFormat", value[0] as TenantSettings["dateFormat"])
              }}
              variant="outline"
              size="default"
              className="flex-wrap"
              aria-label={t("settings.general.dateFormat")}
            >
              <ToggleGroupItem value="auto">{t("settings.general.dateFormatAuto")}</ToggleGroupItem>
              <ToggleGroupItem value="ymd">YYYY/MM/DD</ToggleGroupItem>
              <ToggleGroupItem value="dmy">DD/MM/YYYY</ToggleGroupItem>
              <ToggleGroupItem value="mdy">MM/DD/YYYY</ToggleGroupItem>
            </ToggleGroup>
          </SettingField>

          {/* ── 关单审批 ── */}
          <SettingField
            title={t("tenant.requireCloseApproval")}
            description={t("tenant.requireCloseApprovalHint")}
            labelFor="settings-close-approval"
          >
            <Switch
              id="settings-close-approval"
              checked={draft?.requireCloseApproval ?? false}
              disabled={!draft}
              onCheckedChange={(checked) => set("requireCloseApproval", checked === true)}
            />
          </SettingField>

          {/* ── 强制双因素认证 ── */}
          <SettingField
            title={t("tenant.enforce2FA")}
            description={t("tenant.enforce2FAHint")}
            labelFor="settings-enforce-2fa"
          >
            <Switch
              id="settings-enforce-2fa"
              checked={draft?.enforce2FA ?? false}
              disabled={!draft}
              onCheckedChange={(checked) => set("enforce2FA", checked === true)}
            />
          </SettingField>

          {/* ── 工单按组隔离 ── */}
          <SettingField
            title={t("tenant.groupVisibility")}
            description={t("tenant.groupVisibilityHint")}
            labelFor="settings-group-visibility"
            last
          >
            <Switch
              id="settings-group-visibility"
              checked={draft?.ticketVisibility === "GROUP"}
              disabled={!draft}
              onCheckedChange={(checked) => set("ticketVisibility", checked === true ? "GROUP" : "TENANT")}
            />
          </SettingField>
        </FieldGroup>
      </FramePanel>

      <FrameFooter className="flex flex-row justify-end gap-3">
        <Button
          variant="outline"
          size="default"
          disabled={!dirty || save.isPending}
          onClick={() => setEdited(null)}
        >
          {t("common.reset")}
        </Button>
        <Button
          size="default"
          disabled={!dirty || save.isPending || isLoading}
          onClick={() => save.mutate(patch)}
        >
          {t("settings.general.saveChanges")}
        </Button>
      </FrameFooter>

      <AddDomainDialog
        open={domainDialogOpen}
        onOpenChange={setDomainDialogOpen}
        existing={domains}
        onAdd={(domain) => set("allowedEmailDomains", [...domains, domain])}
      />
    </Frame>
  )
}
