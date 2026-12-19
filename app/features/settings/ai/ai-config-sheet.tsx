// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 新建 / 编辑 AI 配置的抽屉。外壳与表单写法照 features/team/components/
 * invite-member-sheet.tsx（Sheet 壳、Field / FieldLabel / FieldError、
 * useFormErrors、底部两键动作条、Select 用 `<SelectValue>{label}</SelectValue>`）。
 *
 * 字段跟着 server/routes/configs.ts 的 aiCreateSchema 走，同旧页对话框：
 * 名称、服务商、描述、API Key、Base URL、Organization ID、模型（豆包叫接入点 ID，
 * 其他服务商带 datalist 预设）、Max Tokens、temperature、设为默认。
 *
 * 编辑时 API Key 预填后端打过码的值（sk-1****abcd）：原样送回后端会保留库里原
 * Key（mergePreservingMasked），改了才覆盖。
 *
 * ponytail: temperature 用原生 `<input type="range">`，app/components/ui 没有
 * slider；要跟模板别的滑杆统一时再换。
 */

import { useState, type FormEvent } from "react"
import { KeyRoundIcon, LinkIcon, TagIcon } from "lucide-react"

import { useLanguage } from "@/context/language-provider"
import { Button } from "@/components/ui/button"
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  InputGroupText,
} from "@/components/ui/input-group"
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
import { Switch } from "@/components/ui/switch"

import { useFormErrors } from "@/features/shared/use-form-errors"
import { SheetCloseButton } from "@/features/shared/sheet-close-button"

import type { AiConfig, AiConfigPatch, AiProvider } from "./api"
import { DEFAULT_FORM, MODEL_PRESETS, PROVIDER_OPTIONS, providerLabel } from "./data"

const FORM_ID = "ai-config-form"

