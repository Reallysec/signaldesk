// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * The comparisons a filter chip offers, trimmed to the ones this data can
 * actually answer.
 *
 * ReUI's catalog ends every type with `empty` / `not_empty`, which is right for
 * a schema where a column can be blank. Nothing in these grids can be: counted
 * on the seed data, Account and Lifecycle carry a value on all 11 contacts,
 * Owner is a record reference rather than a string, and the same holds for the
 * Team and Reports grids. So "is empty" would return an empty table on every
 * run and "is not empty" would return the table unchanged — two options that
 * cannot be wrong and cannot be useful. The owner asked what they were for
 * (2026-08-21); the honest answer was nothing, so they are gone.
 *
 * Everything else stays: `is` / `is not` for one value, `is any of` /
 * `is none of` for several, and for text the four ways a search can match.
 *
 * Declared per field through `operators`, which is the primitive's own opt-out,
 * so `components/reui/filters/*` stays untouched.
 */

import { DEFAULT_FILTER_OPERATORS } from "@/components/reui/filters/filters"

const VALUELESS = new Set(["empty", "not_empty"])

/** `is` · `is not` · `is any of` · `is none of`. */
export const SELECT_OPERATORS = DEFAULT_FILTER_OPERATORS.select.filter(
  (operator) => !VALUELESS.has(operator.value)
)

/** `contains` · `does not contain` · `starts with` · `ends with` · `is` · `is not`. */
export const TEXT_OPERATORS = DEFAULT_FILTER_OPERATORS.text.filter(
  (operator) => !VALUELESS.has(operator.value)
)
