// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { KanbanIcon, TableIcon } from "lucide-react"

import { useLanguage } from "@/context/language-provider"
import { ViewToggle } from "@/features/shared/view-toggle"

export type TicketsView = "board" | "table"

/** 看板与表格的视图切换，壳子在 features/shared/view-toggle */
export function TicketsViewToggle({ view }: { view: TicketsView }) {
  const { t } = useLanguage()

  return (
    <ViewToggle
      ariaLabel={t("board.viewSwitch")}
      value={view}
      items={[
        { id: "board", label: t("board.viewBoard"), icon: KanbanIcon, search: undefined },
        { id: "table", label: t("board.viewTable"), icon: TableIcon, search: "table" },
      ]}
    />
  )
}
