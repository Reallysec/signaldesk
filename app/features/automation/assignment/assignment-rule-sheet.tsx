// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 新建 / 编辑分派规则抽屉。字段写法照 features/settings/ai/ai-config-sheet.tsx，
 * 外壳是 settings-dialogs 的 EditorSheet。
 *
 * 目标处理组：用户组接口可用时是 Select（取组名），402 / 403 或还没拿到时退成
 * Input，占位「如：SOC-L1」。旧规则的组名不在当前列表里时补成一个选项，否则
 * Select 会显示空白。
 */

import { useState, type FormEvent } from "react"
import { toast } from "sonner"

import { useLanguage } from "@/context/language-provider"
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
import { useFormErrors } from "@/features/shared/use-form-errors"
import { useUserGroups } from "@/features/team/api"
import { EditorSheet } from "@/features/settings/components/settings-dialogs"
import { EditionBadge, openUpgrade, useFeatureLicensed } from "@/features/shared/edition-badge"

import { isPremiumStrategy, parseSkillInput } from "../../../../server/services/assignment-basic"

import {
  ASSIGNMENT_STRATEGIES,
  CONDITION_FIELDS,
  useSaveAssignmentRule,
  type AssignmentRule,
  type AssignmentStrategy,
  type ConditionField,
} from "./api"
import { ConditionBuilder, type ConditionDraft } from "./condition-builder"
import { STRATEGY_LABEL_KEY } from "./labels"

