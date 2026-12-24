// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { Hono } from 'hono'
import { z } from 'zod'
import { HTTPException } from 'hono/http-exception'
import { bodyLimit } from 'hono/body-limit'
import { createHash } from 'node:crypto'
import { prisma } from '../lib/prisma'
import type { Prisma } from '@prisma/client'
import { logger } from '../lib/logger'
import { demoLogin, isDemoMode } from '../lib/demo'
import {
  hashPassword,
  verifyPassword,
  signJwt,
  signRefreshToken,
  signPreAuthJwt,
  verifyJwt,
  sessionCookieString,
  refreshCookieString,
  clearSessionCookieString,
  clearRefreshCookieStrings,
  getRefreshToken,
  consumeBackupCode,
} from '../lib/auth'
import { isRefreshSessionRevoked, revokeRefreshSession, sessionIdOf } from '../lib/session-revocation'
import { verifyTotpCode, consumeTotpCode } from '../lib/totp'
import { passwordSchema } from '../lib/password-policy'
import { saveObject, readObject } from '../lib/storage'
import {
  sniffImageMime,
  extForImageMime,
  isSafeAvatarFilename,
  avatarMimeFor,
} from '../lib/upload-guard'
import { rateLimiter, recordFailedAttempt, clearFailedAttempts, checkAccountLocked, getClientIp } from '../middleware/rate-limit'
import { auth, localAccountBlocked, tenantUsable, type AuthUser } from '../middleware/auth'
import { writeAuditLog } from '../services/audit'
import { auditRequestContext } from '../services/audit-view'
import { eeHooks, type SignedInAccount } from '../ee-hooks'
import { getEdition, getEffectiveFeatures } from '../services/license'
import { emailDomainAllowed, getTenantSettings, settingsFrom } from '../services/tenant-settings'
import type { AppEnv } from '../types'

export const authRoutes = new Hono<AppEnv>()

// ========== 登录 ==========

const signInSchema = z.object({
  // why 不再强制 email 格式：接了 LDAP 之后，域账号往往用 sAMAccountName 登录
  // （alice 而不是 alice@corp.local）。本地账号仍然按邮箱精确查库，
  // 查不到就落到下面的 LDAP 分支，格式校验在这里只会把域用户挡在门外。
  email: z.string().min(1).max(320),
  password: z.string().min(1),
})

