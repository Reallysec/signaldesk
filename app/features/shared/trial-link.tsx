// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 「到官网申请试用」外链：升级弹窗的整行与许可页的试用卡片共用，位置与各 Copilot 产品一致。
 *
 * 官网把 /products/<slug>/trial 302 到统一试用页 /trial?product=<slug>，前提是产品在官网
 * 产品目录里且开了试用（许可服务器 /v1/products/signaldesk 的 pricing_tiers.trial）。
 * 中文站不带前缀、英文站带 /en；新标签页打开，不把本系统地址带给官网。
 *
 * 一律是原生 <a>，不用 <Button render={<a/>}>：Base UI 会给 a 加 role="button"，
 * 读屏和自动化都会把外链当成按钮。
 */

import type { ComponentProps } from "react"
import { ArrowUpRightIcon } from "lucide-react"
import type { VariantProps } from "class-variance-authority"

import { useLanguage } from "@/context/language-provider"
import { buttonVariants } from "@/components/ui/button"
import { cn } from "@/lib/utils"

const PRODUCT_SLUG = "signaldesk"

/** 只管去处与新标签页属性，外观由调用方给（升级弹窗把整行 Item 渲染成它） */
export function TrialAnchor(props: Omit<ComponentProps<"a">, "href" | "target" | "rel">) {
  const { language } = useLanguage()
  return (
    <a
      data-testid="trial-link"
      {...props}
      href={`https://reallysec.com${language === "en" ? "/en" : ""}/products/${PRODUCT_SLUG}/trial`}
      target="_blank"
      rel="noopener noreferrer"
    />
  )
}

/** 按钮外观的「到官网申请试用」，行尾带外链图标 */
export function TrialLink({
  variant = "outline",
  size = "sm",
  className,
}: VariantProps<typeof buttonVariants> & { className?: string }) {
  const { t } = useLanguage()
  return (
    <TrialAnchor className={cn(buttonVariants({ variant, size }), className)}>
      {t("upgrade.applyTrial")}
      <ArrowUpRightIcon aria-hidden />
    </TrialAnchor>
  )
}
