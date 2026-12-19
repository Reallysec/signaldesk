// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { createFileRoute } from "@tanstack/react-router"

import { GeneralSettings } from "@/features/settings/components/general-settings"

export const Route = createFileRoute("/_app/settings/")({
  component: GeneralSettingsPage,
})

// 模板自带的通用设置页，原样保留
function GeneralSettingsPage() {
  return (
    <section aria-label="General settings">
      <GeneralSettings />
    </section>
  )
}