// 登录接口：每 IP 每分钟最多 10 次
authRoutes.post('/signin', rateLimiter({ name: 'signin', windowMs: 60_000, max: 10, message: '登录尝试过于频繁，请稍后再试' }), async (c) => {
  const { email, password } = signInSchema.parse(await c.req.json())

  // 账户锁定检查：按邮箱 + 来源 IP 分桶（见 rate-limit.ts lockoutKey 的 why）
  const clientIp = getClientIp(c)
  const locked = await checkAccountLocked(email, clientIp)
  if (locked) {
    throw new HTTPException(423, { message: '账户已被临时锁定，请15分钟后重试' })
  }

  // 邮箱只在租户内唯一（@@unique([tenantId, email])），登录表单不带租户，
  // 同一邮箱可能对应多个租户的账号。逐个验密码，密码对上哪个就登哪个；
  // 此前 findFirst 取到哪个不确定，另一个租户的人永远登不进去。
  const candidates = await prisma.user.findMany({
    where: { email, isDeleted: false },
    select: {
      id: true,
      tenantId: true,
      email: true,
      name: true,
      role: true,
      permissions: true,
      password: true,
      status: true,
      isActive: true,
      totpEnabled: true,
      tokenVersion: true,
      tenant: { select: { status: true, isDeleted: true, enforce2FA: true } },
    },
    orderBy: { createdAt: 'asc' },
  })

  // 本地口令优先，验不过再问目录服务（见 ee/services/password-login.ts 的 directorySignIn）
  let user: SignedInAccount | null = null
  let localUser: (typeof candidates)[number] | null = null
  for (const candidate of candidates) {
    if (await verifyPassword(password, candidate.password)) {
      localUser = candidate
      break
    }
  }

  // 停用判定放在验密码之后，且对外与「密码错误」同一个 401 文案。
  // why：此前先报 403「账户已被停用」，未认证者用任意密码就能枚举出哪些邮箱是
  // 本系统的已停用账号（离职名单）。真实原因只写审计日志与服务端日志。
  if (localUser) {
    const accountBlocked = localAccountBlocked(localUser)
    const tenantBlocked = !tenantUsable(localUser.tenant)
    if (accountBlocked || tenantBlocked) {
      const reason = accountBlocked ? '账户已停用' : '租户已停用或删除'
      logger.warn(`[auth] 登录被拒（${reason}）: ${email}`)
      writeAuditLog({
        tenantId: localUser.tenantId, userId: localUser.id, userName: localUser.name,
        type: 'LOGIN_FAILED', action: `登录被拒（${reason}）`, severity: 'WARNING',
        ...auditRequestContext(c),
      })
      await recordFailedAttempt(email, clientIp)
      throw new HTTPException(401, { message: '邮箱或密码错误' })
    }
  }

  if (localUser) {
    // 强制 SSO 门禁（付费，见 ee/services/password-login.ts）。在验密码之后才调：
    // 被策略挡住不是一次凭据失败，不该消耗账号锁定计数。
    const denied = await eeHooks.passwordLoginGate(c, localUser, email)
    if (denied) return denied
    const { password: _password, tenant: _tenant, ...rest } = localUser
    user = rest
  }

  // 租户强制 2FA 的开关：本地账号已随用户一起查出；LDAP 落地的账号补一次查询
  let enforce2FA = localUser && user ? localUser.tenant.enforce2FA : false
  if (!user) {
    user = await eeHooks.directorySignIn(email, password)
    if (user) {
      const tenant = await prisma.tenant.findUnique({ where: { id: user.tenantId }, select: { enforce2FA: true } })
      enforce2FA = !!tenant?.enforce2FA
    }
  }
  if (!user) {
    // 账号存在但口令不对：记到该账号所在租户（PCI DSS 10.2.1.4 无效登录尝试）。
    // 邮箱根本不存在时没有可归属的租户，只记服务端日志。
    for (const candidate of candidates) {
      writeAuditLog({
        tenantId: candidate.tenantId, userId: candidate.id, userName: candidate.name,
        type: 'LOGIN_FAILED', action: '登录失败（密码错误）', severity: 'WARNING', success: false,
        ...auditRequestContext(c),
      })
    }
    // 不存在的邮箱只记哈希前缀：日志里不留可能是密码误填进账号框的明文，
    // 同一个探测目标仍能按前缀关联起来
    if (candidates.length === 0) {
      const tag = createHash('sha256').update(email.trim().toLowerCase()).digest('hex').slice(0, 12)
      logger.warn(`[auth] 登录失败（账号不存在）: sha256:${tag}`)
    }
    await recordFailedAttempt(email, clientIp)
    throw new HTTPException(401, { message: '邮箱或密码错误' })
  }

  // 登录成功，清除失败计数
  await clearFailedAttempts(email, clientIp)

  const jwtPayload = {
    sub: user.id,
    tenantId: user.tenantId,
    email: user.email,
    name: user.name,
    role: user.role,
    permissions: user.permissions,
    tokenVersion: user.tokenVersion,
  }

  // 开启了 2FA：只发"半会话"(mfaPending,无 refresh),必须再过 /2fa/challenge。
  // 不在此更新 lastLoginAt —— 登录尚未真正完成。
  if (user.totpEnabled) {
    const preAuth = await signPreAuthJwt(jwtPayload)
    c.header('Set-Cookie', sessionCookieString(preAuth))
    return c.json({
      success: true,
      data: {
        id: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
        totpEnabled: true,
        mfaRequired: true,
      },
    })
  }

  // 租户强制 2FA 而本人未绑定：只发带 mfaSetup 的半会话，除 /api/account/2fa/setup|enable
  // 外一律 403，绑定成功后由 enable 重签完整会话。
  if (enforce2FA) {
    const preAuth = await signPreAuthJwt(jwtPayload, { setup: true })
    c.header('Set-Cookie', sessionCookieString(preAuth))
    return c.json({
      success: true,
      data: {
        id: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
        totpEnabled: false,
        mfaRequired: false,
        mfaSetupRequired: true,
      },
    })
  }

  // 未开 2FA：直接签发完整会话。
  const [token, refreshToken] = await Promise.all([
    signJwt(jwtPayload),
    signRefreshToken(jwtPayload),
  ])
  await prisma.user.update({
    where: { id: user.id },
    data: { lastLoginAt: new Date() },
  })
  // 目录（LDAP）登录在 ee/services/password-login.ts 已记过，这里只记本地口令登录
  if (localUser) {
    writeAuditLog({
      tenantId: user.tenantId, userId: user.id, userName: user.name,
      type: 'LOGIN', action: '登录成功', ...auditRequestContext(c),
    })
  }
  c.header('Set-Cookie', sessionCookieString(token))
  c.header('Set-Cookie', refreshCookieString(refreshToken), { append: true })

  return c.json({
    success: true,
    data: {
      id: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
      totpEnabled: false,
      mfaRequired: false,
    },
  })
})

