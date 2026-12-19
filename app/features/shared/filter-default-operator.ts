// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * Gives a newly added filter chip its operator, so it lands ready to take a
 * value instead of stopping at "Select condition".
 *
 * WHY THIS EXISTS. The v1 `Filters` primitive created a rule with an operator
 * already on it — `field.defaultOperator || (multiselect ? "is_any_of" : "is")`
 * — so picking a field produced "Owner is …" and the next click was the value.
 * ReUI's v2 commits the rule the moment a field is picked and then opens the
 * operator menu on the chip (its own note, `filters-builder.tsx:213`), which
 * leaves the chip reading "Select condition" until that menu is answered. The
 * owner reported the difference as the filter not working at all: "v1 filters
 * qanaqa ishlagan edi, v2 filters ichi umuman ishlamayabdi", 2026-08-21.
 *
 * The bar is CONTROLLED — the query lives in the page's own state — so the
 * operator can simply be filled in on the way through `onQueryChange`, with no
 * edit to the CLI-owned `components/reui/filters/*`. The operator menu still
 * opens, but it now opens on a chip that already reads "Owner is" and can be
 * dismissed straight onto the value.
 *
 * Only EMPTY operators are touched. Anything the user has chosen, including a
 * later change to "is not", passes through untouched.
 */

import {
  type FilterField,
  type FilterNode,
  type FilterQuery,
} from "@/components/reui/filters/filters"

/** Depth-first lookup, so a nested field path resolves like a flat one. */
function findField(
  fields: readonly FilterField[],
  path: readonly string[]
): FilterField | undefined {
  const [head, ...rest] = path
  const match = fields.find((field) => field.id === head)
  if (!match) return undefined
  if (rest.length === 0) return match
  return match.fields ? findField(match.fields, rest) : undefined
}

/** The operator a field should start on, mirroring v1's own fallback. */
function defaultOperatorFor(field: FilterField | undefined): string | null {
  if (!field) return null
  if (field.defaultOperator) return field.defaultOperator
  if (field.type === "multiselect") return "is_any_of"
  if (field.type === "text") return "contains"
  return "is"
}

function fillNode(
  node: FilterNode,
  fields: readonly FilterField[]
): FilterNode {
  if (node.type === "group") {
    const rules = node.rules.map((child) => fillNode(child, fields))
    // Identity is preserved when nothing changed, so React sees no new tree and
    // the bar does not re-render on every keystroke that touches the query.
    return rules.some((rule, index) => rule !== node.rules[index])
      ? { ...node, rules }
      : node
  }
  if (node.operator) return node
  const operator = defaultOperatorFor(findField(fields, node.path))
  return operator ? { ...node, operator } : node
}

export function withDefaultOperators(
  query: FilterQuery,
  fields: readonly FilterField[]
): FilterQuery {
  return fillNode(query, fields) as FilterQuery
}
