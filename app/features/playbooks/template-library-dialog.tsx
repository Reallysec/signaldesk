// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * Ported from ReUI block `dialog-5` (template-library-dialog.tsx).
 * Preview: https://reui.io/preview/base/dialog-5
 *
 * 「从模板新建」对话框：左侧分类栏、搜索、可选模板卡片、底部动作条。
 * 相对 block 改了什么：
 *   - 触发按钮不在这里：open 受控，由列表卡头的按钮打开。
 *   - 模板来自 ./data 的内置 TEMPLATES；搜索匹配标题 / 描述 / 标签。
 *   - 底部次按钮「空白新建」、主按钮「用此模板」都回调给面板，由它关对话框、开抽屉。
 */

import { useMemo, useState } from "react"

import { useLanguage } from "@/context/language-provider"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Separator } from "@/components/ui/separator"

import { TEMPLATE_CATEGORIES, TEMPLATES, type PlaybookTemplate } from "./data"
import { TemplateCardList } from "./template-card-list"
import { TemplateCategoryRail } from "./template-category-rail"

export function TemplateLibraryDialog({
  open,
  onOpenChange,
  onUseTemplate,
  onBlank,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onUseTemplate: (template: PlaybookTemplate) => void
  onBlank: () => void
}) {
  const { t } = useLanguage()
  const [activeCategoryId, setActiveCategoryId] = useState("all")
  const [searchValue, setSearchValue] = useState("")
  const [selectedTemplateId, setSelectedTemplateId] = useState(TEMPLATES[0]?.key ?? "")

  const searchQuery = searchValue.trim().toLowerCase()

  const visibleTemplates = useMemo(() => {
    return TEMPLATES.filter((template) => {
      const matchesCategory =
        activeCategoryId === "all" || template.categoryId === activeCategoryId

      if (!matchesCategory) return false
      if (!searchQuery) return true

      const haystack = [template.title, template.description, ...template.tags]
        .join(" ")
        .toLowerCase()

      return haystack.includes(searchQuery)
    })
  }, [activeCategoryId, searchQuery])

  const resolvedSelectedTemplate =
    visibleTemplates.find((template) => template.key === selectedTemplateId) ??
    visibleTemplates[0] ??
    null

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex h-[min(86vh,48rem)] max-w-[calc(100vw-1.5rem)] flex-col gap-0 overflow-hidden p-0 sm:max-w-5xl lg:max-w-[64rem]">
        <DialogHeader className="shrink-0 gap-1 px-5 pt-4 pb-3 text-left">
          <DialogTitle>{t("pb.templateDialogTitle")}</DialogTitle>
          <DialogDescription>{t("pb.templateDialogDesc")}</DialogDescription>
        </DialogHeader>

        <Separator className="shrink-0" />

        <div className="grid min-h-0 flex-1 flex-col">
          <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
            <TemplateCategoryRail
              categories={TEMPLATE_CATEGORIES}
              activeCategoryId={activeCategoryId}
              onCategoryChange={setActiveCategoryId}
            />

            <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-4">
              <div className="shrink-0 px-5 pt-5">
                <Input
                  value={searchValue}
                  onChange={(event) => setSearchValue(event.target.value)}
                  placeholder={t("pb.templateSearchPlaceholder")}
                  autoComplete="off"
                />
              </div>

              <ScrollArea
                className={cn(
                  "min-h-0 flex-1",
                  "[&_[data-slot=scroll-area-scrollbar]]:opacity-0 [&_[data-slot=scroll-area-scrollbar]]:transition-opacity [&_[data-slot=scroll-area-scrollbar]]:duration-150 hover:[&_[data-slot=scroll-area-scrollbar]]:opacity-100"
                )}
              >
                <TemplateCardList
                  templates={visibleTemplates}
                  selectedTemplateId={resolvedSelectedTemplate?.key ?? null}
                  onSelectTemplate={setSelectedTemplateId}
                />
              </ScrollArea>
            </div>
          </div>
        </div>

        <DialogFooter className="my-auto flex-row items-center justify-between border-t px-9 py-4">
          <span className="text-muted-foreground flex min-w-0 flex-1 items-center gap-2 text-sm">
            <span className="shrink-0 whitespace-nowrap">
              {/* 兜底文案不吃占位实参（translate 只认单个非数字参数为兜底），自己替 */}
              {t("pb.templateCount", String(visibleTemplates.length))}
            </span>
            {resolvedSelectedTemplate ? (
              <>
                <span
                  aria-hidden
                  className="size-1 shrink-0 rounded-full bg-gray-300"
                />
                <span className="min-w-0 truncate">
                  {resolvedSelectedTemplate.title}
                </span>
              </>
            ) : null}
          </span>

          <div className="flex items-center gap-2">
            <Button type="button" variant="outline" onClick={onBlank}>
              {t("pb.blankPlaybook")}
            </Button>
            <Button
              type="button"
              disabled={!resolvedSelectedTemplate}
              onClick={() => resolvedSelectedTemplate && onUseTemplate(resolvedSelectedTemplate)}
            >
              {t("pb.useTemplate")}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
