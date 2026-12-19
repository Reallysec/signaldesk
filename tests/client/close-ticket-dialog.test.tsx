// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/** @vitest-environment jsdom */
import { describe, expect, it, vi } from "vitest"
import { fireEvent, render, screen } from "@testing-library/react"

import { LanguageProvider } from "@/context/language-provider"
import { CloseTicketDialog } from "@/features/tickets/components/close-ticket-dialog"

describe("结案确认只提交一次", () => {
  it("确认按钮连点只回调一次，结案码仍是点下去的那一个", () => {
    const onConfirm = vi.fn()
    render(
      <LanguageProvider initialLanguage="zh">
        <CloseTicketDialog
          open
          onOpenChange={() => {}}
          status="RESOLVED"
          subject="TKT-1"
          defaultCode="FALSE_POSITIVE"
          onConfirm={onConfirm}
        />
      </LanguageProvider>
    )

    const confirm = screen.getByRole("button", { name: "确认结案" })
    fireEvent.click(confirm)
    fireEvent.click(confirm)

    expect(onConfirm).toHaveBeenCalledTimes(1)
    expect(onConfirm).toHaveBeenCalledWith({ closureCode: "FALSE_POSITIVE" })
    expect(confirm.getAttribute("aria-busy")).toBe("true")
    expect((confirm as HTMLButtonElement).disabled).toBe(true)
  })
})
