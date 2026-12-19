// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * Ported from ReUI block `solution-agents-8`.
 * Source: https://reui.io/r/base-nova/solution-agents-8.json (components/case-results.tsx)
 * Preview: https://reui.io/preview/base/solution-agents-8
 *
 * Structure verbatim: `DataGrid` → `Frame variant="default"` → `FrameHeader`
 * carrying a `Field`+`Switch` → `FramePanel p-0! shadow-none!` with the
 * `Filters` + Clear row over `DataGridScrollArea`/`DataGridTable` → `FrameFooter`
 * with `DataGridPagination`. `pageSize: 5` is the block's own default. Changes:
 *
 * Mechanical
 *   1. `IconPlaceholder` resolved to its `lucide` prop.
 *   2. Renamed to the domain — see `scorecard-columns.tsx` for the full map.
 *      The block's six filter fields become agent / team / queue / status /
 *      priority / lead.
 *   3. `IReportPeriod` is not carried over. The block hands the grid a whole
 *      period object because its sibling chart needs the trend and the release
 *      markers; here the two month labels are two strings in `./data`, and the
 *      rows come from the seed. Nothing else in that interface had a consumer.
 *
 * 数据（本轮改动）
 *   4. 行来自 GET /api/users/workload（复用团队页的 fetchWorkload），只列在岗的
 *      分析师与 SOC 主管，字段对应表见 ./data.tsx。
 *   5. "Regressions Only" → 「只看下滑」：达标率低于 SLA_TIERS.uneven 的人。
 *      模板的 queue / lead / priority 筛选项后端没有对应字段，去掉；Queue 改成
 *      按所属组（assignmentGroups[0]）筛。教练备注没有，行不再可展开。
 *
 * Filters v2, 2026-08-21
 *   6. The block's toolbar was `@reui/filters` v1, a single 2164-line module
 *      whose state was a FLAT `Filter[]`. ReUI replaced it with the v2 family
 *      under `components/reui/filters/`, whose state is a query TREE and whose
 *      exports share nothing with v1 (v1 had 16, v2 has 220, intersection
 *      zero). What changed here, and nothing else did:
 *        - `Filter[]` + `onChange` become `FilterQuery` + `onQueryChange`, and
 *          the six `FilterFieldConfig`s become `FilterField`s (`key` → `id`).
 *          The four `w-*` widths the fields carried are dropped: v2's
 *          `className` lands on the option editor's PANEL rather than on an
 *          inline control, and the panels size themselves.
 *        - `getActiveFilters` + `filterValue` + `applyFilters` are now
 *          `flattenFilterConditions(query)` fed into the SAME operator switch,
 *          which is why every operator this grid learned today still works.
 *        - the bespoke Clear button becomes the primitive's own `showClear`,
 *          which clears through `onQueryChange` and so still resets the page.
 *        - `customValueRenderer` becomes the field's `renderValue`, and the
 *          option lists gained the mark their COLUMN draws: see `filterFields`.
 */

import { useCallback, useMemo, useState } from "react"
import {
  DataGrid,
  dataGridFeatures,
} from "@/components/reui/data-grid/data-grid"
import { DataGridPagination } from "@/components/reui/data-grid/data-grid-pagination"
import { DataGridScrollArea } from "@/components/reui/data-grid/data-grid-scroll-area"
import { DataGridTable } from "@/components/reui/data-grid/data-grid-table"
import {
  createFilterQuery,
  createFilterRule,
  Filters,
  flattenFilterConditions,
  type FilterField,
  type FilterQuery,
} from "@/components/reui/filters/filters"
// `FilterCondition` is the one name the family barrel does not re-export: its
// `export type *` covers `filters-types`, and this interface lives beside
// `flattenFilterConditions` in `filters-query`. Verified against the export
// block at `filters.tsx:1161-1185`.
import { type FilterCondition } from "@/components/reui/filters/filters-query"
import {
  Frame,
  FrameDescription,
  FrameFooter,
  FrameHeader,
  FramePanel,
  FrameTitle,
} from "@/components/reui/frame"
import {
  useTable,
  type ColumnSizingState,
  type ColumnVisibilityState,
  type PaginationState,
  type SortingState,
} from "@tanstack/react-table"