// ========== 2FA 登录挑战：半会话 → 完整会话 ==========

/**
 * 限流键取半会话里的 userId 而非 IP。
 *
 * why:攻击者拿到密码后已持有 mfaPending 半会话,IP 可随意换(代理池/伪造 XFF),
 * 按 IP 限流等于不限。绑定到被攻击的账户上,才能真正把 6 位码的爆破空间关死。
 */
const mfaChallengeLimiter = rateLimiter({
  name: 'mfa-challenge',
  windowMs: 60_000,
  max: 5,
  keyGenerator: (c) => `mfa:${(c.get('user') as AuthUser | undefined)?.userId ?? 'anonymous'}`,
  message: '验证码尝试过于频繁，请稍后再试',
})

authRoutes.post('/2fa/challenge', auth({ allowMfaPending: true }), mfaChallengeLimiter, async (c) => {
  const authUser = c.get('user') as AuthUser
  const { code } = z.object({ code: z.string().min(6).max(8) }).parse(await c.req.json())

  // 账户锁定对本路由同样生效。此前只在 /signin 检查,于是攻击者只要拿着
  // 未过期的半会话,就能在账户「已锁定」的状态下继续无限次试 TOTP。
  if (await checkAccountLocked(authUser.email)) {
    c.header('Set-Cookie', clearSessionCookieString())
    throw new HTTPException(423, { message: '账户已被临时锁定，请15分钟后重试' })
  }

  const dbUser = await prisma.user.findFirst({
    where: { id: authUser.userId, isDeleted: false, isActive: true },
    select: {
      id: true,
      tenantId: true,
      email: true,
      name: true,
      role: true,
      permissions: true,
      totpEnabled: true,
      totpSecret: true,
      backupCodes: true,
      tokenVersion: true,
    },
  })
  if (!dbUser?.totpEnabled || !dbUser.totpSecret) {
    throw new HTTPException(400, { message: '2FA 未启用' })
  }

  let valid = verifyTotpCode(dbUser.totpSecret, code)
  // 一次性:同一个码在 ±30s 窗口内有效 90 秒,不消费掉就能被重放。
  if (valid && !(await consumeTotpCode(dbUser.id, code))) {
    valid = false
  }
  // 8 位备份码(一次性,用后作废)。用原子消费而非「读-过滤-写回」：
  // 后者在并发下会让同一枚码被花两次，等于 2FA 绕过窗口。
  if (!valid && code.length === 8) {
    valid = await consumeBackupCode(dbUser.id, code)
  }
  if (!valid) {
    // 密码已对、2FA 不对：最值得盯的一类失败（凭据很可能已泄露）
    writeAuditLog({
      tenantId: dbUser.tenantId, userId: dbUser.id, userName: dbUser.name,
      type: 'LOGIN_FAILED', action: '登录失败（2FA 验证码错误）', severity: 'WARNING', success: false,
      ...auditRequestContext(c),
    })
    // 达到锁定阈值时立刻作废半会话,不让攻击者靠同一张 cookie 熬过锁定窗口。
    const attempts = await recordFailedAttempt(authUser.email)
    if (attempts >= 5) c.header('Set-Cookie', clearSessionCookieString())
    throw new HTTPException(400, { message: '验证码错误' })
  }

  // 通过后清零失败计数,避免把之前的失败带进下一次登录。
  await clearFailedAttempts(authUser.email)

  // 通过 2FA：签发完整会话(access + refresh)并落登录时间/验证标记。
  const jwtPayload = {
    sub: dbUser.id,
    tenantId: dbUser.tenantId,
    email: dbUser.email,
    name: dbUser.name,
    role: dbUser.role,
    permissions: dbUser.permissions,
    tokenVersion: dbUser.tokenVersion,
  }
  const [token, refreshToken] = await Promise.all([
    signJwt(jwtPayload),
    signRefreshToken(jwtPayload),
  ])
  await prisma.user.update({
    where: { id: dbUser.id },
    data: { twoFactorVerified: true, lastTwoFactorAt: new Date(), lastLoginAt: new Date() },
  })
  writeAuditLog({
    tenantId: dbUser.tenantId, userId: dbUser.id, userName: dbUser.name,
    type: 'LOGIN', action: '登录成功（2FA）', ...auditRequestContext(c),
  })
  c.header('Set-Cookie', sessionCookieString(token))
  c.header('Set-Cookie', refreshCookieString(refreshToken), { append: true })

  return c.json({
    success: true,
    data: { id: dbUser.id, email: dbUser.email, name: dbUser.name, role: dbUser.role },
  })
})

