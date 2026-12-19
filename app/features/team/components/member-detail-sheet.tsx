// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * Ported from ReUI block `solution-users-1`.
 * Source: https://reui.io/r/base-nova/solution-users-1.json (components/member-detail-sheet.tsx)
 * Preview: https://reui.io/preview/base/solution-users-1
 *
 * Relocated from staging into this feature folder. One change: the footer.
 *
 * The block shipped a full-width "Edit role" beside a "Close", with no way to
 * remove the member from the panel. It now carries the same action bar as the
 * Escalation Queue and Contacts panels — @reui/event-calendar-2's
 * `bg-muted border-t` bar, destructive left with `me-auto`, primary right — so
 * View details ends the same way on every page.
 *
 * 行按后端字段换：角色、状态、分组、用户名、登录方式、双因素、在手 / 上限、
 * SLA 达标率、累计处理、最后登录、ID。席位与 provisioning 两行没有对应，删。
 */

import type { ReactElement, ReactNode } from "react"

import { useLanguage } from "@/context/language-provider"
import { DateTimeText } from "@/features/shared/date-time"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog"
import { Avatar, AvatarFallback } from "@/components/ui/avatar"
import { AvatarImage } from "@/features/shared/avatar-image"
import { Button } from "@/components/ui/button"
import { ScrollArea } from "@/components/ui/scroll-area"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet"
import { RoleBadge, StatusBadge, TeamTags } from "./columns"
import { initials } from "./data"
import type { TeamUser } from "../api"
import { KeyRoundIcon, PencilIcon, Trash2Icon } from "lucide-react"
import { ResetPasswordDialog } from "./reset-password-dialog"
import { SheetCloseButton } from "@/features/shared/sheet-close-button"

function DetailRow({
  label,
  children,
}: {
  label: string
  children: ReactNode
}) {
  return (
    <div className="flex min-h-9 items-center justify-between gap-3 px-4 py-1">
      <span className="shrink-0 text-sm text-muted-foreground">{label}</span>
      <span className="flex min-w-0 items-center justify-end gap-1.5 text-sm font-medium">
        {children}
      </span>
    </div>
  )
}

