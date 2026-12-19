// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { createFileRoute } from "@tanstack/react-router"

import { fetchLicense } from "@/features/settings/license/api"
import { LicenseSettings } from "@/features/settings/license/license-settings"

export const Route = createFileRoute("/_app/settings/license")({
  // 403 在 fetchLicense 里吞成 forbidden，非管理员打开不会把 loader 打崩
  loader: () => fetchLicense(),
  component: LicensePage,
})

// 页头与页签条在 /settings 布局路由上，这里只渲染自己那块
function LicensePage() {
  const license = Route.useLoaderData()
  return (
    <section aria-label="License">
      <LicenseSettings initialData={license} />
    </section>
  )
}