// ========== 注册 ==========

const signUpSchema = z.object({
  email: z.string().email(),
  password: passwordSchema,
  name: z.string().optional(),
})

/**
 * 是否允许自助注册。
 *
 * why 默认关闭：这是自托管的多租户 SOC 平台，账号通常由管理员统一开通。
 * 敞开公网注册等于给攻击者一条零成本进入租户的路径（哪怕只是低权角色，
 * 也能看到工单标题、知识库、用户名录这些内部信息）。需要开放时显式打开。
 */
const ALLOW_SELF_SIGNUP = process.env.ALLOW_SELF_SIGNUP === 'true'

/**
 * GET /api/auth/public-config - 登录页需要的公开配置（无需认证）
 *
 * 前端据此决定是否展示「立即注册」入口。后端的 403 才是真源 ——
 * 这里只负责不让用户白点一次。
 */
authRoutes.get('/public-config', (c) =>
  c.json({ success: true, data: { allowSelfSignup: ALLOW_SELF_SIGNUP, demoLogin: demoLogin() } })
)

// 注册接口：每 IP 每分钟最多 5 次
authRoutes.use('/signup', rateLimiter({ name: 'signup', windowMs: 60_000, max: 5, message: '注册请求过于频繁，请稍后再试' }))

authRoutes.post('/signup', async (c) => {
  if (!ALLOW_SELF_SIGNUP) {
    throw new HTTPException(403, {
      message: '本平台未开放自助注册，请联系管理员开通账号',
    })
  }

  const { email, password, name } = signUpSchema.parse(await c.req.json())

  // 租户配了域名白名单就只放这些域名的邮箱注册（设置 → 通用 → 允许的邮箱域名）
  const signupSettings = await getTenantSettings('default-tenant')
  if (!emailDomainAllowed(email, signupSettings.allowedEmailDomains)) {
    throw new HTTPException(403, { message: '该邮箱域名未被允许注册，请联系管理员' })
  }

  // 检查邮箱是否已存在
  const existing = await prisma.user.findFirst({
    where: { email, isDeleted: false },
  })
  if (existing) {
    throw new HTTPException(400, { message: '该邮箱已注册' })
  }

  const hashed = await hashPassword(password)
  const displayName = name || email.split('@')[0]

  // 生成唯一 username（邮箱前缀 + 随机后缀避免冲突）
  const baseUsername = email.split('@')[0]
  let username = baseUsername
  const existingUsername = await prisma.user.findFirst({
    where: { tenantId: 'default-tenant', username },
  })
  if (existingUsername) {
    username = `${baseUsername}_${Date.now().toString(36).slice(-4)}`
  }

  const user = await prisma.user.create({
    data: {
      tenantId: 'default-tenant',
      username,
      email,
      password: hashed,
      name: displayName,
      role: 'L1_ANALYST',
      status: 'ACTIVE',
    },
  })

  // 签发 access + refresh token
  const jwtPayload = { sub: user.id, tenantId: user.tenantId, email: user.email, name: user.name, role: user.role, permissions: user.permissions, tokenVersion: user.tokenVersion }
  const [token, refreshToken] = await Promise.all([signJwt(jwtPayload), signRefreshToken(jwtPayload)])

  c.header('Set-Cookie', sessionCookieString(token))
  c.header('Set-Cookie', refreshCookieString(refreshToken), { append: true })

  return c.json({
    success: true,
    data: {
      id: user.id,
      email: user.email,
      name: user.name,
    },
  }, 201)
})

