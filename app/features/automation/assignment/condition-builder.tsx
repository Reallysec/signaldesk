// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 匹配条件构建器：抽屉里的一组条件行，每行 字段 Select + 运算符 Select + 值 Input +
 * 删除。不画表格，行间距照抽屉里其他 Field 行。值只收字符串（旧页同样如此；
 * 后端 in 也接受字符串），编辑时数组值用逗号拼回一个字符串。
 */

import { PlusIcon, Trash2Icon } from "lucide-react"

import { useLanguage } from "@/context/language-provider"
import { Button } from "@/components/ui/button"
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"

import {
  CONDITION_FIELDS,
  CONDITION_OPERATORS,
  type ConditionField,
  type ConditionOperator,
} from "./api"
import { FIELD_LABEL_KEY, OPERATOR_LABEL_KEY } from "./labels"

export interface ConditionDraft {
  field: ConditionField
  operator: ConditionOperator
  value: string
}

export function ConditionBuilder({
  conditions,
  onChange,
}: {
  conditions: ConditionDraft[]
  onChange: (next: ConditionDraft[]) => void
}) {
  const { t } = useLanguage()

  function patch(index: number, part: Partial<ConditionDraft>) {
    onChange(conditions.map((c, i) => (i === index ? { ...c, ...part } : c)))
  }

  return (
    <Field className="gap-1.5">
      <div className="flex items-center justify-between gap-2">
        <FieldLabel>{t("assignment.conditions")}</FieldLabel>
        <Button
          type="button"
          variant="outline"
          size="default"
          onClick={() => onChange([...conditions, { field: "priority", operator: "eq", value: "" }])}
        >
          <PlusIcon aria-hidden="true" />
          {t("assignment.addCondition")}
        </Button>
      </div>
      {conditions.length === 0 ? (
        <FieldDescription>{t("common.noData")}</FieldDescription>
      ) : (
        <div className="flex flex-col gap-2">
          {conditions.map((condition, index) => (
            <div key={index} className="grid grid-cols-[1fr_1fr_1.4fr_auto] items-center gap-2">
              <Select
                value={condition.field}
                onValueChange={(next) => next && patch(index, { field: next as ConditionField })}
              >
                <SelectTrigger aria-label={t("assignment.conditionField")}>
                  <SelectValue>{t(FIELD_LABEL_KEY[condition.field])}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {CONDITION_FIELDS.map((value) => (
                    <SelectItem key={value} value={value}>
                      {t(FIELD_LABEL_KEY[value])}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Select
                value={condition.operator}
                onValueChange={(next) =>
                  next && patch(index, { operator: next as ConditionOperator })
                }
              >
                <SelectTrigger aria-label={t("assignment.conditionOperator")}>
                  <SelectValue>{t(OPERATOR_LABEL_KEY[condition.operator])}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {CONDITION_OPERATORS.map((value) => (
                    <SelectItem key={value} value={value}>
                      {t(OPERATOR_LABEL_KEY[value])}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Input
                value={condition.value}
                aria-label={t("assignment.conditionValue")}
                placeholder={t("assignment.conditionValuePlaceholder")}
                onChange={(e) => patch(index, { value: e.target.value })}
              />
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={t("common.delete")}
                onClick={() => onChange(conditions.filter((_, i) => i !== index))}
              >
                <Trash2Icon aria-hidden="true" />
              </Button>
            </div>
          ))}
        </div>
      )}
    </Field>
  )
}
