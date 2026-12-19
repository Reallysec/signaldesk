// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 公告页与租户页共用的两个弹层壳：新建 / 编辑抽屉与删除确认。
 *
 * 抽屉外壳照 features/team/components/user-groups-panel.tsx 的 GroupEditorSheet
 * （同 add-ticket-sheet / invite-member-sheet）：SheetHeader + ScrollArea 里的
 * form + 底部两格动作条；表单字段由调用方传 children，提交走 form 属性。
 * 删除确认照 ticket-detail-sheet.tsx 的 DeleteConfirm，但改成受控 open，
 * 因为触发点在表格行里，目标行是状态而不是子元素。
 */

import { type FormEvent, type ReactNode } from "react"

import { useLanguage } from "@/context/language-provider"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { FieldGroup } from "@/components/ui/field"
import { ScrollArea } from "@/components/ui/scroll-area"
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet"
import { SheetCloseButton } from "@/features/shared/sheet-close-button"

const SHEET_CLASS =
  "inset-y-4! right-4! left-auto z-50 flex h-[calc(100svh-2rem)]! w-[min(32rem,calc(100vw-2rem))]! max-w-[32rem]! flex-col gap-0 overflow-hidden rounded-xl border-0! bg-popover p-0 outline-none"

export function EditorSheet({
  open,
  onOpenChange,
  title,
  description,
  formId,
  onSubmit,
  pending,
  extraAction,
  submitLabel,
  pendingLabel,
  children,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: ReactNode
  description: ReactNode
  formId: string
  onSubmit: (event: FormEvent<HTMLFormElement>) => void
  pending: boolean
  /** 动作条「取消」左边多一格（通知模板页的「预览」），传了就是三格 */
  extraAction?: ReactNode
  /** 提交按钮文案，默认「保存 / 保存中」；报表页的「生成报表 / 生成中」用它 */
  submitLabel?: ReactNode
  pendingLabel?: ReactNode
  children: ReactNode
}) {
  const { t } = useLanguage()
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" showCloseButton={false} initialFocus={false} className={SHEET_CLASS}>
        <SheetHeader className="shrink-0 gap-0 border-b p-0">
          <div className="flex min-h-10 items-center justify-between gap-2 px-5">
            <SheetTitle className="text-base font-semibold tracking-tight">{title}</SheetTitle>
            <SheetCloseButton label={t("common.close")} />
          </div>
          <SheetDescription className="sr-only">{description}</SheetDescription>
        </SheetHeader>

        <ScrollArea className="min-h-0 flex-1">
          <form id={formId} noValidate onSubmit={onSubmit}>
            <FieldGroup className="gap-4 p-5">{children}</FieldGroup>
          </form>
        </ScrollArea>

        <SheetFooter
          className={`grid min-w-0 shrink-0 gap-3 border-t bg-muted px-5 py-4 ${extraAction ? "grid-cols-3" : "grid-cols-2"}`}
        >
          {extraAction}
          <SheetClose
            render={
              <Button type="button" variant="outline" className="w-full">
                {t("common.cancel")}
              </Button>
            }
          />
          <Button type="submit" form={formId} className="w-full" disabled={pending}>
            {pending ? (pendingLabel ?? t("common.saving")) : (submitLabel ?? t("common.save"))}
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  )
}

export function DeleteConfirm({
  name,
  onOpenChange,
  onConfirm,
  pending,
  description,
}: {
  /** 要删的对象名；null 表示关闭 */
  name: string | null
  onOpenChange: (open: boolean) => void
  onConfirm: () => void
  pending: boolean
  /** 替换默认的「此操作不可撤销」，给周期工单这种删了不影响已建数据的场景 */
  description?: ReactNode
}) {
  const { t } = useLanguage()
  return (
    <AlertDialog open={name !== null} onOpenChange={onOpenChange}>
      <AlertDialogContent size="sm">
        <AlertDialogHeader>
          <AlertDialogTitle>{t("common.deleteTitle")}</AlertDialogTitle>
          <AlertDialogDescription>
            {name ? (description ?? t("common.deleteConfirmName", name)) : null}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
          <AlertDialogAction variant="destructive" disabled={pending} onClick={onConfirm}>
            {t("common.delete")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