// ========== 登出 ==========

authRoutes.post('/signout', async (c) => {
  await revokeRefreshSession(c.req.header('cookie'))
  c.header('Set-Cookie', clearSessionCookieString())
  for (const cookie of clearRefreshCookieStrings()) c.header('Set-Cookie', cookie, { append: true })
  return c.json({ success: true })
})

// ========== 刷新 Token ==========

authRoutes.post('/refresh', async (c) => {
  const cookieHeader = c.req.header('cookie')
  const refreshToken = getRefreshToken(cookieHeader)

  if (!refreshToken) {
    throw new HTTPException(401, { message: '刷新令牌缺失' })
  }

  const payload = await verifyJwt(refreshToken)
  if (!payload || payload.type !== 'refresh') {
    throw new HTTPException(401, { message: '刷新令牌无效或已过期' })
  }
  if (await isRefreshSessionRevoked(refreshToken, payload.sid)) {
    throw new HTTPException(401, { message: '会话已失效，请重新登录' })
  }

  // 从数据库获取最新用户信息（角色/权限可能已变更）
  const user = await prisma.user.findFirst({
    where: {
      id: payload.sub,
      isDeleted: false,
      isActive: true,
      status: { notIn: ['INACTIVE', 'SUSPENDED'] },
    },
    select: {
      id: true, tenantId: true, email: true, name: true, role: true,
      permissions: true, tokenVersion: true,
      tenant: { select: { status: true, isDeleted: true } },
    },
  })

  if (!user || !tenantUsable(user.tenant)) {
    throw new HTTPException(401, { message: '用户不存在或已停用' })
  }

  // 改密/重置后 tokenVersion 自增，旧 refresh token 立即失效
  if (((payload as any).tokenVersion ?? 0) !== user.tokenVersion) {
    throw new HTTPException(401, { message: '会话已失效，请重新登录' })
  }

  // 签发新的 access + refresh token（轮转）。
  // 作用域租户从 refresh token 里带过来：OPS_ADMIN 切换过租户的话要保住，不能切回归属租户；
  // 其他角色一律回落到归属租户（auth() 也不放行两者不同的 token）
  const scopeTenantId = user.role === 'OPS_ADMIN' ? payload.tenantId || user.tenantId : user.tenantId
  // 作用域租户在签发当时是 ACTIVE，刷新不能把已经停用或删除的租户再签进新 token。
  if (scopeTenantId !== user.tenantId) {
    const scopeTenant = await prisma.tenant.findUnique({
      where: { id: scopeTenantId },
      select: { status: true, isDeleted: true },
    })
    if (!tenantUsable(scopeTenant)) {
      throw new HTTPException(401, { message: '会话已失效，请重新登录' })
    }
  }
  const jwtPayload = {
    sub: user.id,
    tenantId: scopeTenantId,
    homeTenantId: user.tenantId,
    email: user.email,
    name: user.name,
    role: user.role,
    permissions: user.permissions,
    tokenVersion: user.tokenVersion,
  }
  const [newToken, newRefresh] = await Promise.all([
    signJwt(jwtPayload),
    signRefreshToken(jwtPayload, { sid: sessionIdOf(refreshToken, payload.sid), authTime: payload.authTime }),
  ])

  c.header('Set-Cookie', sessionCookieString(newToken))
  c.header('Set-Cookie', refreshCookieString(newRefresh), { append: true })

  return c.json({ success: true })
})

