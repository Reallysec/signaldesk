// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 账户安全：改密码 + TOTP 双因素认证。
 *
 * 改密码卡用 ReUI block `settings-3` 的壳（Frame + SettingField 行 + FrameFooter，
 * 见 ../../settings/components/general-settings.tsx）。2FA 卡搬自 ReUI block
 * `settings-10` 的 Session Policy 行：Frame + `FramePanel className="p-0!"` +
 * `Item` 行，左标题与说明，右侧 ItemActions 放徽章与 Switch。
 * Source: https://reui.io/r/base-nova/settings-10.json (components/security-settings.tsx)
 * Preview: https://reui.io/preview/base/settings-10
 *
 * 改的地方：
 *   - `"use client"` 去掉；页头 text-xl 改 text-lg，跟 /account 其他页一致。
 *   - Switch 由 /api/auth/me 的 totpEnabled 驱动，打开走设置向导，关闭走确认框。
 *   - 改密码 / 启用 2FA / 禁用 2FA 后端都会把 tokenVersion 自增并给当前会话重签
 *     cookie（server/routes/account.ts 的 reissueSession），所以成功后只需 toast
 *     并让 _app 的 loader 重跑，2FA 开关跟着 /me 的 totpEnabled 变。
 *   - 验证码输入用 shadcn input-otp，排布照 ReUI 示例 c-input-otp-6（3 + 分隔 + 3）。
 *
 * 旧页能力来源：src/features/settings/account/change-password.tsx 与 totp-setup.tsx。
 * 旧页二维码是把 otpauth 链接发给 api.qrserver.com 生成的，等于把 TOTP 密钥交给
 * 第三方；这里用 qrcode 库在浏览器本地生成 dataURL，另保留手动密钥可复制。
 */

import { useEffect, useState, type FormEvent } from "react"
import { getRouteApi, useRouter } from "@tanstack/react-router"
import { useQueryClient } from "@tanstack/react-query"
import { CheckIcon, CopyIcon, EyeIcon, EyeOffIcon } from "lucide-react"
import QRCode from "qrcode"
import { toast } from "sonner"

import { useLanguage } from "@/context/language-provider"
import { Badge } from "@/components/reui/badge"
import {
  Frame,
  FrameDescription,
  FrameFooter,
  FrameHeader,
  FramePanel,
  FrameTitle,
} from "@/components/reui/frame"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import {
  InputOTP,
  InputOTPGroup,
  InputOTPSeparator,
  InputOTPSlot,
} from "@/components/ui/input-otp"
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item"
import { Switch } from "@/components/ui/switch"
import { useFormErrors } from "@/features/shared/use-form-errors"
// 密码规则不抄一份，直接引后端那个模块（zod 前后端共用），前后端永远一致
import { validatePassword } from "../../../../../server/lib/password-policy"
import { SettingField } from "@/features/settings/components/setting-field"

import {
  accountKeys,
  changePassword,
  disableTwoFactor,
  enableTwoFactor,
  setupTwoFactor,
  type TwoFactorSetup,
} from "../../api"
import { copyText } from "@/lib/clipboard"

const appRoute = getRouteApi("/_app")

const PASSWORD_FORM_ID = "security-password-form"
const CURRENT_ID = "security-current-password"
const NEW_ID = "security-new-password"
const CONFIRM_ID = "security-confirm-password"
const SETUP_PASSWORD_ID = "security-2fa-current-password"
const ENABLE_CODE_ID = "security-2fa-enable-code"
const DISABLE_CODE_ID = "security-2fa-disable-code"

