// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { Outlet, createFileRoute } from "@tanstack/react-router"

// Pathless layout for the screens that sit OUTSIDE the app shell. It is a
// sibling of `_app.tsx`, which keeps the sidebar and navbar — nothing in that
// tree moves because this exists.
//
// The wrapper IS @reui/auth-9's own page shell, verbatim: `bg-background
// min-h-svh w-full`. It used to be @reui/auth-20's — a centred card shell with
// `items-center justify-center` and `px-4 py-6 sm:px-8 sm:py-10 lg:px-10` — and
// when auth-9 replaced the sign-in screen on 2026-08-24 the two fought each
// other twice over. auth-9 is a full-bleed two-column layout that draws its own
// `min-h-svh`, so the old shell's padding pushed the total to 980px inside a
// 900px viewport and put an 80px scrollbar on a screen that has nothing to
// scroll, while its horizontal padding inset a design meant to run edge to
// edge. One shell, owned by the block that is actually rendered.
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