// ========== 获取当前用户 ==========

authRoutes.get('/me', auth(), async (c) => {
  const authUser = c.get('user') as AuthUser

  const user = await prisma.user.findFirst({
    where: { id: authUser.userId, isDeleted: false },
    select: {
      id: true,
      tenantId: true,
      email: true,
      name: true,
      avatar: true,
      phone: true,
      role: true,
      permissions: true,
      preferences: true,
      emailNotifications: true,
      pushNotifications: true,
      totpEnabled: true,
      status: true,
    },
  })

  if (!user) {
    throw new HTTPException(404, { message: '用户不存在' })
  }

  // JWT 中的 tenantId 可能因切换租户而与数据库不同，以 JWT 为准
  //
  // edition/features 搭 /me 这趟车下发：前端引导时本就要拉它，省一个路由和一次请求。
  // 仅用于隐藏 EE 入口，真门禁在后端 requireFeature / 密封解封。
  // 顶栏租户切换器首帧要显示当前租户名，社区版与非管理员拿不到 /api/tenants 列表
  const tenant = await prisma.tenant.findUnique({
    where: { id: authUser.tenantId },
    select: { name: true, displayName: true, logo: true, settings: true, requireCloseApproval: true, enforce2FA: true, ticketVisibility: true },
  })
  // 通用设置里前端要用的部分（日期格式、品牌色、门户地址）搭 /me 下发，不另开请求
  const tenantSettings = tenant ? settingsFrom(tenant) : null
  // 顶栏「邀请」抽屉按有没有可用的 EMAIL 渠道切邮件邀请 / 临时密码两种模式
  const emailChannels = await prisma.notificationChannel.count({
    where: { tenantId: authUser.tenantId, type: 'EMAIL', enabled: true },
  })

  return c.json({
    success: true,
    data: {
      ...user,
      tenantId: authUser.tenantId,
      homeTenantId: authUser.homeTenantId,
      tenantName: tenant?.displayName || tenant?.name || null,
      tenantLogo: tenant?.logo ?? null,
      tenantSettings: tenantSettings
        ? {
            dateFormat: tenantSettings.dateFormat,
            brandColor: tenantSettings.brandColor,
            portalUrl: tenantSettings.portalUrl,
            emailInviteAvailable: emailChannels > 0,
          }
        : null,
      edition: getEdition(),
      features: getEffectiveFeatures(),
      demo: isDemoMode(),
    },
  })
})

// ========== 更新当前用户 ==========

// 此前 body 原样进 Prisma：类型不对就 500 并回显调用栈，avatar 收任意字符串
// （javascript: 也能落库）。avatar 只认本服务头像路由产出的地址或清空。
/** 与 prisma/schema.prisma User.avatar 的默认值一致 */
const DEFAULT_AVATAR = '/brand/rst-mark.svg'

const updateMeSchema = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  phone: z.string().max(32).nullable().optional(),
  // null = 清掉自传头像，回到内置 RST 圆环默认头像（DB 列默认值同一个路径）
  avatar: z
    .string()
    .startsWith('/api/auth/avatars/')
    .max(256)
    .nullable()
    .optional()
    .transform((v) => (v === null ? DEFAULT_AVATAR : v)),
  preferences: z
    .record(z.string(), z.unknown())
    .refine((v) => JSON.stringify(v).length <= 16 * 1024, { message: '偏好设置过大' })
    .optional(),
  // 通知偏好为布尔列，强制 Boolean 转换，避免客户端传非布尔值让 Prisma 报错
  emailNotifications: z.coerce.boolean().optional(),
  pushNotifications: z.coerce.boolean().optional(),
})

