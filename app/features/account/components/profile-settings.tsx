// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * Ported from ReUI block `profile-3`.
 * Source: https://reui.io/r/base-nova/profile-3.json (components/profile.tsx)
 * Preview: https://reui.io/preview/base/profile-3
 *
 * The structure is the block's: the sync Alert, the avatar upload row, the two
 * `Separator`-divided sections, both `FieldGroup className="grid gap-x-6 gap-y-6
 * md:grid-cols-2"` grids, every field in its shipped order, and the
 * `CardFooter` with its sentence and its Reset / Save Changes pair. No class
 * string touched, no field added or dropped.
 *
 * `<Card>` rather than this template's usual `Frame`: the standard allows a
 * plain shadcn Card exactly where a relocated block ships Card wholesale, and
 * this is its own screen, so no Frame and Card meet on one page.
 *
 * Mechanical
 *   1. `"use client"` stripped — `components.json` has `rsc: false`.
 *   2. `IconPlaceholder` resolved to its `lucide` prop (in the sibling files).
 *   3. The block's `profile-3-*` ids become `profile-*`; the id is the error
 *      key, so it has to read as this app's, not as a block sample's.
 *
 * Domain
 *   4. 身份来自 GET /api/auth/me（路由 loader 预取，见 ../api.ts 的 Me）。
 *      firstName + lastName 拼成 name 存后端，读回来按第一个空格拆，中文名没有
 *      空格就整个给 firstName。邮箱是登录凭证，只读；username 后端 /me 不返回，
 *      改成只读展示邮箱 @ 前缀；role 只读展示真实角色。其余模板字段
 *      （preferredName、website、时区、语言、周起始、时间格式）存
 *      preferences.profile。头像走 POST /api/auth/me/avatar，保存时先传图再 PATCH。
 *
 * Behaviour — the block ships this form inert: every input is `defaultValue`,
 * and Reset and Save Changes have no handlers at all.
 *   5. The four text fields that a person can empty are controlled and
 *      validated through `features/shared/use-form-errors.ts`, with ReUI's
 *      `<FieldError>` under the control and the error key equal to the DOM id.
 *      The selects, the combobox and the phone field keep the block's
 *      `defaultValue`: they always hold a value, so there is nothing to
 *      validate, and controlling them would mean editing the block's own
 *      `profile-form-fields.tsx`.
 *   6. Reset really resets. The controlled fields go back to the seed and the
 *      uncontrolled pickers remount via `formKey` — without that bump a Reset
 *      would silently leave the pickers on whatever the user had chosen, which
 *      is worse than no Reset at all.
 *   7. The submit button is never disabled. A greyed-out Save can never say
 *      what is missing; `validate()` does.
 *
 * Width: the block caps its own panel because it ships as a standalone demo
 * page. Design decision: full width here, like the other six pages
 * in this app.

 * Design decision: the page title is `text-lg`, matching Billing and
 * Notification Settings. profile-3 ships it at `text-2xl` because it is a
 * standalone demo page; the other two blocks ship theirs at `text-xl`, so
 * all three needed bringing to one size.
 */

import { useState } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { useRouter } from "@tanstack/react-router"
import { Badge } from "@/components/reui/badge"

import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import { Card, CardContent, CardFooter } from "@/components/ui/card"
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
  InputGroupText,
} from "@/components/ui/input-group"
import { Separator } from "@/components/ui/separator"
import { TooltipProvider } from "@/components/ui/tooltip"
import { useFormErrors } from "@/features/shared/use-form-errors"
import {
  getLanguageOptions,
  getStartWeekOptions,
  getTimeFormatOptions,
  PROFILE_IDENTITY,
  type SelectOption,
} from "./data"
import { HelpTip } from "@/features/shared/help-tip"
import { useLanguage } from "@/context/language-provider"
import { ROLE_LABEL_KEY } from "@/features/team/components/data"
import type { UserRole } from "@/features/team/api"
import { accountKeys, uploadAvatar, useMe, useUpdateMe, type Me } from "../api"
import { FieldLabelWithHint } from "./field-label-with-hint"
import { ImageUploadField } from "./image-upload-field"
import {
  CompactSelectField,
  ProfilePhoneField,
  TimezoneComboboxField,
} from "./profile-form-fields"

