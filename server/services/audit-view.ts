// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 敏感「查看 / 导出」类动作的审计辅助。
 *
 * 单独成文件而不并进 services/audit.ts：不少路由测试用
 * `vi.mock('../../server/services/audit', () => ({ writeAuditLog: vi.fn() }))` 只模拟了
 * writeAuditLog。新增导出放在这里，经由 writeAuditLog 落库，那些测试不用改也照样生效。
 *
 * 覆盖清单（PCI DSS 10.2.1 —— 只挑「看了/拿走了敏感数据」的动作，普通 GET 不记）：
 *  - DATA_VIEW   工单的 AI 调查报告（含 SIEM 检索证据）、外部连接器配置、附件下载
 *  - DATA_EXPORT 工单 CSV 导出、即时报表 CSV、历史报表下载
 *  - AUDIT_ACCESS / AUDIT_EXPORT / AUDIT_VERIFY  审计日志本身的读取、导出、链校验（10.2.1.3）
 * 登录成功/失败、2FA 启停、角色权限变更、API Key 签发/删除走各自路由里的 writeAuditLog。
 */
import type { Context } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { getClientIp } from '../middleware/rate-limit'
import { writeAuditLog, type AuditEntry } from './audit'

/** 从请求里取来源 IP / UA / 方法 / 路径，供敏感动作审计附带 */
export function auditRequestContext(c: Context): Pick<AuditEntry, 'ipAddress' | 'userAgent' | 'method' | 'path'> {
  const ip = getClientIp(c)
  return {
    ipAddress: ip === 'unknown' ? undefined : ip,
    userAgent: c.req.header('user-agent')?.slice(0, 500),
    method: c.req.method,
    path: c.req.path,
  }
}

const VIEW_DEDUPE_MAX = 10_000
const viewDedupe = new Map<string, number>()

/**
 * 「查看」类审计的去重：同一人对同一资源在窗口内只记一条。
 *
 * why：调查报告、连接器配置这类页面前端会轮询/反复刷新，每次 GET 都落一条会把审计表
 * 灌满同样的行，反而淹没真正有意义的记录。合规要的是「谁在什么时候看过」，窗口内
 * 首次查看足以回答。去重放进程内而非 Redis：多实例下最多每实例多记一条，换来零外部依赖、
 * Redis 故障时也不会丢审计。
 */
export function shouldAuditView(key: string, windowMs: number, now = Date.now()): boolean {
  const last = viewDedupe.get(key)
  if (last !== undefined && now - last < windowMs) return false
  if (viewDedupe.size >= VIEW_DEDUPE_MAX) {
    // Map 按插入顺序迭代：删最早的一批，近似 LRU
    let drop = Math.ceil(VIEW_DEDUPE_MAX / 10)
    for (const k of viewDedupe.keys()) {
      viewDedupe.delete(k)
      if (--drop <= 0) break
    }
  }
  viewDedupe.delete(key)
  viewDedupe.set(key, now)
  return true
}

/**
 * 导出类动作：先写审计，写不进去就中止导出（数据离开系统却没有记录是合规缺口）。
 *
 * 用 writeAuditLog 的返回值判断而不是 writeAuditLogStrict：只模拟了 writeAuditLog 的
 * 路由测试（返回 undefined）照常放行，真实环境写失败时返回 false。
 */
export async function auditBeforeExport(entry: AuditEntry): Promise<void> {
  const ok = await writeAuditLog(entry)
  if (ok === false) throw new HTTPException(503, { message: '审计记录写入失败，已中止导出' })
}

/** 查看类审计默认去重窗口 */
export const VIEW_AUDIT_WINDOW_MS = 10 * 60 * 1000

/** 带去重的查看审计：窗口内同一 userId + 资源只写一次 */
export function writeViewAuditLog(entry: AuditEntry, windowMs = VIEW_AUDIT_WINDOW_MS): void {
  const key = `${entry.tenantId}:${entry.userId ?? '-'}:${entry.type}:${entry.resourceType ?? '-'}:${entry.resourceId ?? '-'}`
  if (!shouldAuditView(key, windowMs)) return
  void writeAuditLog(entry)
}