authRoutes.patch('/me', auth(), async (c) => {
  const authUser = c.get('user') as AuthUser
  const { preferences, ...updateData } = updateMeSchema.parse(await c.req.json())

  const user = await prisma.user.update({
    where: { id: authUser.userId },
    // preferences 是 zod 的 Record<string, unknown>，Prisma 的 JSON 输入类型收不下，已过 JSON.stringify 校验
    data: { ...updateData, ...(preferences !== undefined ? { preferences: preferences as Prisma.InputJsonValue } : {}) },
    select: {
      id: true,
      name: true,
      avatar: true,
      phone: true,
      preferences: true,
      emailNotifications: true,
      pushNotifications: true,
    },
  })

  return c.json({ success: true, data: user })
})

// ========== 头像上传 ==========

const AVATAR_MAX_BYTES = 2 * 1024 * 1024

// bodyLimit 在**解析前**按流字节数掐断:c.req.formData() 会把整个 body 读进内存,
// 只在解析完再看 file.size 等于先让攻击者把堆撑爆。file.size 检查保留做兜底。
authRoutes.post('/me/avatar', auth(), bodyLimit({ maxSize: AVATAR_MAX_BYTES + 4096 }), async (c) => {
  const authUser = c.get('user') as AuthUser
  const formData = await c.req.formData()
  const file = formData.get('file') as File | null
  if (!file) throw new HTTPException(400, { message: '未选择文件' })

  if (file.size > AVATAR_MAX_BYTES) {
    throw new HTTPException(400, { message: '头像不能超过 2MB' })
  }

  // 扩展名与 file.type 都由客户端声明，一律不信：按魔数判定真实类型。
  const buffer = Buffer.from(await file.arrayBuffer())
  const mime = sniffImageMime(buffer)
  if (!mime) {
    throw new HTTPException(400, { message: '头像必须是 PNG / JPEG / GIF / WebP 图片' })
  }

  // 走对象存储而非本地磁盘：多副本部署下本地盘写入对其他实例不可见、重启即丢。
  const filename = `${authUser.userId}.${extForImageMime(mime)}`
  await saveObject(`avatars/${filename}`, buffer, mime)

  const avatarUrl = `/api/auth/avatars/${filename}?t=${Date.now()}`

  await prisma.user.update({
    where: { id: authUser.userId },
    data: { avatar: avatarUrl },
  })

  return c.json({ success: true, data: { avatar: avatarUrl } })
})

// ========== 忘记密码：发送重置邮件 ==========

const forgotPasswordSchema = z.object({
  email: z.string().email(),
})

authRoutes.post('/forgot-password', rateLimiter({ name: 'forgot-password', windowMs: 60_000, max: 3, message: '请求过于频繁，请稍后再试' }), async (c) => {
  const { email } = forgotPasswordSchema.parse(await c.req.json())

  // 无论邮箱是否存在，都返回成功（防止枚举）
  const user = await prisma.user.findFirst({
    where: { email, isDeleted: false },
    select: { id: true, tenantId: true, name: true },
  })

  if (user) {
    const { generateResetToken, hashResetToken } = await import('../lib/auth')
    const { token, expiresAt } = generateResetToken()

    // 库里只存哈希:重置 token 等价于一次性密码,明文落库意味着一次备份泄露
    // 就能直接接管所有在有效期内的账户。邮件里发原始 token,校验时再哈希比对。
    await prisma.user.update({
      where: { id: user.id },
      data: { passwordResetToken: hashResetToken(token), passwordResetExpiresAt: expiresAt },
    })

    // 发信必须**不阻塞响应**:此前是 await,邮箱存在时多一次 DB 查询 + 一次 SMTP
    // 往返(数百 ms~秒级),邮箱不存在时立即返回 —— 响应时间把「用户是否存在」
    // 完全出卖了,统一的响应措辞形同虚设。这里改成后台执行。
    const resetUrl = `${process.env.WEBSITE_DOMAIN || 'http://localhost:5173'}/reset-password?token=${token}`
    void (async () => {
      const { prisma: db } = await import('../lib/prisma')
      const channel = await db.notificationChannel.findFirst({
        where: { tenantId: user.tenantId, type: 'EMAIL', enabled: true },
      })
      if (channel) {
        const { sendEmail, loadEmailBrand, withEmailBrand, renderPasswordReset } =
          await import('../services/email')
        const smtpConfig = channel.config as any
        // 走租户品牌壳（页眉品牌色 / 名字、页脚门户链接、语言），与通知邮件同一套
        const brand = await loadEmailBrand(user.tenantId)
        const websiteDomain = process.env.WEBSITE_DOMAIN || 'http://localhost:5173'
        const payload = withEmailBrand(brand, () => renderPasswordReset(user.name, resetUrl, websiteDomain))
        await sendEmail(channel.id, smtpConfig, { ...payload, to: email })
      }
    })().catch(() => { /* 邮件发送失败不影响响应，也不能暴露邮箱是否存在 */ })
  }

  return c.json({ success: true, data: { message: '如果该邮箱已注册，重置邮件将发送到您的邮箱' } })
})

