// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { readFileSync } from "node:fs"
import { join } from "node:path"

import { describe, expect, it } from "vitest"

import { columnCanCreateTicket, STATUS_COLUMNS } from "@/features/tickets/board-model"

describe("看板新建入口", () => {
  it("只有「新建」列能建单，其它状态列不能", () => {
    expect(STATUS_COLUMNS.map((column) => column.id).filter(columnCanCreateTicket)).toEqual(["NEW"])
    for (const column of STATUS_COLUMNS) {
      expect(columnCanCreateTicket(column.id)).toBe(column.id === "NEW")
    }
  })

  it("看板用这个判断决定加号，不再按列承诺建到当前状态", () => {
    const src = readFileSync(
      join(import.meta.dirname, "..", "..", "app/features/tickets/components/ticket-board.tsx"),
      "utf8"
    )
    expect(src).toContain("columnCanCreateTicket")
    expect(src).not.toContain("board.addInProgress")
    expect(src).not.toContain("board.addClosed")
  })
})
