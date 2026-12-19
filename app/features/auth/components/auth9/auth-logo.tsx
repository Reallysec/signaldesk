// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { ProductLogo } from "@/features/app-shell/components/logo"

/**
 * 登录前没有租户上下文，用产品标 + 产品名；进站后左上角才换租户自传的。
 * 模板原来这里是 ReUI 自己的 "U" 标。
 */
export function AuthLogo({ className }: { className?: string }) {
  return <ProductLogo className={className ?? "self-start"} />
}