// ========== 重置密码：验证 token 并设置新密码 ==========

const resetPasswordSchema = z.object({
  token: z.string().min(1),
  password: passwordSchema,
})

authRoutes.post('/reset-password', rateLimiter({ name: 'reset-password', windowMs: 60_000, max: 5 }), async (c) => {
  const { token, password } = resetPasswordSchema.parse(await c.req.json())

  const { hashResetToken } = await import('../lib/auth')
  const user = await prisma.user.findFirst({
    where: {
      passwordResetToken: hashResetToken(token),
      passwordResetExpiresAt: { gte: new Date() },
      isDeleted: false,
    },
  })

  if (!user) {
    throw new HTTPException(400, { message: '重置链接无效或已过期' })
  }

  const hashed = await hashPassword(password)
  // tokenVersion 自增:作废重置前签发的所有会话(防被盗号者继续用旧会话)
  await prisma.user.update({
    where: { id: user.id },
    data: {
      password: hashed,
      passwordResetToken: null,
      passwordResetExpiresAt: null,
      tokenVersion: { increment: 1 },
    },
  })

  return c.json({ success: true, data: { message: '密码已重置，请使用新密码登录' } })
})

/**
 * 头像读取。
 *
 * 安全要点(why)：Hono 会对 path param 做 decodeURIComponent，而路由分段匹配跑在
 * **未解码**的原始路径上 —— 于是 `%2F` 能穿过 `:filename` 再被解码成真斜杠。
 * 早先这里直接 join(cwd, 'uploads/avatars', filename)，等于把 `.env` 等任意文件
 * 开放给未认证请求。现在用严格白名单正则挡住(字符类里没有 `.` `/` `\`)，
 * 并且只在对象存储的 `avatars/` 前缀下取键，不再拼本地文件系统路径。
 */
authRoutes.get('/avatars/:filename', auth(), async (c) => {
  const { filename } = c.req.param()

  if (!isSafeAvatarFilename(filename)) {
    throw new HTTPException(404, { message: 'Not found' })
  }

  // 头像文件名就是 `<userId>.<ext>`（见上传路由）：只给同租户的人看。
  // why：userId 会出现在不少接口响应里，不校验的话任何登录用户都能按 id 取别的租户成员的头像。
  // 头像只在应用内显示（邮件、外部页面都不引用这个地址），收紧不影响别的场景
  const ownerId = filename.slice(0, filename.lastIndexOf('.'))
  const tenantId = c.get('tenantId') as string
  const owner = await prisma.user.count({ where: { id: ownerId, tenantId } })
  if (!owner) throw new HTTPException(404, { message: 'Not found' })

  let data: Buffer
  try {
    data = await readObject(`avatars/${filename}`)
  } catch {
    throw new HTTPException(404, { message: 'Not found' })
  }

  return new Response(new Uint8Array(data), {
    headers: {
      'Content-Type': avatarMimeFor(filename),
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
    },
  })
})
