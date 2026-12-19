// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { ThemeProvider } from "next-themes"
import { describe, expect, it } from "vitest"

import { ThemeToggle } from "./theme-toggle"

function renderToggle() {
  return render(
    <ThemeProvider attribute="class" defaultTheme="system" enableSystem>
      <ThemeToggle />
    </ThemeProvider>
  )
}

describe("ThemeToggle", () => {
  it("exposes the three themes as a radio group", () => {
    renderToggle()

    expect(
      screen.getByRole("radiogroup", { name: "Theme" })
    ).toBeInTheDocument()
    expect(screen.getAllByRole("radio")).toHaveLength(3)
  })

  it("starts on system, which is what the server rendered", () => {
    renderToggle()

    expect(screen.getByRole("radio", { name: "System" })).toBeChecked()
  })

  it("applies the dark class and persists the choice", async () => {
    const user = userEvent.setup()
    renderToggle()

    await user.click(screen.getByRole("radio", { name: "Dark" }))

    expect(screen.getByRole("radio", { name: "Dark" })).toBeChecked()
    expect(document.documentElement).toHaveClass("dark")
    // The default next-themes storage key, which the base never overrides.
    expect(window.localStorage.getItem("theme")).toBe("dark")
  })

  it("switches back to light", async () => {
    const user = userEvent.setup()
    renderToggle()

    await user.click(screen.getByRole("radio", { name: "Dark" }))
    await user.click(screen.getByRole("radio", { name: "Light" }))

    expect(screen.getByRole("radio", { name: "Light" })).toBeChecked()
    expect(document.documentElement).not.toHaveClass("dark")
  })
})
