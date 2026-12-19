// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 卡片头右侧的视图切换，工单页（看板 / 表格）与团队页（人员 / 用户组 / 负载）共用。
 *
 * why 用 Link 而不是本地 state：选哪个视图跟作用域一样是「这一页现在长什么样」的
 * 一部分，进 URL 才发得出去、刷新才留得住。同时也让路由 loader 能按视图预取。
 *
 * 样式跟着模板的 ToggleGroup 走，不另造一套按钮。
 */

import { Link } from "@tanstack/react-router"
import type { LucideIcon } from "lucide-react"

import { cn } from "@/lib/utils"

export interface ViewToggleItem {
  id: string
  label: string
  /** 可省：仪表盘的时间范围（今天 / 近 7 天 ...）是纯文字，配图标只会更挤 */
  icon?: LucideIcon
  /** 这个视图对应的 ?view= 值；默认视图写 undefined，地址就是干净的 */
  search: string | undefined
  /** 徽章之类的小尾巴，比如企业版标记 */
  suffix?: React.ReactNode
}

export function ViewToggle({
  items,
  value,
  ariaLabel,
  param = "view",
}: {
  items: ViewToggleItem[]
  value: string
  ariaLabel: string
  /** 写到 URL 的哪个查询参数。默认 view；问题与变更页用同一个壳切 ?kind= */
  param?: string
}) {
  return (
    <div
      role="group"
      aria-label={ariaLabel}
      className="inline-flex items-center gap-0.5 rounded-md border bg-background p-0.5"
    >
      {items.map((item) => {
        const active = item.id === value
        const Icon = item.icon
        return (
          <Link
            key={item.id}
            to="."
            // 只改 view，作用域等其他查询参数原样留下：切个视图把筛选条件清掉
            // 是最容易让人以为「数据没了」的那种交互
            search={(current: Record<string, unknown>) =>
              // 路由把 view 收成各页的字面量联合，这里是通用壳子，只能宽成 never
              ({ ...current, [param]: item.search }) as never
            }
            aria-current={active ? "true" : undefined}
            className={cn(
              "inline-flex h-7 items-center gap-1.5 rounded-[5px] px-2.5 text-xs font-medium transition-colors",
              active
                ? "bg-muted text-foreground"
                : "text-muted-foreground hover:text-foreground"
            )}
          >
            {Icon ? <Icon className="size-3.5" aria-hidden="true" /> : null}
            {item.label}
            {item.suffix}
          </Link>
        )
      })}
    </div>
  )
}
