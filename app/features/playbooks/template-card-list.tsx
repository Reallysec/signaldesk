// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * Ported from ReUI block `dialog-5` (template-card-list.tsx).
 * Preview: https://reui.io/preview/base/dialog-5
 *
 * 相对 block 改了什么：
 *   - 缩略图位换成 lucide 图标 tile（features/shared/tile-icon），图标取分类的。
 *   - 右上角徽章 = 步骤数，标签行 = 预计分钟 + 模板标签。
 *   - 仓库里没有 components/ui/empty，空态用同样式的裸标题 + 说明。
 */

import { useLanguage } from "@/context/language-provider"
import { Badge } from "@/components/reui/badge"
import { cn } from "@/lib/utils"
import { TileIcon } from "@/features/shared/tile-icon"

import { TEMPLATE_CATEGORIES, type PlaybookTemplate } from "./data"

interface TemplateCardListProps {
  templates: PlaybookTemplate[]
  selectedTemplateId: string | null
  onSelectTemplate: (templateId: string) => void
}

export function TemplateCardList({
  templates,
  selectedTemplateId,
  onSelectTemplate,
}: TemplateCardListProps) {
  const { t } = useLanguage()

  return (
    <div className="flex flex-col gap-2 px-5 pb-5">
      {templates.length === 0 ? (
        <div className="flex min-h-[320px] items-center justify-center">
          <div className="flex max-w-sm flex-col items-start gap-2 text-left">
            <p className="text-lg font-semibold tracking-tight">
              {t("pb.templateEmptyTitle")}
            </p>
            <p className="text-sm/relaxed text-muted-foreground">
              {t("pb.templateEmptyDesc")}
            </p>
          </div>
        </div>
      ) : (
        templates.map((template) => {
          const isSelected = template.key === selectedTemplateId
          const Icon =
            TEMPLATE_CATEGORIES.find((c) => c.id === template.categoryId)?.icon ??
            TEMPLATE_CATEGORIES[0].icon

          return (
            <button
              key={template.key}
              type="button"
              onClick={() => onSelectTemplate(template.key)}
              className={cn(
                "bg-card flex w-full cursor-pointer items-start gap-3 rounded-lg border p-3 text-left transition-colors",
                isSelected ? "bg-accent/50" : "hover:bg-accent/50"
              )}
            >
              <TileIcon className="size-12 shrink-0 rounded-lg sm:size-14">
                <Icon className="size-5" aria-hidden="true" />
              </TileIcon>

              <div className="flex min-w-0 flex-1 flex-col gap-2">
                <div className="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                  <div className="min-w-0">
                    <h3 className="truncate font-bold">{template.title}</h3>
                    <p className="text-muted-foreground mt-1 text-sm">
                      {template.description}
                    </p>
                  </div>

                  <Badge
                    size="default"
                    variant={isSelected ? "primary-light" : "outline"}
                  >
                    {template.steps.length} {t("pb.steps")}
                  </Badge>
                </div>

                <div className="flex flex-wrap gap-2">
                  <Badge variant="info-light">
                    {template.estimatedDuration} {t("pb.minutes")}
                  </Badge>
                  {template.tags.map((tag) => (
                    <Badge key={`${template.key}-${tag}`} variant="outline">
                      {tag}
                    </Badge>
                  ))}
                </div>
              </div>
            </button>
          )
        })
      )}
    </div>
  )
}
