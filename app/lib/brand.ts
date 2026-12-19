// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 白标变量。
 *
 * why：自托管产品应当允许客户换成自己的名字。产品名一旦硬编码在多处就会互相打架，
 * logo 一个名、登录标题另一个名、浏览器标签第三个名，首次使用者判断不出自己在用什么。
 *
 * 统一由 VITE_BRAND_NAME 一处控制（构建期注入，默认 SignalDesk）：
 *   VITE_BRAND_NAME=Acme npm run build
 * 文案里用 {0} 占位，中英文各自拼接（「{0} 工单管理平台」与「{0} Ticketing Platform」），
 * 避免把整句话也做成变量、换个名字就得重译。
 */
export const BRAND_NAME = import.meta.env.VITE_BRAND_NAME?.trim() || "SignalDesk"

/** 浏览器标签与 og:title 用的完整产品名，随语言变化 */
export function brandTitle(t: (key: string, ...args: string[]) => string) {
  return t("app.title", BRAND_NAME)
}
