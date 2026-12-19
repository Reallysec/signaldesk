// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { createRouter as createTanStackRouter } from "@tanstack/react-router"
import { NotFound } from "./components/not-found"
import { routeTree } from "./routeTree.gen"

export function getRouter() {
  const router = createTanStackRouter({
    routeTree,

    // Without this the router falls back to its own `<p>Not Found</p>` AND
    // logs a warning on every unmatched path, including the browser's
    // automatic /favicon.ico request. The docs call that default purposefully
    // undesirable; here it was also the trigger for a dev-server crash.
    defaultNotFoundComponent: NotFound,

    scrollRestoration: true,
    defaultPreload: "intent",
    defaultPreloadStaleTime: 0,
  })

  return router
}

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof getRouter>
  }
}
