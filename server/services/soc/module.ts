// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import type { Hono } from 'hono'
import type { AppEnv } from '../../types'

/**
 * AI 值班助手的子模块形状。四个子模块（telegram / investigation / connectors / actions）
 * 各导出一个，由 soc/index.ts 统一启动与挂载 —— 这样各模块不用改 server/index.ts
 * 与 ticket-lifecycle.ts，并行开发不会在这两个文件上冲突。
 *
 * 所有钩子都必须自己吞掉异常：它们挂在建单与状态流转的主路径上，失败不能让主流程 5xx。
 */
export interface SocModule {
  name: string
  /** 同步注册：工具、动作、ChatNotifier、ApprovalHandler 等。启动时最先调用 */
  register?(): void
  /** 启动后台 worker（BullMQ / 长轮询） */
  start?(): Promise<void>
  /** 挂在 /api/soc/<name> 下 */
  routes?: Hono<AppEnv>
  onTicketCreated?(tenantId: string, ticketId: string): Promise<void>
  /** 告警并入已有工单（指纹去重进已有告警、或按实体关联归并），不建新单 */
  onAlertLinked?(tenantId: string, ticketId: string, alertId: string): Promise<void>
  onTicketStatusChanged?(
    tenantId: string,
    ticketId: string,
    from: string,
    to: string,
    detail?: StatusChangeDetail
  ): Promise<void>
}

/** 状态流转的操作人与结案信息（changeTicketStatus 传进来，Telegram 状态通报用） */
export interface StatusChangeDetail {
  /** 操作人 userId；系统 / 自动化为 null */
  actorUserId: string | null
  /** 操作人名字；系统路径是调用方给的名字（如 'SignalDesk'、自动化规则名、邮件发件人） */
  actorName: string
  reason: string | null
  /**
   * 操作来源（changeTicketStatus opts.origin.source）：telegram、open_api、mail_reply（客户邮件回信重开）……
   * 状态通报据此称呼系统路径的操作人
   */
  actorSource?: string | null
  /**
   * 预留：将来有 AI 直接改状态的路径时传 'ai'（只进数据，Telegram 状态通报不加 [AI] 前缀 ——
   * 群里只看结果，不标是谁写的，见 telegram/format.ts statusNote）。
   * 目前所有路径都是人或确定性的系统规则（告警恢复、复发拉回、邮件回信重开），不传
   */
  actorKind?: 'ai'
  /**
   * 静默流转（开放接口 notify=false，批量结案不刷屏）：Telegram 两类群都不推。
   * 只由 telegram/notifier.ts onTicketStatusChanged 一处判断，不在各调用点分别跳过
   */
  silent?: boolean
  /**
   * 结案说明是谁写的（open_api / ai / system / user），跟着说明走、沿用旧说明时沿用旧来源。
   * 只有 user 不清洗；空（存量数据）按机器写的处理
   */
  closureNoteSource?: string | null
  /** 本次写下的结案码（进终态时） */
  closureCode: string | null
  closureNote: string | null
}
