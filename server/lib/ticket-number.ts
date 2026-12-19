// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { prisma } from './prisma'

/**
 * 生成工单编号 `TKT-YYYYMM-NNNNNN`。
 *
 * 靠 PostgreSQL 的 `INSERT ... ON CONFLICT DO UPDATE ... RETURNING` 拿一个租户+月份
 * 维度的原子自增序号 —— 单条语句内完成，天然免疫并发。
 *
 * 踩过的坑（why 这个文件存在）：
 *
 * 1. 原实现漏写了 `updatedAt`。Prisma 的 `@updatedAt` 只在 Prisma Client 层面填值，
 *    **不会**在数据库上建默认值，所以这条 raw INSERT 每次都撞 NOT NULL（23502），
 *    从来没成功过 —— TicketCounter 表始终是空的。
 *
 * 2. 更糟的是失败被 `.catch()` 静默吞掉，回落到 `count(ticket) + 1`。那既不原子，
 *    也不正确（软删的工单仍计入）。实测 20 个并发建单：3 个成功，**17 个 500**
 *    ——它们算出同一个序号，撞上 ticketNumber 的唯一约束。SIEM 告警风暴走的是
 *    同一条建单路径，等于告警一多就大面积丢单。
 *
 * 所以这里既补上 `updatedAt`，也去掉那个「静默降级成错误算法」的兜底：
 * 序号拿不到就应该报错，而不是伪造一个必然冲突的值。
 *
 * tickets.ts 与 alerts.ts 各自抄过一份，现在收口到这里，避免只修一处。
 */
export async function generateTicketNumber(tenantId: string): Promise<string> {
  const now = new Date()
  const dateStr = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}`

  // 计数器行首次创建时不能从 1 起：既有部署里已经有一批用旧算法生成的编号，
  // 从 1 开始会一路撞上它们的唯一约束（实测 40 并发有 5 个因此 500）。
  // 初始值取「该租户该月已有编号的最大序号 + 1」，与历史数据无缝接续。
  // 这个子查询只在每个租户每月的第一次建单时执行一次。
  //
  // 正则一律用 [0-9] 而不是 \d：这段 SQL 写在 JS 模板字面量里，`\d` 会被 JS
  // 当作无效转义直接吃成 `d`，PostgreSQL 收到的就成了匹配字母 d 的正则 ——
  // 回填静默取到 0，编号从 1 重来，照样撞历史数据。
  const result = await prisma.$queryRaw<Array<{ next_val: number }>>`
    INSERT INTO "TicketCounter" ("tenantId", "dateStr", "seq", "createdAt", "updatedAt")
    VALUES (
      ${tenantId},
      ${dateStr},
      COALESCE((
        SELECT MAX(CAST(substring("ticketNumber" from '[0-9]+$') AS INTEGER))
        FROM "Ticket"
        WHERE "tenantId" = ${tenantId}
          AND "ticketNumber" LIKE ${'TKT-' + dateStr + '-%'}
          AND "ticketNumber" ~ '^TKT-[0-9]{6}-[0-9]+$'
      ), 0) + 1,
      NOW(), NOW()
    )
    ON CONFLICT ("tenantId", "dateStr")
    DO UPDATE SET "seq" = "TicketCounter"."seq" + 1, "updatedAt" = NOW()
    RETURNING "seq" as next_val
  `

  const seq = Number(result[0].next_val)
  return `TKT-${dateStr}-${String(seq).padStart(6, '0')}`
}


/**
 * 问题 / 变更的编号（PRB-YYYYMM-NNNNNN、CHG-YYYYMM-NNNNNN）。
 *
 * why 复用 TicketCounter 而不是各建一张计数表：需要的正是这里已经调对的那套
 * 「单条 INSERT ... ON CONFLICT DO UPDATE RETURNING」原子自增 —— 上面那段注释
 * 记录的三个坑（漏 updatedAt、静默降级、正则被 JS 吃掉转义）不该再踩第二遍。
 * 计数键用 `PRB-YYYYMM` / `CHG-YYYYMM`，与工单的 `YYYYMM` 天然不冲突。
 *
 * why 不做历史回填：这两张表是本次新建的，不存在用旧算法生成过的编号，
 * 从 1 起没有撞唯一约束的风险（工单那边必须回填是因为有存量数据）。
 */
export async function generateEntityNumber(
  tenantId: string,
  prefix: 'PRB' | 'CHG'
): Promise<string> {
  const now = new Date()
  const dateStr = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}`
  const counterKey = `${prefix}-${dateStr}`

  const result = await prisma.$queryRaw<Array<{ next_val: number }>>`
    INSERT INTO "TicketCounter" ("tenantId", "dateStr", "seq", "createdAt", "updatedAt")
    VALUES (${tenantId}, ${counterKey}, 1, NOW(), NOW())
    ON CONFLICT ("tenantId", "dateStr")
    DO UPDATE SET "seq" = "TicketCounter"."seq" + 1, "updatedAt" = NOW()
    RETURNING "seq" as next_val
  `

  const seq = Number(result[0].next_val)
  return `${prefix}-${dateStr}-${String(seq).padStart(6, '0')}`
}
