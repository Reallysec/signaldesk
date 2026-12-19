// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 匹配条件编辑（维护窗口与静默共用）。每项是逗号 / 换行分隔的列表，支持 * 通配；
 * 资产从资产库里搜着选，判定时取资产当前的主机名与 IP。
 *
 * 文本框存原文、提交时再拆：边输入边拆成列表再回写，逗号一打出来就被吃掉。
 */

import { useState } from "react"
import { XIcon } from "lucide-react"

import { Badge } from "@/components/reui/badge"
import { Checkbox } from "@/components/ui/checkbox"
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { useLanguage } from "@/context/language-provider"
import { useAssets } from "@/features/assets/api"

import type { MatcherDraft } from "./api"

export function MatcherFields({
  idPrefix,
  value,
  onChange,
  error,
}: {
  idPrefix: string
  value: MatcherDraft
  onChange: (next: MatcherDraft) => void
  error?: string
}) {
  const { t } = useLanguage()
  const [assetSearch, setAssetSearch] = useState("")
  const assets = useAssets({ page: 1, limit: 8, search: assetSearch.trim() || undefined })
  const options = assets.data?.items ?? []

  const text = (key: "hosts" | "sources" | "ruleNames" | "tags", hint: string, placeholder: string) => (
    <Field className="gap-1.5">
      <FieldLabel htmlFor={`${idPrefix}-${key}`}>{t(`alertPolicy.matcher.${key}`)}</FieldLabel>
      <Input
        id={`${idPrefix}-${key}`}
        value={value[key]}
        placeholder={placeholder}
        maxLength={2000}
        onChange={(e) => onChange({ ...value, [key]: e.target.value })}
      />
      <FieldDescription>{hint}</FieldDescription>
    </Field>
  )

  return (
    <>
      <FieldDescription>{t("alertPolicy.matcher.hint")}</FieldDescription>
      {text("hosts", t("alertPolicy.matcher.hostsHint"), "pay-api-*, 10.30.*")}
      <Field orientation="horizontal" className="items-center gap-2">
        <Checkbox
          id={`${idPrefix}-hosts-src`}
          checked={value.hostsIncludeSourceIps}
          onCheckedChange={(checked) => onChange({ ...value, hostsIncludeSourceIps: checked === true })}
        />
        <Label htmlFor={`${idPrefix}-hosts-src`} className="font-normal">
          {t("alertPolicy.matcher.hostsIncludeSourceIps")}
        </Label>
      </Field>

      <Field className="gap-1.5">
        <FieldLabel htmlFor={`${idPrefix}-asset-search`}>{t("alertPolicy.matcher.assets")}</FieldLabel>
        {value.assets.length > 0 ? (
          <div className="flex flex-wrap gap-1.5">
            {value.assets.map((a) => (
              <Badge key={a.id} variant="outline">
                {a.name}
                <button
                  type="button"
                  aria-label={t("common.delete")}
                  className="ms-0.5 -me-0.5 cursor-pointer text-muted-foreground hover:text-foreground"
                  onClick={() => onChange({ ...value, assets: value.assets.filter((x) => x.id !== a.id) })}
                >
                  <XIcon className="size-3" aria-hidden="true" />
                </button>
              </Badge>
            ))}
          </div>
        ) : null}
        <Input
          id={`${idPrefix}-asset-search`}
          value={assetSearch}
          placeholder={t("alertPolicy.matcher.assetSearch")}
          onChange={(e) => setAssetSearch(e.target.value)}
        />
        {assetSearch.trim() && options.length > 0 ? (
          <div className="flex max-h-40 flex-col gap-2 overflow-y-auto rounded-md border p-2">
            {options.map((a) => {
              const checked = value.assets.some((x) => x.id === a.id)
              return (
                <div key={a.id} className="flex items-center gap-2">
                  <Checkbox
                    id={`${idPrefix}-asset-${a.id}`}
                    checked={checked}
                    onCheckedChange={(next) =>
                      onChange({
                        ...value,
                        assets:
                          next === true
                            ? [...value.assets.filter((x) => x.id !== a.id), { id: a.id, name: a.name }]
                            : value.assets.filter((x) => x.id !== a.id),
                      })
                    }
                  />
                  <Label htmlFor={`${idPrefix}-asset-${a.id}`} className="flex min-w-0 flex-col items-start gap-0 font-normal">
                    <span className="truncate">{a.name}</span>
                    <span className="truncate font-mono text-xs text-muted-foreground">
                      {[a.hostname, ...a.ipAddresses].filter(Boolean).join(", ")}
                    </span>
                  </Label>
                </div>
              )
            })}
          </div>
        ) : null}
        <FieldDescription>{t("alertPolicy.matcher.assetsHint")}</FieldDescription>
      </Field>

      {text("sources", t("alertPolicy.matcher.sourcesHint"), "zabbix, splunk")}
      {text("ruleNames", t("alertPolicy.matcher.ruleNamesHint"), "CPU*, Disk usage*")}
      {text("tags", t("alertPolicy.matcher.tagsHint"), "env:prod")}

      {value.fingerprints ? (
        <Field className="gap-1.5">
          <FieldLabel htmlFor={`${idPrefix}-fingerprints`}>{t("alertPolicy.matcher.fingerprints")}</FieldLabel>
          <Textarea
            id={`${idPrefix}-fingerprints`}
            value={value.fingerprints}
            rows={2}
            className="font-mono text-xs"
            onChange={(e) => onChange({ ...value, fingerprints: e.target.value })}
          />
        </Field>
      ) : null}
      <FieldError>{error}</FieldError>
    </>
  )
}
