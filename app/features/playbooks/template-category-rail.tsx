// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * Ported from ReUI block `dialog-5` (template-category-rail.tsx).
 * Preview: https://reui.io/preview/base/dialog-5
 *
 * 相对 block 改了什么：
 *   - 分类来自 ./data 的 TEMPLATE_CATEGORIES，文案走 t(key, 兜底)。
 *   - 图标从 IconPlaceholder 换成 lucide 组件。
 *   - 仓库里没有 components/ui/radio-group，直接用 Base UI 的 RadioGroup / Radio
 *     （block 的 RadioGroupItem 本来就是 sr-only，只承担选中态与键盘操作）。
 */

import { Radio } from "@base-ui/react/radio"
import { RadioGroup } from "@base-ui/react/radio-group"

import { useLanguage } from "@/context/language-provider"
import { cn } from "@/lib/utils"
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item"
import { Label } from "@/components/ui/label"
import { ScrollArea } from "@/components/ui/scroll-area"

import type { TemplateCategory } from "./data"

const scrollAreaScrollbarAutohide =
  "[&_[data-slot=scroll-area-scrollbar]]:opacity-0 [&_[data-slot=scroll-area-scrollbar]]:transition-opacity [&_[data-slot=scroll-area-scrollbar]]:duration-150 hover:[&_[data-slot=scroll-area-scrollbar]]:opacity-100"

const RAIL_TONE_BOX: Record<TemplateCategory["tone"], string> = {
  violet:
    "bg-violet-500/15 text-violet-600 dark:bg-violet-500/20 dark:text-violet-400",
  rose: "bg-rose-500/15 text-rose-600 dark:bg-rose-500/20 dark:text-rose-400",
  amber:
    "bg-amber-500/15 text-amber-700 dark:bg-amber-500/20 dark:text-amber-300",
  emerald:
    "bg-emerald-500/15 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-400",
  sky: "bg-sky-500/15 text-sky-700 dark:bg-sky-500/20 dark:text-sky-300",
}

interface TemplateCategoryRailProps {
  categories: TemplateCategory[]
  activeCategoryId: string
  onCategoryChange: (categoryId: string) => void
}

export function TemplateCategoryRail({
  categories,
  activeCategoryId,
  onCategoryChange,
}: TemplateCategoryRailProps) {
  const { t } = useLanguage()
  const sidebarLabel = t("pb.templateSidebarLabel")

  return (
    <aside className="flex max-h-[min(42svh,22rem)] min-h-0 flex-col overflow-hidden border-b lg:max-h-none lg:w-72 lg:shrink-0 lg:border-r lg:border-b-0">
      <div className="px-5 pt-4 pb-3">
        <p className="text-muted-foreground text-xs font-medium">{sidebarLabel}</p>
      </div>

      <ScrollArea
        className={cn(
          "h-full min-h-0 w-full flex-1",
          scrollAreaScrollbarAutohide
        )}
      >
        <RadioGroup
          value={activeCategoryId}
          onValueChange={(next) => typeof next === "string" && onCategoryChange(next)}
          aria-label={sidebarLabel}
          className="flex flex-col gap-0.5 px-5 pb-3"
        >
          {categories.map((category) => {
            const isActive = category.id === activeCategoryId
            const Icon = category.icon

            return (
              <Item
                key={category.id}
                render={<Label />}
                className={cn(
                  "w-full min-w-0 cursor-pointer flex-nowrap items-center px-0.5 py-1.5 text-left",
                  isActive ? "bg-muted/70" : "hover:bg-muted/70"
                )}
              >
                <Radio.Root value={category.id} className="sr-only" />

                <ItemMedia className="self-center">
                  <Item
                    className={cn(
                      "size-9 items-center justify-center p-0",
                      RAIL_TONE_BOX[category.tone]
                    )}
                  >
                    <Icon className="size-4" aria-hidden="true" />
                  </Item>
                </ItemMedia>

                <ItemContent className="min-w-0 flex-1 gap-0.5">
                  <ItemTitle className="text-sm leading-tight font-medium">
                    {t(category.labelKey, category.labelZh)}
                  </ItemTitle>
                  <ItemDescription className="text-muted-foreground mt-0.5 text-xs">
                    {t(category.noteKey, category.noteZh)}
                  </ItemDescription>
                </ItemContent>
              </Item>
            )
          })}
        </RadioGroup>
      </ScrollArea>
    </aside>
  )
}
