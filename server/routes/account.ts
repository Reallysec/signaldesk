// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { Hono } from 'hono'
import { z } from 'zod'
import { HTTPException } from 'hono/http-exception'
import { randomBytes } from 'crypto'
import { prisma } from '../lib/prisma'
import {
  verifyPassword,
  hashPassword,
  consumeBackupCode,
  signJwt,
  signRefreshToken,
  sessionCookieString,
  refreshCookieString,
} from '../lib/auth'
import type { Context } from 'hono'
import { base32Encode, verifyTotpCode, consumeTotpCode } from '../lib/totp'
import { currentSession } from '../lib/session-revocation'
import { passwordSchema } from '../lib/password-policy'
import { auth, type AuthUser } from '../middleware/auth'
import { rateLimiter } from '../middleware/rate-limit'
import { writeAuditLog } from '../services/audit'
import { auditRequestContext } from '../services/audit-view'
import type { AppEnv } from '../types'

export const accountRoutes = new Hono<AppEnv>()

// 租户强制 2FA 时登录只拿到 mfaSetup 半会话，绑定向导要能打到 setup / enable；
// 其余账户接口对半会话照旧拒绝。enable 成功后 reissueSession 换成完整会话。
const MFA_SETUP_PATHS = ['/api/account/2fa/setup', '/api/account/2fa/enable']
accountRoutes.use('*', (c, next) =>
  auth({ allowMfaSetup: MFA_SETUP_PATHS.includes(c.req.path) })(c, next)
)

/**
 * tokenVersion 自增后给当前会话重签 cookie。
 *
 * why:改密 / 开关 2FA 都通过 tokenVersion 自增作废旧令牌,把其他设备踢下线;
 * 但发起操作的这个会话自己也持旧令牌,不重签的话下一次请求就 401,用户刚改完
 * 密码就被踢回登录页。写法同 auth.ts 的 /refresh。
 */
async function reissueSession(c: Context<AppEnv>, userId: string) {
  const user = await prisma.user.findUniqueOrThrow({
    where: { id: userId },
    select: { id: true, tenantId: true, email: true, name: true, role: true, permissions: true, tokenVersion: true },
  })
  const jwtPayload = {
    sub: user.id,
    tenantId: user.tenantId,
    email: user.email,
    name: user.name,
    role: user.role,
    permissions: user.permissions,
    tokenVersion: user.tokenVersion,
  }
  const [token, refreshToken] = await Promise.all([
    signJwt(jwtPayload),
    signRefreshToken(jwtPayload),
  ])
  c.header('Set-Cookie', sessionCookieString(token))
  c.header('Set-Cookie', refreshCookieString(refreshToken), { append: true })
}

/**
 * 账户安全接口的限流。
 *
 * why:这几条都是「拿一个已有会话去猜另一个凭据」的入口 —— change-password 猜原密码、
 * 2fa/* 猜 6 位码。此前只受全局 200/min per-IP 保护,而那层按 IP 计数、IP 可伪造。
 * 这里按 userId 计数,把爆破空间真正关死。
 */
const sensitiveLimiter = rateLimiter({
  name: 'account-sensitive',
  windowMs: 60_000,
  max: 5,
  keyGenerator: (c) => `account:${(c.get('user') as AuthUser | undefined)?.userId ?? 'anonymous'}`,
  message: '操作过于频繁，请稍后再试',
})

// 不带密码的 setup 单独计数：绑定流程本身就要打两三次，跟 enable 共用一份会误伤正常用户。
// 带密码的等于猜密码，与改密码共用 sensitiveLimiter
const setupLimiter = rateLimiter({
  name: 'account-2fa-setup',
  windowMs: 60_000,
  max: 8,
  keyGenerator: (c) => `account:${(c.get('user') as AuthUser | undefined)?.userId ?? 'anonymous'}`,
  message: '操作过于频繁，请稍后再试',
})

accountRoutes.use('/change-password', sensitiveLimiter)
accountRoutes.use('/2fa/setup', async (c, next) => {
  const body = await c.req.json().catch(() => null)
  return (body?.currentPassword ? sensitiveLimiter : setupLimiter)(c, next)
})
accountRoutes.use('/2fa/enable', sensitiveLimiter)
accountRoutes.use('/2fa/verify', sensitiveLimiter)
accountRoutes.use('/2fa/disable', sensitiveLimiter)

// ========== 修改密码（使用 SuperTokens EmailPassword API）==========

