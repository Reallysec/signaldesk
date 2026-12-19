// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { HTTPException } from 'hono/http-exception'
import { REPORTER_ROLE } from '../services/portal'

/**
 * 报单人（CUSTOMER_USER）的全局路由门禁（5-5）。
 *
 * **这是一条安全修复，不是新功能。**
 *
 * 本次之前，CUSTOMER_USER 是个只在**写**路径上被拦过的角色（不能改告警状态、
 * 不能当工单负责人）。读侧完全敞开：他登录后能拉到本租户的全部告警（含 IOC 与
 * SIEM 原文）、全部工单（含内部处置与研判）、全部用户名单、资产台账、审计日志、
 * 报表、SIEM 配置。客户门户（5-5）让这个角色第一次真正投入使用，
 * 所以必须先把它能碰到的面收干净。
 *
 * why 白名单前缀 + 全局中间件，而不是逐个路由加 requireRoles：
 * 后端有 30 多个路由文件，逐个加必然漏，而漏掉的那个就是泄露口。更重要的是
 * **fail-closed** —— 以后新增的任何路由，对报单人默认拒绝；要放行必须显式加进
 * 这张表，那是一个 review 时看得见的动作。
 *
 * why 不按「资源类型 + 记录归属」做通用规则：那是 5-3（记录级/字段级权限）的活，
 * 需要一套贯穿所有查询路径的模型。在它做完之前，先用一张粗但可靠的表把面收住，
 * 好过让门户带着一个已知泄露上线。
 *
 * why 由 auth() 调用而不是自己做成全局中间件：判定要读 c.get('user')，而 auth()
 * 是挂在各个子路由上的（不是全局），全局中间件跑的时候 user 还没设置。auth() 是
 * 唯一保证「所有已认证路由都跑过一遍」的地方，放这里才没有绕过的口子。
 */

/** 报单人可以访问的路由前缀。写操作的细粒度限制在各自路由里（如 tickets 的 REPORTER_ALLOWED）。 */
const ALLOWED_PREFIXES: readonly string[] = [
  '/api/auth', // 登录 / 登出 / me
  '/api/account', // 改密 / 2FA —— 自己的账号安全设置
  '/api/tickets', // 提单与查看自己的单（路由内另有 REPORTER_ALLOWED 白名单）
  '/api/notifications', // 自己的站内信
  '/api/sse', // 实时推送（按 tenantId 分频道）
  '/api/health',
]

/**
 * 报单人**只读**的前缀：路径放行，但非 GET 一律拒绝。
 *
 * why 单独一张表而不是直接进 ALLOWED_PREFIXES：上面那张表不看方法，进去就是
 * 整个前缀（含 POST/PATCH/DELETE）全开。公告的写侧是运营动作，报单人碰不得；
 * 虽然写路由自己也挂了 requireRoles，但把「只读」这件事写在门禁里，
 * 才不用指望以后每一条新增的写路由都记得加角色限制 —— 仍然是 fail-closed。
 */
const REPORTER_READONLY_PREFIXES: readonly string[] = [
  '/api/announcements', // 站内公告：全员可读，发布/修改/删除是 SOC_MANAGER|OPS_ADMIN 的事
  '/api/templates', // 服务目录：只读（路由内强制只返回 catalogVisible 的项）；建/改/停模板是运营动作
]

/**
 * 只读前缀下例外放行的写操作。
 *  - 服务目录「用此服务项提交」时记一次使用（POST /api/templates/:id/use）：门户目录按使用量排序。
 *    路由里对报单人只认 catalogVisible + isActive 的目录项，只加计数、不改别的
 */
const REPORTER_READONLY_EXCEPTIONS: ReadonlyArray<{ method: string; re: RegExp }> = [
  { method: 'POST', re: /^\/api\/templates\/[^/]+\/use$/ },
]

function matchesPrefix(path: string, prefixes: readonly string[]): boolean {
  return prefixes.some((p) => path === p || path.startsWith(p + '/'))
}