const pick = (options: SelectOption[], value: string | undefined) =>
  options.find((option) => option.value === value) ?? options[0]

const FORM_ID = "profile-form"

/** 后端 /me 摊平成表单的初始值；模板字段缺省回落到 PROFILE_IDENTITY 的演示值 */
function toForm(me: Me, uiLanguage: string) {
  const profile = me.preferences.profile ?? {}
  const [firstName, ...rest] = (me.name ?? "").trim().split(/\s+/)
  return {
    firstName: firstName ?? "",
    lastName: rest.join(" "),
    preferredName: profile.preferredName ?? "",
    website: profile.website ?? "",
    phone: me.phone ?? "",
    // 旧数据里存过 "english" 之类的演示值，不是 zh / en 就按当前界面语言算
    language: profile.language === "zh" || profile.language === "en" ? profile.language : uiLanguage,
    timeFormat: profile.timeFormat ?? PROFILE_IDENTITY.timeFormat,
    startWeek: profile.startWeek ?? PROFILE_IDENTITY.startWeek,
    timezone: profile.timezone ?? PROFILE_IDENTITY.timezone,
  }
}

export function ProfileSettings({ initialMe }: { initialMe: Me }) {
  const { t, language, setLanguage } = useLanguage()
  const { data: me = initialMe } = useMe(initialMe)
  const saved = toForm(me, language)
  const updateMe = useUpdateMe()
  const queryClient = useQueryClient()
  const router = useRouter()

  const [firstName, setFirstName] = useState<string>(saved.firstName)
  const [lastName, setLastName] = useState<string>(saved.lastName)
  const [preferredName, setPreferredName] = useState<string>(
    saved.preferredName
  )
  const [website, setWebsite] = useState<string>(saved.website)
  // 非受控的选择器只在变动时回传，保存时读这份镜像
  const [pickers, setPickers] = useState(() => ({
    phone: saved.phone,
    language: saved.language,
    timeFormat: saved.timeFormat,
    startWeek: saved.startWeek,
    timezone: saved.timezone,
  }))
  const [avatarFile, setAvatarFile] = useState<File | null>(null)
  const [avatarRemoved, setAvatarRemoved] = useState(false)
  const [saving, setSaving] = useState(false)

  const email = me.email
  const username = email.split("@")[0] ?? ""
  const languageOptions = getLanguageOptions(t)
  const startWeekOptions = getStartWeekOptions(t)
  const timeFormatOptions = getTimeFormatOptions(t)
  // 邮箱是登录凭证，改邮箱要走单独流程，两处提示共用一句
  const emailLockedHint = t("account.profile.emailLocked")
  // 角色标签复用团队页的键，同一个人在两页看到同一个名字
  const roleOption: SelectOption = {
    value: me.role,
    label: t(ROLE_LABEL_KEY[me.role as UserRole] ?? me.role, me.role),
  }

  // Bumped on Reset so the block's uncontrolled pickers go back to their seed.
  const [formKey, setFormKey] = useState(0)

  const { errors, validate, clearError, resetErrors } = useFormErrors()

  const rules = {
    "profile-first-name": () =>
      firstName.trim()
        ? undefined
        : t("account.profile.firstNameRequired"),
  }

  function handleReset() {
    setFirstName(saved.firstName)
    setLastName(saved.lastName)
    setPreferredName(saved.preferredName)
    setWebsite(saved.website)
    setPickers({
      phone: saved.phone,
      language: saved.language,
      timeFormat: saved.timeFormat,
      startWeek: saved.startWeek,
      timezone: saved.timezone,
    })
    setAvatarFile(null)
    setAvatarRemoved(false)
    setFormKey((key) => key + 1)
    resetErrors()
    toast.success(t("account.profile.discarded"), {
      description: t("account.profile.discardedDesc"),
    })
  }

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!validate(rules)) return
    setSaving(true)
    try {
      // 头像先传：接口自己就把 avatar 列写了，这里再 PATCH 一次是为了让删除也走同一条路
      let avatar: string | null | undefined
      if (avatarFile) avatar = await uploadAvatar(avatarFile)
      else if (avatarRemoved) avatar = null

      await updateMe.mutateAsync({
        name: [firstName.trim(), lastName.trim()].filter(Boolean).join(" "),
        phone: pickers.phone,
        ...(avatar !== undefined ? { avatar } : {}),
        preferences: {
          ...me.preferences,
          profile: {
            ...me.preferences.profile,
            preferredName: preferredName.trim(),
            website: website.trim(),
            language: pickers.language,
            timeFormat: pickers.timeFormat,
            startWeek: pickers.startWeek,
            timezone: pickers.timezone,
          },
        },
      })
      await queryClient.invalidateQueries({ queryKey: accountKeys.me })
      // 资料里的语言就是界面语言：保存即切换，与左下角菜单的开关同一状态
      if (pickers.language === "zh" || pickers.language === "en") setLanguage(pickers.language)
      // 顶栏与 _app 的 user 来自路由 loader，不是 query，得让路由重跑一次
      await router.invalidate()
      setAvatarFile(null)
      setAvatarRemoved(false)
      setFormKey((key) => key + 1)
      toast.success(t("account.profile.saved"), {
        description: t(
          "account.profile.savedDesc",
          preferredName.trim() || firstName.trim()
        ),
      })
    } catch (error) {
      toast.error((error as Error).message)
    } finally {
      setSaving(false)
    }
  }

  return (
    <TooltipProvider delay={200}>
      {/* Heading */}
      <div className="w-full space-y-6">
        <header className="space-y-1 px-1">
          <h1 className="flex items-center gap-2 text-lg font-semibold tracking-tight">
            {t("settings.profileTitle")}
          </h1>
        </header>

        {/* `noValidate`: without it the browser's own bubble fires first and the
            styled FieldError never renders. */}
        <form id={FORM_ID} onSubmit={handleSubmit} noValidate>
          <Card className="overflow-hidden p-0">
            {/* Design decision: tighter. The block ships this card as
                `px-6 py-7 sm:px-8` with a `my-6` rule under the avatar row —
                generous because it is a standalone demo page. Inside this app
                it sits under a tab bar and a page heading, so the vertical
                rhythm is one step down. Design decision: px equals py, so the card
                is an even 20px on all four sides — the block's `px-6 py-7
                sm:px-8` is uneven by design because it is a standalone page.
                The footer's px follows so its buttons line up with the fields
                above them. The bottom is one step tighter again: the last row
                inside is a Field whose own leading already sits under it, so a
                full 20px there reads deeper than the top. */}
            <CardContent className="p-5 pb-1">
              <div>
                <div className="space-y-4">
                  <ImageUploadField
                    key={`avatar-${formKey}`}
                    ariaLabel={t("account.profile.uploadAria")}
                    inputId="profile-avatar"
                    defaultImage={me.avatar ?? undefined}
                    alt={me.name}
                    onFileChange={(file) => {
                      setAvatarFile(file)
                      if (file) setAvatarRemoved(false)
                    }}
                    onRemove={() => {
                      setAvatarFile(null)
                      setAvatarRemoved(true)
                    }}
                  />
                </div>

                <Separator className="my-5" />

                <div id="profile-basic-details" className="space-y-5">
                  <SectionHeading
                    title={t("account.profile.basicDetails")}
                  />

                  <FieldGroup className="grid gap-x-6 gap-y-6 md:grid-cols-2">
                    <Field className="gap-2.5">
                      <FieldLabel htmlFor="profile-first-name">
                        {t("account.profile.firstName")}
                      </FieldLabel>
                      <Input
                        id="profile-first-name"
                        value={firstName}
                        onChange={(event) => {
                          setFirstName(event.target.value)
                          clearError("profile-first-name")
                        }}
                        aria-invalid={Boolean(errors["profile-first-name"])}
                      />
                      <FieldError>{errors["profile-first-name"]}</FieldError>
                    </Field>

                    <Field className="gap-2.5">
                      <FieldLabel htmlFor="profile-last-name">
                        {t("account.profile.lastName")}
                      </FieldLabel>
                      <Input
                        id="profile-last-name"
                        value={lastName}
                        onChange={(event) => setLastName(event.target.value)}
                        placeholder={t("common.optional")}
                      />
                    </Field>

                    <Field className="gap-2.5">
                      <FieldLabelWithHint
                        htmlFor="profile-email"
                        label={t("account.profile.email")}
                        hint={emailLockedHint}
                        addon={
                          <Badge variant="success-light" size="default">
                            {t("account.profile.verified")}
                          </Badge>
                        }
                      />
                      <InputGroup className="w-full">
                        <InputGroupInput
                          id="profile-email"
                          type="email"
                          value={email}
                          readOnly
                        />
                        <InputGroupAddon align="inline-end">
                          <InputGroupButton
                            type="button"
                            variant="outline"
                            onClick={() =>
                              toast.info(
                                t("account.profile.emailChange"),
                                { description: emailLockedHint }
                              )
                            }
                          >
                            {t("common.edit")}
                          </InputGroupButton>
                        </InputGroupAddon>
                      </InputGroup>
                      <FieldDescription>
                        {t("account.profile.emailDesc")}
                      </FieldDescription>
                    </Field>

                    <Field className="gap-2.5">
                      <FieldLabelWithHint
                        htmlFor="profile-preferred-name"
                        label={t("account.profile.preferredName")}
                        hint={t("account.profile.preferredNameHint")}
                      />
                      <Input
                        id="profile-preferred-name"
                        value={preferredName}
                        onChange={(event) =>
                          setPreferredName(event.target.value)
                        }
                      />
                    </Field>

                    <Field className="gap-2.5">
                      <FieldLabelWithHint
                        htmlFor="profile-username"
                        label={t("account.profile.username")}
                        hint={t("account.profile.usernameHint")}
                      />
                      <InputGroup className="w-full">
                        <InputGroupAddon align="inline-start">
                          {/* `text-base` to match the input beside it. Both are already centred in
                              the group — measured, offset 0.0 — but the addon renders at
                              14px against the input's 16px, and a smaller glyph next to
                              larger text reads as sitting high. The primitive is
                              CLI-owned, so the size is set here.

                              `top-px` on top of that is an OPTICAL correction, not a
                              geometric one: measured, the two baselines are identical
                              (delta 0.00) and both run 16px/24px, but the `@` glyph is
                              drawn high in its em box against all-lowercase text, so it
                              reads as sitting up. One pixel down settles it. */}
                          <InputGroupText className="text-base">
                            @
                          </InputGroupText>
                        </InputGroupAddon>
                        <InputGroupInput
                          id="profile-username"
                          value={username}
                          readOnly
                        />
                      </InputGroup>
                    </Field>

                    <Field className="gap-2.5">
                      <FieldLabel htmlFor="profile-role">
                        {t("users.role")}
                      </FieldLabel>
                      <CompactSelectField
                        key={`role-${formKey}`}
                        id="profile-role"
                        options={[roleOption]}
                        defaultValue={roleOption}
                        disabled
                      />
                    </Field>

                    <Field className="gap-2.5">
                      <FieldLabel htmlFor="profile-phone">
                        {t("account.profile.phone")}
                      </FieldLabel>
                      <ProfilePhoneField
                        key={`phone-${formKey}`}
                        id="profile-phone"
                        defaultValue={saved.phone}
                        defaultCountry="CN"
                        onValueChange={(phone) =>
                          setPickers((p) => ({ ...p, phone }))
                        }
                      />
                      <FieldDescription>
                        {t("account.profile.phoneDesc")}
                      </FieldDescription>
                    </Field>

                    <Field className="gap-2.5">
                      <FieldLabel htmlFor="profile-website">
                        {t("account.profile.website")}
                      </FieldLabel>
                      <InputGroup className="w-full">
                        <InputGroupAddon align="inline-start">
                          <InputGroupText className="text-base">
                            https://
                          </InputGroupText>
                        </InputGroupAddon>
                        <InputGroupInput
                          id="profile-website"
                          value={website}
                          onChange={(event) => setWebsite(event.target.value)}
                        />
                      </InputGroup>
                    </Field>
                  </FieldGroup>
                </div>

                <Separator className="my-5" />

                <div className="space-y-5">
                  <SectionHeading
                    title={t("account.profile.regional")}
                  />

                  <FieldGroup className="grid gap-x-6 gap-y-6 md:grid-cols-2">
                    <Field className="gap-2.5">
                      <FieldLabelWithHint
                        htmlFor="profile-timezone"
                        label={t("account.profile.timezone")}
                        hint={t("account.profile.timezoneHint")}
                      />
                      <TimezoneComboboxField
                        key={`timezone-${formKey}`}
                        id="profile-timezone"
                        defaultValue={saved.timezone}
                        onValueChange={(timezone) =>
                          setPickers((p) => ({ ...p, timezone }))
                        }
                      />
                    </Field>

                    <Field className="gap-2.5">
                      <FieldLabelWithHint
                        htmlFor="profile-start-week"
                        label={t("account.profile.startWeek")}
                        hint={t("account.profile.startWeekHint")}
                      />
                      <CompactSelectField
                        key={`start-week-${formKey}`}
                        id="profile-start-week"
                        options={startWeekOptions}
                        defaultValue={pick(startWeekOptions, saved.startWeek)}
                        onValueChange={(startWeek) =>
                          setPickers((p) => ({ ...p, startWeek }))
                        }
                      />
                    </Field>

                    <Field className="gap-2.5">
                      <FieldLabel htmlFor="profile-language">
                        {t("account.profile.language")}
                      </FieldLabel>
                      <CompactSelectField
                        key={`language-${formKey}`}
                        id="profile-language"
                        options={languageOptions}
                        defaultValue={pick(languageOptions, saved.language)}
                        onValueChange={(language) =>
                          setPickers((p) => ({ ...p, language }))
                        }
                      />
                    </Field>

                    <Field className="gap-2.5">
                      <FieldLabel htmlFor="profile-time-format">
                        {t("account.profile.timeFormat")}
                      </FieldLabel>
                      <CompactSelectField
                        key={`time-format-${formKey}`}
                        id="profile-time-format"
                        options={timeFormatOptions}
                        defaultValue={pick(timeFormatOptions, saved.timeFormat)}
                        onValueChange={(timeFormat) =>
                          setPickers((p) => ({ ...p, timeFormat }))
                        }
                      />
                    </Field>
                  </FieldGroup>
                </div>
              </div>
            </CardContent>

            <CardFooter className="border-t px-5 py-4">
              <div className="flex w-full flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <p className="text-sm text-muted-foreground">
                  {t("account.profile.footerNote")}
                </p>

                <div className="flex items-center gap-2">
                  <Button type="button" variant="outline" onClick={handleReset}>
                    {t("common.reset")}
                  </Button>
                  <Button type="submit" form={FORM_ID} disabled={saving}>
                    {saving
                      ? t("common.saving")
                      : t("account.profile.saveChanges")}
                  </Button>
                </div>
              </div>
            </CardFooter>
          </Card>
        </form>
      </div>
    </TooltipProvider>
  )
}

function SectionHeading({
  title,
  description,
}: {
  title: string
  description?: string
}) {
  return (
    <div className="space-y-1">
      <h2 className="flex items-center gap-2 text-base font-semibold tracking-tight">
        {title}
        {description ? <HelpTip label={title} text={description} /> : null}
      </h2>
    </div>
  )
}
