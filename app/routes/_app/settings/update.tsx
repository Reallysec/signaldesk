// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { createFileRoute } from "@tanstack/react-router"

import { fetchReleaseStatus } from "@/features/settings/update/api"
import { UpdateHistory } from "@/features/settings/update/update-history"
import { UpdateSettings } from "@/features/settings/update/update-settings"

export const Route = createFileRoute("/_app/settings/update")({
  // 403 在 fetchReleaseStatus 里吞成 forbidden，非管理员打开不会把 loader 打崩
  loader: () => fetchReleaseStatus(),
  component: UpdatePage,
})

// 页头与页签条在 /settings 布局路由上，这里只渲染自己那块
function UpdatePage() {
  const release = Route.useLoaderData()
  return (
    <section aria-label="Online update" className="flex flex-col gap-4">
      <UpdateSettings initialData={release} />
      {release.forbidden ? null : <UpdateHistory />}
    </section>
  )
}
