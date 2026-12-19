// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { Link } from "@tanstack/react-router"

import { cn } from "@/lib/utils"
import { buttonVariants } from "@/components/ui/button"

/**
 * The router-wide not-found screen.
 *
 * Wired as `defaultNotFoundComponent` in src/router.tsx, so it answers every
 * unmatched path, not just a mistyped route. That includes the browser's
 * automatic /favicon.ico request, which is what made this worth building
 * early: without a not-found component the router logs a warning on every one
 * of those requests, and Vite's console forwarding turned a single warning
 * into an out-of-memory crash.
 *
 * It renders outside the app shell, because an unmatched path is caught at the
 * root route and never reaches the `_app` layout.
 */
export function NotFound() {
  return (
    <main className="flex min-h-svh flex-col items-center justify-center gap-6 p-6">
      <div className="space-y-1 text-center">
        <p className="text-sm font-medium text-muted-foreground">404</p>
        <h1 className="font-heading text-2xl font-semibold tracking-tight">
          Page not found
        </h1>
        <p className="text-sm text-muted-foreground">
          That page does not exist, or it moved.
        </p>
      </div>
      <Link to="/" className={cn(buttonVariants())}>
        Back to dashboard
      </Link>
    </main>
  )
}
