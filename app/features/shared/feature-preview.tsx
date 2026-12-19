// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 整页付费功能未授权时的预览 —— 照 EAC（RST Elastic AI Copilot）1.2.7 起的预览模式，
 * 跨产品一致：
 *
 *   - 横幅（ReUI Alert info）：「需要企业版 · 当前为预览」，右侧「查看版本对比」
 *     「导入许可」；非管理员改不了许可证，只留版本对比，并说明请管理员升级。
 *   - 示例（Frame）：原本放列表 / 表单的位置换成一整张标明「示例」的真实截图
 *     （public/locked/，取自官网教程截图，只裁出功能那张卡片）。
 *
 * 与 EAC 的差别：EAC 的付费页是「运行一次出结果」的工具页，页面骨架照常渲染、只把结果区
 * 换成示例；这里的付费页本身就是列表 / 配置，数据接口 402 拿不到东西，渲染空壳没有意义，
 * 所以整块换成示例。付费动作的升级弹窗仍由 openUpgrade / 后端 402 兜底。
 */

import type { ReactNode } from "react"
import { Link } from "@tanstack/react-router"
import { ImageIcon, KeyRoundIcon, LockIcon, TableIcon } from "lucide-react"

import { useLanguage } from "@/context/language-provider"
import { Alert, AlertAction, AlertDescription, AlertTitle } from "@/components/reui/alert"
import { Frame, FrameDescription, FrameHeader, FramePanel, FrameTitle } from "@/components/reui/frame"
import { Button } from "@/components/ui/button"

import { useCanManageLicense, type LicensedFeature } from "./edition-badge"

/** public/locked/ 下的截图名，中英各一张：<shot>.zh.webp / <shot>.en.webp */
export type LockedShot =
  | "automation-rules"
  | "reports-list"
  | "reports-schedules"
  | "settings-sso"
  | "settings-tenants"
  | "settings-ai"

export function PreviewBanner({ feature }: { feature: LicensedFeature }) {
  const { t } = useLanguage()
  const canManage = useCanManageLicense()
  return (
    <Alert variant="info" role="note">
      <LockIcon aria-hidden="true" />
      <AlertTitle>{t("edition.previewTitle", t(`edition.name.${feature}`), t("edition.enterprise"))}</AlertTitle>
      <AlertDescription>
        {t("edition.previewDesc")}
        {canManage ? null : ` ${t("edition.askAdmin")}`}
      </AlertDescription>
      <AlertAction className="flex-wrap">
        <Button variant="outline" size="sm" nativeButton={false} render={<Link to="/settings/license" hash="editions" />}>
          <TableIcon data-icon="inline-start" aria-hidden="true" />
          {t("edition.compare")}
        </Button>
        {canManage ? (
          <Button size="sm" nativeButton={false} render={<Link to="/settings/license" />}>
            <KeyRoundIcon data-icon="inline-start" aria-hidden="true" />
            {t("edition.importLicense")}
          </Button>
        ) : null}
      </AlertAction>
    </Alert>
  )
}

export function PreviewSample({
  feature,
  title,
  shot,
}: {
  feature: LicensedFeature
  title: ReactNode
  shot: LockedShot
}) {
  const { t, language } = useLanguage()
  return (
    <Frame spacing="sm" className="w-full">
      <FrameHeader>
        <FrameTitle className="flex items-center gap-2">
          <ImageIcon className="size-4" aria-hidden="true" />
          {t("edition.sampleTitle")}
          <span className="text-muted-foreground">·</span>
          {title}
        </FrameTitle>
        <FrameDescription>{t("edition.sampleDesc")}</FrameDescription>
      </FrameHeader>
      <FramePanel className="overflow-hidden p-0!">
        <img
          src={`/locked/${shot}.${language}.webp`}
          alt={t("edition.sampleAlt", t(`edition.name.${feature}`))}
          className="pointer-events-none block h-auto w-full select-none"
          draggable={false}
          loading="lazy"
        />
      </FramePanel>
    </Frame>
  )
}
