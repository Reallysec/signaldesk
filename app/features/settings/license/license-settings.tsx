// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * Ported from ReUI block `settings-3`, by way of
 * features/settings/components/general-settings.tsx: same `Frame dense` +
 * SettingField 行 + FrameFooter 的壳，只换数据源与文案。
 *
 * 旧页 src/features/settings/license/index.tsx 的两张 Card（状态 / 激活）
 * 对应这里两张 Frame。只读值放在 SettingField 右侧：文本、Badge 或
 * 「文本 + 复制按钮」。
 *
 *   - 版本与状态两行是 Badge：状态 `*-outline`，版本（档位）`*-light`。
 *   - 社区版时跳过模式 / 档位 / ID / 到期 / 校验 / 指纹，只留一句说明，
 *     旧页就是这么分支的：那几样在社区版全是空的。
 *   - 到期前 30 天标红：续期走采购流程，当天才看到已经来不及。
 *   - token 由环境变量给的部署，激活卡只说明去哪儿改，不给 Textarea。
 *   - 底部版本对比（#editions）：锁定页和升级弹窗的「查看版本对比」落在这里，
 *     非管理员看不到许可详情，但版本对比照样给看。
 */

import { useState } from "react"
import { getRouteApi } from "@tanstack/react-router"
import { CopyIcon, ShieldAlertIcon } from "lucide-react"
import { toast } from "sonner"

import { useLanguage } from "@/context/language-provider"
import { useCopyToClipboard } from "@/hooks/use-copy-to-clipboard"
import { formatDate, formatDateTime, useDateLocale } from "@/features/shared/date-time"
import { Alert, AlertDescription, AlertTitle } from "@/components/reui/alert"
import { Badge } from "@/components/reui/badge"
import {
  Frame,
  FrameFooter,
  FrameHeader,
  FramePanel,
  FrameTitle,
} from "@/components/reui/frame"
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
import { FieldDescription, FieldGroup } from "@/components/ui/field"
import { Textarea } from "@/components/ui/textarea"
import { SettingField } from "@/features/settings/components/setting-field"
import { TrialLink } from "@/features/shared/trial-link"

import {
  useActivateLicense,
  useDeactivateLicense,
  useLicense,
  type LicenseEdition,
  type LicenseResult,
  type LicenseStatus,
} from "./api"
import { EditionCompare } from "./edition-compare"

const appRoute = getRouteApi("/_app")

type BadgeVariant = React.ComponentProps<typeof Badge>["variant"]

/** 状态徽章：`*-outline`。COMMUNITY 不是故障，别染成红的。 */
const STATUS_VARIANT: Record<LicenseStatus, BadgeVariant> = {
  ACTIVE: "success-outline",
  COMMUNITY: "outline",
  UNKNOWN: "outline",
  GRACE: "warning-outline",
  EXPIRED: "destructive-outline",
  REVOKED: "destructive-outline",
  INVALID: "destructive-outline",
}

/** 版本徽章：档位用 `*-light`。 */
const EDITION_VARIANT: Record<LicenseEdition, BadgeVariant> = {
  COMMUNITY: "outline",
  TRIAL: "warning-light",
  ENTERPRISE: "info-light",
}

const STATUS_ZH: Record<LicenseStatus, string> = {
  ACTIVE: "已激活",
  COMMUNITY: "未激活",
  UNKNOWN: "未知",
  GRACE: "宽限期",
  EXPIRED: "已过期",
  REVOKED: "已吊销",
  INVALID: "无效",
}

const EDITION_ZH: Record<LicenseEdition, string> = {
  COMMUNITY: "社区版",
  TRIAL: "试用版",
  ENTERPRISE: "企业版",
}