export function SecuritySettings() {
  const { t } = useLanguage()
  const { user } = appRoute.useLoaderData()
  const router = useRouter()
  const queryClient = useQueryClient()
  const totpEnabled = Boolean(user?.totpEnabled)

  const [setupOpen, setSetupOpen] = useState(false)
  const [disableOpen, setDisableOpen] = useState(false)

  /** 后端已重签 cookie；totpEnabled 来自 _app 的 loader，让它重跑一次即可 */
  function done(message: string) {
    toast.success(message)
    void queryClient.invalidateQueries({ queryKey: accountKeys.me })
    void router.invalidate()
  }

  return (
    <div className="w-full space-y-5">
      {/* Heading */}
      <div className="space-y-0.5">
        <h1 className="flex items-center gap-2 text-lg font-semibold">
          {t("account.security")}
        </h1>
      </div>

      <PasswordFrame onDone={done} />

      <Frame>
        <FrameHeader>
          <FrameTitle>{t("settings.2fa.title")}</FrameTitle>
          <FrameDescription>{t("settings.2fa.desc")}</FrameDescription>
        </FrameHeader>
        <FramePanel className="p-0!">
          <Item className="px-4">
            {/* Content */}
            <ItemContent>
              <ItemTitle>{t("settings.2fa.rowTitle")}</ItemTitle>
              <ItemDescription>
                {t("settings.2fa.rowDesc")}
              </ItemDescription>
            </ItemContent>

            {/* Actions */}
            <ItemActions>
              <Badge variant={totpEnabled ? "success-outline" : "secondary"}>
                {totpEnabled
                  ? t("settings.2fa.enabled")
                  : t("settings.2fa.disabled")}
              </Badge>
              <Switch
                checked={totpEnabled}
                onCheckedChange={(next) =>
                  next ? setSetupOpen(true) : setDisableOpen(true)
                }
                aria-label={t("settings.2fa.title")}
              />
            </ItemActions>
          </Item>
        </FramePanel>
      </Frame>

      <TwoFactorSetupDialog
        open={setupOpen}
        onOpenChange={setSetupOpen}
        onDone={() => {
          setSetupOpen(false)
          done(t("settings.2fa.enableSuccess"))
        }}
      />
      <TwoFactorDisableDialog
        open={disableOpen}
        onOpenChange={setDisableOpen}
        onDone={() => {
          setDisableOpen(false)
          done(t("settings.2fa.disableSuccess"))
        }}
      />
    </div>
  )
}

// ── 改密码 ──

function PasswordFrame({ onDone }: { onDone: (message: string) => void }) {
  const { t } = useLanguage()
  const [current, setCurrent] = useState("")
  const [next, setNext] = useState("")
  const [confirm, setConfirm] = useState("")
  const [saving, setSaving] = useState(false)
  const { errors, validate, clearError, resetErrors } = useFormErrors()

  const passwordRules = t("settings.pwd.rules")
  const rules = {
    [CURRENT_ID]: () =>
      current ? undefined : t("settings.pwd.currentRequired"),
    [NEW_ID]: () => (validatePassword(next).valid ? undefined : passwordRules),
    [CONFIRM_ID]: () =>
      confirm === next ? undefined : t("users.errorPwdMatch"),
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!validate(rules)) return
    setSaving(true)
    try {
      await changePassword(current, next)
      setCurrent("")
      setNext("")
      setConfirm("")
      resetErrors()
      onDone(t("settings.pwd.success"))
    } catch (error) {
      toast.error((error as Error).message || t("settings.pwd.failed"))
    } finally {
      setSaving(false)
    }
  }

  return (
    <form id={PASSWORD_FORM_ID} onSubmit={handleSubmit} noValidate>
      <Frame>
        <FrameHeader>
          <FrameTitle>{t("settings.pwd.title")}</FrameTitle>
          <FrameDescription>{t("settings.pwd.desc")}</FrameDescription>
        </FrameHeader>
        <FramePanel className="p-0">
          <FieldGroup className="gap-0">
            <SettingField
              title={t("settings.pwd.current")}
              description={t("settings.pwd.currentDesc")}
              labelFor={CURRENT_ID}
            >
              <Input
                id={CURRENT_ID}
                type="password"
                autoComplete="current-password"
                value={current}
                aria-invalid={Boolean(errors[CURRENT_ID])}
                onChange={(event) => {
                  setCurrent(event.target.value)
                  clearError(CURRENT_ID)
                }}
              />
              <FieldError>{errors[CURRENT_ID]}</FieldError>
            </SettingField>

            <SettingField
              title={t("settings.pwd.new")}
              description={passwordRules}
              labelFor={NEW_ID}
            >
              <Input
                id={NEW_ID}
                type="password"
                autoComplete="new-password"
                placeholder={passwordRules}
                value={next}
                aria-invalid={Boolean(errors[NEW_ID])}
                onChange={(event) => {
                  setNext(event.target.value)
                  clearError(NEW_ID)
                }}
              />
              <FieldError>{errors[NEW_ID]}</FieldError>
            </SettingField>

            <SettingField
              title={t("settings.pwd.confirm")}
              description={t("settings.pwd.confirmPlaceholder")}
              labelFor={CONFIRM_ID}
              last
            >
              <Input
                id={CONFIRM_ID}
                type="password"
                autoComplete="new-password"
                placeholder={t("settings.pwd.confirmPlaceholder")}
                value={confirm}
                aria-invalid={Boolean(errors[CONFIRM_ID])}
                onChange={(event) => {
                  setConfirm(event.target.value)
                  clearError(CONFIRM_ID)
                }}
              />
              <FieldError>{errors[CONFIRM_ID]}</FieldError>
            </SettingField>
          </FieldGroup>
        </FramePanel>

        <FrameFooter className="flex flex-row justify-end gap-3">
          <Button type="submit" size="default" disabled={saving}>
            {saving ? t("common.saving") : t("settings.pwd.submit")}
          </Button>
        </FrameFooter>
      </Frame>
    </form>
  )
}

