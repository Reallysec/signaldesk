// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
// Source: https://reui.io/r/base-nova/app-shell-7.json - file `components/logo.tsx`
// Edits:
//   1. Relocated from src/components/blocks/app-shell-7/components/ to
//      src/features/app-shell/components/.
//   2. 2026-09-13 用户要求：左上角换成我们的 RST logo，后台可替换。模板那枚方形
//      primary 色块里的 mark 换成横版图片：租户上传过就用 /me 下发的 tenantLogo
//      （/api/tenants/logo/...）。深色模式下横版 logo 是黑字，整体 brightness-0
//      invert 成白字；租户自传的不动。
//   3. 租户没上传时的默认品牌换成产品标 + 产品名（ProductLogo），
//      RST 公司标不再当默认值。两者的分工：左上角那个位置归租户（客户把后台当自己
//      门户用），产品标回答「这是什么产品」，只进租户不参与的位置（标签页图标、
//      README、登录页）。
import { getRouteApi } from "@tanstack/react-router"

import { BRAND_NAME } from "@/lib/brand"
import { cn } from "@/lib/utils"

/** 产品标。设计源 design/logo/signaldesk.pen，导出 design/logo/signaldesk.svg */
export const PRODUCT_MARK = "/brand/signaldesk-mark.svg"

const appRoute = getRouteApi("/_app")

/**
 * 租户自己上传的横版 logo。
 *
 * why 不再有 isDefault 分支：默认值已经不是图片了（见 ProductLogo），这里只剩
 * 租户上传的那一种，而租户传什么颜色是他们的事，一律不反相。
 */
export function BrandLogo({ src, className }: { src: string; className?: string }) {
  return (
    <img
      src={src}
      alt=""
      aria-hidden="true"
      draggable={false}
      className={cn("w-auto max-w-[9rem] shrink-0 object-contain", className)}
    />
  )
}

/**
 * 产品标 + 产品名，租户没上传 logo 时的默认品牌。
 *
 * why 产品标不能套 dark:brightness-0 invert：它是彩色的（深蓝底 + 白卡片 + 绿徽章），
 * 反相会变成负片。文字用 currentColor 跟着主题走，方标本身深浅色下都立得住。
 */
export function ProductLogo({
  className,
  markClassName = "h-7",
}: {
  className?: string
  /** 方标尺寸，文字跟着一起缩 */
  markClassName?: string
}) {
  return (
    <span className={cn("flex shrink-0 items-center gap-2", className)}>
      <img
        src={PRODUCT_MARK}
        alt=""
        aria-hidden="true"
        draggable={false}
        className={cn("aspect-square shrink-0", markClassName)}
      />
      <span className="text-[0.9375rem] leading-none font-semibold tracking-tight whitespace-nowrap">
        {BRAND_NAME}
      </span>
    </span>
  )
}

export function Logo() {
  const { user } = appRoute.useLoaderData()
  return user?.tenantLogo ? (
    <BrandLogo src={user.tenantLogo} className="h-7" />
  ) : (
    <ProductLogo />
  )
}
