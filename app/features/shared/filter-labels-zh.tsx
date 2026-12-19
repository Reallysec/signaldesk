// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import type { FilterLabels, FilterOperator } from "@/components/reui/filters/filters-types"
import type { FilterOperatorLabels } from "@/components/reui/filters/filters-operators"
import { useMemo } from "react"

import { useLanguage } from "@/context/language-provider"
import { SELECT_OPERATORS, TEXT_OPERATORS } from "./filter-operators"

/**
 * ReUI Filters 组件的中文文案。组件自带一套英文默认值（filters-i18n.tsx），
 * 通过 labels / operatorLabels 两个 prop 覆盖。这套词只属于这个控件，
 * 不进全局字典：120 多条键塞进 zh.ts 只会让别的页面翻字典更慢。
 * 英文界面直接用组件默认值。
 */
export const FILTER_LABELS_ZH: FilterLabels = {
  addFilter: "添加筛选",
  advancedFilter: "高级筛选",
  showRecords: "在此视图中显示记录",
  builderEmpty: "还没有筛选条件",
  builderEmptyHint: "添加一个筛选条件缩小范围。",
  addCondition: "添加条件",
  addConditionGroup: "添加条件组",
  addToGroup: "向此组添加条件",
  removeGroup: "删除条件组",
  wrapInGroup: "包成条件组",
  ungroup: "取消分组",
  moveToTopLevel: "移到顶层",
  moveToGroup: (position) => `移到第 ${position} 组`,
  reorder: "调整顺序",
  reorderHint: "按住 Alt 再按上下方向键可调整顺序",
  groupAll: "以下条件全部成立…",
  groupAny: "以下条件任一成立…",
  groupPlaceholder: "把条件拖到这里",
  rowLabel: (condition, depth) => `${condition}，第 ${depth} 层`,
  groupLabel: (description, depth) => `${description}，第 ${depth} 层`,
  groupAnnouncement: (added) => (added ? "已添加条件组" : "已删除条件组"),
  reorderAnnouncement: (label, position, total) =>
    `${label} 已移到第 ${position} / ${total} 位`,
  moveAnnouncement: (label, destination, position, total) =>
    `${label} 已移入 ${destination}，第 ${position} / ${total} 位`,
  clearAll: "全部清除",
  groupMenu: "条件组选项",
  searchFields: "搜索字段…",
  searchOperators: "搜索条件…",
  searchOptions: "搜索…",
  back: "返回",
  clear: "清除",
  apply: "应用",
  discard: "放弃更改",
  empty: "没有结果",
  loading: "加载中…",
  loadingMore: "加载更多…",
  loadMore: "加载更多",
  error: "加载失败",
  retry: "重试",
  where: "其中",
  and: "且",
  or: "或",
  combinator: "切换且 / 或",
  combinatorLabel: (word) => `${word}，切换且 / 或`,
  duplicate: "复制",
  negate: "取反",
  convertToAdvanced: "高级编辑器",
  remove: "删除",
  chipMenu: (fieldLabel) => `${fieldLabel} 筛选选项`,
  filtersLabel: "筛选",
  filterLabel: (condition) => condition,
  readOnly: "只读，这些筛选条件不可修改。",
  pathSeparator: " > ",
  valuePlaceholder: "输入文字…",
  selectPlaceholder: "请选择…",
  noValue: "无值",
  selectCondition: "选择条件",
  incomplete: "条件不完整",
  branchAffordance: "展开列表",
  exclusiveHint: "不能与其他选项同时选",
  exclusiveAnnouncement: (label, cleared) => `已选 ${label}，另 ${cleared} 项已清除。`,
  itemCount: (count) => `${count} 项`,
  fieldsLabel: "字段",
  resultsAnnouncement: (count) => `${count} 条结果`,
  actionsLabel: "操作",
  stepAnnouncement: (step, label) => {
    if (step === "field") return `选择字段。${label}`
    if (step === "operator") return `为 ${label} 选择条件`
    return `为 ${label} 输入值`
  },
  countAnnouncement: (count) => `已应用 ${count} 个筛选`,
  valueCount: (count) => `已选 ${count} 项`,
  valueDetail: (summary, values) => `${summary}：${values.join("、")}`,
  valueRange: (from, to) => `${from} 至 ${to}`,
  rangeFrom: (fieldLabel) => `${fieldLabel} 从`,
  rangeTo: (fieldLabel) => `${fieldLabel} 到`,
  rangeSeparator: "至",
  negated: (operatorLabel) => `非${operatorLabel}`,
  issueOperator: "请选择条件",
  issueValue: "请输入值",
  issueRange: "请输入范围的两端",
  issueRangeOrder: "范围的终点早于起点",
  issueEmptyGroup: "这个条件组还没有条件",
  issueSummary: (count) => `${count} 行需要处理`,
}

export const FILTER_OPERATOR_LABELS_ZH: FilterOperatorLabels = {
  contains: "包含",
  not_contains: "不包含",
  starts_with: "开头是",
  ends_with: "结尾是",
  is: "是",
  is_not: "不是",
  is_any_of: "是其中任一",
  is_none_of: "都不是",
  has_any_of: "含其中任一",
  has_all_of: "含全部",
  has_none_of: "都不含",
  eq: "等于",
  neq: "不等于",
  gt: "大于",
  gte: "大于等于",
  lt: "小于",
  lte: "小于等于",
  between: "介于",
  not_between: "不介于",
  is_before: "早于",
  is_after: "晚于",
  is_on_or_before: "不晚于",
  is_on_or_after: "不早于",
  empty: "为空",
  not_empty: "不为空",
}

/**
 * 传给 <Filters labels operatorLabels>：中文给整套，英文回落组件默认。
 * 字段级 `operators` 数组（features/shared/filter-operators.ts）是预先带英文 label 的，
 * 组件的 operatorLabels 管不到它，所以这里一并给出按语言重打标签的 text / select 列表。
 */
export function useFilterLabels() {
  const { language } = useLanguage()
  return useMemo(() => {
    const zh = language === "zh"
    const relabel = (list: readonly FilterOperator[]) =>
      zh ? list.map((op) => ({ ...op, label: FILTER_OPERATOR_LABELS_ZH[op.value] ?? op.label })) : [...list]
    return {
      // 直接铺给 <Filters {...} /> 的两个 prop
      props: {
        labels: zh ? FILTER_LABELS_ZH : undefined,
        operatorLabels: zh ? FILTER_OPERATOR_LABELS_ZH : undefined,
      },
      operators: { text: relabel(TEXT_OPERATORS), select: relabel(SELECT_OPERATORS) },
    }
  }, [language])
}
