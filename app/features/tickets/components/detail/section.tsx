// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 详情面板的排版原语，抽屉与详情页共用。
 *
 *   `Section` 默认是 @reui/sheet-11 的 Section（抽屉里那种 px-5 py-4 小标题），
 *   传 `frame` 时换成 solution-agents-3 详情页那种 `Frame stacked spacing="sm"`
 *   卡片：FrameHeader 放标题与动作，FramePanel 放内容。七个子面板不用各写两遍。
 *   `FactRow` -> @reui/sheet-11's FactRow and its two-column grid
 */

import type { ReactNode } from "react"

import {
  Frame,
  FrameHeader,
  FramePanel,
  FrameTitle,
} from "@/components/reui/frame"
import { cn } from "@/lib/utils"

export function Section({
  label,
  action,
  frame,
  bare,
  children,
}: {
  label?: string
  /** 标题右侧的小动作（上传、登记、添加） */
  action?: ReactNode
  /** 详情页用：渲染成 Frame 卡片而不是抽屉里的小节 */
  frame?: boolean
  /** 活动卡片里的一个页签：外壳由 Tabs 承担，这里只吐内容与动作 */
  bare?: boolean
  children: ReactNode
}) {
  if (bare) {
    return (
      <div className="flex flex-col gap-3">
        {action ? <div className="flex items-center justify-end">{action}</div> : null}
        {children}
      </div>
    )
  }
  if (frame) {
    return (
      <Frame stacked spacing="sm" className="w-full">
        <FrameHeader className="flex-row items-center justify-between gap-2">
          <FrameTitle>{label}</FrameTitle>
          {action}
        </FrameHeader>
        <FramePanel className="flex flex-col gap-3">{children}</FramePanel>
      </Frame>
    )
  }
  return (
    <div className="flex flex-col gap-3 px-5 py-4">
      {label ? (
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
            {label}
          </h3>
          {action}
        </div>
      ) : null}
      {children}
    </div>
  )
}

export function FactRow({
  label,
  value,
  mono,
}: {
  label: string
  value: ReactNode
  mono?: boolean
}) {
  return (
    <div className="contents">
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd
        className={cn(
          "min-w-0 text-sm text-foreground",
          mono && "font-mono text-xs"
        )}
      >
        {value}
      </dd>
    </div>
  )
}

/** 面板没内容时的一行，七个面板统一这一种写法 */
export function PanelEmpty({ children }: { children: ReactNode }) {
  return <p className="text-sm text-muted-foreground">{children}</p>
}