accountRoutes.post('/change-password', async (c) => {
  const user = c.get('user') as AuthUser
  const { currentPassword, newPassword } = z.object({
    currentPassword: z.string().min(1),
    newPassword: passwordSchema,
  }).parse(await c.req.json())

  const dbUser = await prisma.user.findUnique({
    where: { id: user.userId },
    select: { password: true },
  })
  if (!dbUser) throw new HTTPException(404, { message: '用户不存在' })

  const valid = await verifyPassword(currentPassword, dbUser.password)
  if (!valid) {
    throw new HTTPException(400, { message: '当前密码错误' })
  }

  const hashed = await hashPassword(newPassword)
  // tokenVersion 自增:作废改密前签发的所有 access/refresh token(踢掉其他会话)
  await prisma.user.update({
    where: { id: user.userId },
    data: { password: hashed, tokenVersion: { increment: 1 } },
  })

  writeAuditLog({ tenantId: user.tenantId, userId: user.userId, userName: user.name, type: 'SECURITY', action: '修改密码', severity: 'WARNING', resourceType: 'User', resourceId: user.userId })

  await reissueSession(c, user.userId)
  return c.json({ success: true, data: { message: '密码已更新' } })
})

// ========== TOTP 2FA（自研实现，SuperTokens 免费版不支持 MFA/TOTP）==========

/**
 * POST /api/account/2fa/setup — 生成 TOTP 密钥 + QR URI + 备份码
 *
 * 要先核对当前密码：只凭一个会话就能绑定的话，拿到会话的人可以绑上自己的验证器，把本人锁在外面。
 * 没带密码时返回 passwordRequired，由界面去问。刚用密码登录、被租户要求绑定的半会话不问。
 * 接了企业身份源的账号（含 LDAP）本地不一定有他知道的密码，改为要求刚刚登录过。
 */
const RECENT_LOGIN_SEC = 10 * 60

accountRoutes.post('/2fa/setup', async (c) => {
  const user = c.get('user') as AuthUser
  const { currentPassword } = z
    .object({ currentPassword: z.string().min(1).optional() })
    .parse(await c.req.json().catch(() => ({})))

  const existing = await prisma.user.findUnique({
    where: { id: user.userId },
    select: { totpEnabled: true, email: true, password: true, ssoProvider: true },
  })
  if (existing?.totpEnabled) {
    throw new HTTPException(400, { message: '2FA 已启用，请先禁用后再重新设置' })
  }
  if (existing?.ssoProvider && !c.get('mfaSetupSession')) {
    const session = await currentSession(c.req.header('cookie'), user.userId)
    if (!session?.authTime || Date.now() / 1000 - session.authTime > RECENT_LOGIN_SEC) {
      throw new HTTPException(403, { message: '请退出后重新登录，并在 10 分钟内设置双因素认证' })
    }
  } else if (existing && !c.get('mfaSetupSession')) {
    if (!currentPassword) return c.json({ success: true, data: { passwordRequired: true } })
    if (!(await verifyPassword(currentPassword, existing.password))) {
      throw new HTTPException(400, { message: '当前密码错误' })
    }
  }

  const secret = base32Encode(randomBytes(20))
  const issuer = 'SignalDesk'
  const account = existing?.email || user.email
  const otpauthUri = `otpauth://totp/${issuer}:${account}?secret=${secret}&issuer=${issuer}&digits=6&period=30`

  const backupCodes: string[] = []
  for (let i = 0; i < 10; i++) backupCodes.push(randomBytes(4).toString('hex'))

  await prisma.user.update({
    where: { id: user.userId },
    data: { totpSecret: secret, backupCodes, totpEnabled: false },
  })

  return c.json({ success: true, data: { secret, otpauthUri, deviceName: 'default', backupCodes } })
})

