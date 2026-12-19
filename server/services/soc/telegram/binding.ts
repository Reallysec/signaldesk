// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * Telegram 账号与 SignalDesk 用户的绑定。
 *
 * 流程：用户在「个人设置」里生成一次性绑定码（Redis，10 分钟）→ 在已配置的群里给 bot 发
 * `/bind <code>` → 写 ChatIdentity。审批按钮与 /ai_pause 只认绑定过的账号。
 *
 * why 绑定码而不是让用户填 Telegram ID：填 ID 谁都能填别人的；绑定码证明的是「这个
 * Telegram 账号的主人此刻也登录着这个 SignalDesk 账号」。
 */
import { randomInt } from 'node:crypto'
import { stripNul } from '../../../lib/nul-bytes'
import { prisma } from '../../../lib/prisma'
import { getRedisConnection } from '../../../lib/redis'
import { hintOnce } from './throttle'

export const BIND_CODE_TTL_SEC = 600
// 去掉 0/O/1/I/L 这类容易看错的字符；8 位 ≈ 40 bit，10 分钟单次有效足够
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'
const CODE_LEN = 8
const CODE_RE = /^[A-Z0-9]{8}$/

const codeKey = (code: string) => `soc:tg:bind:${code}`
const userKey = (tenantId: string, userId: string) => `soc:tg:bind-user:${tenantId}:${userId}`

export interface BindCodePayload {
  tenantId: string
  userId: string
}

export function generateCode(): string {
  let s = ''
  for (let i = 0; i < CODE_LEN; i++) s += ALPHABET[randomInt(ALPHABET.length)]
  return s
}

/** 生成新码并作废这个用户之前没用掉的码：同一时刻一人只有一个有效码 */
export async function createBindCode(tenantId: string, userId: string): Promise<{ code: string; expiresInSec: number }> {
  const redis = getRedisConnection()
  const prev = await redis.get(userKey(tenantId, userId))
  if (prev) await redis.del(codeKey(prev))
  const code = generateCode()
  const payload: BindCodePayload = { tenantId, userId }
  await redis.set(codeKey(code), JSON.stringify(payload), 'EX', BIND_CODE_TTL_SEC)
  await redis.set(userKey(tenantId, userId), code, 'EX', BIND_CODE_TTL_SEC)
  return { code, expiresInSec: BIND_CODE_TTL_SEC }
}

/** 取出并删除（GETDEL 原子）：码只能用一次，哪怕这次绑定最终没成功 */
export async function consumeBindCode(raw: string): Promise<BindCodePayload | null> {
  const code = raw.trim().toUpperCase()
  if (!CODE_RE.test(code)) return null
  const redis = getRedisConnection()
  const value = await redis.getdel(codeKey(code))
  if (!value) return null
  try {
    const p = JSON.parse(value) as BindCodePayload
    if (typeof p?.tenantId !== 'string' || typeof p?.userId !== 'string') return null
    await redis.del(userKey(p.tenantId, p.userId))
    return p
  } catch {
    return null
  }
}

/**
 * 写绑定。一个 SignalDesk 用户在一个租户下只绑一个 Telegram 账号：先删他的旧绑定；
 * 这个 Telegram 账号若曾绑给别人，以本次（持有新码的人）为准覆盖。
 */
export async function bindIdentity(input: {
  tenantId: string
  userId: string
  externalUserId: string
  externalName: string
}): Promise<void> {
  const { tenantId, userId, externalUserId } = input
  // 显示名来自 Telegram，可能带 NUL
  const externalName = stripNul(input.externalName)
  await prisma.$transaction([
    prisma.chatIdentity.deleteMany({
      where: { tenantId, channelType: 'TELEGRAM', userId, NOT: { externalUserId } },
    }),
    prisma.chatIdentity.upsert({
      where: { tenantId_channelType_externalUserId: { tenantId, channelType: 'TELEGRAM', externalUserId } },
      create: { tenantId, channelType: 'TELEGRAM', externalUserId, externalName, userId },
      update: { userId, externalName },
    }),
  ])
}