import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { Field, FieldLabel } from "@/components/ui/field"
import { Separator } from "@/components/ui/separator"
import { Switch } from "@/components/ui/switch"
import { TooltipProvider } from "@/components/ui/tooltip"
import { withDefaultOperators } from "@/features/shared/filter-default-operator"
import { useFilterLabels } from "@/features/shared/filter-labels-zh"
import { useLanguage } from "@/context/language-provider"
import type { WorkloadSummary } from "@/features/team/api"
import { useReportWorkload } from "../api"
import { createScorecardColumns, ScorecardStatusBadge } from "./scorecard-columns"
import {
  SCORECARD_STATUS_LABEL,
  toScorecardRows,
  type IAgentScorecard,
  type ScorecardStatus,
} from "./data"
import { CircleDotIcon, FilterIcon, FolderIcon, UserIcon } from "lucide-react"

const STATUS_VALUES = ["slipping", "uneven", "steady"] as const

/**
 * An option list whose mark already carries its own word.
 *
 * `filters-editors.tsx:934-945` draws every option row as icon-then-label, and
 * a Badge is not a swatch: it contains the label. Measured on /reports with the
 * badges in and this class out, the four Status rows read "Slipping Slipping",
 * "Uneven Uneven", "Improving Improving", "Steady Steady". The text stays in
 * the accessible name — `sr-only`, not `hidden` — so the row still announces
 * "Slipping" and the search box still matches it; only the second copy of the
 * word goes.
 *
 * It rides on `field.className`, which the primitive lands on the option
 * editor's own panel (`filters-editors.tsx:1147`), so it can reach nothing but
 * the two fields that opt in. `:has()` is the primitive's own idiom for exactly
 * this, on the list one line above: "scoped to this one list, a compound whose
 * descendant exists on at most ONE row".
 */
const BADGE_OPTION_LIST =
  "[&_[data-slot=filter-menu-icon]:has(>[data-slot=badge])+span]:sr-only"

/** The operators that take no value at all. `arity: "none"` in v2's catalog. */
const VALUELESS_OPERATORS = new Set(["empty", "not_empty"])

/**
 * Whether a condition should narrow the rows.
 *
 * `flattenFilterConditions` already drops a rule with no operator yet, so this
 * only has to answer the other half: a rule whose operator is chosen and whose
 * VALUE is still blank must not filter, or picking "Team is" would empty the
 * grid before the user reached the list.
 *
 * `empty` and `not_empty` are the exception and the reason this is not a bare
 * `values.length` test. They are complete with no value, and v1's own
 * `getActiveFilters` discarded them: measured on /reports 2026-08-21, picking
 * "is empty" over 10 agents left all 10 on screen. v2 emits them as
 * `values: []` like any other value-less rule, so the hole is still reachable
 * and this is still the guard that closes it. Re-measured after the migration
 * — see the driver run in the delivery notes.
 */
function isActiveCondition(condition: FilterCondition) {
  if (VALUELESS_OPERATORS.has(condition.operator)) return true

  const { values } = condition
  if (values.length === 0) return false
  if (
    values.every((value) => typeof value === "string" && value.trim() === "")
  ) {
    return false
  }
  if (values.every((value) => value === null || value === undefined)) {
    return false
  }
  if (values.every((value) => Array.isArray(value) && value.length === 0)) {
    return false
  }

  return true
}

/**
 * What each field searches.
 *
 * `agent` is the one that changed. It used to join
 * `[name, queue, note.title, note.description]`, so a field labelled Agent
 * searched coaching-note prose: typing "refund" matched Priya Patel because of
 * a sentence in her note, and nothing on screen said why. Narrowed to the name,
 * which is also the only shape that makes the field's own operator list honest
 * — `is`, `is not`, `starts with` and `ends with` all compare against the WHOLE
 * haystack, so with the queue and two paragraphs in it, "Agent is Sarah Chen"
 * could never match. The queue is still filterable; it has its own field.
 */
function filterValue(row: IAgentScorecard, field: string) {
  switch (field) {
    case "agent":
      return row.name
    case "team":
      return row.team
    case "status":
      return row.status
    default:
      return row[field as keyof IAgentScorecard]
  }
}

