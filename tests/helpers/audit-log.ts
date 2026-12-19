// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 测试清理专用：删掉测试租户的审计记录。
 *
 * AuditLog 在库里是只追加的（触发器拒绝 DELETE，见迁移 20261023000010_audit_hash_chain_triggers），
 * 测试收尾又必须删掉测试租户才能删租户本身。这里在单个事务里临时把
 * session_replication_role 设为 replica 关掉触发器 —— 这要求超级用户（测试库/CI 的
 * signaldesk 用户就是），生产应用账号不该有这个权限，所以这不是产品里的旁路。
 */
import type { Prisma, PrismaClient } from '@prisma/client'

export async function purgeAuditLogs(prisma: PrismaClient, where: Prisma.AuditLogWhereInput): Promise<void> {
  await prisma.$transaction([
    prisma.$executeRawUnsafe('SET LOCAL session_replication_role = replica'),
    prisma.auditLog.deleteMany({ where }),
  ])
}