/**
 * 明确**不**开放给报单人的，列在这里只是为了让下一个人一眼看到取舍与理由：
 *  - /api/alerts      告警含 IOC、SIEM 原文、内部研判，是最不该给客户的一类数据
 *  - /api/users       客户不需要知道 SOC 有哪些人、谁在哪个组
 *  - /api/assets      资产台账是内部 CMDB
 *  - /api/approvals   审批是内部流程；客户提的单走的是工单，不是审批
 *  - /api/knowledge   KnowledgeArticle 目前没有「对外可见」标记，整库都是内部文章。
 *                     要对客户开放自助知识库，先给文章加一个 public 字段，
 *                     再把 /api/knowledge 加进白名单并在路由里按该字段过滤。
 *  - /api/playbooks   处置剧本就是内部操作手册
 *  - /api/dashboard、/api/reports、/api/audit-logs、/api/siem、/api/configs、
 *    /api/user-groups、/api/tenants、/api/api-keys、/api/sso  —— 全是运营面
 */
/**
 * 工单前缀内部的细则：报单人在工单上只能做这四件事。
 *
 * why 也放在这里而不是 tickets.ts 里：那边只能拿到挂载后的 routePath，
 * 前缀是由 index.ts 决定的，子路由不该去猜自己被挂在哪。规则收在一处、
 * 按**完整路径**判断，才既稳定又能直接对着字符串写测试。
 *
 * 详情那条用负向前瞻排掉 /export —— 否则 `/api/tickets/export` 会被当成
 * 「id 是 export 的详情」放行，而导出会把全租户工单一次性拉走。
 * /facets 同理：它返回全租户告警的分类与数量、工单的负责组，是给内部的作用域切换器用的。
 */
const REPORTER_TICKET_RULES: ReadonlyArray<{ method: string; re: RegExp }> = [
  { method: 'GET', re: /^\/api\/tickets\/?$/ }, // 我提的工单列表
  { method: 'GET', re: /^\/api\/tickets\/(?!(?:export|facets)$)[^/]+$/ }, // 详情
  { method: 'POST', re: /^\/api\/tickets\/?$/ }, // 提单
  { method: 'POST', re: /^\/api\/tickets\/[^/]+\/comments$/ }, // 补充说明
]

/** 路径是否在报单人的前缀白名单里（纯函数，边界钉在测试里） */
export function isReporterAllowedPath(path: string): boolean {
  return matchesPrefix(path, ALLOWED_PREFIXES) || matchesPrefix(path, REPORTER_READONLY_PREFIXES)
}

/** 该路径对报单人是否只读（只读前缀下的非 GET 请求要拒） */
export function isReporterReadonlyPath(path: string): boolean {
  return matchesPrefix(path, REPORTER_READONLY_PREFIXES)
}

/**
 * 工单路径下，这个方法+路径组合报单人能不能用。
 *
 * fail-closed：工单路由有 20 多条（改状态、批量、指派、升级、重新分诊、AI 分析、
 * 附件、Playbook、关联、结案报告……），没在上面那四条里的一律拒绝。
 * 以后新增的路由对报单人默认关闭，要放行必须显式加规则 —— 那是 review 看得见的动作。
 */
export function isReporterAllowedTicketOp(method: string, path: string): boolean {
  return REPORTER_TICKET_RULES.some((r) => r.method === method && r.re.test(path))
}

/** 由 auth() 在设置完 user 之后调用；非报单人直接放行 */
export function assertReporterAllowed(
  user: { role?: string },
  path: string,
  method = 'GET'
): void {
  if (user.role !== REPORTER_ROLE) return
  if (!isReporterAllowedPath(path)) {
    throw new HTTPException(403, { message: '当前账号没有访问该功能的权限' })
  }
  if (
    method !== 'GET' &&
    isReporterReadonlyPath(path) &&
    !REPORTER_READONLY_EXCEPTIONS.some((r) => r.method === method && r.re.test(path))
  ) {
    throw new HTTPException(403, { message: '报单人没有该操作的权限' })
  }
  if (
    (path === '/api/tickets' || path.startsWith('/api/tickets/')) &&
    !isReporterAllowedTicketOp(method, path)
  ) {
    throw new HTTPException(403, { message: '报单人没有该操作的权限' })
  }
}
