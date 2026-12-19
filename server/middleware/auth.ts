// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { type Context, type Next } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { getSessionToken, verifyJwt, type JwtPayload } from '../lib/auth'
import { prisma } from '../lib/prisma'
import { assertReporterAllowed } from './reporter-guard'

export interface AuthUser {
  userId: string
  stUserId: string     // 兼容旧代码，值同 userId
  /** 当前作用域租户（OPS_ADMIN 切换后可能不是归属租户） */
  tenantId: string
  /** 归属租户 = User.tenantId */
  homeTenantId: string
  email: string
  name: string
  role: string
  permissions: string[]
  /** 记录级可见范围（5-3）用；每请求从库里取，不走 JWT */
  assignmentGroups: string[]
}

/**
 * 本地口令登录是否拒绝这个账号。
 * INACTIVE 与 SUSPENDED 同一口径：auth() 已经拒绝这两种状态。
 * isActive 只在删除 / SCIM 时翻转，把人标成 INACTIVE 并不会动它。
 */
export function localAccountBlocked(user: { isActive: boolean; status: string }): boolean {
  return !user.isActive || user.status === 'SUSPENDED' || user.status === 'INACTIVE'
}

/** 租户是否还能用：auth() 与 /signin 共用同一判定，别让两边口径漂移 */
export function tenantUsable(tenant: { status: string; isDeleted: boolean } | null | undefined) {
  return !!tenant && !tenant.isDeleted && tenant.status !== 'SUSPENDED'
}

/**
 * OPS_ADMIN 切到别的租户后，作用域租户被停用或软删，会话不该继续。
 * 没切换时作用域就是归属租户，归属租户已经由 tenantUsable(account.tenant) 判过。
 */
export function switchedTenantUsable(
  scopeTenantId: string,
  homeTenantId: string,
  scopeTenant: { status: string; isDeleted: boolean } | null | undefined,
): boolean {
  if (scopeTenantId === homeTenantId) return true
  return tenantUsable(scopeTenant)
}

/**
 * JWT Session 认证中间件
 *
 * 从 Cookie 中读取 session JWT → 验证 → 注入 user 到 context
 */
/**
 * @param opts.allowMfaPending 放行 mfaPending 半会话(仅 /2fa/challenge 用)。
 *   默认 false:带 mfaPending 的 token 被拒(403 mfaRequired),强制走完 2FA。
 * @param opts.allowMfaSetup 只放行「租户强制 2FA、本人未绑定」的 mfaSetup 半会话
 *   (仅 /api/account/2fa/setup 与 /2fa/enable 用)，普通 mfaPending 半会话仍拒。
 */