/**
 * One condition against one row.
 *
 * The switch is `contacts-grid.tsx`'s complete set, which this grid was missing
 * five of until today: without them it fell to `default: return true`, so
 * choosing any of them left every row on screen — the control moved, the grid
 * did not. Measured before that fix with "patel" over 10 rows: starts with
 * → 10 (should be 0), ends with → 10 (should be 1), is empty → 10,
 * is not empty → 10.
 *
 * Both operator vocabularies are answered. v2's catalog renamed three of them
 * (`is_not_any_of` → `is_none_of`, `equals` → `eq`, `not_equals` → `neq`) and a
 * name this switch does not know is a silent no-op, which is the exact defect
 * above. The v1 names cost one line each and keep a stored query written by the
 * old bar working.
 */
function matchesCondition(row: IAgentScorecard, condition: FilterCondition) {
  const { operator, values } = condition
  const fieldValue = filterValue(row, condition.field) ?? ""

  const matched = (() => {
    switch (operator) {
      case "is":
        return values.includes(fieldValue)
      case "is_not":
        return !values.includes(fieldValue)
      case "is_any_of":
        return values.some((value) => fieldValue === value)
      case "is_none_of":
      case "is_not_any_of":
        return !values.some((value) => fieldValue === value)
      case "contains": {
        const tokens = values
          .map((value) => String(value).trim())
          .filter(Boolean)
        if (tokens.length === 0) return true

        return tokens.some((token) =>
          String(fieldValue).toLowerCase().includes(token.toLowerCase())
        )
      }
      case "not_contains":
        return !values.some((value) =>
          String(fieldValue).toLowerCase().includes(String(value).toLowerCase())
        )
      case "starts_with":
        return values.some((value) =>
          String(fieldValue)
            .toLowerCase()
            .startsWith(String(value).toLowerCase())
        )
      case "ends_with":
        return values.some((value) =>
          String(fieldValue).toLowerCase().endsWith(String(value).toLowerCase())
        )
      case "eq":
      case "equals":
        return fieldValue === values[0]
      case "neq":
      case "not_equals":
        return fieldValue !== values[0]
      case "empty":
        return fieldValue === "" || fieldValue == null
      case "not_empty":
        return fieldValue !== "" && fieldValue != null
      default:
        return true
    }
  })()

  // Negate flips a rule in place when its operator has no declared inverse
  // (`starts with`, `ends with`). Without this the chip reads "not starts with"
  // and the grid does not move, which is the same class of lie as a missing
  // case above.
  return condition.negated ? !matched : matched
}

/**
 * The bar's opening state: one "Agent contains ___" chip, which is what v1
 * opened with and what both sibling grids still do
 * (`contacts-grid.tsx:300`, `members-grid.tsx:417`).
 *
 * The migration briefly opened this bar EMPTY, on the reasoning that v2 draws
 * its own Add filter trigger so a seeded chip is redundant. That reasoning is
 * sound on its own and wrong across the product: three grids then had two
 * behaviours, and /reports was the odd one — no chip, and no Clear button,
 * where the other two showed both. Owner reported it as the filters being
 * "chala". Consistency wins; if all three should open empty instead, change
 * all three.
 *
 * `createFilterRule` takes a literal `id` rather than generating one: a
 * generated id differs between the server and client render and breaks
 * hydration, which is why both siblings hard-code theirs too.
 */
function createDefaultScorecardQuery(): FilterQuery {
  return createFilterQuery([
    createFilterRule({
      id: "scorecard-filter-agent",
      path: ["agent"],
      operator: "contains",
    }),
  ])
}

function applyFilters(data: IAgentScorecard[], query: FilterQuery) {
  return flattenFilterConditions(query)
    .filter(isActiveCondition)
    .reduce<IAgentScorecard[]>(
      (rows, condition) =>
        rows.filter((row) => matchesCondition(row, condition)),
      data
    )
}

