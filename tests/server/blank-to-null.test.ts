// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, expect, it } from "vitest"

import { blankToNull } from "../../server/lib/blank-to-null"

describe("blankToNull", () => {
  it("空白分类收成 null，前后空格会去掉", () => {
    expect(blankToNull("")).toBeNull()
    expect(blankToNull("   ")).toBeNull()
    expect(blankToNull(null)).toBeNull()
    expect(blankToNull("  钓鱼邮件  ")).toBe("钓鱼邮件")
  })
})
