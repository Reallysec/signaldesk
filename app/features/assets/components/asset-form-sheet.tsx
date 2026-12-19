// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 新建 / 编辑资产的抽屉。外壳与表单写法照 features/settings/ai/ai-config-sheet.tsx
 * （Sheet 壳、Field / FieldLabel / FieldError、useFormErrors、底部两键动作条、
 * Select 用 `<SelectValue>{label}</SelectValue>`）。
 *
 * 字段跟着 server/routes/assets.ts 的 assetFields 走：名称、类型、重要度、状态、
 * IP（逗号分隔）、主机名、FQDN、操作系统 / 版本、负责人、部门、位置、序列号、
 * 云服务商 / 云资源 ID、标签（逗号分隔）。
 *
 * ponytail: IP 与标签用逗号分隔的单个输入框而不是 tag 编辑器；要交互式增删
 * 时再换 shared 里的组件。
 */

import { useState, type FormEvent } from "react"
import { TagIcon } from "lucide-react"

import { Button } from "@/components/ui/button"
import { Field, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { InputGroup, InputGroupAddon, InputGroupInput, InputGroupText } from "@/components/ui/input-group"
import { ScrollArea } from "@/components/ui/scroll-area"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet"
import { useLanguage } from "@/context/language-provider"
import { SheetCloseButton } from "@/features/shared/sheet-close-button"
import { useFormErrors } from "@/features/shared/use-form-errors"

import {
  ASSET_CRITICALITIES,
  ASSET_STATUSES,
  ASSET_TYPES,
  type AssetCriticality,
  type AssetDetail,
  type AssetInput,
  type AssetStatus,
  type AssetType,
} from "../api"
import { critLabelKey, statusLabelKey, typeLabelKey } from "../data"

const FORM_ID = "asset-form"

const EMPTY = {
  name: "",
  type: "SERVER" as AssetType,
  criticality: "MEDIUM" as AssetCriticality,
  status: "ACTIVE" as AssetStatus,
  ipAddresses: "",
  hostname: "",
  fqdn: "",
  operatingSystem: "",
  osVersion: "",
  owner: "",
  department: "",
  location: "",
  serialNumber: "",
  cloudProvider: "",
  cloudResourceId: "",
  tags: "",
}

type FormState = typeof EMPTY

function fromAsset(asset: AssetDetail): FormState {
  return {
    name: asset.name,
    type: asset.type,
    criticality: asset.criticality,
    status: asset.status,
    ipAddresses: asset.ipAddresses.join(", "),
    hostname: asset.hostname ?? "",
    fqdn: asset.fqdn ?? "",
    operatingSystem: asset.operatingSystem ?? "",
    osVersion: asset.osVersion ?? "",
    owner: asset.owner ?? "",
    department: asset.department ?? "",
    location: asset.location ?? "",
    serialNumber: asset.serialNumber ?? "",
    cloudProvider: asset.cloudProvider ?? "",
    cloudResourceId: asset.cloudResourceId ?? "",
    tags: asset.tags.join(", "),
  }
}

/** 逗号 / 空白分隔的多值输入拆成数组 */
function splitList(value: string): string[] {
  return value.split(/[,\s]+/).map((s) => s.trim()).filter(Boolean)
}

const orNull = (value: string) => value.trim() || null

export function AssetFormSheet({
  open,
  onOpenChange,
  onSave,
  source,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** 带 id 是 PATCH，不带是 POST；抛错表示保存失败，表单留在原地 */
  onSave: (input: { id?: string } & AssetInput) => Promise<void>
  /** Non-null means edit; null means create. */
  source: AssetDetail | null
}) {
  const { t } = useLanguage()
  const isEdit = source !== null

  const [form, setForm] = useState<FormState>(EMPTY)
  const [pending, setPending] = useState(false)
  const { errors, validate, clearError, resetErrors } = useFormErrors()

  // Same load-on-open guard the other sheets use: fill from the record the
  // row menu passed in, once per record.
  const [loadedId, setLoadedId] = useState<string | null>(null)
  if (open && source && loadedId !== source.id) {
    setLoadedId(source.id)
    setForm(fromAsset(source))
    resetErrors()
  }
  if (open && !source && loadedId !== null) setLoadedId(null)

  const set = (key: keyof FormState) => (value: string) => {
    setForm((prev) => ({ ...prev, [key]: value }))
    clearError(`asset-${key}`)
  }

  const rules = {
    "asset-name": () => (form.name.trim() ? undefined : t("validation.nameRequired")),
  }

  function reset() {
    setForm(EMPTY)
    resetErrors()
  }

  function handleOpenChange(next: boolean) {
    if (!next) {
      reset()
      setLoadedId(null)
    }
    onOpenChange(next)
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!validate(rules) || pending) return

    setPending(true)
    try {
      await onSave({
        id: source?.id,
        name: form.name.trim(),
        type: form.type,
        criticality: form.criticality,
        status: form.status,
        ipAddresses: splitList(form.ipAddresses),
        hostname: orNull(form.hostname),
        fqdn: orNull(form.fqdn),
        operatingSystem: orNull(form.operatingSystem),
        osVersion: orNull(form.osVersion),
        owner: orNull(form.owner),
        department: orNull(form.department),
        location: orNull(form.location),
        serialNumber: orNull(form.serialNumber),
        cloudProvider: orNull(form.cloudProvider),
        cloudRegion: source?.cloudRegion ?? null,
        cloudResourceId: orNull(form.cloudResourceId),
        tags: splitList(form.tags),
      })
    } catch {
      // 网格那边已经把后端的错误文案弹出来了，表单留在原地让人改
      return
    } finally {
      setPending(false)
    }

    reset()
    setLoadedId(null)
    onOpenChange(false)
  }

  const textField = (
    key: keyof FormState,
    label: string,
    placeholder?: string,
    mono?: boolean
  ) => (
    <Field className="gap-1.5">
      <FieldLabel htmlFor={`asset-${key}`}>{label}</FieldLabel>
      <Input
        id={`asset-${key}`}
        value={form[key]}
        placeholder={placeholder ?? t("common.optional")}
        className={mono ? "font-mono" : undefined}
        onChange={(event) => set(key)(event.target.value)}
      />
    </Field>
  )

  const selectField = <V extends string>(
    key: "type" | "criticality" | "status",
    label: string,
    options: readonly V[],
    labelKey: (v: string) => string
  ) => (
    <Field className="gap-1.5">
      <FieldLabel htmlFor={`asset-${key}`}>{label}</FieldLabel>
      <Select value={form[key]} onValueChange={(next) => next && set(key)(next as string)}>
        <SelectTrigger id={`asset-${key}`} className="w-full">
          <SelectValue>{t(labelKey(form[key]), form[key])}</SelectValue>
        </SelectTrigger>
        <SelectContent>
          {options.map((option) => (
            <SelectItem key={option} value={option}>
              {t(labelKey(option), option)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </Field>
  )

  return (
    <Sheet open={open} onOpenChange={handleOpenChange}>
      <SheetContent
        side="right"
        showCloseButton={false}
        initialFocus={false}
        className="inset-y-4! right-4! left-auto z-50 flex h-[calc(100svh-2rem)]! w-[min(32rem,calc(100vw-2rem))]! max-w-[32rem]! flex-col gap-0 overflow-hidden rounded-xl border-0! bg-popover p-0 outline-none"
      >
        <SheetHeader className="shrink-0 gap-0 border-b p-0">
          <div className="flex min-h-10 items-center justify-between gap-2 px-5">
            <SheetTitle className="text-base font-semibold tracking-tight">
              {isEdit ? t("asset.dialogEdit") : t("asset.dialogCreate")}
            </SheetTitle>
            <SheetCloseButton label={t("common.close")} />
          </div>
          <SheetDescription className="sr-only">
            {t("asset.dialogDesc")}
          </SheetDescription>
        </SheetHeader>

        <ScrollArea className="min-h-0 flex-1">
          <form id={FORM_ID} noValidate onSubmit={handleSubmit}>
            <FieldGroup className="gap-4 p-5">
              <Field className="gap-1.5">
                <FieldLabel htmlFor="asset-name">{t("asset.colName")}</FieldLabel>
                <InputGroup>
                  <InputGroupAddon>
                    <InputGroupText>
                      <TagIcon aria-hidden="true" />
                    </InputGroupText>
                  </InputGroupAddon>
                  <InputGroupInput
                    id="asset-name"
                    value={form.name}
                    placeholder={t("asset.namePlaceholder")}
                    aria-invalid={Boolean(errors["asset-name"])}
                    onChange={(event) => set("name")(event.target.value)}
                  />
                </InputGroup>
                <FieldError>{errors["asset-name"]}</FieldError>
              </Field>

              <div className="grid gap-3 sm:grid-cols-3">
                {selectField("type", t("asset.colType"), ASSET_TYPES, typeLabelKey)}
                {selectField("criticality", t("asset.colCriticality"), ASSET_CRITICALITIES, critLabelKey)}
                {selectField("status", t("asset.colStatus"), ASSET_STATUSES, statusLabelKey)}
              </div>

              {/* ── 网络地址 ── */}
              {textField("ipAddresses", t("asset.fieldIps"), "10.0.0.1, 10.0.0.2", true)}
              <div className="grid gap-3 sm:grid-cols-2">
                {textField("hostname", t("asset.fieldHostname"), undefined, true)}
                {textField("fqdn", t("asset.fieldFqdn"), undefined, true)}
              </div>

              {/* ── 系统与归属 ── */}
              <div className="grid gap-3 sm:grid-cols-2">
                {textField("operatingSystem", t("asset.fieldOs"))}
                {textField("osVersion", t("asset.fieldOsVersion"))}
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                {textField("owner", t("asset.colOwner"))}
                {textField("department", t("asset.fieldDepartment"))}
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                {textField("location", t("asset.fieldLocation"))}
                {textField("serialNumber", t("asset.fieldSerial"), undefined, true)}
              </div>

              {/* ── 云资源 ── */}
              <div className="grid gap-3 sm:grid-cols-2">
                {textField("cloudProvider", t("asset.fieldCloudProvider"), "aws / aliyun")}
                {textField("cloudResourceId", t("asset.fieldCloud"), undefined, true)}
              </div>

              {textField("tags", t("asset.fieldTags"), "prod, dmz")}
            </FieldGroup>
          </form>
        </ScrollArea>

        <SheetFooter className="grid min-w-0 shrink-0 grid-cols-2 gap-3 border-t bg-muted px-5 py-4">
          <SheetClose
            render={
              <Button type="button" variant="outline" className="w-full">
                {t("common.cancel")}
              </Button>
            }
          />
          <Button type="submit" form={FORM_ID} className="w-full" disabled={pending}>
            {pending ? t("common.saving") : t("common.save")}
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  )
}
