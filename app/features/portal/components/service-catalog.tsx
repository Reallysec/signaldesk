// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * Ported from ReUI block `list-9` (manual-integrations-panel.tsx +
 * manual-integration-row.tsx + data.tsx).
 * Preview: https://reui.io/preview/base/list-9
 *
 * Structure, row order, class strings and control mix are the block's. What
 * changed:
 *
 *   - 演示数据换成 GET /api/templates 里对外开放的模板；每行的「+」打开提交抽屉。
 *   - 图标由模板的 icon 字段挑 lucide 图标，认不出来回落到 CircleHelp，与旧页一致。
 *   - 底部「Browse More」去掉：目录就这一份，没有更多可翻。
 *   - `max-w-md` 去掉：页面是单列，这张卡与下面的工单卡同宽。
 *   - 空态与骨架屏是本仓库的写法，block 没有。
 *   - 两个文件并成一个：行组件只在这里用。
 */

import {
  CircleHelpIcon,
  KeyRoundIcon,
  LaptopIcon,
  MailIcon,
  PlusIcon,
  ShieldAlertIcon,
  type LucideIcon,
} from "lucide-react"

import { useLanguage } from "@/context/language-provider"
import { Frame, FramePanel } from "@/components/reui/frame"
import { Button } from "@/components/ui/button"
import { Item, ItemMedia } from "@/components/ui/item"
import { Separator } from "@/components/ui/separator"
import { Skeleton } from "@/components/ui/skeleton"

import { type CatalogItem } from "../api"

/** 模板 icon 字段到图标的映射，键集与 prisma/seed-data/catalog.ts 一致 */
const ICONS: Record<string, LucideIcon> = {
  shield: ShieldAlertIcon,
  key: KeyRoundIcon,
  laptop: LaptopIcon,
  mail: MailIcon,
  help: CircleHelpIcon,
}

export function ServiceCatalog({
  items,
  isLoading,
  onPick,
}: {
  items: CatalogItem[]
  isLoading: boolean
  onPick: (item: CatalogItem) => void
}) {
  const { t } = useLanguage()

  return (
    <Frame stacked className="@container w-full">
      <FramePanel className="px-3.5! py-3!">
        {/* Header */}
        <h2 className="text-foreground text-base font-medium">
          {t("portal.catalogTitle")}
        </h2>
      </FramePanel>

      <FramePanel className="p-3.5!">
        {/* Content */}
        {isLoading ? (
          <div className="flex flex-col gap-2.5">
            {[0, 1, 2].map((i) => (
              <div key={i} className="flex items-center gap-2">
                <Skeleton className="size-10 shrink-0 rounded-lg" />
                <div className="flex-1 space-y-1.5">
                  <Skeleton className="h-3.5 w-32" />
                  <Skeleton className="h-3 w-56" />
                </div>
                <Skeleton className="size-8 shrink-0 rounded-lg" />
              </div>
            ))}
          </div>
        ) : items.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">
            {t("portal.catalogEmpty")}
          </p>
        ) : (
          <ul className="flex flex-col">
            {items.map((item, index) => (
              <ServiceCatalogRow
                key={item.id}
                item={item}
                showSeparator={index < items.length - 1}
                onPick={onPick}
              />
            ))}
          </ul>
        )}
      </FramePanel>
    </Frame>
  )
}

function ServiceCatalogRow({
  item,
  showSeparator,
  onPick,
}: {
  item: CatalogItem
  showSeparator: boolean
  onPick: (item: CatalogItem) => void
}) {
  const { t } = useLanguage()
  const Icon = ICONS[item.icon ?? ""] ?? CircleHelpIcon

  return (
    <li>
      <div className="flex items-center gap-2">
        <Item className="border-background bg-muted [&_svg]:text-accent-foreground flex size-10 shrink-0 items-center justify-center border-3 p-0 shadow-[0_1px_3px_0_rgba(0,0,0,0.14)] dark:border [&_svg]:size-5 [&_svg]:opacity-70">
          <ItemMedia variant="icon" className="size-auto">
            <Icon aria-hidden="true" />
          </ItemMedia>
        </Item>

        <div className="min-w-0 flex-1 space-y-0.5">
          <p className="text-foreground text-sm font-medium">{item.name}</p>
          <p className="text-muted-foreground text-xs">
            {item.description || item.category || ""}
          </p>
        </div>

        <Button
          variant="outline"
          size="icon"
          aria-label={t("portal.useTemplate")}
          className="text-foreground"
          onClick={() => onPick(item)}
        >
          <PlusIcon className="opacity-60" aria-hidden="true" />
        </Button>
      </div>
      {showSeparator ? (
        <Separator className="my-2.5 w-auto border-t border-dashed bg-transparent" />
      ) : null}
    </li>
  )
}
