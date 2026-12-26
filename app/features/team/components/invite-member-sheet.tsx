// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * The same composition as `features/tickets/components/add-ticket-sheet.tsx`,
 * so every create panel in the app is one object.
 *
 * Validation is the app's one pattern: `features/shared/use-form-errors`
 * plus `FieldError`, error key === the control's DOM id, submit always
 * enabled, `noValidate` on the form.
 *
 * One sheet serves both Invite people and the row menu's Edit: pass `source`
 * to edit an existing member, omit it to invite a new one.
 *
 * 字段跟着后端走（server/routes/users.ts 的两个 schema）：
 *   新建：姓名、用户名、邮箱、角色、分组、技能、密码。旧页有「新建用户」（填密码）和
 *   「邀请用户」（后端并没有邀请邮件，它是拿邮箱前缀当用户名、随机生成一个临时
 *   密码去 POST /api/users）两个入口。这里合成一个：密码留空就生成临时密码并在
 *   成功提示里给出来，管理员自己转交，比旧页那个谁也不知道的随机串强。
 *   emailInvite（租户有启用的 EMAIL 渠道）时不收密码：后端建号并发设密码链接，
 *   受邀人自己在 /accept-invite 设。
 *   编辑：姓名、角色、状态、分组、技能。邮箱与用户名后端不让改，只读显示。
 *   没有 Job title 与 Access 两个字段：后端没有对应。
 */

import { useState, type FormEvent } from "react"
import { AtSignIcon, LockIcon, MailIcon, UserIcon } from "lucide-react"

import { useLanguage } from "@/context/language-provider"
import { Button } from "@/components/ui/button"
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  InputGroupText,
} from "@/components/ui/input-group"
import { ScrollArea } from "@/components/ui/scroll-area"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet"

import { Input } from "@/components/ui/input"
import { useFormErrors } from "@/features/shared/use-form-errors"
import { SheetCloseButton } from "@/features/shared/sheet-close-button"

import { parseSkillInput } from "../../../../server/services/assignment-basic"
import type {
  CreateUserInput,
  TeamUser,
  UpdateUserInput,
  UserRole,
  UserStatus,
} from "../api"
import { ROLE_LABEL_KEY, ROLE_ORDER, STATUS_LABEL_KEY, STATUS_ORDER } from "./data"

const FORM_ID = "invite-member-form"

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/
const USERNAME_PATTERN = /^[a-zA-Z0-9_.-]{2,50}$/

/** 邀请时没填密码就发一个临时的：后端要求至少 8 位，含小写与数字 */
function tempPassword(): string {
  const bytes = new Uint8Array(6)
  crypto.getRandomValues(bytes)
  const tail = Array.from(bytes, (b) => (b % 36).toString(36)).join("")
  return `Tmp${tail}1a!`
}

