// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * Ported from ReUI block `navbar-2`.
 * Source: https://reui.io/r/base-nova/navbar-2.json (components/navbar-presence.tsx)
 * Preview: https://reui.io/preview/base/navbar-2
 *
 * Why this one: across all thirteen `navbar-*` blocks, the avatar presence
 * group is the only element ReUI puts in a navbar that shows information
 * without being clicked — four separate blocks ship it (navbar-1, 2, 7, 11).
 * Everything else on the right of a ReUI navbar is a button, a dropdown or a
 * popover. For a help desk the fact worth reading at a glance is who is on the
 * desk right now, so this is the block that fits.
 *
 * Structure, layout and every className are the block's. Changes:
 *
 * Mechanical
 *   1. `"use client"` stripped (`rsc: false`).
 *   2. `IconPlaceholder` resolved to its `lucide` prop.
 *
 * Data
 *   3. The block ships three hardcoded Unsplash faces and a literal
 *      `TEAM_EXTRA_COUNT = 8`. The roster is read from the Team directory
 *      instead, so the bar shows the agents this workspace actually has, the
 *      overflow count is real, and one person keeps one avatar file across the
 *      product. Only Active members are on shift — Invited, Suspended and
 *      Deactivated are not at the desk.
 *
 * Template standards, named at the site
 *   4. A Tooltip per avatar. The block's stack is anonymous; a face with no
 *      name is a control that makes the user hover-and-guess.
 *   5. Send invite is never `disabled` and validates through
 *      `useFormErrors()` with a `<FieldError>` under the control — the block
 *      ships `disabled={!email.trim()}` and no validation at all.
 *
 * SignalDesk
 *   6. The roster is GET /api/users (features/team/api.ts useUsers), fetched
 *      on the client like the header's category switcher: the server renders
 *      an empty group and no count, hydration fills it in. On shift means
 *      status ACTIVE and availableForAssignment. Tooltip shows the person's
 *      assignment groups, or their role when they have none.
 *   7. Creating a user needs username, name and role (POST /api/users), so the
 *      one-field shortcut cannot finish an invite. It validates the address,
 *      checks it against the real directory, then hands off to the Team page
 *      where the invite sheet lives. The button is hidden for roles that
 *      cannot invite, matching the Team page. All text goes through t().
 */

import { useState } from "react"
import {
  useFormErrors,
  type FormRules,
} from "@/features/shared/use-form-errors"
import { useUsers } from "@/features/team/api"
import { ROLE_LABEL_KEY } from "@/features/team/components/data"
import { initialsOf } from "@/features/tickets/board-model"
import { useLanguage } from "@/context/language-provider"
import { isManager } from "@/lib/roles"
import { Link, getRouteApi, useNavigate } from "@tanstack/react-router"
import { toast } from "sonner"

import {
  Avatar,
  AvatarFallback,
  AvatarGroup,
  AvatarGroupCount,
} from "@/components/ui/avatar"
import { AvatarImage } from "@/features/shared/avatar-image"
import { Button } from "@/components/ui/button"
import { FieldError } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover"
import { Separator } from "@/components/ui/separator"
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { UserPlusIcon } from "lucide-react"

/** How many faces fit before the group collapses into `+N`. */
const VISIBLE = 4

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/

const appRoute = getRouteApi("/_app")

