// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { getRouteApi } from "@tanstack/react-router"

import { workspacePrefsFrom, type WorkspacePrefs } from "./components/preferences/workspace-card"

const appRoute = getRouteApi("/_app")

/** 当前用户的工作区偏好（个人设置 → 偏好设置），来自 /_app loader 的 user.preferences.workspace */
export function useWorkspacePrefs(): WorkspacePrefs {
  const { user } = appRoute.useLoaderData()
  return workspacePrefsFrom((user?.preferences as { workspace?: unknown } | undefined)?.workspace)
}
