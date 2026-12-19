// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { readFileSync } from "node:fs"
import { join } from "node:path"

import { describe, expect, it } from "vitest"

import { alertTicketRoute } from "@/features/alerts/api"

const ROOT = join(import.meta.dirname, "..", "..")

describe("alertTicketRoute", () => {
  it("有工单 id 时去详情页，而不是工单列表", () => {
    expect(alertTicketRoute({ ticketId: "tk_1" })).toEqual({
      to: "/tickets/$ticketId",
      ticketId: "tk_1",
    })
  })

  it("没有工单 id 时不给链接", () => {
    expect(alertTicketRoute({ ticketId: null })).toBeNull()
  })

  it("列表和详情都走这条路由，不再打开 ?view=table", () => {
    for (const file of [
      "app/features/alerts/components/alert-columns.tsx",
      "app/features/alerts/components/alert-detail-sheet.tsx",
    ]) {
      const src = readFileSync(join(ROOT, file), "utf8")
      expect(src).toContain("alertTicketRoute")
      expect(src).not.toContain('view: "table"')
    }
  })
})
