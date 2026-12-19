// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { createFileRoute } from "@tanstack/react-router"

import { SecuritySettings } from "@/features/account/components/security/security-settings"
import { TelegramBinding } from "@/features/account/components/telegram/telegram-binding"

export const Route = createFileRoute("/_app/account/security")({
  component: SecurityPage,
})

function SecurityPage() {
  return (
    <section aria-label="Security" className="flex flex-col gap-5">
      <SecuritySettings />
      {/* 账号绑定也是账户安全：群里审批与总开关只认绑定过的 Telegram 账号 */}
      <TelegramBinding />
    </section>
  )
}
