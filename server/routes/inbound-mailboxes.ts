// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { z } from 'zod'
import { partialWithoutDefaults } from '../lib/zod-update'
import { assertMailHost } from '../lib/outbound-url'
import { prisma } from '../lib/prisma'
import { decryptSecret, encryptSecret } from '../lib/secret-box'
import { auth, requireRoles, type AuthUser } from '../middleware/auth'
import { writeAuditLog } from '../services/audit'
import { pollMailbox, testMailboxConnection } from '../services/inbound-mail'
import { mailboxReplyAddress } from '../services/mail-reply'
import { isMailAddress } from '../domain/mail-address'
import type { AppEnv } from '../types'

export const inboundMailboxRoutes = new Hono<AppEnv>()

inboundMailboxRoutes.use('*', auth())
// 邮箱配置里带 IMAP 口令 —— 与 SSO / SMTP 凭据同一档，仅 OPS_ADMIN
inboundMailboxRoutes.use('*', requireRoles('OPS_ADMIN'))

const mailboxSchema = z.object({
  name: z.string().trim().min(1).max(120),
  host: z.string().trim().min(1).max(255),
  port: z.number().int().min(1).max(65535).default(993),
  secure: z.boolean().default(true),
  username: z.string().trim().min(1).max(255),
  password: z.string().min(1).max(500),
  folder: z.string().trim().min(1).max(120).default('INBOX'),
  templateId: z.string().trim().min(1).nullable().optional(),
  defaultPriority: z.enum(['P1', 'P2', 'P3', 'P4']).default('P3'),
  enabled: z.boolean().default(true),
  // 出站回信（services/mail-reply.ts）：对外评论发回原始发件人；Reply-To 指回本收件箱
  replyEnabled: z.boolean().default(true),
  // 与回信收件人同一条规则（domain/mail-address.ts），前端抽屉也用它
  replyToAddress: z.string().trim().refine(isMailAddress, '邮箱地址格式不正确').nullable().optional(),
  // 可信认证服务器标识（authserv-id，通常是收件 MTA 的主机名）：发件人认证只认它写的那条 Authentication-Results
  trustedAuthservId: z.string().trim().max(255).regex(/^[^\s;()]*$/).nullable().optional(),
})

/**
 * 出站脱敏：口令一律不回前端。
 *
 * 与 configs.ts 的 maskChannel 同一口径，但这里更狠 —— 那边掩码后还留首尾 4 位
 * 供人辨认是哪把 key，IMAP 口令没有「哪一把」的问题（一个邮箱就一个口令），
 * 留任何一位都是白送。前端表单留空即表示不改。
 */
function strip<T extends { password: string }>(item: T): Omit<T, 'password'> & { hasPassword: boolean } {
  const { password, ...rest } = item
  return { ...rest, hasPassword: !!password }
}

/** GET /api/inbound-mailboxes */
inboundMailboxRoutes.get('/', async (c) => {
  const tenantId = c.get('tenantId') as string
  const items = await prisma.inboundMailbox.findMany({
    where: { tenantId },
    orderBy: { createdAt: 'desc' },
  })
  return c.json({ success: true, data: items.map(strip) })
})

/** 模板可选；配了就必须属于本租户且可用，否则每封邮件都建出一张没套上模板的单 */
async function assertTemplate(templateId: string, tenantId: string) {
  const tpl = await prisma.ticketTemplate.findFirst({
    where: { id: templateId, tenantId, isActive: true },
    select: { id: true },
  })
  if (!tpl) throw new HTTPException(400, { message: '工单模板不存在或已停用' })
}

/**
 * 开着回信却推不出回信地址：客户点「回复」会回到发信渠道的地址，那个信箱没人轮询，回复就丢了。
 * 保存时拦下，与回信时的判定（mail-reply.ts mailboxReplyAddress）同一口径
 */
function assertReplyAddress(box: { replyEnabled: boolean; replyToAddress?: string | null; username: string }) {
  if (box.replyEnabled && !mailboxReplyAddress({ replyToAddress: box.replyToAddress ?? null, username: box.username })) {
    throw new HTTPException(400, {
      message: '开启邮件回复需要回信 Reply-To 地址：否则客户的回复不会回到收件箱。请填写 Reply-To，或把用户名设为收件箱的邮箱地址',
    })
  }
}

/** POST /api/inbound-mailboxes */
inboundMailboxRoutes.post('/', async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const body = mailboxSchema.parse(await c.req.json())
  await assertMailHost(body.host, 'IMAP', 'host')
  if (body.templateId) await assertTemplate(body.templateId, tenantId)
  assertReplyAddress(body)

  const item = await prisma.inboundMailbox.create({
    data: { tenantId, ...body, password: encryptSecret(body.password) },
  })

  writeAuditLog({
    tenantId, userId: user.userId, userName: user.name,
    type: 'CONFIG_CREATE', action: '创建收件邮箱',
    resourceType: 'InboundMailbox', resourceId: item.id, resourceName: item.name,
  })

  return c.json({ success: true, data: strip(item) }, 201)
})