export const auth = (opts?: { allowMfaPending?: boolean; allowMfaSetup?: boolean }) => {
  return async (c: Context, next: Next) => {
    const cookieHeader = c.req.header('cookie')
    const token = getSessionToken(cookieHeader)

    const payload = token ? await verifyJwt(token) : null

    // 这里**不做**自动续期(why):原先写在这里的续期分支复制了一份
    // 「校验 refresh → 签发完整会话」的逻辑,而那份副本不检查 mfaPending。
    // refresh cookie 的 Path 现在是 /(SSR 整页加载要拿到它),但续期仍只保留
    // /api/auth/refresh 这一条路径,
    // 前端 src/lib/fetch-with-retry.ts 已经在 401 时走它。
    // refresh token 只能拿去 /api/auth/refresh 换新会话，不能直接当会话用
    if (!payload || payload.type === 'refresh') {
      throw new HTTPException(401, { message: '未认证，请登录' })
    }

    // 2FA 门禁:半会话(仅密码通过)除 /2fa/challenge 外一律拒绝。
    if (payload.mfaPending) {
      const allowed = opts?.allowMfaPending || (opts?.allowMfaSetup && payload.mfaSetup)
      if (!allowed) {
        // message 区分两种半会话，方便排查；前端分流看的是 /signin 的响应字段
        throw new HTTPException(403, { message: payload.mfaSetup ? 'mfaSetupRequired' : 'mfaRequired' })
      }
    }

    // 账号状态 + tokenVersion 校验(每请求一次主键查询)。
    //
    // why 放弃「access 快路径无状态」:停用一个账号必须**立刻**把他挡在门外 ——
    // 这是 SCIM 供给(2-2)、LDAP 目录同步(1-2)、管理员手动停用共同依赖的那条
    // 「离职即断权」的合规红线。此前 tokenVersion 只在 /api/auth/refresh 查库,
    // 于是刚被停用的人仍然能拿着已签发的 access token 再用满 15 分钟(access TTL)
    // ——「已停用」和「还能操作工单」同时成立,这在 SOC 产品里是要被审计问责的。
    //
    // 代价是每个已认证请求多一次按主键的查询(单条 PK lookup,走 id 索引)。
    // ponytail: 如果这一跳成为热点,可以把 {userId → tokenVersion/状态} 放进 Redis
    // 并在停用/改密时失效该键;在此之前不引入缓存层 —— 缓存本身就会重新打开
    // 「已停用但还能用」的时间窗,而那正是这段代码要关掉的东西。
    const account = await prisma.user.findUnique({
      where: { id: payload.sub },
      // assignmentGroups 顺带取出来：记录级可见范围（5-3 的 GROUP 模式）要用它，
      // 而这次查询本来就要发 —— 比在工单路由里再查一次用户便宜
      // role/permissions 也从库里取并覆盖 JWT：改角色不递增 tokenVersion，
      // 否则被降级的人最长 15 分钟仍按旧角色过 requireRoles
      // tenant 状态一并取：租户被停用/软删后其用户不该再操作
      select: {
        tenantId: true, tokenVersion: true, isActive: true, status: true,
        isDeleted: true, assignmentGroups: true, role: true, permissions: true,
        tenant: { select: { status: true, isDeleted: true } },
      },
    })

    const tokenVersion = (payload as JwtPayload).tokenVersion ?? 0
    // 归属租户比对用 homeTenantId：tenantId 是当前作用域，OPS_ADMIN 切换租户后
    // 与库里的行不同是正常的；其他角色不允许两者不同（切换路由本就只放 OPS_ADMIN 跨租户）
    const homeTenantId = payload.homeTenantId ?? payload.tenantId
    const scopeOk = payload.tenantId === homeTenantId || account?.role === 'OPS_ADMIN'
    // 切换路由只在当时要求目标租户 ACTIVE。之后停用或软删不会改这张 JWT，
    // 所以每个请求都要再看一眼作用域租户，而不是只看用户的归属租户。
    const scopeTenant = account && payload.tenantId !== homeTenantId
      ? await prisma.tenant.findUnique({
          where: { id: payload.tenantId },
          select: { status: true, isDeleted: true },
        })
      : account?.tenant
    const accountUsable =
      scopeOk &&
      !!account &&
      !account.isDeleted &&
      account.isActive &&
      // ON_LEAVE 是「休假」不是「停权」,照常放行;只有停用/封禁才拦。
      account.status !== 'INACTIVE' &&
      account.status !== 'SUSPENDED' &&
      // 租户只拦 SUSPENDED 与软删：TRIAL/EXPIRED 目前全库无消费方，不当作锁定
      tenantUsable(account.tenant) &&
      switchedTenantUsable(payload.tenantId, homeTenantId, scopeTenant) &&
      account.tenantId === homeTenantId &&
      account.tokenVersion === tokenVersion

    if (!accountUsable) {
      throw new HTTPException(401, { message: '会话已失效，请重新登录' })
    }

    const user: AuthUser = {
      userId: payload.sub,
      stUserId: payload.sub,
      tenantId: payload.tenantId,
      homeTenantId,
      email: payload.email,
      name: payload.name,
      role: account.role,
      permissions: account.permissions || [],
      // why 从库里取而不是从 JWT：改了分组要立刻生效，而 JWT 最长 15 分钟才换一次 ——
      // 「已经调出这个组」和「还能看到这个组的工单」同时成立不可接受
      assignmentGroups: account.assignmentGroups,
    }

    // 报单人（CUSTOMER_USER）的路由面在这里一次性收住。
    // 放在 auth 里而不是各路由自己判：这是唯一保证跑遍所有已认证路由的地方，
    // 且对新增路由是 fail-closed（见 middleware/reporter-guard.ts）。
    assertReporterAllowed(user, c.req.path, c.req.method)

    c.set('user', user)
    c.set('tenantId', user.tenantId)
    if (payload.mfaPending && payload.mfaSetup) c.set('mfaSetupSession', true)
    await next()
  }
}

/**
 * 角色检查中间件
 */
export const requireRoles = (...roles: string[]) => {
  return async (c: Context, next: Next) => {
    const user = c.get('user') as AuthUser
    if (!user || !roles.includes(user.role)) {
      throw new HTTPException(403, { message: '权限不足' })
    }
    await next()
  }
}
