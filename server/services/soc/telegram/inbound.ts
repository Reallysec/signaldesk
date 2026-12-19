// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 入站 update 的处理：/bind、/ai_pause、/ai_resume、/status 与审批按钮回调；
 * 工单卡片下的回复与 /public /ack /resolve /close /reopen /ask 交给 commands.ts。
 *
 * 一切入站数据都不可信（任何人都能把 bot 拉进群、给它发消息）：
 *   1. chat_id 必须等于本 token 下某个已配置渠道的 chatId，否则整条忽略 —— 租户由渠道决定，
 *      不由消息内容决定
 *   2. 发送者必须在该租户下有 ChatIdentity 绑定，才能审批或操作总开关
 *   3. 回调数据按固定格式解析，解析不出来就忽略
 */
import { logger } from '../../../lib/logger'
import { writeAuditLog } from '../../audit'
import { getApprovalHandler, getKillSwitch } from '../registry'
import { getAiSocSettings } from '../settings'
import { errMsg, sendText, tgCall, type TgCallbackQuery, type TgMessage, type TgUpdate } from './api'
import { bindIdentity, consumeBindCode, loadActiveUser, resolveBoundUser, shouldHintUnbound, UNBOUND_MSG } from './binding'
import type { TelegramChannel } from './channels'
import { CARD_COMMANDS, handleCardMessage } from './commands'
import { allowChatReply, hintOnce, statusOncePerMinute } from './throttle'
import { displayName, parseCallbackData, parseCommand, parseOnCallCallback } from './format'

/**
 * 总开关的角色（Prisma UserRole），与网页端 actions/service.ts 的 PAUSE_ROLES / RESUME_ROLES 一致。
 * why 暂停放给所有在岗分析员：暂停是安全方向，设计 §5.3-6 要的就是「夜里值班的人一条命令踩刹车」；
 * 恢复会重新放开自动处置，只给管理层。联调实测：此前群里 L1 发 /ai_pause 被拒，网页上却能暂停。
 */
const PAUSE_ROLES = new Set(['L1_ANALYST', 'L2_ANALYST', 'L3_EXPERT', 'SOC_MANAGER', 'OPS_ADMIN'])
const RESUME_ROLES = new Set(['SOC_MANAGER', 'OPS_ADMIN'])

export interface InboundContext {
  token: string
  botUsername: string | null
  /** 本 token 下启用的渠道 */
  channels: TelegramChannel[]
}

export const MSG = {
  unbound: UNBOUND_MSG,
  bindInvalid: '绑定码无效或已过期，请在 SignalDesk 重新生成。',
  bindUsage: '用法：/bind <绑定码>',
  noPermission: '只有 SOC 主管或平台管理员可以执行这个命令。',
  noPausePermission: '只有在岗的 SOC 人员可以暂停自动处置。',
  killSwitchMissing: '总开关暂不可用（处置模块未启用）。',
  approvalMissing: '审批暂不可用（处置模块未启用）。',
} as const

/** /status 回复里的模式名：群里的人不认 OFF / SHADOW / LIVE 这些内部值 */
const MODE_LABEL: Record<string, string> = { OFF: '关闭', SHADOW: '只记录不执行', LIVE: '按策略执行' }

/** 按 chat_id 找渠道；同一个群被两个租户配了同一个 bot 时无法判定租户，宁可不处理 */
export function channelForChat(ctx: InboundContext, chatId: number | string | undefined): TelegramChannel | null {
  if (chatId === undefined || chatId === null) return null
  const matched = ctx.channels.filter((c) => c.chatId === String(chatId))
  if (matched.length !== 1) {
    if (matched.length > 1) logger.warn({ chatId: String(chatId) }, '[Telegram] 同一群组被多个渠道配置，忽略入站消息')
    return null
  }
  // 仅通知的群（告警群）入站一律忽略：命令、回复、按钮都不处理，也不回任何提示 —— 当作不认识的群
  if (matched[0].role === 'notify') return null
  return matched[0]
}

