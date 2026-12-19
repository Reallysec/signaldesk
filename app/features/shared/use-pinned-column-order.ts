// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { useCallback, useState } from "react"
import { type DataGridFeatures } from "@/components/reui/data-grid/data-grid"
import { type ColumnDef, type OnChangeFn } from "@tanstack/react-table"

/**
 * `columnOrder` for a grid whose first and last columns must not move.
 *
 * Two things every grid with the toolbar's Settings popover needs, and neither
 * belongs to the ported control itself:
 *
 *   1. A seeded order. TanStack leaves `columnOrder` at `[]` until a consumer
 *      seeds it, and against an empty array the header menu's Move to Left /
 *      Move to Right have nothing to splice, so the popover's Movable columns
 *      switch is an inert control. Seeded once from the column ids, lazily,
 *      because ids never change after the first render.
 *   2. A guard on the ends. The menu offers Move to Right on the last data
 *      column and Move to Left on the first, so without normalising every
 *      reorder the row-actions menu swaps out of the trailing edge and the
 *      select checkbox out of the leading one, each taking the grid's edge
 *      padding with it. Every column between them reorders freely.
 *
 * Known and deliberate: with the guard in place, Move to Right on the last
 * data column and Move to Left on the first are enabled but do nothing. That
 * `disabled` state is computed inside
 * `src/components/reui/data-grid/data-grid-column-header.tsx`, which is
 * CLI-owned, so a feature-level normaliser is the only lever there is.
 */
export function usePinnedColumnOrder<TData extends object>(
  columns: ColumnDef<DataGridFeatures, TData>[],
  { first, last }: { first: string; last: string }
): [string[], OnChangeFn<string[]>] {
  const [columnOrder, setColumnOrder] = useState<string[]>(() =>
    columns.map((column) => column.id as string)
  )

  const handleColumnOrderChange = useCallback<OnChangeFn<string[]>>(
    (updater) => {
      setColumnOrder((current) => {
        const next = typeof updater === "function" ? updater(current) : updater
        const middle = next.filter((id) => id !== first && id !== last)
        return [first, ...middle, last]
      })
    },
    [first, last]
  )

  return [columnOrder, handleColumnOrderChange]
}
