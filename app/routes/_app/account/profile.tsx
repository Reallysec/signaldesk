// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { createFileRoute } from "@tanstack/react-router"

import { fetchMe } from "@/features/account/api"
import { ProfileSettings } from "@/features/account/components/profile-settings"

export const Route = createFileRoute("/_app/account/profile")({
  // _app 的 loader 给的 AuthUser 没有 preferences 与 phone，这页要完整的 /me
  loader: () => fetchMe(),
  component: ProfilePage,
})

// The wrapper and the tab bar live on the `/account` layout route; this renders
// only its own panel.
function ProfilePage() {
  const me = Route.useLoaderData()
  return (
    <section aria-label="Profile">
      <ProfileSettings initialMe={me} />
    </section>
  )
}