export async function handleUpdate(ctx: InboundContext, update: TgUpdate): Promise<void> {
  try {
    if (update.callback_query) await handleCallback(ctx, update.callback_query)
    else if (update.message) await handleMessage(ctx, update.message)
  } catch (err) {
    logger.error({ err: errMsg(err), updateId: update.update_id }, '[Telegram] 处理入站消息失败')
  }
}

/**
 * 命令回复，受按人 + 单群节流（throttle.ts）：超出的不回。
 * essential：总开关的回执、绑定成功 —— 值班的人按下去必须看到结果，不能因为别人刷屏被吞掉，不走节流
 */
async function reply(ctx: InboundContext, msg: TgMessage, text: string, opts: { essential?: boolean } = {}) {
  if (!opts.essential && !(await allowChatReply(String(msg.chat.id), String(msg.from?.id ?? '')))) return
  return sendText(ctx.token, String(msg.chat.id), text, {
    threadId: msg.is_topic_message ? msg.message_thread_id : null,
    replyTo: msg.message_id,
  })
}

async function handleMessage(ctx: InboundContext, msg: TgMessage): Promise<void> {
  if (!msg.text || !msg.from || msg.from.is_bot) return
  const cmd = parseCommand(msg.text, ctx.botUsername)
  // 以 / 开头却解析不出来的（发给群里另一个 bot 的命令、格式不对）一律忽略，不当成备注记进工单
  if (!cmd && msg.text.startsWith('/')) return
  const ch = channelForChat(ctx, msg.chat.id)
  if (!ch) return
  // 普通文本与卡片命令：只在回复工单卡片（或在工单独占话题里）时才处理，见 commands.ts
  if (!cmd || CARD_COMMANDS.has(cmd.name)) {
    await handleCardMessage(ctx.token, ch, msg, cmd)
    return
  }
  const tenantId = ch.tenantId
  const externalUserId = String(msg.from.id)

  switch (cmd.name) {
    case 'bind': {
      if (!cmd.args[0]) {
        // 用法提示按人节流：不带参数的 /bind 谁都能发
        if (await hintOnce('bind-usage', tenantId, externalUserId)) await reply(ctx, msg, MSG.bindUsage)
        return
      }
      const payload = await consumeBindCode(cmd.args[0])
      // 码属于另一个租户：不在这里绑，码也已经作废（单次有效）
      const user = payload && payload.tenantId === tenantId ? await loadActiveUser(tenantId, payload.userId) : null
      if (!user) {
        await reply(ctx, msg, MSG.bindInvalid)
        return
      }
      await bindIdentity({ tenantId, userId: user.userId, externalUserId, externalName: displayName(msg.from) })
      writeAuditLog({
        tenantId,
        userId: user.userId,
        userName: user.name,
        type: 'CONFIG_CREATE',
        action: '绑定 Telegram 账号',
        resourceType: 'ChatIdentity',
        resourceId: externalUserId,
        resourceName: displayName(msg.from),
      })
      await reply(ctx, msg, `已绑定 SignalDesk 账号：${user.name}`, { essential: true })
      // 码已经失效，但还是尽量把含码的消息删掉，别留在群记录里（bot 不是管理员时会失败，无妨）
      await tgCall(ctx.token, 'deleteMessage', { chat_id: String(msg.chat.id), message_id: msg.message_id })
      return
    }
    case 'ai_pause':
    case 'ai_resume': {
      const user = await resolveBoundUser(tenantId, externalUserId)
      if (!user) {
        // 与卡片下的操作共用节流：同一个人 10 分钟内只提示一次
        if (await shouldHintUnbound(tenantId, externalUserId)) await reply(ctx, msg, MSG.unbound)
        return
      }
      if (!(cmd.name === 'ai_pause' ? PAUSE_ROLES : RESUME_ROLES).has(user.role)) {
        await reply(ctx, msg, cmd.name === 'ai_pause' ? MSG.noPausePermission : MSG.noPermission)
        return
      }
      const ks = getKillSwitch()
      if (!ks) {
        await reply(ctx, msg, MSG.killSwitchMissing)
        return
      }
      const paused = cmd.name === 'ai_pause'
      await ks.setPaused(tenantId, paused, { userId: user.userId, name: user.name })
      await reply(
        ctx,
        msg,
        // 不带 [AI] 标签：群里只看结果
        paused ? `已暂停全部自动处置（${user.name}）。调查照常进行。` : `已恢复自动处置（${user.name}）。`,
        { essential: true }
      )
      return
    }
    case 'status': {
      // /status 不用绑定、谁都能发，按人节流：已绑定的值班人员每分钟一次（会反复用），未绑定的 10 分钟一次
      const bound = await resolveBoundUser(tenantId, externalUserId)
      const allowed = bound
        ? await statusOncePerMinute(tenantId, externalUserId)
        : await hintOnce('status', tenantId, externalUserId)
      if (!allowed) return
      const settings = await getAiSocSettings(tenantId)
      const ks = getKillSwitch()
      const paused = ks ? await ks.isPaused(tenantId) : settings.paused
      await reply(ctx, msg, `值班模式：${MODE_LABEL[settings.mode] ?? settings.mode} · 自动处置：${paused ? '已暂停' : '运行中'}`)
      return
    }
    default:
      return
  }
}

