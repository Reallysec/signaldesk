// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * Telegram 渠道子模块：
 *   - 工单话题通报（ChatNotifier 实现），通报文字的口语化改写（TextHumanizer，humanizer.ts）
 *   - 入站长轮询：账号绑定、审批按钮、/ai_pause /ai_resume /status
 *   - /api/soc/telegram：个人绑定的生成码 / 查询 / 解绑
 * 事件通知（新工单、SLA 等）走现有通知管线，见 services/webhook-notify.ts 的 TELEGRAM 分支。
 */
import type { SocModule } from '../module'
import { setChatNotifier, setTextHumanizer } from '../registry'
import { textHumanizer } from './humanizer'
import { onAlertLinked, onTicketCreated, onTicketStatusChanged, telegramChatNotifier } from './notifier'
import { startTelegramPolling } from './poller'
import { telegramRoutes } from './routes'

export const telegramModule: SocModule = {
  name: 'telegram',
  register() {
    setChatNotifier(telegramChatNotifier)
    setTextHumanizer(textHumanizer)
  },
  async start() {
    await startTelegramPolling()
  },
  routes: telegramRoutes,
  onTicketCreated,
  onTicketStatusChanged,
  onAlertLinked,
}