export function InviteMemberSheet({
  open,
  onOpenChange,
  existingEmails,
  groupNames,
  onInvite,
  onSave,
  source,
  initialEmail,
  emailInvite = false,
}: {
  open: boolean
  /** 走邮件邀请：藏密码字段，onInvite 收到的 password 为空串 */
  emailInvite?: boolean
  onOpenChange: (open: boolean) => void
  existingEmails: string[]
  /** 可选的分组名，人员列表里出现过的加用户组列表的并集 */
  groupNames: string[]
  /** 顶栏快捷入口带来的邮箱，打开时预填一次 */
  initialEmail?: string | null
  /** 返回临时密码（如果是生成的），网格负责提示 */
  onInvite: (input: CreateUserInput, generatedPassword: string | null) => Promise<void>
  onSave: (id: string, patch: UpdateUserInput) => Promise<void>
  /** Non-null means edit; null means invite. */
  source: TeamUser | null
}) {
  const { t } = useLanguage()
  const isEdit = source !== null

  const [name, setName] = useState("")
  const [username, setUsername] = useState("")
  const [email, setEmail] = useState("")
  const [role, setRole] = useState("")
  const [groups, setGroups] = useState<string[]>([])
  const [skills, setSkills] = useState("")
  const [status, setStatus] = useState("")
  const [password, setPassword] = useState("")
  const [confirm, setConfirm] = useState("")
  const [pending, setPending] = useState(false)

  const { errors, validate, clearError, resetErrors } = useFormErrors()

  // Same load-on-open guard the other two sheets use: fill from the record the
  // row menu passed in, once per record.
  const [loadedId, setLoadedId] = useState<string | null>(null)
  if (open && source && loadedId !== source.id) {
    setLoadedId(source.id)
    setName(source.name)
    setUsername(source.username)
    setEmail(source.email)
    setRole(source.role)
    setGroups(source.assignmentGroups)
    setSkills(source.skills.join(", "))
    setStatus(source.status)
    setPassword("")
    setConfirm("")
    resetErrors()
  }
  if (open && !source && loadedId !== null) setLoadedId(null)
  // 预填邮箱：跟上面同一种「打开时装一次」的守卫，键用邮箱本身
  const [prefilled, setPrefilled] = useState<string | null>(null)
  if (open && !source && initialEmail && prefilled !== initialEmail) {
    setPrefilled(initialEmail)
    setEmail(initialEmail)
    // 用户名默认取邮箱前缀（旧页的做法），可改
    if (!username) setUsername(initialEmail.split("@")[0])
  }
  if (!open && prefilled !== null) setPrefilled(null)

  const rules = {
    "invite-name": () =>
      name.trim() ? undefined : t("validation.fullNameRequired"),
    "invite-username": () => {
      if (isEdit) return undefined
      const value = username.trim()
      if (!value) return t("validation.usernameRequired")
      if (!USERNAME_PATTERN.test(value))
        return t("team.usernameInvalid")
      return undefined
    },
    "invite-email": () => {
      if (isEdit) return undefined
      const value = email.trim().toLowerCase()
      if (!value) return t("validation.emailRequired")
      if (!EMAIL_PATTERN.test(value)) return t("validation.emailInvalid")
      if (existingEmails.some((e) => e.toLowerCase() === value))
        return t("team.emailTaken")
      return undefined
    },
    "invite-role": () => (role ? undefined : t("validation.roleRequired")),
    "invite-status": () =>
      !isEdit || status ? undefined : t("team.statusRequired"),
    "invite-password": () => {
      if (isEdit || !password || emailInvite) return undefined
      if (password.length < 8) return t("validation.passwordMin8")
      if (!/[a-z]/.test(password)) return t("validation.passwordLowercase")
      if (!/\d/.test(password)) return t("validation.passwordDigit")
      return undefined
    },
    "invite-confirm": () =>
      isEdit || !password || password === confirm
        ? undefined
        : t("validation.passwordMismatch"),
  }

  function reset() {
    setName("")
    setUsername("")
    setEmail("")
    setRole("")
    setGroups([])
    setSkills("")
    setStatus("")
    setPassword("")
    setConfirm("")
    resetErrors()
  }

  function handleOpenChange(next: boolean) {
    if (!next) {
      reset()
      setLoadedId(null)
    }
    onOpenChange(next)
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!validate(rules) || pending) return

    setPending(true)
    try {
      if (source) {
        await onSave(source.id, {
          name: name.trim(),
          role: role as UserRole,
          status: status as UserStatus,
          assignmentGroups: groups,
          skills: parseSkillInput(skills),
        })
      } else {
        const generated = emailInvite || password ? null : tempPassword()
        await onInvite(
          {
            name: name.trim(),
            username: username.trim(),
            email: email.trim().toLowerCase(),
            password: emailInvite ? "" : password || generated!,
            role: role as UserRole,
            assignmentGroups: groups,
            skills: parseSkillInput(skills),
          },
          generated
        )
      }
    } catch {
      // 网格那边已经把后端的错误文案弹出来了，表单留在原地让人改
      return
    } finally {
      setPending(false)
    }

    reset()
    setLoadedId(null)
    onOpenChange(false)
  }

  return (
    <Sheet open={open} onOpenChange={handleOpenChange}>
      <SheetContent
        side="right"
        showCloseButton={false}
        initialFocus={false}
        className="inset-y-4! right-4! left-auto z-50 flex h-[calc(100svh-2rem)]! w-[min(32rem,calc(100vw-2rem))]! max-w-[32rem]! flex-col gap-0 overflow-hidden rounded-xl border-0! bg-popover p-0 outline-none"
      >
        <SheetHeader className="shrink-0 gap-0 border-b p-0">
          <div className="flex min-h-10 items-center justify-between gap-2 px-5">
            <SheetTitle className="text-base font-semibold tracking-tight">
              {isEdit ? t("users.editTitle") : t("users.inviteTitle")}
            </SheetTitle>
            <SheetCloseButton label={t("common.close")} />
          </div>
          {/* sr-only: Base UI's Dialog wants a description, the owner wants
              headers that show the title and nothing else. */}
          <SheetDescription className="sr-only">
            {isEdit
              ? t("users.editDesc")
              : emailInvite
                ? t("users.inviteDesc")
                : t("users.inviteDescManual")}
          </SheetDescription>
        </SheetHeader>

        <ScrollArea className="min-h-0 flex-1">
          <form id={FORM_ID} noValidate onSubmit={handleSubmit}>
            <FieldGroup className="gap-4 p-5">
              <div className="grid gap-3 sm:grid-cols-2">
                <Field className="gap-1.5">
                  <FieldLabel htmlFor="invite-name">{t("users.name")}</FieldLabel>
                  <InputGroup>
                    <InputGroupAddon>
                      <InputGroupText>
                        <UserIcon aria-hidden="true" />
                      </InputGroupText>
                    </InputGroupAddon>
                    <InputGroupInput
                      id="invite-name"
                      value={name}
                      placeholder={t("users.namePlaceholder")}
                      aria-invalid={Boolean(errors["invite-name"])}
                      onChange={(event) => {
                        setName(event.target.value)
                        clearError("invite-name")
                      }}
                    />
                  </InputGroup>
                  <FieldError>{errors["invite-name"]}</FieldError>
                </Field>

                <Field className="gap-1.5">
                  <FieldLabel htmlFor="invite-username">
                    {t("users.username")}
                  </FieldLabel>
                  <InputGroup>
                    <InputGroupAddon>
                      <InputGroupText>
                        <AtSignIcon aria-hidden="true" />
                      </InputGroupText>
                    </InputGroupAddon>
                    <InputGroupInput
                      id="invite-username"
                      value={username}
                      disabled={isEdit}
                      placeholder={t("users.usernamePlaceholder")}
                      aria-invalid={Boolean(errors["invite-username"])}
                      onChange={(event) => {
                        setUsername(event.target.value)
                        clearError("invite-username")
                      }}
                    />
                  </InputGroup>
                  <FieldError>{errors["invite-username"]}</FieldError>
                </Field>
              </div>

              <Field className="gap-1.5">
                <FieldLabel htmlFor="invite-email">{t("users.email")}</FieldLabel>
                <InputGroup>
                  <InputGroupAddon>
                    <InputGroupText>
                      <MailIcon aria-hidden="true" />
                    </InputGroupText>
                  </InputGroupAddon>
                  <InputGroupInput
                    id="invite-email"
                    value={email}
                    disabled={isEdit}
                    placeholder="user@example.com"
                    aria-invalid={Boolean(errors["invite-email"])}
                    onChange={(event) => {
                      setEmail(event.target.value)
                      clearError("invite-email")
                    }}
                  />
                </InputGroup>
                <FieldError>{errors["invite-email"]}</FieldError>
              </Field>

              <div className="grid gap-3 sm:grid-cols-2">
                <Field className="gap-1.5">
                  <FieldLabel htmlFor="invite-role">{t("users.role")}</FieldLabel>
                  <Select
                    value={role}
                    onValueChange={(next) => {
                      setRole(next ?? "")
                      clearError("invite-role")
                    }}
                  >
                    <SelectTrigger
                      id="invite-role"
                      aria-invalid={Boolean(errors["invite-role"])}
                    >
                      <SelectValue placeholder={t("users.selectRole")}>
                        {role ? t(ROLE_LABEL_KEY[role as UserRole]) : null}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      {ROLE_ORDER.map((option) => (
                        <SelectItem key={option} value={option}>
                          {t(ROLE_LABEL_KEY[option])}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <FieldError>{errors["invite-role"]}</FieldError>
                </Field>

                <Field className="gap-1.5">
                  <FieldLabel htmlFor="invite-team">{t("users.tabGroups")}</FieldLabel>
                  {/* Multiple, because a member can sit on more than one
                      group and the grid shows all of them. */}
                  <Select
                    multiple
                    value={groups}
                    onValueChange={(next) => setGroups(next ?? [])}
                  >
                    <SelectTrigger id="invite-team">
                      <SelectValue placeholder={t("team.selectGroups")}>
                        {(value: string[]) =>
                          value.length
                            ? value.join(", ")
                            : t("team.selectGroups")
                        }
                      </SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      {groupNames.length === 0 ? (
                        <div className="px-2 py-1.5 text-sm text-muted-foreground">
                          {t("userGroup.empty")}
                        </div>
                      ) : (
                        groupNames.map((option) => (
                          <SelectItem key={option} value={option}>
                            {option}
                          </SelectItem>
                        ))
                      )}
                    </SelectContent>
                  </Select>
                </Field>
              </div>

              <Field className="gap-1.5">
                <FieldLabel htmlFor="invite-skills">{t("team.skills")}</FieldLabel>
                <Input
                  id="invite-skills"
                  value={skills}
                  placeholder="forensics, malware"
                  onChange={(event) => setSkills(event.target.value)}
                />
                <FieldDescription>{t("team.skillsHint")}</FieldDescription>
              </Field>

              {isEdit ? (
                <Field className="gap-1.5">
                  <FieldLabel htmlFor="invite-status">{t("users.colStatus")}</FieldLabel>
                  <Select
                    value={status}
                    onValueChange={(next) => {
                      setStatus(next ?? "")
                      clearError("invite-status")
                    }}
                  >
                    <SelectTrigger
                      id="invite-status"
                      className="w-full"
                      aria-invalid={Boolean(errors["invite-status"])}
                    >
                      <SelectValue>
                        {status ? t(STATUS_LABEL_KEY[status as UserStatus]) : null}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      {STATUS_ORDER.map((option) => (
                        <SelectItem key={option} value={option}>
                          {t(STATUS_LABEL_KEY[option])}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <FieldError>{errors["invite-status"]}</FieldError>
                </Field>
              ) : emailInvite ? null : (
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field className="gap-1.5">
                    <FieldLabel htmlFor="invite-password">
                      {t("users.password")}
                    </FieldLabel>
                    <InputGroup>
                      <InputGroupAddon>
                        <InputGroupText>
                          <LockIcon aria-hidden="true" />
                        </InputGroupText>
                      </InputGroupAddon>
                      <InputGroupInput
                        id="invite-password"
                        type="password"
                        autoComplete="new-password"
                        value={password}
                        aria-invalid={Boolean(errors["invite-password"])}
                        onChange={(event) => {
                          setPassword(event.target.value)
                          clearError("invite-password")
                          clearError("invite-confirm")
                        }}
                      />
                    </InputGroup>
                    <FieldDescription>
                      {t("team.passwordHint")}
                    </FieldDescription>
                    <FieldError>{errors["invite-password"]}</FieldError>
                  </Field>

                  <Field className="gap-1.5">
                    <FieldLabel htmlFor="invite-confirm">
                      {t("users.confirmPassword")}
                    </FieldLabel>
                    <InputGroup>
                      <InputGroupAddon>
                        <InputGroupText>
                          <LockIcon aria-hidden="true" />
                        </InputGroupText>
                      </InputGroupAddon>
                      <InputGroupInput
                        id="invite-confirm"
                        type="password"
                        autoComplete="new-password"
                        value={confirm}
                        disabled={!password}
                        aria-invalid={Boolean(errors["invite-confirm"])}
                        onChange={(event) => {
                          setConfirm(event.target.value)
                          clearError("invite-confirm")
                        }}
                      />
                    </InputGroup>
                    <FieldError>{errors["invite-confirm"]}</FieldError>
                  </Field>
                </div>
              )}
            </FieldGroup>
          </form>
        </ScrollArea>

        <SheetFooter className="grid min-w-0 shrink-0 grid-cols-2 gap-3 border-t bg-muted px-5 py-4">
          <SheetClose
            render={
              <Button type="button" variant="outline" className="w-full">
                {t("common.cancel")}
              </Button>
            }
          />
          <Button type="submit" form={FORM_ID} className="w-full" disabled={pending}>
            {pending
              ? t("common.saving")
              : isEdit
                ? t("common.save")
                : emailInvite
                  ? t("users.inviteSubmit")
                  : t("users.inviteSubmitManual")}
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  )
}