async function handleCallback(ctx: InboundContext, cb: TgCallbackQuery): Promise<void> {
  const answer = (text: string) =>
    tgCall(ctx.token, 'answerCallbackQuery', { callback_query_id: cb.id, text: text.slice(0, 200), show_alert: true })

  const ch = channelForChat(ctx, cb.message?.chat.id)
  // 不认识的群：不回应（回应会向陌生群确认这个 bot 在为谁工作）
  if (!ch || !cb.message) return

  // 值班呼叫的「确认」按钮：同样只认本群所属租户里绑定过的账号，其余校验在 ackPage 里（在职、看得到工单）
  const oc = parseOnCallCallback(cb.data)
  if (oc) {
    const user = await resolveBoundUser(ch.tenantId, String(cb.from.id))
    if (!user) {
      await answer(MSG.unbound)
      return
    }
    // 动态 import：oncall 依赖通知 / 工单链路，入站模块不在加载期把它们拉进来
    const { ackMineFromChat, ackPageFromChat } = await import('../../oncall/paging')
    const actor = { userId: user.userId, name: user.name }
    const r = 'mine' in oc ? await ackMineFromChat(ch.tenantId, actor) : await ackPageFromChat(ch.tenantId, oc.pageId, actor)
    await answer(r.message)
    if (r.ok) {
      await tgCall(ctx.token, 'editMessageReplyMarkup', {
        chat_id: String(cb.message.chat.id),
        message_id: cb.message.message_id,
        reply_markup: { inline_keyboard: [] },
      })
    }
    return
  }

  const parsed = parseCallbackData(cb.data)
  if (!parsed) {
    await answer('无法识别的操作')
    return
  }
  const user = await resolveBoundUser(ch.tenantId, String(cb.from.id))
  if (!user) {
    await answer(MSG.unbound)
    return
  }
  const handler = getApprovalHandler()
  if (!handler) {
    await answer(MSG.approvalMissing)
    return
  }
  const result = await handler.decide({
    tenantId: ch.tenantId,
    actionId: parsed.actionId,
    decision: parsed.decision,
    userId: user.userId,
    userName: user.name,
    via: 'TELEGRAM',
  })
  await answer(result.message || (result.ok ? '已处理' : '处理失败'))
  // 只在决定生效后去掉按钮：比如双人审批的第一个人批了、或角色不够被拒，按钮要留给下一个人
  if (result.ok) {
    await tgCall(ctx.token, 'editMessageReplyMarkup', {
      chat_id: String(cb.message.chat.id),
      message_id: cb.message.message_id,
      reply_markup: { inline_keyboard: [] },
    })
  }
}
