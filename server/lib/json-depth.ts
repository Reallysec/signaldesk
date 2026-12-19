// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 把 JSON 值的嵌套深度截到上限：超过的子树换成一句说明。
 *
 * why：告警入站后报文要 JSON.stringify（通用格式没描述时拿整份报文当描述）、要作为 rawPayload
 * 写库，这些都是递归实现，几千层嵌套就抛 RangeError —— 一份畸形报文直接 500，来源重试也一样，
 * 等于丢告警。真实 SIEM 报文不过十来层，截掉的只是异常的深层部分，告警本身照常入库。
 * 遍历用显式栈，不递归。
 */

import { setOwn } from './nul-bytes'

export const MAX_PAYLOAD_DEPTH = 64
export const DEPTH_TRUNCATED = `[已截断：嵌套超过 ${MAX_PAYLOAD_DEPTH} 层]`

type Container = unknown[] | Record<string, unknown>

function isContainer(v: unknown): v is Container {
  if (Array.isArray(v)) return true
  if (!v || typeof v !== 'object') return false
  const proto = Object.getPrototypeOf(v)
  return proto === Object.prototype || proto === null
}

function exceeds(value: unknown, max: number): boolean {
  const stack: Array<[unknown, number]> = [[value, 0]]
  while (stack.length) {
    const [v, depth] = stack.pop()!
    if (!isContainer(v)) continue
    if (depth >= max) return true
    for (const child of Array.isArray(v) ? v : Object.values(v)) stack.push([child, depth + 1])
  }
  return false
}

/** 深度在上限内时原样返回同一个引用；超了返回截断后的副本 */
export function capDepth<T>(value: T, max = MAX_PAYLOAD_DEPTH): T {
  if (!exceeds(value, max)) return value
  const pending: Array<[source: Container, target: Container, depth: number]> = []
  const copy = (v: unknown, depth: number): unknown => {
    if (!isContainer(v)) return v
    if (depth >= max) return DEPTH_TRUNCATED
    const out: Container = Array.isArray(v) ? new Array(v.length) : {}
    pending.push([v, out, depth])
    return out
  }
  const result = copy(value, 0)
  while (pending.length) {
    const [source, target, depth] = pending.pop()!
    if (Array.isArray(source)) {
      for (let i = 0; i < source.length; i++) (target as unknown[])[i] = copy(source[i], depth + 1)
    } else {
      for (const [k, child] of Object.entries(source)) setOwn(target as Record<string, unknown>, k, copy(child, depth + 1))
    }
  }
  return result as T
}
