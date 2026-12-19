// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * AI 值班助手的注册表：各模块在启动时把实现挂上来，使用方只从这里取。
 *
 * why 不直接 import：四块并行开发，谁先写完都不能让别人的编译挂掉；另外 Telegram
 * 没配置时 chat 就是空实现，调用方不用到处判断。
 */
import type {
  ActionDefinition,
  ActionProposer,
  ApprovalHandler,
  TextHumanizer,
  ChatNotifier,
  InvestigationTool,
  KillSwitch,
} from './contracts'

const tools = new Map<string, InvestigationTool>()
const actions = new Map<string, ActionDefinition>()

export function registerTool(tool: InvestigationTool): void {
  if (tools.has(tool.name)) throw new Error(`调查工具重复注册: ${tool.name}`)
  tools.set(tool.name, tool)
}

export function listTools(): InvestigationTool[] {
  return [...tools.values()]
}

export function getTool(name: string): InvestigationTool | undefined {
  return tools.get(name)
}

export function registerAction(def: ActionDefinition<any>): void {
  if (actions.has(def.key)) throw new Error(`处置动作重复注册: ${def.key}`)
  // B 级的定义就是「可完整回滚」：没有 rollback 或 TTL 的 B 级动作是设计错误，启动即失败
  if (def.level === 'B' && (!def.rollback || !def.defaultTtlSec)) {
    throw new Error(`B 级动作必须提供 rollback 与 defaultTtlSec: ${def.key}`)
  }
  actions.set(def.key, def)
}

export function listActions(): ActionDefinition[] {
  return [...actions.values()]
}

export function getAction(key: string): ActionDefinition | undefined {
  return actions.get(key)
}

const noopChat: ChatNotifier = {
  async postToTicketThread() {
    return false
  },
  async closeTicketThread() {},
}

let chat: ChatNotifier = noopChat
let approvals: ApprovalHandler | null = null
let killSwitch: KillSwitch | null = null

export function setChatNotifier(impl: ChatNotifier): void {
  chat = impl
}

export function getChatNotifier(): ChatNotifier {
  return chat
}

export function setApprovalHandler(impl: ApprovalHandler): void {
  approvals = impl
}

export function getApprovalHandler(): ApprovalHandler | null {
  return approvals
}

export function setKillSwitch(impl: KillSwitch): void {
  killSwitch = impl
}

export function getKillSwitch(): KillSwitch | null {
  return killSwitch
}

let proposer: ActionProposer | null = null
let humanizer: TextHumanizer | null = null

export function setActionProposer(impl: ActionProposer): void {
  proposer = impl
}

export function getActionProposer(): ActionProposer | null {
  return proposer
}

export function setTextHumanizer(impl: TextHumanizer): void {
  humanizer = impl
}

/** 没有实现时原样返回：改写是锦上添花，不能因为它缺席就不发通报 */
export function getTextHumanizer(): TextHumanizer {
  return humanizer ?? { humanize: async (_tenantId, facts) => facts }
}

/** 仅测试用 */
export function resetRegistry(): void {
  tools.clear()
  actions.clear()
  chat = noopChat
  approvals = null
  killSwitch = null
  proposer = null
  humanizer = null
}
