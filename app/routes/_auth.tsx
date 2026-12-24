// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { Outlet, createFileRoute } from "@tanstack/react-router"

// Pathless layout for the screens that sit OUTSIDE the app shell. It is a
// sibling of `_app.tsx`, which keeps the sidebar and navbar — nothing in that
// tree moves because this exists.
//
// The wrapper is just `bg-background min-h-svh w-full`: no centring and no
// padding. The sign-in screen is a full-bleed two-column layout that draws its
// own `min-h-svh`, so padding here pushed the total to 980px inside a 900px
// viewport and put an 80px scrollbar on a screen that has nothing to scroll,
// while horizontal padding inset a design meant to run edge to edge.
export const Route = createFileRoute("/_auth")({
  component: AuthLayout,
})

function AuthLayout() {
  return (
    <div className="min-h-svh w-full bg-background">
      <Outlet />
    </div>
  )
}