function DeleteConfirm({
  member,
  onDelete,
  children,
}: {
  member: TeamUser
  onDelete: () => void
  children: ReactNode
}) {
  const { t } = useLanguage()
  return (
    <AlertDialog>
      <AlertDialogTrigger render={children as ReactElement} />
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t("users.deleteTitle")}</AlertDialogTitle>
          <AlertDialogDescription>
            {t("users.deleteConfirm", member.name)}{" "}
            {t("users.bulkDeleteIrreversible")}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={onDelete}>
            {t("common.delete")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

export function MemberDetailSheet({
  member,
  open,
  onOpenChange,
  onEditRole,
  onRemove,
  canManage,
}: {
  member: TeamUser | null
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Closes the panel and hands the member to the grid's edit sheet. */
  onEditRole: (member: TeamUser) => void
  onRemove: (member: TeamUser) => void
  canManage: boolean
}) {
  const { t } = useLanguage()
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        showCloseButton={false}
        className="inset-y-4! right-4! left-auto z-50 flex h-[calc(100svh-2rem)]! w-[min(30rem,calc(100vw-2rem))]! max-w-[30rem]! flex-col gap-0 overflow-hidden rounded-xl border-0! bg-popover p-0 outline-none"
      >
        {/* Header */}
        <SheetHeader className="shrink-0 gap-0 border-b p-0">
          <div className="flex min-h-10 items-center justify-between gap-2 px-5">
            <SheetTitle className="min-w-0 truncate text-base font-semibold">
              {t("team.profileTitle")}
            </SheetTitle>
            <SheetCloseButton label={t("common.close")} />
          </div>
          <SheetDescription className="sr-only">
            {t("team.profileDesc")}
          </SheetDescription>
        </SheetHeader>

        {/* Content */}
        <div className="min-h-0 flex-1">
          <ScrollArea className="h-full">
            {member ? (
              <div className="flex min-h-full flex-col pb-6">
                <div className="flex items-center gap-3 px-4 py-3">
                  <Avatar className="size-12 shrink-0">
                    <AvatarImage src={member.avatar ?? ""} alt="" />
                    <AvatarFallback>{initials(member.name)}</AvatarFallback>
                  </Avatar>
                  <div className="min-w-0">
                    <div className="truncate text-sm font-semibold text-foreground">
                      {member.name}
                    </div>
                    <div className="truncate font-mono text-xs text-muted-foreground">
                      {member.username}
                    </div>
                    <div className="truncate text-xs text-muted-foreground">
                      {member.email}
                    </div>
                  </div>
                </div>

                <div className="flex flex-col gap-0 border-t pt-1">
                  <DetailRow label={t("users.colRole")}>
                    <RoleBadge role={member.role} />
                  </DetailRow>
                  <DetailRow label={t("users.colStatus")}>
                    <StatusBadge status={member.status} />
                  </DetailRow>
                  <DetailRow label={t("users.tabGroups")}>
                    {member.assignmentGroups.length ? (
                      <TeamTags teams={member.assignmentGroups} />
                    ) : (
                      <span className="text-muted-foreground">{t("common.none")}</span>
                    )}
                  </DetailRow>
                  <DetailRow label={t("team.colAuth")}>
                    {t("team.authPassword")}
                  </DetailRow>
                  <DetailRow label={t("team.twoFactor")}>
                    {member.totpEnabled
                      ? t("team.totpOn", "TOTP")
                      : t("team.totpOff")}
                  </DetailRow>
                  <DetailRow label={t("workload.colWip")}>
                    <span className="tabular-nums">
                      {member.currentWip}
                      {member.maxWip > 0
                        ? ` / ${member.maxWip}`
                        : ` / ${t("workload.unlimited")}`}
                    </span>
                  </DetailRow>
                  <DetailRow label={t("team.assignable")}>
                    {member.availableForAssignment
                      ? t("common.enabled")
                      : t("common.disabled")}
                  </DetailRow>
                  <DetailRow label={t("workload.colSla")}>
                    <span className="tabular-nums">
                      {member.slaComplianceRate === null
                        ? "-"
                        : `${member.slaComplianceRate}%`}
                    </span>
                  </DetailRow>
                  <DetailRow label={t("team.totalHandled")}>
                    <span className="tabular-nums">{member.totalTicketsHandled}</span>
                  </DetailRow>
                  <DetailRow label={t("users.colLastLogin")}>
                    <DateTimeText value={member.lastLoginAt} />
                  </DetailRow>
                  <DetailRow label={t("team.memberId")}>
                    <span className="truncate font-mono text-xs">
                      {member.id}
                    </span>
                  </DetailRow>
                </div>
              </div>
            ) : null}
          </ScrollArea>
        </div>

        {/* Actions - the same `bg-muted border-t` bar the Escalation Queue and
            Contacts panels carry: destructive left with `me-auto`, primary
            right. 只有管理员看得到，后端 requireRoles 才是真门禁。 */}
        {member && canManage ? (
          <div className="flex shrink-0 items-center gap-2 border-t bg-muted px-5 py-3">
            <DeleteConfirm member={member} onDelete={() => onRemove(member)}>
              <Button type="button" variant="outline" className="me-auto">
                <Trash2Icon className="size-4" aria-hidden="true" />
                {t("common.delete")}
              </Button>
            </DeleteConfirm>
            <ResetPasswordDialog member={member}>
              <Button type="button" variant="outline">
                <KeyRoundIcon className="size-4" aria-hidden="true" />
                {t("team.resetPassword")}
              </Button>
            </ResetPasswordDialog>
            <Button type="button" onClick={() => onEditRole(member)}>
              <PencilIcon className="size-4" aria-hidden="true" />
              {t("common.edit")}
            </Button>
          </div>
        ) : null}
      </SheetContent>
    </Sheet>
  )
}
