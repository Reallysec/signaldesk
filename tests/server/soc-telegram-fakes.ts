// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/* eslint-disable @typescript-eslint/no-explicit-any -- 假 Prisma / Hono 上下文只实现用到的形状 */
/**
 * soc-telegram*.test.ts 共用的假 Prisma / 假 Redis / 假 Telegram。
 * 只实现被测代码用到的那一小撮查询形状，不追求通用。
 */
import { vi } from 'vitest'

type Row = Record<string, any>

function matches(row: Row, where: Row | undefined): boolean {
  if (!where) return true
  for (const [k, cond] of Object.entries(where)) {
    if (k === 'NOT') {
      if (matches(row, cond)) return false
      continue
    }
    const v = row[k]
    // 与 Prisma 一致：where { x: null } 匹配没写过这一列（undefined）的行
    if (cond === null) {
      if (v !== null && v !== undefined) return false
      continue
    }
    // 布尔列在库里带默认 false（如 ChatThread.notifiedClosedSilent）：假库建行时不补默认值，没写过就按 false 匹配
    if (cond === false && v === undefined) continue
    if (cond && typeof cond === 'object' && !Array.isArray(cond) && !(cond instanceof Date)) {
      if ('not' in cond) {
        if (cond.not === null ? v === null || v === undefined : v === cond.not) return false
        continue
      }
      if ('has' in cond) {
        if (!Array.isArray(v) || !v.includes(cond.has)) return false
        continue
      }
      // 复合唯一键（tenantId_channelType_externalUserId）
      if (!matches(row, cond)) return false
      continue
    }
    if (v !== cond) return false
  }
  return true
}

function pick(row: Row, select?: Row): Row {
  if (!select) return { ...row }
  const out: Row = {}
  for (const k of Object.keys(select)) out[k] = row[k]
  return out
}

let seq = 0
function table(name: string) {
  const rows: Row[] = []
  return {
    rows,
    findMany: vi.fn(async (args: Row = {}) => {
      let list = rows.filter((r) => matches(r, args.where))
      if (args.orderBy?.createdAt) {
        list = [...list].sort((a, b) => (a.createdAt?.getTime?.() ?? 0) - (b.createdAt?.getTime?.() ?? 0))
      }
      return list.map((r) => pick(r, args.select))
    }),
    findFirst: vi.fn(async (args: Row = {}) => {
      const r = rows.find((x) => matches(x, args.where))
      return r ? pick(r, args.select) : null
    }),
    findUnique: vi.fn(async (args: Row = {}) => {
      const r = rows.find((x) => matches(x, args.where))
      return r ? pick(r, args.select) : null
    }),
    create: vi.fn(async ({ data }: Row) => {
      const r = { id: `${name}-${++seq}`, createdAt: new Date(Date.now() + seq), closedAt: null, ...data }
      rows.push(r)
      return r
    }),
    updateMany: vi.fn(async ({ where, data }: Row) => {
      const hit = rows.filter((r) => matches(r, where))
      hit.forEach((r) => Object.assign(r, data))
      return { count: hit.length }
    }),
    deleteMany: vi.fn(async ({ where }: Row) => {
      let count = 0
      for (let i = rows.length - 1; i >= 0; i--) {
        if (matches(rows[i], where)) {
          rows.splice(i, 1)
          count++
        }
      }
      return { count }
    }),
    /** 只实现 _sum（告警累计次数用） */
    aggregate: vi.fn(async ({ where, _sum }: Row) => {
      const hit = rows.filter((r) => matches(r, where))
      const sum: Row = {}
      for (const k of Object.keys(_sum ?? {})) sum[k] = hit.length ? hit.reduce((n, r) => n + (r[k] ?? 0), 0) : null
      return { _sum: sum }
    }),
    upsert: vi.fn(async ({ where, create, update }: Row) => {
      const r = rows.find((x) => matches(x, where))
      if (r) {
        Object.assign(r, update)
        return r
      }
      const n = { id: `${name}-${++seq}`, createdAt: new Date(), ...create }
      rows.push(n)
      return n
    }),
  }
}

export const db = {
  notificationChannel: table('ch'),
  ticket: table('tk'),
  alert: table('al'),
  chatThread: table('th'),
  chatIdentity: table('id'),
  user: table('u'),
  tenant: table('t'),
  auditLog: table('audit'),
  aiInvestigation: table('inv'),
  $transaction: vi.fn(async (ops: Promise<unknown>[]) => Promise.all(ops)),
}

