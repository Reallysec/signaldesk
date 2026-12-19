// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * NUL（\u0000）字符的检测与剥除。
 *
 * why 单独处理：PostgreSQL 的 text / jsonb 都存不了 NUL —— 带着它查询或写入直接报
 * 22021（invalid byte sequence）/ 22P05（jsonb 的 \u0000），Prisma 抛成未知错误，原先一律 500。
 * 管理端请求里出现 NUL 只可能是坏输入，拒成 400（middleware/reject-nul-bytes.ts）；
 * 外部 SIEM 推来的告警报文里出现 NUL 则剥掉继续入库 —— 不能因为一个字符丢客户告警。
 * 非 HTTP 的写库入口（邮件建单、SIEM 回写结果、AI 输出、外部 API 返回）同样在落库前剥掉。
 *
 * 只深入数组与普通对象：Date、Prisma.DbNull、Decimal、Buffer 等类实例原样保留 ——
 * 可以直接包住整个 Prisma data 对象，不会把 Date 变成 {}。
 */

export const NUL_BYTE_MESSAGE = '请求包含非法的空字符（NUL）'
/** 数据库兜底时用：分不清 NUL 来自请求本身还是处理中读到的外部数据 */
export const NUL_BYTE_DB_MESSAGE = '请求或数据包含非法的空字符（NUL）'

const NUL = '\u0000'

function isPlainObject(v: unknown): v is Record<string, unknown> {
  if (!v || typeof v !== 'object') return false
  const proto = Object.getPrototypeOf(v)
  return proto === Object.prototype || proto === null
}

/*
 * 两个函数都用显式栈，不递归、也不 push(...arr)：外部报文的嵌套深度与数组长度都不受我们控制，
 * 递归 1 万层或展开 20 万个元素当参数都会抛 RangeError —— 在告警入站路径上那就是丢告警。
 */

/** 任意深度的字符串（含对象键）里有没有 NUL */
export function containsNul(value: unknown): boolean {
  const stack: unknown[] = [value]
  while (stack.length) {
    const v = stack.pop()
    if (typeof v === 'string') {
      if (v.includes(NUL)) return true
    } else if (Array.isArray(v)) {
      for (const child of v) stack.push(child)
    } else if (isPlainObject(v)) {
      for (const [k, child] of Object.entries(v)) {
        if (k.includes(NUL)) return true
        stack.push(child)
      }
    }
  }
  return false
}

/** 返回去掉所有 NUL 的副本（字符串值与对象键都剥）；不含 NUL 时原样返回同一个引用 */
export function stripNul<T>(value: T): T {
  if (!containsNul(value)) return value
  return strip(value) as T
}

const dropNul = (s: string) => s.split(NUL).join('')

/**
 * 给拷贝出的对象写键。JSON.parse 会把报文里的 "__proto__" 当普通自有键，直接 obj[k] = v 却会改原型 ——
 * 那个字段就从数据里消失了，后面的代码还会读到被注入的原型属性。用 defineProperty 写成自有属性。
 */
export function setOwn(obj: Record<string, unknown>, key: string, value: unknown): void {
  if (key === '__proto__') Object.defineProperty(obj, key, { value, enumerable: true, writable: true, configurable: true })
  else obj[key] = value
}

/** 深拷贝并剥 NUL：每个容器先建空壳挂到父节点上，再入栈稍后填充 */
function strip(root: unknown): unknown {
  const pending: Array<[source: unknown[] | Record<string, unknown>, target: unknown[] | Record<string, unknown>]> = []
  const copy = (v: unknown): unknown => {
    if (typeof v === 'string') return dropNul(v)
    if (Array.isArray(v)) {
      const out: unknown[] = new Array(v.length)
      pending.push([v, out])
      return out
    }
    if (isPlainObject(v)) {
      const out: Record<string, unknown> = Object.getPrototypeOf(v) === null ? Object.create(null) : {}
      pending.push([v, out])
      return out
    }
    return v
  }
  const result = copy(root)
  while (pending.length) {
    const [source, target] = pending.pop()!
    if (Array.isArray(source)) {
      const arr = target as unknown[]
      for (let i = 0; i < source.length; i++) arr[i] = copy(source[i])
    } else {
      const obj = target as Record<string, unknown>
      for (const [k, child] of Object.entries(source)) setOwn(obj, dropNul(k), copy(child))
    }
  }
  return result
}

/**
 * Prisma 抛出的「数据库存不了 NUL」错误：22021（text）/ 22P05（jsonb 的 \u0000）。
 * 兜底用：入口中间件没覆盖到的输入（multipart 字段、请求头……）落库时被数据库拒掉，按 400 回。
 */
export function isNulByteDbError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false
  const e = err as { name?: string; message?: string; meta?: { code?: unknown } }
  if (!e.name?.startsWith('PrismaClient')) return false
  const code = e.meta?.code
  if (code === '22021' || code === '22P05') return true
  return /code: "22021"|code: "22P05"|Code: `22021`|Code: `22P05`/.test(e.message ?? '')
}
