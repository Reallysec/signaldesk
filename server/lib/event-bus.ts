// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { EventEmitter } from 'events'

/**
 * 租户级事件总线：后端业务代码 emit 事件 → SSE handler 监听并推送给客户端。
 *
 * 核心只做进程内分发：事件产生在哪个实例，就只推给连在这个实例上的客户端。
 * 单实例部署这就是全部。
 *
 * 多实例（水平扩展）要把事件广播到所有实例，否则实例 A 上的工单变更推不到连在
 * 实例 B 上的客户端，实时面板「时灵时不灵」。跨实例广播属于企业版高可用
 * （high_availability），实现在 server/ee/lib/redis-event-transport.ts，启动时经
 * setEventTransport() 挂进来；开源版里没有这段代码，多开实例只会由
 * services/instance-heartbeat.ts 打日志并在许可证页提示。
 */

export interface SseEvent {
  type: string
  payload: Record<string, unknown>
}

export interface BroadcastMessage {
  tenantId: string
  event: SseEvent
}

/**
 * 跨实例传输。publish 负责把消息送到**所有**实例（含本实例），各实例收到后调
 * start 时拿到的 deliver 做本地分发；总线自己不再本地分发一次，免得本实例收两遍。
 */
export interface EventTransport {
  start(deliver: (message: BroadcastMessage) => void): void
  publish(message: BroadcastMessage): void
}

class TenantEventBus {
  private emitter = new EventEmitter()
  private transport: EventTransport | null = null

  constructor() {
    // 避免大量 SSE 连接时触发 MaxListeners 警告
    this.emitter.setMaxListeners(0)
  }

  private deliver = ({ tenantId, event }: BroadcastMessage) => {
    this.emitter.emit(`tenant:${tenantId}`, event)
  }

  setTransport(transport: EventTransport) {
    this.transport = transport
    transport.start(this.deliver)
  }

  /** 向指定租户广播事件 */
  emit(tenantId: string, event: SseEvent) {
    const message: BroadcastMessage = { tenantId, event }
    if (this.transport) this.transport.publish(message)
    else this.deliver(message)
  }

  /** 订阅指定租户的事件 */
  on(tenantId: string, handler: (event: SseEvent) => void) {
    this.emitter.on(`tenant:${tenantId}`, handler)
  }

  /** 取消订阅 */
  off(tenantId: string, handler: (event: SseEvent) => void) {
    this.emitter.off(`tenant:${tenantId}`, handler)
  }
}

export const eventBus = new TenantEventBus()

/** 企业版启动时注册跨实例传输（见文件头）。只该调一次。 */
export function setEventTransport(transport: EventTransport) {
  eventBus.setTransport(transport)
}