export function resetDb() {
  for (const t of Object.values(db)) {
    if (t && typeof t === 'object' && 'rows' in t) (t as { rows: Row[] }).rows.length = 0
  }
}

// ================================================================
// 假 Redis（只认被测代码用到的命令；TTL 按 now() 判定，测试可拨钟）
// ================================================================

export const clock = { now: () => Date.now() }

const store = new Map<string, { v: string; exp: number | null }>()

function live(key: string) {
  const e = store.get(key)
  if (!e) return null
  if (e.exp !== null && e.exp <= clock.now()) {
    store.delete(key)
    return null
  }
  return e
}

export const redis = {
  store,
  get: vi.fn(async (k: string) => live(k)?.v ?? null),
  set: vi.fn(async (k: string, v: string, ...args: (string | number)[]) => {
    let exp: number | null = null
    let nx = false
    for (let i = 0; i < args.length; i++) {
      const a = String(args[i]).toUpperCase()
      if (a === 'EX') exp = clock.now() + Number(args[++i]) * 1000
      else if (a === 'PX') exp = clock.now() + Number(args[++i])
      else if (a === 'NX') nx = true
    }
    if (nx && live(k)) return null
    store.set(k, { v, exp })
    return 'OK'
  }),
  getdel: vi.fn(async (k: string) => {
    const e = live(k)
    store.delete(k)
    return e?.v ?? null
  }),
  del: vi.fn(async (k: string) => (store.delete(k) ? 1 : 0)),
  incr: vi.fn(async (k: string) => {
    const e = live(k)
    const n = (e ? Number(e.v) : 0) + 1
    store.set(k, { v: String(n), exp: e?.exp ?? null })
    return n
  }),
  expire: vi.fn(async (k: string, sec: number) => {
    const e = live(k)
    if (!e) return 0
    e.exp = clock.now() + sec * 1000
    return 1
  }),
  eval: vi.fn(async (script: string, _n: number, key: string, owner: string, ttl?: string) => {
    const e = live(key)
    if (!e || e.v !== owner) return 0
    if (script.includes('pexpire')) {
      e.exp = clock.now() + Number(ttl)
      return 1
    }
    store.delete(key)
    return 1
  }),
}

// ================================================================
// 假 Telegram：按方法名排队响应，记录每次调用
// ================================================================

export interface TgCall {
  token: string
  method: string
  params: Record<string, any>
}

export const tg = {
  calls: [] as TgCall[],
  queued: new Map<string, Array<{ status?: number; body: unknown } | Error>>(),
  /** 给某个方法排一个响应；没排的方法返回 ok + 默认 result */
  queue(method: string, resp: { status?: number; body: unknown } | Error) {
    const list = this.queued.get(method) ?? []
    list.push(resp)
    this.queued.set(method, list)
  },
  reset() {
    this.calls.length = 0
    this.queued.clear()
  },
  of(method: string) {
    return this.calls.filter((c) => c.method === method)
  },
}

let msgSeq = 1000
export const fakeFetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
  const m = /\/bot([^/]+)\/(\w+)$/.exec(String(url))
  if (!m) throw new Error('unexpected url')
  const [, token, method] = m
  const params = init?.body ? JSON.parse(String(init.body)) : {}
  tg.calls.push({ token, method, params })
  const next = tg.queued.get(method)?.shift()
  if (next instanceof Error) throw next
  if (next) return new Response(JSON.stringify(next.body), { status: next.status ?? 200 })
  const result =
    method === 'sendMessage'
      ? { message_id: ++msgSeq, chat: { id: Number(params.chat_id), type: 'supergroup' } }
      : method === 'createForumTopic'
        ? { message_thread_id: 77, name: params.name }
        : method === 'getMe'
          ? { id: 1, is_bot: true, username: 'SignalDeskBot' }
          : method === 'getUpdates'
            ? []
            : true
  return new Response(JSON.stringify({ ok: true, result }), { status: 200 })
})

export const TOKEN = '123456789:AAEhBOweik6ad9r_QXMENQjcrKbJ6ZsMgx0'
export const TOKEN_B = '987654321:BBEhBOweik6ad9r_QXMENQjcrKbJ6ZsMgx9'