export function NavbarPresence() {
  const { t } = useLanguage()
  const navigate = useNavigate()
  const { user, shell } = appRoute.useLoaderData()
  const canInvite = isManager(user?.role)
  // /_app loader 预取作 initialData，SSR 首帧就有头像组
  const { data: users = [] } = useUsers(shell.users)
  const [email, setEmail] = useState("")
  const [open, setOpen] = useState(false)
  const { errors, validate, setError, clearError, resetErrors } =
    useFormErrors()

  // 在岗 = 账号活跃且参与派工，跟负载页的「离岗」判定同一口径
  const onShift = users.filter(
    (member) => member.status === "ACTIVE" && member.availableForAssignment
  )
  const shown = onShift.slice(0, VISIBLE)
  const extra = onShift.length - shown.length
  // 在岗的只有自己时整组不挂：左下角卡片已经是自己，右上角再放一枚头像是重复信息
  // （2026-11-16 用户反馈「右上角这个是不是有点多余」）
  const showRoster = onShift.some((member) => member.id !== user?.userId)

  /**
   * Takes the value, so the same check can run against what is being typed
   * RIGHT NOW as well as against committed state. Reading `email` from the
   * closure instead would make the on-change pass a keystroke behind.
   */
  const checkEmail = (raw: string) => {
    const value = raw.trim()
    if (!value) return t("validation.emailRequired")
    if (!EMAIL_PATTERN.test(value)) return t("validation.emailInvalid")
    if (
      users.some(
        (member) => member.email.toLowerCase() === value.toLowerCase()
      )
    )
      return t("team.emailTaken")
    return undefined
  }

  const rules: FormRules = {
    "presence-invite-email": () => checkEmail(email),
  }

  const handleInvite = () => {
    if (!validate(rules)) return
    // 建用户还要用户名、姓名、角色，这一栏填不全；查重通过后去团队页的邀请抽屉
    toast.info(
      t("nav.inviteOnTeam").replace(
        "{0}",
        email.trim().toLowerCase()
      )
    )
    const invite = email.trim().toLowerCase()
    setEmail("")
    resetErrors()
    setOpen(false)
    // ?invite= 让团队页自动打开邀请抽屉并填好邮箱，用户不用再找入口
    void navigate({ to: "/team", search: { invite } })
  }

  return (
    <div className="flex shrink-0 items-center gap-2">
      {/* List */}
      {showRoster ? (
        <TooltipProvider delay={200}>
          {/* 手机上整组不显示：375px 的顶栏放不下头像、邀请和通知铃，再挤就会把分类切换器的字挤没 */}
          <AvatarGroup className="hidden sm:flex">
            {shown.map((member) => (
              <Tooltip key={member.id}>
                <TooltipTrigger
                  render={
                    <Link
                      to="/team"
                      search={true}
                      aria-label={`${member.name} — ${t("nav.onShift")}`}
                      className="rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    />
                  }
                >
                  <Avatar size="sm">
                    <AvatarImage src={member.avatar ?? undefined} alt="" />
                    <AvatarFallback>{initialsOf(member.name)}</AvatarFallback>
                  </Avatar>
                </TooltipTrigger>
                <TooltipContent>
                  {member.name} ·{" "}
                  {member.assignmentGroups.length
                    ? member.assignmentGroups.join(", ")
                    : t(ROLE_LABEL_KEY[member.role] ?? member.role, member.role)}
                </TooltipContent>
              </Tooltip>
            ))}
            {extra > 0 ? (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Link
                      to="/team"
                      search={true}
                      aria-label={t("nav.moreOnShift", String(extra))}
                      className="rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    />
                  }
                >
                  <AvatarGroupCount>+{extra}</AvatarGroupCount>
                </TooltipTrigger>
                <TooltipContent>
                  {t("nav.onShiftTotal", String(extra), String(onShift.length))}
                </TooltipContent>
              </Tooltip>
            ) : null}
          </AvatarGroup>
        </TooltipProvider>
      ) : null}

      {canInvite ? (
        <>
          {showRoster ? (
            <Separator orientation="vertical" className="my-auto hidden h-4 sm:block" />
          ) : null}

          <Popover
            open={open}
            onOpenChange={(next) => {
              if (!next) {
                setEmail("")
                resetErrors()
              }
              setOpen(next)
            }}
          >
            {/* Square on mobile, labelled pill from `md` up. The block ships one
                padded button whose label just disappears below `md`, which left a
                38px-wide rectangle around a 16px icon — neither a square nor a
                button with a name. `size="icon"` makes it exactly 32×32, and the
                padding comes back with the label. */}
            <PopoverTrigger
              render={
                <Button
                  variant="outline"
                  size="icon"
                  aria-label={t("users.invite")}
                  className="md:w-auto md:gap-2 md:px-3"
                />
              }
            >
              <UserPlusIcon aria-hidden="true" />
              <span className="hidden md:block">{t("nav.invite")}</span>
            </PopoverTrigger>

            <PopoverContent sideOffset={7} align="end" className="w-72">
              <div className="flex flex-col gap-3">
                <h4 className="text-sm text-foreground">{t("users.inviteTitle")}</h4>

                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="presence-invite-email" className="sr-only">
                    {t("users.inviteEmail")}
                  </Label>
                  <Input
                    id="presence-invite-email"
                    type="email"
                    placeholder="analyst@example.com"
                    value={email}
                    aria-invalid={Boolean(errors["presence-invite-email"])}
                    /**
                     * Validation runs on TYPING and on Send invite — never on blur.
                     *
                     * `onBlur` used to call the rule, so simply opening the popover
                     * and clicking anywhere else lit "Enter an email address" under
                     * a field nobody had touched. Reported as a bug on 2026-08-22,
                     * and it is one: an error has to be the answer to something the
                     * reader did.
                     *
                     * While no error is showing the field stays quiet, so the
                     * message cannot appear halfway through a legitimate address.
                     * Once one IS showing — after Send invite, or after the address
                     * went wrong — every keystroke re-checks, so it corrects itself
                     * the moment the address becomes valid instead of waiting for
                     * another submit.
                     */
                    onChange={(event) => {
                      const next = event.target.value
                      setEmail(next)
                      if (!errors["presence-invite-email"]) return
                      const message = checkEmail(next)
                      if (message) setError("presence-invite-email", () => message)
                      else clearError("presence-invite-email")
                    }}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault()
                        handleInvite()
                      }
                    }}
                  />
                  {errors["presence-invite-email"] ? (
                    <FieldError>{errors["presence-invite-email"]}</FieldError>
                  ) : null}
                </div>

                {/* The submit stays enabled: a greyed-out button can never explain
                    what is missing. */}
                <Button onClick={handleInvite}>{t("users.inviteSubmit")}</Button>
              </div>
            </PopoverContent>
          </Popover>
        </>
      ) : null}
    </div>
  )
}