export function AssignmentRuleSheet({
  open,
  onOpenChange,
  source,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  source: AssignmentRule | null
}) {
  const { t } = useLanguage()
  const save = useSaveAssignmentRule()
  const groupsQuery = useUserGroups(open)
  const groups = groupsQuery.data?.groups ?? null
  const isEdit = source !== null
  const premiumLicensed = useFeatureLicensed("auto_assignment")

  const [name, setName] = useState("")
  const [description, setDescription] = useState("")
  const [priority, setPriority] = useState("0")
  const [strategy, setStrategy] = useState<AssignmentStrategy>("LEAST_LOADED")
  const [targetGroup, setTargetGroup] = useState("")
  const [skills, setSkills] = useState("")
  const [conditions, setConditions] = useState<ConditionDraft[]>([])
  const [respectMaxWip, setRespectMaxWip] = useState(true)
  const [onlyAvailableUsers, setOnlyAvailableUsers] = useState(false)
  const [isDefault, setIsDefault] = useState(false)
  const { errors, validate, clearError, resetErrors } = useFormErrors()

  // 同 AnnouncementEditorSheet：打开时按 source 灌一次表单
  const [loadedId, setLoadedId] = useState<string | null>(null)
  const targetId = source?.id ?? "__new__"
  if (open && loadedId !== targetId) {
    setLoadedId(targetId)
    setName(source?.name ?? "")
    setDescription(source?.description ?? "")
    setPriority(String(source?.priority ?? 0))
    setStrategy(source?.strategy ?? "LEAST_LOADED")
    setTargetGroup(source?.targetGroup ?? "")
    setSkills((source?.skillRequirements ?? []).join(", "))
    setConditions(
      (source?.conditions ?? []).map((c) => ({
        // 后端 field 是自由字符串，不在四选一里的按第一项兜住，避免 Select 空白
        field: (CONDITION_FIELDS as string[]).includes(c.field)
          ? (c.field as ConditionField)
          : "priority",
        operator: c.operator,
        value: Array.isArray(c.value) ? c.value.join(", ") : c.value,
      }))
    )
    setRespectMaxWip(source?.respectMaxWip ?? true)
    setOnlyAvailableUsers(source?.onlyAvailableUsers ?? false)
    setIsDefault(source?.isDefault ?? false)
    resetErrors()
  }

  const groupNames = groups ? groups.map((g) => g.name) : null
  if (groupNames && targetGroup && !groupNames.includes(targetGroup)) groupNames.push(targetGroup)

  const rules = {
    "ar-name": () => (name.trim() ? undefined : t("validation.nameRequired")),
    "ar-target": () => (targetGroup.trim() ? undefined : t("validation.targetGroupRequired")),
    "ar-skills": () =>
      strategy === "SKILL_MATCH" && parseSkillInput(skills).length === 0
        ? t("assignment.skillsRequired")
        : undefined,
    "ar-conditions": () =>
      conditions.some((c) => !c.value.trim())
        ? t("assignment.conditionValueRequired")
        : undefined,
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!validate(rules) || save.isPending) return
    save.mutate(
      {
        id: source?.id,
        name: name.trim(),
        description: description.trim(),
        priority: Number(priority) || 0,
        strategy,
        targetGroup: targetGroup.trim(),
        // 换成别的策略时不动已存的技能，改回来不用重填
        ...(strategy === "SKILL_MATCH" ? { skillRequirements: parseSkillInput(skills) } : {}),
        conditions: conditions.map((c) => ({ ...c, value: c.value.trim() })),
        respectMaxWip,
        onlyAvailableUsers,
        isDefault,
      },
      {
        onSuccess: () => {
          toast.success(isEdit ? t("common.updated") : t("common.created"))
          setLoadedId(null)
          onOpenChange(false)
        },
        onError: (e) => toast.error(e instanceof Error ? e.message : t("common.saveFailed")),
      }
    )
  }

  return (
    <EditorSheet
      open={open}
      onOpenChange={(next) => {
        if (!next) setLoadedId(null)
        onOpenChange(next)
      }}
      title={isEdit ? t("assignment.dialogEdit") : t("assignment.dialogCreate")}
      description={t("assignment.dialogDesc")}
      formId="assignment-rule-form"
      onSubmit={handleSubmit}
      pending={save.isPending}
    >
      <Field className="gap-1.5">
        <FieldLabel htmlFor="ar-name">{t("assignment.name")}</FieldLabel>
        <Input
          id="ar-name"
          value={name}
          maxLength={100}
          placeholder={t("assignment.namePlaceholder")}
          aria-invalid={Boolean(errors["ar-name"])}
          onChange={(e) => {
            setName(e.target.value)
            clearError("ar-name")
          }}
        />
        <FieldError>{errors["ar-name"]}</FieldError>
      </Field>

      <Field className="gap-1.5">
        <FieldLabel htmlFor="ar-description">{t("assignment.description")}</FieldLabel>
        <Textarea
          id="ar-description"
          value={description}
          rows={3}
          placeholder={t("assignment.descriptionPlaceholder")}
          onChange={(e) => setDescription(e.target.value)}
        />
      </Field>

      <div className="grid gap-3 sm:grid-cols-2">
        <Field className="gap-1.5">
          <FieldLabel htmlFor="ar-strategy">{t("assignment.strategy")}</FieldLabel>
          <Select
            value={strategy}
            onValueChange={(next) => {
              if (!next) return
              // 付费策略看得见、点得了：没授权就弹升级框，选择不生效
              if (isPremiumStrategy(next as AssignmentStrategy) && !premiumLicensed) {
                openUpgrade({ feature: "auto_assignment" })
                return
              }
              setStrategy(next as AssignmentStrategy)
              clearError("ar-skills")
            }}
          >
            <SelectTrigger id="ar-strategy">
              <SelectValue>{t(STRATEGY_LABEL_KEY[strategy])}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              {ASSIGNMENT_STRATEGIES.map((value) => {
                const locked = isPremiumStrategy(value) && !premiumLicensed
                return (
                  <SelectItem key={value} value={value}>
                    {t(STRATEGY_LABEL_KEY[value])}
                    {locked ? <EditionBadge feature="auto_assignment" className="ms-auto" /> : null}
                  </SelectItem>
                )
              })}
            </SelectContent>
          </Select>
        </Field>

        <Field className="gap-1.5">
          <FieldLabel htmlFor="ar-priority">{t("assignment.priority")}</FieldLabel>
          <Input
            id="ar-priority"
            type="number"
            step={1}
            value={priority}
            onChange={(e) => setPriority(e.target.value)}
          />
        </Field>
      </div>

      <Field className="gap-1.5">
        <FieldLabel htmlFor="ar-target">{t("assignment.targetGroup")}</FieldLabel>
        {groupNames ? (
          <Select
            value={targetGroup}
            onValueChange={(next) => {
              if (!next) return
              setTargetGroup(next)
              clearError("ar-target")
            }}
          >
            <SelectTrigger id="ar-target" aria-invalid={Boolean(errors["ar-target"])}>
              <SelectValue placeholder={t("assignment.targetGroupPlaceholder")}>
                {targetGroup || undefined}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              {groupNames.map((value) => (
                <SelectItem key={value} value={value}>
                  {value}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : (
          <Input
            id="ar-target"
            value={targetGroup}
            placeholder={t("assignment.targetGroupPlaceholder")}
            aria-invalid={Boolean(errors["ar-target"])}
            onChange={(e) => {
              setTargetGroup(e.target.value)
              clearError("ar-target")
            }}
          />
        )}
        <FieldError>{errors["ar-target"]}</FieldError>
      </Field>

      {strategy === "SKILL_MATCH" ? (
        <Field className="gap-1.5">
          <FieldLabel htmlFor="ar-skills">{t("assignment.skills")}</FieldLabel>
          <Input
            id="ar-skills"
            value={skills}
            placeholder="forensics, malware"
            aria-invalid={Boolean(errors["ar-skills"])}
            onChange={(e) => {
              setSkills(e.target.value)
              clearError("ar-skills")
            }}
          />
          <FieldDescription>{t("assignment.skillsHint")}</FieldDescription>
          <FieldError>{errors["ar-skills"]}</FieldError>
        </Field>
      ) : null}

      <ConditionBuilder
        conditions={conditions}
        onChange={(next) => {
          setConditions(next)
          clearError("ar-conditions")
        }}
      />
      <FieldError>{errors["ar-conditions"]}</FieldError>

      <Field orientation="horizontal" className="gap-2">
        <Switch
          id="ar-respect-wip"
          checked={respectMaxWip}
          onCheckedChange={(checked: boolean) => setRespectMaxWip(checked)}
        />
        <FieldLabel htmlFor="ar-respect-wip" className="font-normal">
          {t("assignment.respectMaxWip")}
        </FieldLabel>
      </Field>

      <Field orientation="horizontal" className="gap-2">
        <Switch
          id="ar-only-available"
          checked={onlyAvailableUsers}
          onCheckedChange={(checked: boolean) => setOnlyAvailableUsers(checked)}
        />
        <FieldLabel htmlFor="ar-only-available" className="font-normal">
          {t("assignment.onlyAvailableUsers")}
        </FieldLabel>
      </Field>

      <Field orientation="horizontal" className="gap-2">
        <Switch
          id="ar-is-default"
          checked={isDefault}
          onCheckedChange={(checked: boolean) => setIsDefault(checked)}
        />
        <FieldLabel htmlFor="ar-is-default" className="font-normal">
          {t("assignment.isDefault")}
        </FieldLabel>
      </Field>
    </EditorSheet>
  )
}
