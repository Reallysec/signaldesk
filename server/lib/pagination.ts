// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { z } from 'zod'

/**
 * 列表分页参数的统一解析。
 *
 * why 要收口成一处：各路由原本各写一遍 `z.string().default('1').transform(Number)`，
 * 于是同一批 bug 复制了 7 份：
 *   - `?limit=abc` → Number('abc') = NaN → Prisma 收到 NaN 直接抛 → **500**
 *   - `?page=0` / `?page=-1` → skip 为负 → Prisma 抛 → **500**
 *   - `?limit=1000000` → 无上限，一次查询把整张表拉进内存
 * 未认证/低权用户都能随手打出 500，limit 无上限还是现成的放大式 DoS。
 *
 * 这里选择**钳制**而不是报错：分页参数属于「显示偏好」，客户端传歪了应该给出
 * 一个合理的页面，而不是让整个列表页崩掉。真正需要拒绝的非法输入（负数金额、
 * 非法状态值）另有各自的校验，不适用这条。
 */

const MAX_LIMIT = 200

function clampInt(raw: unknown, fallback: number, min: number, max: number): number {
  const n = Number(raw)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, Math.trunc(n)))
}

/** 页码：>= 1，非法值回落到 1 */
export const pageQuery = z
  .string()
  .optional()
  .transform((v) => clampInt(v, 1, 1, Number.MAX_SAFE_INTEGER))

/** 每页条数：钳制到 [1, max]，非法值回落到 def */
export function limitQuery(def = 25, max = MAX_LIMIT) {
  return z
    .string()
    .optional()
    .transform((v) => clampInt(v, def, 1, max))
}

/** page/limit → Prisma 的 skip/take */
export function toSkipTake(page: number, limit: number) {
  return { skip: (page - 1) * limit, take: limit }
}
