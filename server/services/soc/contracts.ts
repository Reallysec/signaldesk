// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * AI 值班助手的模块间契约。
 *
 * why 单独一个文件：Telegram 渠道、调查 Agent、外部连接器、处置框架四块并行开发，
 * 彼此只通过这里的类型与 registry.ts 的注册表交互，不直接 import 对方的实现。
 * 改这里的签名 = 改四块的接口，必须同步四处。
 */
import type { ActionLevel, IntegrationKind } from '@prisma/client'

// ================================================================
// 外部连接器（AWS / Splunk）
// ================================================================

/** 解析后的连接器：凭据已解密，只在服务端内存里流转，绝不进日志、响应体或 AI prompt */
export interface ResolvedConnector {
  id: string
  tenantId: string
  kind: IntegrationKind
  name: string
  config: Record<string, unknown>
  secret: string | null
}

/** AWS 连接器的非敏感配置（IntegrationConnector.config） */
export interface AwsConnectorConfig {
  accountId: string
  regions: string[]
  /** 只读角色，调查用 */
  investigateRoleArn: string
  /** 处置角色；不填 = 该租户不开放 AWS 处置 */
  respondRoleArn?: string
  /** AssumeRole 的 ExternalId；它不是凭据（客户在信任策略里也能看到），所以放 config */
  externalId: string
}

/** Splunk 连接器的非敏感配置；token 进 IntegrationConnector.secret */
export interface SplunkConnectorConfig {
  /** 管理端口地址，如 https://splunk.example.com:8089 */
  baseUrl: string
  verifyTls: boolean
  /** 是否启用 ES：决定是否回写 notable 状态 */
  enterpriseSecurity: boolean
  /**
   * 经内网 / VPN 访问（如客户 Splunk 与我方机房之间的专线）。打开后放行私网地址，
   * 环回与链路本地仍拦（lib/outbound-url.ts 的 privateServiceUrlError）。默认关
   */
  privateNetwork?: boolean
  /** SignalDesk 状态 → ES notable 状态 id 的映射；不填用默认（见 Splunk 连接器） */
  statusMap?: Record<string, string>
  /**
   * 调查 Agent（siem_search）只能查这些索引：每条读索引的管道都必须显式写 index=，
   * 值必须在表里，不得通配。不填 = 不限（仍拒 index=*）。ES 回写自己的 notable 查询不受约束。
   */
  allowedIndexes?: string[]
  /** 建单后认领 notable 的 ES 用户名；不填 = 不认领 */
  esOwner?: string
  /**
   * 告警状态（分析员标的 FALSE_POSITIVE / RESOLVED / CLOSED）→ ES disposition id，
   * 工单结案时随状态写入。不填不写；不依据 AI 研判
   */
  dispositionMap?: Partial<Record<'FALSE_POSITIVE' | 'RESOLVED' | 'CLOSED', string>>
}

// ================================================================
// 调查工具（只读）
// ================================================================

/** 工具执行上下文：调查 Agent 构造，工具只读不写 */
export interface ToolContext {
  tenantId: string
  ticketId: string
  /** 工具调用的截止时间，工具内部的外部请求必须遵守 */
  deadline: Date
}

export interface ToolResult {
  ok: boolean
  /**
   * 交给模型的内容。必须是纯数据（JSON 可序列化），由 Agent 统一用边界标记框起来；
   * 工具自己不得拼任何「指令」文本。大小由 Agent 截断，但工具应先自行收敛到要点。
   */
  data?: unknown
  /** 给人看的一行摘要，进调查报告的 steps */
  summary: string
  error?: string
}

export interface InvestigationTool {
  /** 模型看到的工具名，snake_case，全局唯一 */
  name: string
  /** 给模型的说明：这个工具回答什么问题 */
  description: string
  /** OpenAI tools 格式的 JSON Schema（type: 'object'） */
  parameters: Record<string, unknown>
  /** 该租户当前能否使用（如：没配 AWS 连接器则不可用，不出现在工具列表里） */
  isAvailable(tenantId: string): Promise<boolean>
  execute(ctx: ToolContext, args: Record<string, unknown>): Promise<ToolResult>
}

// ================================================================
// 处置动作
// ================================================================

/** 动作作用的目标，策略引擎据此查资产等级与白名单 */
export type ActionTarget =
  | { kind: 'ip'; value: string }
  | { kind: 'domain'; value: string }
  | { kind: 'instance'; value: string; region: string }
  | { kind: 'iam_user'; value: string }
  | { kind: 'iam_access_key'; value: string; userName: string }
  | { kind: 'bucket'; value: string }
  | { kind: 'security_group'; value: string; region: string }

export interface ActionContext {
  tenantId: string
  ticketId: string
  actionId: string
  /** 本步（快照 / 执行 / 回滚）的总时限到了会 abort；动作实现应把它传给出站请求 */
  signal?: AbortSignal
}

