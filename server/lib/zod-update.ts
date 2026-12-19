// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { z } from 'zod'

type WithoutDefault<T> = T extends z.ZodDefault<infer I> ? I : T extends z.ZodPrefault<infer I> ? I : T

/**
 * 局部更新（PATCH）用的 schema：所有字段可选，且**去掉顶层字段的 .default() / .prefault()**。
 *
 * why：Zod 4 的 .partial() 不会摘掉默认值 —— 字段没传时照样填默认，一次只改名称的 PATCH
 * 就会把 enabled 重置成 true、timezone 重置成实例时区、isDefault 重置成 false（联调 D6：
 * 停用的维护窗口一改名就重新启用并开始压告警）。用这个代替 create schema 的 .partial()。
 *
 * 只处理顶层字段：嵌套对象整块替换，传了就按完整对象解析、内部默认值照常生效；
 * 要支持嵌套对象的局部更新，调用方自己 .extend 覆盖（见 configs.ts aiUpdateSchema）。
 *
 * 两种写法处理不了，直接抛错（模块加载时就炸，而不是悄悄留下默认值）：
 *  - 默认值那层带了校验（.default().refine()）：剥掉默认值会连校验一起丢；
 *  - 默认值被 optional / nullable 包着（.default().optional()）：外层不是 ZodDefault，剥不到。
 * 遇到时把字段改写成 .refine().default() / .optional().default() 这类默认值在最外层的形式。
 */
export function partialWithoutDefaults<T extends z.ZodObject>(
  schema: T
): z.ZodObject<{ [K in keyof T['shape']]: z.ZodOptional<WithoutDefault<T['shape'][K]>> }> {
  const overrides: Record<string, z.ZodType> = {}
  for (const [key, field] of Object.entries(schema.shape as Record<string, z.ZodType>)) {
    let inner: z.ZodType = field
    while (inner instanceof z.ZodDefault || inner instanceof z.ZodPrefault) {
      if (inner._zod.def.checks?.length) {
        throw new Error(`partialWithoutDefaults: 字段 ${key} 的默认值那层带校验，剥掉默认值会丢校验`)
      }
      inner = inner.unwrap() as z.ZodType
    }
    if (hasWrappedDefault(inner)) {
      throw new Error(`partialWithoutDefaults: 字段 ${key} 的默认值被 optional / nullable 包着，剥不到`)
    }
    if (inner !== field) overrides[key] = inner.optional()
  }
  return schema.partial().extend(overrides) as never
}

/** optional / nullable 里面还藏着默认值 */
function hasWrappedDefault(t: z.ZodType): boolean {
  let cur: z.ZodType = t
  while (cur instanceof z.ZodOptional || cur instanceof z.ZodNullable) {
    cur = cur.unwrap() as z.ZodType
    if (cur instanceof z.ZodDefault || cur instanceof z.ZodPrefault) return true
  }
  return false
}