/** POST /api/account/2fa/enable — 验证 code 并正式启用 */
accountRoutes.post('/2fa/enable', async (c) => {
  const user = c.get('user') as AuthUser
  const { code } = z.object({ code: z.string().length(6) }).parse(await c.req.json())

  const dbUser = await prisma.user.findUnique({
    where: { id: user.userId },
    select: { totpSecret: true, totpEnabled: true },
  })
  if (!dbUser?.totpSecret) throw new HTTPException(400, { message: '请先调用 setup 生成密钥' })
  if (dbUser.totpEnabled) throw new HTTPException(400, { message: '2FA 已启用' })

  if (!verifyTotpCode(dbUser.totpSecret, code) || !(await consumeTotpCode(user.userId, code))) {
    throw new HTTPException(400, { message: '验证码错误，请重试' })
  }

  // tokenVersion 自增(why):启用 2FA 之前签发的 refresh token 有效期 7 天,
  // 而 /api/auth/refresh 只校验 tokenVersion、不看 totpEnabled —— 不作废旧令牌的话,
  // 在此之前被窃取的 refresh cookie 能在整整 7 天内绕开刚开启的 2FA。
  await prisma.user.update({
    where: { id: user.userId },
    data: {
      totpEnabled: true,
      twoFactorVerified: true,
      lastTwoFactorAt: new Date(),
      tokenVersion: { increment: 1 },
    },
  })

  writeAuditLog({ tenantId: user.tenantId, userId: user.userId, userName: user.name, type: 'SECURITY', action: '启用双因素认证', severity: 'WARNING', resourceType: 'User', resourceId: user.userId })
  // 租户强制 2FA 的首次绑定：密码已在 /signin 验过，到这里才签发完整会话，登录在此完成
  if (c.get('mfaSetupSession')) {
    await prisma.user.update({ where: { id: user.userId }, data: { lastLoginAt: new Date() } })
    writeAuditLog({
      tenantId: user.tenantId, userId: user.userId, userName: user.name,
      type: 'LOGIN', action: '登录成功（首次绑定 2FA）', ...auditRequestContext(c),
    })
  }

  await reissueSession(c, user.userId)
  return c.json({ success: true, data: { message: '2FA 已启用' } })
})

/** POST /api/account/2fa/verify — 登录后验证（支持 TOTP 码 + 备份码） */
accountRoutes.post('/2fa/verify', async (c) => {
  const user = c.get('user') as AuthUser
  const { code } = z.object({ code: z.string().min(6).max(8) }).parse(await c.req.json())

  const dbUser = await prisma.user.findUnique({
    where: { id: user.userId },
    select: { totpSecret: true, totpEnabled: true, backupCodes: true },
  })
  if (!dbUser?.totpEnabled || !dbUser.totpSecret) throw new HTTPException(400, { message: '2FA 未启用' })

  let valid = verifyTotpCode(dbUser.totpSecret, code)
  // 一次性:同一个码在 ±30s 窗口内有效 90 秒,不消费掉就能被重放。
  if (valid && !(await consumeTotpCode(user.userId, code))) valid = false

  // 备份码：同 /api/auth/2fa/challenge，必须原子消费
  if (!valid && code.length === 8) {
    valid = await consumeBackupCode(user.userId, code)
  }

  if (!valid) throw new HTTPException(400, { message: '验证码错误' })

  await prisma.user.update({
    where: { id: user.userId },
    data: { twoFactorVerified: true, lastTwoFactorAt: new Date() },
  })

  return c.json({ success: true, data: { verified: true } })
})

/** POST /api/account/2fa/disable — 禁用 2FA */
accountRoutes.post('/2fa/disable', async (c) => {
  const user = c.get('user') as AuthUser
  // 与 /2fa/challenge 同一套：6 位 TOTP 或 8 位备份码。只收 TOTP 的话，
  // 丢了手机的用户靠备份码登进来却关不掉 2FA，也重置不了（setup 要求先禁用）
  const { code } = z.object({ code: z.string().min(6).max(8) }).parse(await c.req.json())

  const dbUser = await prisma.user.findUnique({
    where: { id: user.userId },
    select: { totpSecret: true, totpEnabled: true },
  })
  if (!dbUser?.totpEnabled || !dbUser.totpSecret) throw new HTTPException(400, { message: '2FA 未启用' })

  let valid = verifyTotpCode(dbUser.totpSecret, code) && (await consumeTotpCode(user.userId, code))
  if (!valid && code.length === 8) {
    valid = await consumeBackupCode(user.userId, code)
  }
  if (!valid) {
    throw new HTTPException(400, { message: '验证码错误，无法禁用' })
  }

  // 同 enable:安全态变更一律作废旧会话,不留跨状态存活的令牌。
  await prisma.user.update({
    where: { id: user.userId },
    data: {
      totpEnabled: false,
      totpSecret: null,
      backupCodes: [],
      twoFactorVerified: false,
      tokenVersion: { increment: 1 },
    },
  })

  writeAuditLog({ tenantId: user.tenantId, userId: user.userId, userName: user.name, type: 'SECURITY', action: '禁用双因素认证', severity: 'WARNING', resourceType: 'User', resourceId: user.userId })

  await reissueSession(c, user.userId)
  return c.json({ success: true, data: { message: '2FA 已禁用' } })
})

// TOTP/Base32 工具已抽到 server/lib/totp.ts(与登录门禁 /api/auth/2fa/challenge 共用)。