export interface ActionDefinition<P = Record<string, unknown>> {
  /** 全局唯一，如 aws.waf.block_ip */
  key: string
  /** 动作本身的最低级别；策略引擎只会把它往上调（B → C → D），不会往下 */
  level: ActionLevel
  /** 给模型与人看的说明 */
  title: string
  description: string
  /** 参数校验（zod schema 的 safeParse 包装），不通过不执行 */
  parseParams(raw: unknown): { ok: true; params: P } | { ok: false; error: string }
  targets(params: P): ActionTarget[]
  /** 给人看的目标描述，进 ResponseAction.targetLabel */
  label(params: P): string
  /** B 级必填：到期自动回滚的秒数；A / C 可选 */
  defaultTtlSec?: number
  /**
   * true = 云端改动按「租户 + 目标」共用（封 IP、拦域名）：两张工单要封同一个目标时只下发一次，
   * 后到的那条挂在先到的那条上，封禁持续到最后一个需要它的工单到期（actions/shared.ts）。
   * why 只给这类动作开：它们的云端状态只有「在 / 不在」两种，第二次下发的快照会记成「执行前就在」，
   * 先到的那条一回滚就把后到工单还要的封禁撤掉了
   */
  sharedTarget?: boolean
  /** 执行前抓取当前状态，存进 ResponseAction.beforeState，回滚以它为准 */
  snapshot(ctx: ActionContext, params: P): Promise<unknown>
  execute(ctx: ActionContext, params: P): Promise<unknown>
  /** 没有 rollback 的动作不可能是 B 级（registry 注册时校验） */
  rollback?(ctx: ActionContext, params: P, beforeState: unknown): Promise<void>
  /** 该租户当前能否使用（如：没配处置角色） */
  isAvailable(tenantId: string): Promise<boolean>
}

/** 调查 Agent 提给处置框架的一条建议 */
export interface ProposedAction {
  actionKey: string
  params: Record<string, unknown>
  /** 为什么建议这个动作，引用调查证据 */
  rationale: string
}

// ================================================================
// 聊天通报（Telegram 实现，其他模块只调接口）
// ================================================================

export interface ChatButton {
  text: string
  /** 回调数据，≤ 64 字节（Telegram 限制）。格式：`act:<approve|reject>:<actionId>` */
  data: string
}

import type { ChatMessageKind } from './telegram/config'

export interface ChatMessage {
  /** 已经是最终文本（口语化改写由调用方负责） */
  text: string
  /**
   * 消息类别，按渠道角色过滤：status / retrigger 两种渠道都发，process 只发交互渠道（见 telegram/config.ts）。
   * 必填：调用方自己说清楚这是什么，不让下游猜
   */
  kind: ChatMessageKind
  buttons?: ChatButton[][]
  /**
   * 以 reply 的方式回复群里的某条消息（如发起 /ask 的那条），而不是挂在工单根消息下。
   * 只对 chatId 相同的那个话题生效，别的渠道照常挂根消息
   */
  replyTo?: { chatId: string; messageId: number }
  /**
   * 'HTML'：text 是 Telegram HTML（动态内容已逐字转义），用于带「查看工单 →」链接的值班笔记
   * （telegram/format.ts renderInvestigationNote / renderFollowupNote）。这类文本长度有界，不会被分段；
   * 万一超长分段，按纯文本发（分段可能截在标签中间，Telegram 会拒收）
   */
  parseMode?: 'HTML'
}

export interface ChatNotifier {
  /** 往这张工单的话题里发消息；没有可用渠道 / 话题时静默返回 false，绝不抛错打断主流程 */
  postToTicketThread(tenantId: string, ticketId: string, message: ChatMessage): Promise<boolean>
  /** 工单结案时关闭话题 */
  closeTicketThread(tenantId: string, ticketId: string): Promise<void>
  /**
   * 不挂在工单话题上的消息（值班呼叫、交接班）：发到租户的值班群（每个启用的渠道各一条）。
   * 同样不抛错，没有渠道返回 false。可选：空实现与旧实现不必提供。
   */
  postToChannels?(tenantId: string, message: ChatMessage): Promise<boolean>
  /**
   * 按工单最新状态重渲染并原地编辑群里的工单卡片（可只刷一类群，如调查结果出来后只刷值班群）。
   * 返回这些卡片是否都已是最新样子；false 时调用方可退回发一条回复。可选：空实现与旧实现不必提供
   */
  refreshTicketCards?(tenantId: string, ticketId: string, role?: 'notify' | 'interactive'): Promise<boolean>
}

/** 处置框架提供给 Telegram 回调用的入口 */
export interface ApprovalHandler {
  decide(input: {
    tenantId: string
    actionId: string
    decision: 'APPROVE' | 'REJECT'
    userId: string
    userName: string
    via: 'TELEGRAM' | 'WEB'
  }): Promise<{ ok: boolean; message: string }>
}

/** 处置框架提供给调查 Agent 的入口：提交建议，由策略引擎判定（影子 / 自动 / 审批 / 拦下） */
export interface ActionProposer {
  propose(input: {
    tenantId: string
    ticketId: string
    investigationId: string
    proposals: ProposedAction[]
    /** 人工发起（不填 = AI 提议）。人工发起不受驳回冷却限制 */
    requestedBy?: { userId: string; name: string }
  }): Promise<Array<{ actionId: string; actionKey: string; status: string; reason: string | null }>>
}

/**
 * 口语化改写（调查模块提供，Telegram 通报使用）。
 * 只改语气不改事实：实现必须校验关键实体（IP、主机、时间、数字）前后一致，
 * 不一致或改写失败就原样返回 facts。
 */
export interface TextHumanizer {
  humanize(tenantId: string, facts: string): Promise<string>
}

/** 处置框架提供给 /ai_pause 等命令用的入口 */
export interface KillSwitch {
  setPaused(tenantId: string, paused: boolean, actor: { userId: string; name: string }): Promise<void>
  isPaused(tenantId: string): Promise<boolean>
}