export function AiConfigSheet({
  open,
  onOpenChange,
  onSave,
  source,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** 带 id 是 PATCH，不带是 POST；抛错表示保存失败，表单留在原地 */
  onSave: (input: { id?: string } & AiConfigPatch) => Promise<void>
  /** Non-null means edit; null means create. */
  source: AiConfig | null
}) {
  const { t, language } = useLanguage()
  const isEdit = source !== null

  const [name, setName] = useState("")
  const [provider, setProvider] = useState<AiProvider>(DEFAULT_FORM.provider)
  const [description, setDescription] = useState("")
  const [apiKey, setApiKey] = useState("")
  const [baseUrl, setBaseUrl] = useState("")
  const [organizationId, setOrganizationId] = useState("")
  const [model, setModel] = useState(DEFAULT_FORM.model)
  const [maxTokens, setMaxTokens] = useState(String(DEFAULT_FORM.maxTokens))
  const [temperature, setTemperature] = useState(DEFAULT_FORM.temperature)
  const [isDefault, setIsDefault] = useState(false)
  const [pending, setPending] = useState(false)

  const { errors, validate, clearError, resetErrors } = useFormErrors()

  // Same load-on-open guard the other sheets use: fill from the record the
  // row menu passed in, once per record.
  const [loadedId, setLoadedId] = useState<string | null>(null)
  if (open && source && loadedId !== source.id) {
    setLoadedId(source.id)
    setName(source.name)
    setProvider(source.provider)
    setDescription(source.description ?? "")
    setApiKey(source.auth?.apiKey ?? "")
    setBaseUrl(source.endpoint?.baseUrl ?? "")
    setOrganizationId(source.auth?.organizationId ?? "")
    setModel(source.modelParams?.model ?? "")
    setMaxTokens(String(source.modelParams?.maxTokens ?? DEFAULT_FORM.maxTokens))
    setTemperature(source.modelParams?.temperature ?? DEFAULT_FORM.temperature)
    setIsDefault(source.isDefault)
    resetErrors()
  }
  if (open && !source && loadedId !== null) setLoadedId(null)

  const isDoubao = provider === "DOUBAO"
  const presets = MODEL_PRESETS[provider] ?? []
  const hint = PROVIDER_OPTIONS.find((o) => o.value === provider)?.hint

  const rules = {
    "ai-name": () => (name.trim() ? undefined : t("validation.nameRequired")),
    "ai-api-key": () => (apiKey.trim() ? undefined : t("validation.apiKeyRequired")),
    "ai-model": () => (model.trim() ? undefined : t("validation.modelRequired")),
    "ai-max-tokens": () =>
      Number(maxTokens) >= 1 ? undefined : t("ai.maxTokensInvalid"),
  }

  function reset() {
    setName("")
    setProvider(DEFAULT_FORM.provider)
    setDescription("")
    setApiKey("")
    setBaseUrl("")
    setOrganizationId("")
    setModel(DEFAULT_FORM.model)
    setMaxTokens(String(DEFAULT_FORM.maxTokens))
    setTemperature(DEFAULT_FORM.temperature)
    setIsDefault(false)
    resetErrors()
  }

  function handleOpenChange(next: boolean) {
    if (!next) {
      reset()
      setLoadedId(null)
    }
    onOpenChange(next)
  }

  function handleProviderChange(next: string | null) {
    if (!next) return
    const nextProvider = next as AiProvider
    setProvider(nextProvider)
    // 换服务商时把模型换成它的第一个预设，同旧页；豆包没有预设，留给人填接入点
    const first = MODEL_PRESETS[nextProvider]?.[0]
    if (first) {
      setModel(first)
      clearError("ai-model")
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!validate(rules) || pending) return

    setPending(true)
    try {
      await onSave({
        id: source?.id,
        name: name.trim(),
        // 编辑时发空串才能清掉旧值（PATCH 缺省 = 不改），新建留空则不发
        description: isEdit ? description.trim() : description.trim() || undefined,
        provider,
        auth: {
          apiKey: apiKey.trim(),
          organizationId: isEdit ? organizationId.trim() : organizationId.trim() || undefined,
        },
        modelParams: {
          model: model.trim(),
          maxTokens: Number(maxTokens),
          temperature,
          topP: source?.modelParams?.topP ?? DEFAULT_FORM.topP,
        },
        // 后端 PATCH 把 endpoint 整列替换，表单没有 apiVersion 字段，先展开原值再覆盖
        // 表单管的两项，Azure / 自定义厂商必需的 apiVersion 才不会被编辑抹掉
        endpoint: {
          ...source?.endpoint,
          baseUrl: isEdit ? baseUrl.trim() : baseUrl.trim() || undefined,
          timeout: source?.endpoint?.timeout ?? DEFAULT_FORM.timeout,
        },
        isDefault,
      })
    } catch {
      // 面板那边已经把后端的错误文案弹出来了，表单留在原地让人改
      return
    } finally {
      setPending(false)
    }

    reset()
    setLoadedId(null)
    onOpenChange(false)
  }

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
              {isEdit ? t("ai.dialogEdit") : t("ai.dialogCreate")}
            </SheetTitle>
            <SheetCloseButton label={t("common.close")} />
          </div>
          <SheetDescription className="sr-only">{t("ai.dialogDesc")}</SheetDescription>
        </SheetHeader>

        <ScrollArea className="min-h-0 flex-1">
          <form id={FORM_ID} noValidate onSubmit={handleSubmit}>
            <FieldGroup className="gap-4 p-5">
              <div className="grid gap-3 sm:grid-cols-2">
                <Field className="gap-1.5">
                  <FieldLabel htmlFor="ai-name">{t("ai.name")}</FieldLabel>
                  <InputGroup>
                    <InputGroupAddon>
                      <InputGroupText>
                        <TagIcon aria-hidden="true" />
                      </InputGroupText>
                    </InputGroupAddon>
                    <InputGroupInput
                      id="ai-name"
                      value={name}
                      placeholder={t("ai.namePlaceholder")}
                      aria-invalid={Boolean(errors["ai-name"])}
                      onChange={(event) => {
                        setName(event.target.value)
                        clearError("ai-name")
                      }}
                    />
                  </InputGroup>
                  <FieldError>{errors["ai-name"]}</FieldError>
                </Field>

                <Field className="gap-1.5">
                  <FieldLabel htmlFor="ai-provider">{t("ai.provider")}</FieldLabel>
                  <Select value={provider} onValueChange={handleProviderChange}>
                    <SelectTrigger id="ai-provider" className="w-full">
                      <SelectValue>{providerLabel(provider, language)}</SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      {PROVIDER_OPTIONS.map((option) => (
                        <SelectItem key={option.value} value={option.value}>
                          {language === "zh" ? option.labelZh : option.labelEn}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Field>
              </div>

              <Field className="gap-1.5">
                <FieldLabel htmlFor="ai-description">{t("webhook.desc")}</FieldLabel>
                <Input
                  id="ai-description"
                  value={description}
                  placeholder={t("common.optional")}
                  onChange={(event) => setDescription(event.target.value)}
                />
              </Field>

              {/* ── API 认证 ── */}
              <Field className="gap-1.5">
                <FieldLabel htmlFor="ai-api-key">{t("ai.apiKey")}</FieldLabel>
                <InputGroup>
                  <InputGroupAddon>
                    <InputGroupText>
                      <KeyRoundIcon aria-hidden="true" />
                    </InputGroupText>
                  </InputGroupAddon>
                  <InputGroupInput
                    id="ai-api-key"
                    type="password"
                    autoComplete="off"
                    value={apiKey}
                    placeholder="sk-..."
                    aria-invalid={Boolean(errors["ai-api-key"])}
                    onChange={(event) => {
                      setApiKey(event.target.value)
                      clearError("ai-api-key")
                    }}
                  />
                </InputGroup>
                {isEdit ? (
                  <FieldDescription>
                    {t("ai.apiKeyKeepHint")}
                  </FieldDescription>
                ) : null}
                <FieldError>{errors["ai-api-key"]}</FieldError>
              </Field>

              <div className="grid gap-3 sm:grid-cols-2">
                <Field className="gap-1.5">
                  <FieldLabel htmlFor="ai-base-url">{t("ai.baseUrl")}</FieldLabel>
                  <InputGroup>
                    <InputGroupAddon>
                      <InputGroupText>
                        <LinkIcon aria-hidden="true" />
                      </InputGroupText>
                    </InputGroupAddon>
                    <InputGroupInput
                      id="ai-base-url"
                      value={baseUrl}
                      placeholder={hint || t("common.optional")}
                      onChange={(event) => setBaseUrl(event.target.value)}
                    />
                  </InputGroup>
                  <FieldDescription>{t("ai.baseUrlHint")}</FieldDescription>
                </Field>

                <Field className="gap-1.5">
                  <FieldLabel htmlFor="ai-org-id">{t("ai.orgId")}</FieldLabel>
                  <Input
                    id="ai-org-id"
                    value={organizationId}
                    placeholder={t("common.optional")}
                    onChange={(event) => setOrganizationId(event.target.value)}
                  />
                </Field>
              </div>

              {/* ── 模型参数 ── */}
              <div className="grid gap-3 sm:grid-cols-2">
                <Field className="gap-1.5">
                  <FieldLabel htmlFor="ai-model">
                    {isDoubao ? t("ai.modelDoubao") : t("ai.model")}
                  </FieldLabel>
                  <Input
                    id="ai-model"
                    value={model}
                    list={presets.length > 0 ? `ai-model-presets-${provider}` : undefined}
                    placeholder={
                      isDoubao ? t("ai.modelDoubaoPlaceholder") : t("ai.modelOtherPlaceholder")
                    }
                    aria-invalid={Boolean(errors["ai-model"])}
                    onChange={(event) => {
                      setModel(event.target.value)
                      clearError("ai-model")
                    }}
                  />
                  {presets.length > 0 ? (
                    <datalist id={`ai-model-presets-${provider}`}>
                      {presets.map((preset) => (
                        <option key={preset} value={preset} />
                      ))}
                    </datalist>
                  ) : null}
                  <FieldDescription>
                    {isDoubao ? t("ai.modelDoubaoHint") : t("ai.modelOtherHint")}
                  </FieldDescription>
                  <FieldError>{errors["ai-model"]}</FieldError>
                </Field>

                <Field className="gap-1.5">
                  <FieldLabel htmlFor="ai-max-tokens">{t("ai.maxTokens")}</FieldLabel>
                  <Input
                    id="ai-max-tokens"
                    type="number"
                    min={1}
                    value={maxTokens}
                    aria-invalid={Boolean(errors["ai-max-tokens"])}
                    onChange={(event) => {
                      setMaxTokens(event.target.value)
                      clearError("ai-max-tokens")
                    }}
                  />
                  <FieldError>{errors["ai-max-tokens"]}</FieldError>
                </Field>
              </div>

              <Field className="gap-1.5">
                <FieldLabel htmlFor="ai-temperature">
                  Temperature: {temperature.toFixed(1)}
                </FieldLabel>
                <input
                  id="ai-temperature"
                  type="range"
                  min={0}
                  max={2}
                  step={0.1}
                  value={temperature}
                  className="w-full accent-primary"
                  onChange={(event) => setTemperature(Number(event.target.value))}
                />
                <FieldDescription>{t("ai.temperatureHint")}</FieldDescription>
              </Field>

              <Field orientation="horizontal" className="gap-2">
                <Switch
                  id="ai-is-default"
                  checked={isDefault}
                  onCheckedChange={(checked: boolean) => setIsDefault(checked)}
                />
                <FieldLabel htmlFor="ai-is-default" className="font-normal">
                  {t("ai.isDefault")}
                </FieldLabel>
              </Field>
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