export async function getIdentity(tenantId: string, userId: string) {
  return prisma.chatIdentity.findFirst({
    where: { tenantId, channelType: 'TELEGRAM', userId },
    select: { externalUserId: true, externalName: true, createdAt: true },
  })
}

export async function unbindIdentity(tenantId: string, userId: string): Promise<number> {
  const res = await prisma.chatIdentity.deleteMany({ where: { tenantId, channelType: 'TELEGRAM', userId } })
  return res.count
}

export interface BoundUser {
  userId: string
  name: string
  role: string
}

/**
 * 本租户里仍然有效、可以在群里操作的 SignalDesk 用户。
 * 停用 / 离职的账号即使绑定还在也不认：权限跟着 SignalDesk 账号走，不跟着 Telegram 走。
 */
export async function loadActiveUser(tenantId: string, userId: string): Promise<BoundUser | null> {
  const user = await prisma.user.findFirst({
    where: { id: userId, isActive: true, status: 'ACTIVE' },
    select: { id: true, name: true, role: true, tenantId: true },
  })
  if (!user) return null
  // 客户门户账号永远不能在群里审批或操作总开关
  if (user.role === 'CUSTOMER_USER') return null
  // 归属租户与绑定租户不一致只允许 OPS_ADMIN（平台管理员可切租户作业）
  if (user.tenantId !== tenantId && user.role !== 'OPS_ADMIN') return null
  return { userId: user.id, name: user.name, role: user.role }
}

/** 没绑定（或绑定的账号已停用）时在群里回的那句；入站命令与卡片操作共用 */
export const UNBOUND_MSG = '请先在 SignalDesk「个人设置 → 账户安全」里生成绑定码，并在群里发送 /bind <绑定码> 绑定账号。'

/**
 * 群里给没绑定的人回绑定提示之前调一次：同一个 Telegram 用户（在同一个租户的群里）10 分钟内只提示一次。
 * why：卡片下的普通回复也会触发这条提示，没绑定的人正常聊天时每句都招来一条，群就被 bot 刷屏了（见 throttle.ts）
 */
export function shouldHintUnbound(tenantId: string, externalUserId: string): Promise<boolean> {
  return hintOnce('unbound', tenantId, externalUserId)
}

export type TicketOperator =
  | { kind: 'ok'; user: BoundUser & { assignmentGroups: string[] } }
  | { kind: 'unbound' }
  | { kind: 'reporter' }

/**
 * 群里操作工单（回复卡片、/ack /resolve 等）的发送者。规则与 loadActiveUser 相同，只是把
 * 「报单人」单独分出来：他绑定过（角色后来被改成报单人）时要回「无权限」而不是「请先绑定」，
 * 否则他会以为重新绑一次就能用。assignmentGroups 一并取出：工单可见范围（GROUP 模式）要用。
 */
export async function resolveTicketOperator(tenantId: string, externalUserId: string): Promise<TicketOperator> {
  const ident = await prisma.chatIdentity.findUnique({
    where: { tenantId_channelType_externalUserId: { tenantId, channelType: 'TELEGRAM', externalUserId } },
    select: { userId: true },
  })
  if (!ident) return { kind: 'unbound' }
  const user = await prisma.user.findFirst({
    where: { id: ident.userId, isActive: true, status: 'ACTIVE', isDeleted: false },
    select: { id: true, name: true, role: true, tenantId: true, assignmentGroups: true },
  })
  if (!user) return { kind: 'unbound' }
  if (user.role === 'CUSTOMER_USER') return { kind: 'reporter' }
  if (user.tenantId !== tenantId && user.role !== 'OPS_ADMIN') return { kind: 'unbound' }
  return {
    kind: 'ok',
    user: { userId: user.id, name: user.name, role: user.role, assignmentGroups: user.assignmentGroups },
  }
}

/** 入站消息的发送者 → 本租户里绑定的有效用户 */
export async function resolveBoundUser(tenantId: string, externalUserId: string): Promise<BoundUser | null> {
  const ident = await prisma.chatIdentity.findUnique({
    where: { tenantId_channelType_externalUserId: { tenantId, channelType: 'TELEGRAM', externalUserId } },
    select: { userId: true },
  })
  if (!ident) return null
  return loadActiveUser(tenantId, ident.userId)
}