export function AgentScorecard({
  className,
  initialWorkload,
}: {
  className?: string
  initialWorkload?: WorkloadSummary
}) {
  const { t } = useLanguage()
  const filterLabels = useFilterLabels()
  const { data: workload } = useReportWorkload(initialWorkload)
  const scoped = useMemo(
    () => toScorecardRows(workload?.items ?? []),
    [workload]
  )

  // 达标率分档徽章当筛选项的图标，跟状态列画的是同一个组件
  const statusOptions = useMemo(
    () =>
      STATUS_VALUES.map((value) => ({
        value,
        label: t(...SCORECARD_STATUS_LABEL[value]),
        icon: <ScorecardStatusBadge status={value} />,
      })),
    [t]
  )

  const [coachingOnly, setCoachingOnly] = useState(false)
  const [pagination, setPagination] = useState<PaginationState>({
    pageIndex: 0,
    pageSize: 5,
  })
  const [sorting, setSorting] = useState<SortingState>([])
  const [columnVisibility, setColumnVisibility] =
    useState<ColumnVisibilityState>({})
  const [columnSizing, setColumnSizing] = useState<ColumnSizingState>({})
  const [query, setQuery] = useState<FilterQuery>(createDefaultScorecardQuery)

  const columns = useMemo(() => createScorecardColumns(t), [t])

  const [columnOrder, setColumnOrder] = useState<string[]>(
    columns.map((column) => column.id as string)
  )

  const baseRows = useMemo(
    () =>
      coachingOnly ? scoped.filter((row) => row.status === "slipping") : scoped,
    [scoped, coachingOnly]
  )

  const filteredRows = useMemo(
    () => applyFilters(baseRows, query),
    [baseRows, query]
  )

  const filterFields = useMemo<FilterField[]>(() => {
    const unique = (pick: (row: IAgentScorecard) => string) =>
      Array.from(new Set(scoped.map(pick))).map((value) => ({
        value,
        label: value,
      }))

    return [
      {
        id: "agent",
        label: t("workload.colPerson"),
        icon: <UserIcon className="size-3.5" aria-hidden="true" />,
        type: "text",
        // The operator the chip lands on, so a new filter is ready to take a
        // value instead of asking which comparison to use first. v1 supplied
        // this itself and v2 leaves it to the field; without it every chip
        // stopped at "Select condition" and the filter read as broken.
        operators: filterLabels.operators.text,
        defaultOperator: "contains",
        placeholder: t("common.search"),
      },
      {
        id: "team",
        label: t("report.colTeam"),
        icon: <FolderIcon className="size-3.5" aria-hidden="true" />,
        type: "select",
        operators: filterLabels.operators.select,
        defaultOperator: "is",
        searchable: false,
        options: unique((row) => row.team).filter((o) => o.value !== ""),
      },
      {
        id: "status",
        label: t("users.colStatus"),
        icon: <CircleDotIcon className="size-3.5" aria-hidden="true" />,
        type: "select",
        operators: filterLabels.operators.select,
        defaultOperator: "is",
        searchable: false,
        className: BADGE_OPTION_LIST,
        options: statusOptions,
        // The chip carries the badge alone. The primitive's default is
        // icon-then-label, which for a pill that already contains its word
        // reads "Uneven Uneven".
        renderValue: ({ values, labels }) =>
          values.length === 1 ? (
            <ScorecardStatusBadge status={values[0] as ScorecardStatus} />
          ) : values.length === 0 ? (
            labels.selectPlaceholder
          ) : (
            labels.valueCount(values.length)
          ),
        // `renderValue` returns a node, so the accessible name has to be said
        // in words separately or a screen reader gets "[object Object]".
        valueText: ({ values, labels }) =>
          values.length === 0
            ? labels.selectPlaceholder
            : values
                .map((value) =>
                  t(...SCORECARD_STATUS_LABEL[value as ScorecardStatus])
                )
                .join(", "),
      },
    ]
  }, [scoped, statusOptions, t, filterLabels.operators])

  const handleQueryChange = useCallback((nextQuery: FilterQuery) => {
    // v1 handed a new chip its operator; v2 leaves it empty and opens the
    // operator menu instead, so the chip read "Select condition" and the
    // filter looked dead. The bar is controlled, so the operator is filled
    // in here on the way through. See `features/shared/filter-default-operator`.
    const ready = withDefaultOperators(nextQuery, filterFields)
    setQuery(ready)
    setPagination((current) => ({ ...current, pageIndex: 0 }))
  }, [filterFields])

  const handleCoachingOnlyChange = useCallback((checked: boolean) => {
    setCoachingOnly(checked)
    setPagination((current) => ({ ...current, pageIndex: 0 }))
  }, [])

  const table = useTable({
    features: dataGridFeatures,
    columns,
    data: filteredRows,
    pageCount: Math.ceil(filteredRows.length / pagination.pageSize),
    getRowId: (row) => row.id,
    state: {
      pagination,
      sorting,
      columnOrder,
      columnSizing,
      columnVisibility,
    },
    onColumnOrderChange: setColumnOrder,
    onColumnSizingChange: setColumnSizing,
    onColumnVisibilityChange: setColumnVisibility,
    onPaginationChange: setPagination,
    onSortingChange: setSorting,
  })

  return (
    <TooltipProvider delay={200}>
      <DataGrid
        table={table}
        recordCount={filteredRows.length}
        emptyMessage={
          filteredRows.length === 0
            ? coachingOnly
              ? t("report.noSlipping")
              : t("team.emptyFiltered")
            : undefined
        }
        tableLayout={{
          columnsPinnable: true,
          columnsResizable: true,
          columnsMovable: true,
          columnsVisibility: true,
          headerSticky: true,
          dense: true,
        }}
      >
        {/* SURFACE: matched to the template's other three data grids, on the
              owner's instruction, 2026-08-19 — "boshqa data-grid ga qarab qil".
              `contacts-grid.tsx`, `members-grid.tsx` and `exception-grid.tsx`
              all open with the identical
              `<Frame dense variant="default" spacing="sm">` over a
              `<FramePanel className="p-0 shadow-none">`, and this card is now
              the fourth. A grid that carries a different shell from the other
              three is the thing a buyer notices clicking between pages.

              The block ships `variant="default"` with default spacing and
              `p-0! shadow-none!`. Three things change and all three are the
              house standard, not a preference: `dense` and `spacing="sm"` are
              added, and the panel's two `!` marks are dropped because the
              siblings do not need them either.

              Two other surfaces were tried in this slot first and both were
              rejected — `inverse` (only swaps which grey sits on the frame and
              which on the panel) and `ghost` (drops the frame border and insets
              the panel as a raised card). Consistency with the other grids beat
              both.

              The card SHELL is all that changes. Rows, dividers and
              `cellBorder` are untouched. */}
        <Frame
          dense
          variant="default"
          spacing="sm"
          className={cn("w-full", className)}
        >
          <FrameHeader className="flex-row flex-wrap items-center justify-between gap-3 pb-[calc(var(--frame-panel-header-py)+2px)]">
            <div className="flex min-w-0 flex-col gap-0.5">
              <FrameTitle className="flex items-center gap-2 text-balance">
                {t("report.scorecardTitle")}
              </FrameTitle>
              {/* 人数是活数据，留在副标题行 */}
              <FrameDescription className="text-xs text-pretty">
                {t("workload.staffCount", String(scoped.length))}
              </FrameDescription>
            </div>
            <Field
              orientation="horizontal"
              className="w-auto shrink-0 items-center gap-2.5"
            >
              <FieldLabel
                htmlFor="coaching-only"
                className="text-sm font-normal"
              >
                {t("report.slippingOnly")}
              </FieldLabel>
              <Switch
                id="coaching-only"
                size="sm"
                checked={coachingOnly}
                onCheckedChange={handleCoachingOnlyChange}
              />
            </Field>
          </FrameHeader>
          <FramePanel className="p-0 shadow-none">
            <div className="flex flex-wrap items-center justify-between gap-2 px-(--frame-panel-header-px) py-(--frame-panel-header-py)">
              <Filters
                {...filterLabels.props}
                fields={filterFields}
                query={query}
                onQueryChange={handleQueryChange}
                size="default"
                showClear
                trigger={
                  <Button variant="outline" aria-label={t("common.filter")}>
                    <FilterIcon aria-hidden="true" />
                    {t("common.filter")}
                  </Button>
                }
              />
            </div>
            <Separator />
            <DataGridScrollArea>
              <DataGridTable />
            </DataGridScrollArea>
          </FramePanel>
          <FrameFooter>
            <DataGridPagination />
          </FrameFooter>
        </Frame>
      </DataGrid>
    </TooltipProvider>
  )
}
