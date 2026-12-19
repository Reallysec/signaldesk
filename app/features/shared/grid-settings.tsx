// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
// Source: https://reui.io/r/base-nova/data-grid-columns-2.json - file
// `components/data-grid-view.tsx`, preview
// https://reui.io/preview/data-grid-columns-2
//
// The block's toolbar Settings popover, lifted out of a single grid so both
// data grids in this template mount one control instead of two copies of it.
// Edits:
//   1. `"use client"` stripped (`rsc: false`) and both IconPlaceholder calls
//      resolved to the lucide icons their own `lucide` prop names:
//      Settings2Icon on the trigger, CheckIcon on an active chip. Their
//      `size-4` / `size-3.5` classes are the block's own and are kept.
//   2. Popover shell, the "Table" group, its three rows, the negative-margin
//      FieldSeparator and the "Display properties" chip row are taken
//      verbatim. Nothing was dropped, nothing was added, nothing restyled.
//   3. The chips are derived from the table, not from the block's demo list
//      (Tags / Path / Score / Assigned / Completion). `getAllColumns()
//      .filter(getCanHide)` yields the host grid's hideable columns and
//      `getColumnHeaderLabel` yields their real headers. Derived rather than
//      hand listed so a new column can never leave a chip behind.
//   4. Visibility is read and written straight through the column API
//      (`getIsVisible` / `toggleVisibility`), which lands in the host grid's
//      `onColumnVisibilityChange`. The block keeps a second
//      `visibleProperties` record and no change handler, which works there
//      only because that block has no other visibility surface. Both grids
//      here have a second one, the per column header menu, and a second
//      source of truth would make the two fight.
//   5. Density, Resizable columns and Movable columns are the block's own
//      local state there. Here they are lifted to props, because the host
//      grid has to feed the same values into `tableLayout` and, for density,
//      into its own row height class.
//   6. The Density `SelectTrigger` ships at the default 32px instead of the
//      block's `size="sm"` (28px). template standard: 32px controls, which is
//      what every other Select in `src/features` already is. The two Switches
//      keep the block's `size="sm"`, which the Reports scorecard in this
//      template already ships.
//   7. Added `id` / `htmlFor` pairs on the three Table rows, prefixed per host
//      grid so two grids can never collide, and `aria-pressed` on the chips.
//      No visual change: without them the block's FieldLabels are labels
//      attached to nothing, so clicking the word "Density" does not open the
//      select.
import { CheckIcon, Settings2Icon } from "lucide-react"
import {
  getColumnHeaderLabel,
  type DataGridFeatures,
} from "@/components/reui/data-grid/data-grid"
import { type Table } from "@tanstack/react-table"

import { cn } from "@/lib/utils"
import { useLanguage } from "@/context/language-provider"

import { Button } from "@/components/ui/button"
import {
  Field,
  FieldGroup,
  FieldLabel,
  FieldSeparator,
} from "@/components/ui/field"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"

export type TableDensity = "compact" | "comfortable"

export const TABLE_DENSITY_OPTIONS: TableDensity[] = ["compact", "comfortable"]

export function GridSettings<TData extends object>({
  idPrefix,
  table,
  density,
  onDensityChange,
  columnsResizable,
  onColumnsResizableChange,
  columnsMovable,
  onColumnsMovableChange,
}: {
  /** Namespaces the label/control ids so two grids on one page cannot clash. */
  idPrefix: string
  table: Table<DataGridFeatures, TData>
  density: TableDensity
  onDensityChange: (value: TableDensity) => void
  columnsResizable: boolean
  onColumnsResizableChange: (value: boolean) => void
  columnsMovable: boolean
  onColumnsMovableChange: (value: boolean) => void
}) {
  const { t } = useLanguage()
  // 模块级常量拿不到 t，选项标签在这里翻译
  const densityOptions = TABLE_DENSITY_OPTIONS.map((value) => ({
    value,
    label:
      value === "compact"
        ? t("grid.densityCompact")
        : t("grid.densityComfortable"),
  }))
  // The host grid's own hideable columns, in column order, with the headers
  // the grid already shows. Never the block's demo labels.
  const hideableColumns = table
    .getAllColumns()
    .filter((column) => column.getCanHide())

  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button type="button" variant="outline">
            <Settings2Icon className="size-4" aria-hidden="true" />
            {t("nav.settings")}
          </Button>
        }
      />
      <PopoverContent align="end" className="w-[320px] p-0">
        <FieldGroup className="gap-3 px-3.5 py-3">
          <div className="space-y-2">
            <div className="text-xs font-medium text-muted-foreground">
              {t("board.viewTable")}
            </div>
            <div className="space-y-0">
              <Field
                orientation="horizontal"
                className="min-h-9 items-center justify-between gap-3"
              >
                <FieldLabel
                  htmlFor={`${idPrefix}-density`}
                  className="text-sm font-normal"
                >
                  {t("grid.density")}
                </FieldLabel>
                <Select
                  value={density}
                  onValueChange={(value) =>
                    onDensityChange(value as TableDensity)
                  }
                  items={densityOptions}
                >
                  {/* template standard: 32px controls. The block ships this
                      trigger at `size="sm"`, which is 28px under base-nova and
                      the only 28px control these toolbars would have had. */}
                  <SelectTrigger
                    id={`${idPrefix}-density`}
                    className="w-[132px] shrink-0"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent align="end">
                    <SelectGroup>
                      {densityOptions.map((option) => (
                        <SelectItem key={option.value} value={option.value}>
                          {option.label}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </Field>

              <Field
                orientation="horizontal"
                className="min-h-9 items-center justify-between gap-3"
              >
                <FieldLabel
                  htmlFor={`${idPrefix}-columns-resizable`}
                  className="text-sm font-normal"
                >
                  {t("grid.resizableColumns")}
                </FieldLabel>
                <Switch
                  id={`${idPrefix}-columns-resizable`}
                  size="sm"
                  checked={columnsResizable}
                  onCheckedChange={onColumnsResizableChange}
                />
              </Field>

              <Field
                orientation="horizontal"
                className="min-h-9 items-center justify-between gap-3"
              >
                <FieldLabel
                  htmlFor={`${idPrefix}-columns-movable`}
                  className="text-sm font-normal"
                >
                  {t("grid.movableColumns")}
                </FieldLabel>
                <Switch
                  id={`${idPrefix}-columns-movable`}
                  size="sm"
                  checked={columnsMovable}
                  onCheckedChange={onColumnsMovableChange}
                />
              </Field>
            </div>
          </div>

          <FieldSeparator className="-mx-3.5" />

          <div className="space-y-2.5">
            <div className="text-xs font-medium text-muted-foreground">
              {t("grid.displayProperties")}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {hideableColumns.map((column) => {
                const active = column.getIsVisible()

                return (
                  <Button
                    key={column.id}
                    type="button"
                    size="xs"
                    variant={active ? "secondary" : "outline"}
                    className={cn(
                      "rounded-full",
                      active && "border-foreground/10"
                    )}
                    aria-pressed={active}
                    onClick={() => column.toggleVisibility(!active)}
                  >
                    {active ? (
                      <CheckIcon className="size-3.5" aria-hidden="true" />
                    ) : null}
                    {getColumnHeaderLabel(column)}
                  </Button>
                )
              })}
            </div>
          </div>
        </FieldGroup>
      </PopoverContent>
    </Popover>
  )
}