export function LicenseSettings({
  initialData,
}: {
  initialData?: LicenseResult
}) {
  const { t} = useLanguage()
  const { user } = appRoute.useLoaderData()
  const dateLocale = useDateLocale()
  const { data, error } = useLicense(initialData)
  const { copyToClipboard } = useCopyToClipboard()
  const activate = useActivateLicense()
  const deactivate = useDeactivateLicense()
  const [token, setToken] = useState("")
  const [confirmOff, setConfirmOff] = useState(false)

  const info = data?.info ?? null
  // 两种「看不到」：403 是说明不是报错；其他错误照抛出的文案显示
  const blocked =
    data?.forbidden ??
    (error ? (error instanceof Error ? error.message : t("settings.license.fetchError")) : null)

  const copy = (value: string) => {
    copyToClipboard(value)
    toast.success(t("common.copied"), { description: value })
  }

  const statusLabel = (s: LicenseStatus) =>
    t(`settings.license.statusLabel.${s}`, STATUS_ZH[s])
  const editionLabel = (e: LicenseEdition) =>
    t(`settings.license.editionLabel.${e}`, EDITION_ZH[e])

  if (blocked) {
    return (
      <div className="flex flex-col gap-5">
        <Alert variant="warning">
          <ShieldAlertIcon aria-hidden="true" />
          <AlertTitle>{t("settings.license.title")}</AlertTitle>
          <AlertDescription>
            {t("settings.license.adminOnly")} {blocked}
          </AlertDescription>
        </Alert>
        <EditionCompare edition={user?.edition} />
      </div>
    )
  }

  const daysLeft = info?.daysLeft ?? null
  const expiringSoon = daysLeft !== null && daysLeft <= 30
  const isActive = info?.status === "ACTIVE"
  // 没有企业版许可证实现的构建（开源源码自建）：不能激活，只看版本与对比
  const licensing = info?.licensing ?? true

  return (
    <div className="flex flex-col gap-5">
      {/* 社区版多开实例：跨实例实时推送是企业版，事件只推给本实例的连接（server/services/instance-heartbeat.ts） */}
      {info?.instances?.needsLicense ? (
        <Alert variant="warning">
          <ShieldAlertIcon aria-hidden="true" />
          <AlertTitle>{t("settings.license.multiInstance", String(info.instances.count))}</AlertTitle>
          <AlertDescription>{t("settings.license.multiInstanceDesc")}</AlertDescription>
        </Alert>
      ) : null}

      {/* ── 当前授权状态 ── */}
      <Frame dense className="w-full">
        <FrameHeader className="gap-0.5">
          <FrameTitle className="flex items-center gap-2 text-balance">
            {t("settings.license.title")}
          </FrameTitle>
        </FrameHeader>

        <FramePanel className="p-0">
          <FieldGroup className="gap-0">
            {info ? (
              <>
                <SettingField
                  title={t("settings.license.edition")}
                  description={
                    // 社区版把说明直接写在版本行下面，不另占一行
                    info.status === "COMMUNITY"
                      ? t("settings.license.communityHint")
                      : t("settings.license.editionDesc")
                  }
                  contentClassName="sm:items-end"
                >
                  <Badge variant={EDITION_VARIANT[info.edition] ?? "outline"} size="default">
                    {editionLabel(info.edition)}
                  </Badge>
                </SettingField>

                <SettingField
                  title={t("settings.license.status")}
                  description={t("settings.license.statusDesc")}
                  contentClassName="sm:items-end"
                >
                  <div className="flex flex-col gap-1 sm:items-end">
                    <Badge variant={STATUS_VARIANT[info.status] ?? "outline"} size="default">
                      {statusLabel(info.status)}
                    </Badge>
                    {/* 状态不正常时后端带原因，这是排错的第一条线索。社区版也带
                        reason，但那不是故障，下面的 communityHint 已经讲过。 */}
                    {info.reason && info.status !== "COMMUNITY" ? (
                      <FieldDescription className="text-xs text-destructive sm:text-end">
                        {info.reason}
                      </FieldDescription>
                    ) : null}
                  </div>
                </SettingField>

                {info.status !== "COMMUNITY" ? (
                  <>
                    <SettingField
                      title={t("settings.license.mode")}
                      description={t("settings.license.modeDesc")}
                      contentClassName="sm:items-end"
                    >
                      <ValueText>{info.mode}</ValueText>
                    </SettingField>

                    {info.licenseType ? (
                      <SettingField
                        title={t("settings.license.type")}
                        description={t("settings.license.typeDesc")}
                        contentClassName="sm:items-end"
                      >
                        <ValueText>{info.licenseType}</ValueText>
                      </SettingField>
                    ) : null}

                    {info.licenseId ? (
                      <SettingField
                        title={t("settings.license.id")}
                        description={t("settings.license.idDesc")}
                        contentClassName="sm:items-end"
                      >
                        <CopyableValue value={info.licenseId} onCopy={copy} label={t("common.copy")} />
                      </SettingField>
                    ) : null}

                    {info.expiryDate ? (
                      <SettingField
                        title={t("settings.license.expiry")}
                        description={t("settings.license.expiryDesc")}
                        contentClassName="sm:items-end"
                      >
                        <ValueText className={expiringSoon ? "text-destructive" : undefined}>
                          {formatDate(info.expiryDate, dateLocale)}
                          {daysLeft !== null
                            ? ` (${t("settings.license.daysLeft").replace("{n}", String(daysLeft))})`
                            : null}
                        </ValueText>
                      </SettingField>
                    ) : null}

                    {info.lastValidatedAt ? (
                      <SettingField
                        title={t("settings.license.lastValidated")}
                        description={t("settings.license.lastValidatedDesc")}
                        contentClassName="sm:items-end"
                      >
                        <ValueText>{formatDateTime(info.lastValidatedAt, dateLocale)}</ValueText>
                      </SettingField>
                    ) : null}

                  </>
                ) : null}

                {/* 社区版也要露指纹：离线签发前客户得把它交给我们，否则没法走气隙激活。 */}
                {info.fingerprint ? (
                  <SettingField
                    title={t("settings.license.fingerprint")}
                    description={t("settings.license.fingerprintDesc")}
                    contentClassName="sm:items-end"
                  >
                    <CopyableValue value={info.fingerprint} onCopy={copy} label={t("common.copy")} />
                  </SettingField>
                ) : null}

                <SettingField
                  title={t("settings.license.features")}
                  description={t("settings.license.featuresDesc")}
                  last
                  contentClassName="sm:items-end"
                >
                  <div className="flex flex-wrap gap-1.5 sm:justify-end">
                    {info.features.length === 0 ? (
                      <FieldDescription className="text-xs">{t("common.none")}</FieldDescription>
                    ) : (
                      info.features.map((f) => (
                        <Badge key={f} variant="outline" size="default" className="font-mono">
                          {f}
                        </Badge>
                      ))
                    )}
                  </div>
                </SettingField>
              </>
            ) : (
              <FieldDescription className="px-4 py-4 text-xs">{t("common.loading")}</FieldDescription>
            )}
          </FieldGroup>
        </FramePanel>

        {licensing ? (
          <FrameFooter>
            <FieldDescription className="text-xs text-pretty">
              {t("settings.license.applyHint")}
            </FieldDescription>
          </FrameFooter>
        ) : null}
      </Frame>

      {/* ── 试用：没有可用证时给官网去处，与各 Copilot 产品同一个位置。
             吊销 / 无效是证本身出了问题，该找我们而不是重新试用 ── */}
      {licensing && (info?.status === "COMMUNITY" || info?.status === "EXPIRED") ? (
        <Frame dense className="w-full">
          <FramePanel className="p-0">
            <FieldGroup className="gap-0">
              <SettingField
                title={t("upgrade.noteTrial")}
                description={t("upgrade.noteTrialDesc")}
                last
                contentClassName="sm:items-end"
              >
                <TrialLink />
              </SettingField>
            </FieldGroup>
          </FramePanel>
        </Frame>
      ) : null}

      {/* ── 激活 / 换证 ── */}
      {licensing ? (
      <Frame dense className="w-full">
        <FrameHeader className="gap-0.5">
          <FrameTitle className="flex items-center gap-2 text-balance">
            {isActive ? t("settings.license.replace") : t("settings.license.activateTitle")}
          </FrameTitle>
        </FrameHeader>

        <FramePanel className="p-0">
          <FieldGroup className="gap-0">
            <SettingField
              title={t("settings.license.tokenLabel")}
              description={
                info?.tokenFromEnv
                  ? t("settings.license.fromEnv")
                  : t("settings.license.tokenDesc")
              }
              labelFor="settings-license-token"
              last
              contentClassName="@md/field-group:w-[22rem]"
            >
              {info?.tokenFromEnv ? (
                <FieldDescription className="text-xs sm:text-end">
                  {t("settings.license.fromEnv")}
                </FieldDescription>
              ) : (
                <Textarea
                  id="settings-license-token"
                  rows={4}
                  className="min-h-32 font-mono text-xs"
                  placeholder={t("settings.license.tokenPlaceholder")}
                  value={token}
                  onChange={(event) => setToken(event.target.value)}
                />
              )}
            </SettingField>
          </FieldGroup>
        </FramePanel>

        {!info?.tokenFromEnv ? (
          <FrameFooter className="flex flex-row justify-end gap-3">
            {isActive ? (
              <Button
                variant="outline"
                size="default"
                disabled={deactivate.isPending}
                onClick={() => setConfirmOff(true)}
              >
                {t("settings.license.deactivate")}
              </Button>
            ) : null}
            <Button
              size="default"
              disabled={!token.trim() || activate.isPending}
              onClick={() =>
                activate.mutate(token.trim(), {
                  onSuccess: () => {
                    setToken("")
                    toast.success(t("settings.license.activated"))
                  },
                  onError: (e) => toast.error(e.message),
                })
              }
            >
              {t("settings.license.activate")}
            </Button>
          </FrameFooter>
        ) : null}
      </Frame>
      ) : null}

      <EditionCompare edition={info?.edition} />

      {/* 解绑确认，照 ticket-detail-sheet 的 DeleteConfirm */}
      <AlertDialog open={confirmOff} onOpenChange={setConfirmOff}>
        <AlertDialogContent size="sm">
          <AlertDialogHeader>
            <AlertDialogTitle>{t("settings.license.deactivate")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("settings.license.deactivateConfirm")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={deactivate.isPending}
              onClick={() => {
                setConfirmOff(false)
                deactivate.mutate(undefined, {
                  onSuccess: () => toast.success(t("settings.license.deactivated")),
                  onError: (e) => toast.error(e.message),
                })
              }}
            >
              {t("settings.license.deactivate")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}

// ── 只读值 ──

function ValueText({
  children,
  className,
}: {
  children: React.ReactNode
  className?: string
}) {
  return (
    <span className={`text-sm font-mono break-all sm:text-end ${className ?? ""}`}>
      {children}
    </span>
  )
}

function CopyableValue({
  value,
  label,
  onCopy,
}: {
  value: string
  label: string
  onCopy: (value: string) => void
}) {
  return (
    <div className="flex items-center gap-1 sm:justify-end">
      <ValueText>{value}</ValueText>
      {/* template standard: 32px controls, so `icon` not the block's `icon-sm` */}
      <Button
        variant="ghost"
        size="icon"
        aria-label={label}
        title={label}
        onClick={() => onCopy(value)}
      >
        <CopyIcon className="opacity-60" aria-hidden="true" />
      </Button>
    </div>
  )
}
