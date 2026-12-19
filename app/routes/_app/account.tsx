// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { Outlet, createFileRoute } from "@tanstack/react-router"

import { AccountTabs } from "@/features/account/components/account-tabs"

// Layout route for the signed-in operator's own pages, reached from the avatar
// menu. The tab bar mounts once here; each child route renders only its panel.
export const Route = createFileRoute("/_app/account")({
  component: AccountLayout,
})

function AccountLayout() {
  return (
    // The shared page shape: centred, width-capped, natural height.
    <div className="@container mx-auto flex w-full max-w-7xl flex-col gap-5 text-foreground">
      <h1 className="sr-only">Account</h1>

      <AccountTabs />

      <Outlet />
    </div>
  )
}