// ── 启用向导：密钥 -> 验证码 -> 备份码 ──

type SetupStep = "password" | "qr" | "verify" | "done"

export function TwoFactorSetupDialog({
  open,
  onOpenChange,
  onDone,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onDone: () => void
}) {
  const { t } = useLanguage()
  const [step, setStep] = useState<SetupStep>("qr")
  const [setup, setSetup] = useState<TwoFactorSetup | null>(null)
  const [qr, setQr] = useState<string | null>(null)
  const [password, setPassword] = useState("")
  const [code, setCode] = useState("")
  const [busy, setBusy] = useState(false)
  const [showCodes, setShowCodes] = useState(false)
  const { errors, validate, clearError, resetErrors } = useFormErrors()

  // 打开时才向后端要密钥：setup 会覆盖用户的 totpSecret，不能在渲染期偷偷打。
  // 开关由父级的 Switch 直接置 open，所以挂在 open 的变化上而不是 onOpenChange
  useEffect(() => {
    if (!open) return
    let cancelled = false
    setStep("qr")
    setPassword("")
    setCode("")
    setSetup(null)
    setQr(null)
    setShowCodes(false)
    resetErrors()
    setupTwoFactor()
      .then(async (data) => {
        if (cancelled || !data) return
        if ("passwordRequired" in data) setStep("password")
        else await showQr(data)
      })
      .catch((error: Error) => {
        if (cancelled) return
        toast.error(error.message)
        onOpenChange(false)
      })
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  async function showQr(data: TwoFactorSetup) {
    setSetup(data)
    setStep("qr")
    // 本地生成，密钥不出浏览器
    setQr(await QRCode.toDataURL(data.otpauthUri, { margin: 1, width: 200 }))
  }

  async function handlePassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (
      !validate({
        [SETUP_PASSWORD_ID]: () =>
          password ? undefined : t("settings.pwd.currentRequired"),
      })
    )
      return
    setBusy(true)
    try {
      const data = await setupTwoFactor(password)
      if (data && !("passwordRequired" in data)) await showQr(data)
    } catch (error) {
      toast.error((error as Error).message)
    } finally {
      setBusy(false)
    }
  }

  function handleOpenChange(next: boolean) {
    if (next) return
    // 备份码页关掉等于完成：2FA 已经启用，会话也已经作废
    if (step === "done") onDone()
    else onOpenChange(false)
  }

  async function handleEnable(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (
      !validate({
        [ENABLE_CODE_ID]: () =>
          /^\d{6}$/.test(code)
            ? undefined
            : t("settings.2fa.codeInvalid"),
      })
    )
      return
    setBusy(true)
    try {
      await enableTwoFactor(code)
      setStep("done")
    } catch (error) {
      toast.error((error as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const description =
    step === "password"
      ? t("settings.2fa.setupPassword")
      : step === "qr"
      ? t("settings.2fa.setupStep1")
      : step === "verify"
        ? t("settings.2fa.setupStep2")
        : t("settings.2fa.setupDone")

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t("settings.2fa.setupTitle")}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>

        {step === "password" ? (
          <form onSubmit={handlePassword} noValidate>
            <FieldGroup className="gap-4">
              <Field className="gap-2">
                <FieldLabel htmlFor={SETUP_PASSWORD_ID}>
                  {t("settings.pwd.current")}
                </FieldLabel>
                <Input
                  id={SETUP_PASSWORD_ID}
                  type="password"
                  autoComplete="current-password"
                  autoFocus
                  value={password}
                  aria-invalid={Boolean(errors[SETUP_PASSWORD_ID])}
                  onChange={(event) => {
                    setPassword(event.target.value)
                    clearError(SETUP_PASSWORD_ID)
                  }}
                />
                <FieldError>{errors[SETUP_PASSWORD_ID]}</FieldError>
              </Field>
              <DialogFooter>
                <Button type="submit" disabled={busy}>
                  {busy ? t("common.loading") : t("settings.2fa.next")}
                </Button>
              </DialogFooter>
            </FieldGroup>
          </form>
        ) : null}

        {step === "qr" ? (
          <FieldGroup className="gap-4">
            <div className="flex justify-center">
              {qr ? (
                <img
                  src={qr}
                  alt={t("account.security.qrAlt")}
                  width={200}
                  height={200}
                  className="rounded-lg border"
                />
              ) : (
                <div className="size-[200px] animate-pulse rounded-lg border bg-muted" />
              )}
            </div>
            <CopyField
              label={t("settings.2fa.manualKey")}
              value={setup?.secret ?? ""}
              copied={t("settings.2fa.copied")}
            />
            <DialogFooter>
              <Button
                type="button"
                disabled={!setup}
                onClick={() => setStep("verify")}
              >
                {t("settings.2fa.next")}
              </Button>
            </DialogFooter>
          </FieldGroup>
        ) : null}

        {step === "verify" ? (
          <form onSubmit={handleEnable} noValidate>
            <FieldGroup className="gap-4">
              <Field className="gap-2">
                <FieldLabel htmlFor={ENABLE_CODE_ID}>
                  {t("auth.otpLabel")}
                </FieldLabel>
                <OtpCodeInput
                  id={ENABLE_CODE_ID}
                  value={code}
                  invalid={Boolean(errors[ENABLE_CODE_ID])}
                  onChange={(next) => {
                    setCode(next)
                    clearError(ENABLE_CODE_ID)
                  }}
                />
                <FieldError>{errors[ENABLE_CODE_ID]}</FieldError>
              </Field>
              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setStep("qr")}
                >
                  {t("settings.2fa.back")}
                </Button>
                <Button type="submit" disabled={busy}>
                  {busy ? t("common.loading") : t("settings.2fa.verify")}
                </Button>
              </DialogFooter>
            </FieldGroup>
          </form>
        ) : null}

        {step === "done" && setup ? (
          <FieldGroup className="gap-4">
            <Field className="gap-2">
              <div className="flex items-center justify-between gap-2">
                <FieldLabel>{t("settings.2fa.backupCodes")}</FieldLabel>
                <div className="flex items-center gap-1">
                  <Button
                    type="button"
                    variant="ghost"
                    size="default"
                    onClick={() => setShowCodes((v) => !v)}
                  >
                    {showCodes ? <EyeOffIcon /> : <EyeIcon />}
                    {showCodes ? t("settings.2fa.hide") : t("settings.2fa.show")}
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="default"
                    onClick={() => {
                      void copyText(
                        setup.backupCodes.join("\n")
                      )
                      toast.success(t("settings.2fa.backupCopied"))
                    }}
                  >
                    <CopyIcon />
                    {t("settings.2fa.copyAll")}
                  </Button>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-1.5 rounded-md border bg-muted/40 p-3 font-mono text-sm">
                {setup.backupCodes.map((backup) => (
                  <span key={backup}>{showCodes ? backup : "••••••••"}</span>
                ))}
              </div>
              <FieldDescription>{t("settings.2fa.backupHint")}</FieldDescription>
            </Field>
            <DialogFooter>
              <Button type="button" onClick={onDone}>
                <CheckIcon />
                {t("settings.2fa.finish")}
              </Button>
            </DialogFooter>
          </FieldGroup>
        ) : null}
      </DialogContent>
    </Dialog>
  )
}

/** 6 位验证码，排布照 ReUI 示例 c-input-otp-6：3 + 分隔 + 3 */
function OtpCodeInput({
  id,
  value,
  invalid,
  onChange,
}: {
  id: string
  value: string
  invalid: boolean
  onChange: (value: string) => void
}) {
  const slots =
    "*:data-[slot=input-otp-slot]:h-9 *:data-[slot=input-otp-slot]:w-11 *:data-[slot=input-otp-slot]:text-xl"
  return (
    <InputOTP
      id={id}
      maxLength={6}
      value={value}
      onChange={onChange}
      autoFocus
      autoComplete="one-time-code"
      aria-invalid={invalid}
      containerClassName="justify-center"
    >
      <InputOTPGroup className={slots}>
        <InputOTPSlot index={0} />
        <InputOTPSlot index={1} />
        <InputOTPSlot index={2} />
      </InputOTPGroup>
      <InputOTPSeparator />
      <InputOTPGroup className={slots}>
        <InputOTPSlot index={3} />
        <InputOTPSlot index={4} />
        <InputOTPSlot index={5} />
      </InputOTPGroup>
    </InputOTP>
  )
}

/** 只读值 + 复制按钮 */
function CopyField({
  label,
  value,
  copied,
}: {
  label: string
  value: string
  copied: string
}) {
  return (
    <Field className="gap-2">
      <FieldLabel>{label}</FieldLabel>
      <div className="flex items-center gap-2">
        <code className="min-w-0 flex-1 truncate rounded-md border bg-muted/40 px-3 py-2 font-mono text-sm">
          {value || "…"}
        </code>
        <Button
          type="button"
          variant="outline"
          size="icon"
          disabled={!value}
          aria-label={label}
          onClick={() => {
            void copyText(value)
            toast.success(copied)
          }}
        >
          <CopyIcon />
        </Button>
      </div>
    </Field>
  )
}

// ── 禁用确认 ──

function TwoFactorDisableDialog({
  open,
  onOpenChange,
  onDone,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onDone: () => void
}) {
  const { t } = useLanguage()
  const [code, setCode] = useState("")
  const [busy, setBusy] = useState(false)
  const { errors, validate, clearError, resetErrors } = useFormErrors()

  function handleOpenChange(next: boolean) {
    if (!next) {
      setCode("")
      resetErrors()
    }
    onOpenChange(next)
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (
      !validate({
        // 关闭 2FA 收 6 位 TOTP 或 8 位十六进制备份码（跟登录挑战同一套）：
        // 丢了手机的人靠备份码登进来后必须能关掉，否则永远解不开
        [DISABLE_CODE_ID]: () =>
          /^[0-9a-fA-F]{6,8}$/.test(code.trim())
            ? undefined
            : t("settings.2fa.codeOrBackupInvalid"),
      })
    )
      return
    setBusy(true)
    try {
      await disableTwoFactor(code.trim())
      onDone()
    } catch (error) {
      toast.error((error as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>{t("settings.2fa.disableTitle")}</DialogTitle>
          <DialogDescription>{t("settings.2fa.disableDesc")}</DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} noValidate>
          <FieldGroup className="gap-4">
            <Field className="gap-2">
              <FieldLabel htmlFor={DISABLE_CODE_ID}>
                {t("auth.otpLabel")}
              </FieldLabel>
              {/* 不用 6 格的 OtpCodeInput：备份码是 8 位，格数写死就输不进去 */}
              <Input
                id={DISABLE_CODE_ID}
                autoFocus
                autoComplete="one-time-code"
                maxLength={8}
                value={code}
                aria-invalid={Boolean(errors[DISABLE_CODE_ID])}
                onChange={(event) => {
                  setCode(event.target.value)
                  clearError(DISABLE_CODE_ID)
                }}
              />
              {errors[DISABLE_CODE_ID] ? (
                <FieldError>{errors[DISABLE_CODE_ID]}</FieldError>
              ) : (
                <FieldDescription>{t("auth.otpBackup")}</FieldDescription>
              )}
            </Field>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => handleOpenChange(false)}
              >
                {t("common.cancel")}
              </Button>
              <Button type="submit" variant="destructive" disabled={busy}>
                {busy ? t("common.loading") : t("settings.2fa.disableConfirm")}
              </Button>
            </DialogFooter>
          </FieldGroup>
        </form>
      </DialogContent>
    </Dialog>
  )
}
