// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { createFileRoute } from "@tanstack/react-router"

import { fetchMe } from "@/features/account/api"
import { PreferenceSettings } from "@/features/account/components/preferences/preference-settings"

export const Route = createFileRoute("/_app/account/preferences")({
  // 通知偏好在 /me 的 emailNotifications / pushNotifications / preferences 上
  loader: () => fetchMe(),
  component: PreferencesPage,
})

function PreferencesPage() {
  const me = Route.useLoaderData()
  return (
    <section aria-label="Preferences">
      <PreferenceSettings initialMe={me} />
    </section>
  )
}