/** PATCH /api/inbound-mailboxes/:id */
inboundMailboxRoutes.patch('/:id', async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const id = c.req.param('id')
  const body = partialWithoutDefaults(mailboxSchema).parse(await c.req.json())

  const existing = await prisma.inboundMailbox.findFirst({ where: { id, tenantId } })
  if (!existing) throw new HTTPException(404, { message: '收件邮箱不存在' })
  if (body.host !== undefined) await assertMailHost(body.host, 'IMAP', 'host')
  if (body.templateId) await assertTemplate(body.templateId, tenantId)
  // 按保存后的样子校验：只改用户名 / 只清空 Reply-To 也可能让回信失去回信地址
  assertReplyAddress({
    replyEnabled: body.replyEnabled ?? existing.replyEnabled,
    replyToAddress: body.replyToAddress !== undefined ? body.replyToAddress : existing.replyToAddress,
    username: body.username ?? existing.username,
  })

  // 口令字段留空 = 不改。前端拿不到原值（strip 不回传），不这样处理的话
  // 一次「只改端口」的保存就会把口令清空。
  const { password, ...rest } = body
  await prisma.inboundMailbox.updateMany({
    where: { id, tenantId },
    data: { ...rest, ...(password ? { password: encryptSecret(password) } : {}) },
  })
  const item = await prisma.inboundMailbox.findFirst({ where: { id, tenantId } })

  writeAuditLog({
    tenantId, userId: user.userId, userName: user.name,
    type: 'CONFIG_UPDATE', action: '更新收件邮箱',
    resourceType: 'InboundMailbox', resourceId: id, resourceName: existing.name,
  })

  return c.json({ success: true, data: item ? strip(item) : null })
})

/** DELETE /api/inbound-mailboxes/:id */
inboundMailboxRoutes.delete('/:id', async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const id = c.req.param('id')

  const existing = await prisma.inboundMailbox.findFirst({ where: { id, tenantId } })
  if (!existing) throw new HTTPException(404, { message: '收件邮箱不存在' })

  await prisma.inboundMailbox.deleteMany({ where: { id, tenantId } })

  writeAuditLog({
    tenantId, userId: user.userId, userName: user.name,
    type: 'CONFIG_DELETE', action: '删除收件邮箱',
    resourceType: 'InboundMailbox', resourceId: id, resourceName: existing.name,
  })

  return c.json({ success: true })
})

/**
 * POST /api/inbound-mailboxes/:id/test - 测试连接
 *
 * 只连、只读打开信箱，不动任何邮件。IMAP 配错（口令过期、端口给了 143 却勾了
 * secure、信箱名写成中文「收件箱」）的表现全是「一直没建单」，等下一轮轮询
 * 才看得见错，这里让人当场看到。
 */
inboundMailboxRoutes.post('/:id/test', async (c) => {
  const tenantId = c.get('tenantId') as string
  const id = c.req.param('id')

  const box = await prisma.inboundMailbox.findFirst({ where: { id, tenantId } })
  if (!box) throw new HTTPException(404, { message: '收件邮箱不存在' })
  await assertMailHost(box.host, 'IMAP', 'host')

  try {
    const result = await testMailboxConnection(
      {
        host: box.host,
        port: box.port,
        secure: box.secure,
        username: box.username,
        password: decryptSecret(box.password),
      },
      box.folder
    )
    return c.json({ success: true, data: result })
  } catch (err) {
    // 原始错误直出给管理员看（IMAP 的报错就是排错线索），但它来自服务端
    // 库的异常信息，不含口令 —— ImapFlow 的 logger 已关闭，见 services/inbound-mail.ts
    throw new HTTPException(400, {
      message: `邮箱连接失败: ${err instanceof Error ? err.message : String(err)}`,
    })
  }
})

/** POST /api/inbound-mailboxes/:id/poll - 立即拉取一次 */
inboundMailboxRoutes.post('/:id/poll', async (c) => {
  const tenantId = c.get('tenantId') as string
  const id = c.req.param('id')

  const box = await prisma.inboundMailbox.findFirst({ where: { id, tenantId } })
  if (!box) throw new HTTPException(404, { message: '收件邮箱不存在' })
  await assertMailHost(box.host, 'IMAP', 'host')
  if (!box.enabled) throw new HTTPException(400, { message: '收件邮箱已停用' })

  const stats = await pollMailbox(id, tenantId)
  return c.json({ success: true, data: stats })
})

/**
 * GET /api/inbound-mailboxes/:id/log - 最近的处理记录
 *
 * 「我发了邮件为什么没建单」只能靠这张表回答 —— 被忽略的信在这里带着 reason。
 */
inboundMailboxRoutes.get('/:id/log', async (c) => {
  const tenantId = c.get('tenantId') as string
  const id = c.req.param('id')

  const items = await prisma.processedInboundMail.findMany({
    where: { tenantId, mailboxId: id },
    orderBy: { createdAt: 'desc' },
    take: 50,
  })
  return c.json({ success: true, data: items })
})
