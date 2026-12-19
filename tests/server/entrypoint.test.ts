// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 容器入口的迁移自动恢复（docker/entrypoint.mjs）与 1.2.0 起迁移文件的锁约束。
 *
 * why 守卫迁移文件：大表上的 DDL 只要排在 pg_dump / 长事务后面就会无限等待，并把后续业务读写堵在锁队列里；
 * 在加列的同一事务里建普通索引，会把 ACCESS EXCLUSIVE 一直持有到建完。1.2.0 发版前的迁移演练实测过这两种情况。
 */
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
// @ts-expect-error 纯 JS 入口脚本，无类型声明
import {
  backoffMs,
  concurrentIndexName,
  describeBlocker,
  isLockTimeout,
  recoveryFor,
  waitForBackup,
  withinRetryBudget,
} from '../../docker/entrypoint.mjs'

const MIGRATIONS = path.resolve(__dirname, '../../prisma/migrations')
// 1.1.2 是最后一个发到客户的版本，其最新迁移是 20260915000001_drop_siem；之后的都受下面的约束
const SINCE_112 = readdirSync(MIGRATIONS).filter((d) => /^\d{14}_/.test(d) && d > '20260915000001_drop_siem').sort()
const sqlOf = (d: string) => readFileSync(path.join(MIGRATIONS, d, 'migration.sql'), 'utf8').replace(/\r\n/g, '\n')

const LOCK_LOG = `A migration failed to apply.\n\nMigration name: 20261021000002_alert_siem_refs\n\nDatabase error code: 55P03\n\nDatabase error:\nERROR: canceling statement due to lock timeout`

describe('isLockTimeout', () => {
  it('认 prisma 记下的 55P03 与 PG 原文', () => {
    expect(isLockTimeout(LOCK_LOG)).toBe(true)
    expect(isLockTimeout('ERROR: canceling statement due to lock timeout')).toBe(true)
  })
  it('其他错误、空日志不算', () => {
    expect(isLockTimeout('Database error code: 42P07\nERROR: relation "X" already exists')).toBe(false)
    expect(isLockTimeout(null)).toBe(false)
    expect(isLockTimeout('')).toBe(false)
  })
})

describe('concurrentIndexName', () => {
  it('单条 CONCURRENTLY IF NOT EXISTS（可带注释）返回索引名', () => {
    expect(concurrentIndexName('-- 说明\nCREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "A_b_key" ON "A"("b");\n')).toBe('A_b_key')
    expect(concurrentIndexName('CREATE INDEX CONCURRENTLY IF NOT EXISTS "A_b_idx" ON "A"("b")')).toBe('A_b_idx')
  })
  it('多语句、不带 IF NOT EXISTS、普通建索引都不算（不能当成可重入）', () => {
    expect(concurrentIndexName('CREATE INDEX CONCURRENTLY IF NOT EXISTS "A_b_idx" ON "A"("b"); DROP TABLE "X";')).toBeNull()
    expect(concurrentIndexName('CREATE INDEX CONCURRENTLY "A_b_idx" ON "A"("b");')).toBeNull()
    expect(concurrentIndexName('CREATE INDEX "A_b_idx" ON "A"("b");')).toBeNull()
  })
})

describe('recoveryFor', () => {
  const cic = 'CREATE INDEX CONCURRENTLY IF NOT EXISTS "A_b_idx" ON "A"("b");'
  it('建索引单语句文件：不论什么原因失败都删残留后重跑', () => {
    expect(recoveryFor({ logs: null, sql: cic })).toEqual({ action: 'rebuild-index', index: 'A_b_idx' })
    expect(recoveryFor({ logs: 'terminating connection due to administrator command', sql: cic }).action).toBe('rebuild-index')
  })
  it('事务型文件只有锁等待超时才重跑', () => {
    expect(recoveryFor({ logs: LOCK_LOG, sql: 'SET LOCAL lock_timeout = \'5s\';\nALTER TABLE "A" ADD COLUMN "c" INT;' })).toEqual({ action: 'retry' })
    expect(recoveryFor({ logs: 'Database error code: 23505', sql: 'ALTER TABLE "A" ADD COLUMN "c" INT;' })).toEqual({ action: 'fail' })
  })
  it('进程被杀、没有日志的事务型失败不碰：不知道它是否已提交', () => {
    expect(recoveryFor({ logs: null, sql: 'ALTER TABLE "A" ADD COLUMN "c" INT;' })).toEqual({ action: 'fail' })
    expect(recoveryFor({ logs: LOCK_LOG, sql: null })).toEqual({ action: 'retry' })
  })
})

describe('backoffMs / describeBlocker', () => {
  it('5s 起翻倍，封顶 30s', () => {
    expect([1, 2, 3, 4, 5].map(backoffMs)).toEqual([5000, 10000, 20000, 30000, 30000])
  })
  it('不输出 query 文本', () => {
    const line = describeBlocker({ pid: 7, usename: 'signaldesk', application_name: 'pg_dump', state: 'active', xact_secs: 42, query: 'SELECT secret' })
    expect(line).toContain('app=pg_dump')
    expect(line).toContain('42s')
    expect(line).not.toContain('secret')
  })
})

describe('withinRetryBudget', () => {
  it('已用 + 下一次退避不超过预算才重试', () => {
    expect(withinRetryBudget({ elapsedMs: 90_000, waitMs: 30_000, budgetMs: 125_000 })).toBe(true)
    expect(withinRetryBudget({ elapsedMs: 100_000, waitMs: 30_000, budgetMs: 125_000 })).toBe(false)
  })
})

describe('waitForBackup', () => {
  // 假时钟：sleep 推进时间，不真等
  function fakeClock() {
    let t = 0
    return { now: () => t, sleep: async (ms: number) => { t += ms } }
  }

  it('没有 pg_dump：立即放行，不 sleep', async () => {
    const c = fakeClock()
    const logs: string[] = []
    const r = await waitForBackup({ listDumps: async () => [], ...c, limitMs: 1_800_000, log: (m: string) => logs.push(m) })
    expect(r).toBe('clear')
    expect(c.now()).toBe(0)
    expect(logs).toEqual([])
  })

  it('pg_dump 运行中：轮询到它结束再放行，日志说明在等备份', async () => {
    const c = fakeClock()
    const logs: string[] = []
    let calls = 0
    const listDumps = async () => (++calls <= 4 ? [{ pid: 42, secs: 30 }] : [])
    const r = await waitForBackup({ listDumps, ...c, limitMs: 1_800_000, pollMs: 5_000, log: (m: string) => logs.push(m) })
    expect(r).toBe('clear')
    expect(calls).toBe(5)
    expect(c.now()).toBe(20_000)
    expect(logs).toHaveLength(1) // 每 60s 才打一次
    expect(logs[0]).toMatch(/pg_dump.*pid=42/)
  })

  it('每 60 秒重复一次进度日志', async () => {
    const c = fakeClock()
    const logs: string[] = []
    let calls = 0
    const listDumps = async () => (++calls <= 30 ? [{ pid: 1, secs: 1 }] : []) // 约 150s
    await waitForBackup({ listDumps, ...c, limitMs: 1_800_000, pollMs: 5_000, log: (m: string) => logs.push(m) })
    expect(logs).toHaveLength(3) // 0s、60s、120s
  })

  it('超过上限：不再等，照常开始迁移', async () => {
    const c = fakeClock()
    const logs: string[] = []
    const r = await waitForBackup({ listDumps: async () => [{ pid: 7, secs: 9999 }], ...c, limitMs: 30_000, pollMs: 5_000, log: (m: string) => logs.push(m) })
    expect(r).toBe('timeout')
    expect(c.now()).toBe(30_000)
    expect(logs.at(-1)).toMatch(/上限/)
  })

  it('上限为 0（合计预算已用完）：有 pg_dump 也立即返回', async () => {
    const c = fakeClock()
    const r = await waitForBackup({ listDumps: async () => [{ pid: 7 }], ...c, limitMs: 0, log: () => {} })
    expect(r).toBe('timeout')
    expect(c.now()).toBe(0)
  })
})

describe('1.2.0 起的迁移文件（守卫）', () => {
  it('有待检查的迁移', () => {
    expect(SINCE_112.length).toBeGreaterThanOrEqual(16)
  })

  for (const d of SINCE_112) {
    it(`${d}：要么单条 CONCURRENTLY 建索引，要么带 lock_timeout 且不在大表上建普通索引`, () => {
      const sql = sqlOf(d)
      if (/^\s*CREATE\s+(UNIQUE\s+)?INDEX\s+CONCURRENTLY/im.test(sql.replace(/--[^\n]*/g, ''))) {
        // CONCURRENTLY 不能在事务里：只有单语句文件 prisma 才不包事务
        expect(concurrentIndexName(sql)).not.toBeNull()
        return
      }
      expect(sql).toMatch(/^SET LOCAL lock_timeout = '2s';$/m)
      expect(sql).not.toMatch(/^\s*SET lock_timeout/im) // 会话级 SET 会漏到后面的 CONCURRENTLY 文件
      expect(sql).not.toMatch(/CREATE\s+(UNIQUE\s+)?INDEX[^;]*\bON\s+(public\.)?"(Alert|Ticket|AuditLog|User)"\s*\(/i)
    })
  }

  it('审计链：加列 → CONCURRENTLY 唯一索引 → 函数与触发器，顺序不能乱', () => {
    const cols = '20261022000004_audit_hash_chain'
    const index = '20261023000008_audit_log_seq_index'
    const triggers = '20261023000010_audit_hash_chain_triggers'
    // 没有 (tenantId, seq) 索引时，插入触发器找链尾要全表扫
    expect(SINCE_112.indexOf(cols)).toBeLessThan(SINCE_112.indexOf(index))
    expect(SINCE_112.indexOf(index)).toBeLessThan(SINCE_112.indexOf(triggers))
    const colSql = sqlOf(cols).replace(/--[^\n]*/g, '')
    expect(colSql).toMatch(/ADD COLUMN IF NOT EXISTS "seq" INTEGER/)
    expect(colSql).not.toMatch(/CREATE TRIGGER|CREATE (OR REPLACE )?FUNCTION|CREATE TABLE/i)
    expect(concurrentIndexName(sqlOf(index))).toBe('AuditLog_tenantId_seq_key')
    expect(sqlOf('20261023000009_audit_log_user_fk_restrict')).toMatch(/confdeltype = 'r'/)
  })

  it('审计链触发器文件对应用过旧版 1.2.0 迁移的库幂等', () => {
    const sql = sqlOf('20261023000010_audit_hash_chain_triggers').replace(/--[^\n]*/g, '')
    expect(sql).not.toMatch(/CREATE FUNCTION/) // 只许 CREATE OR REPLACE
    expect(sql).not.toMatch(/^CREATE TABLE public/m) // 顶层建表只许 IF NOT EXISTS，状态表包在存在性判断里
    const triggerCount = (sql.match(/CREATE TRIGGER/g) ?? []).length
    const guardedCount = (sql.match(/IF NOT EXISTS \(SELECT 1 FROM pg_catalog\.pg_trigger/g) ?? []).length
    expect(triggerCount).toBe(9)
    expect(guardedCount).toBe(triggerCount)
    expect(sql).toMatch(/to_regclass\('public\."AuditChainState"'\) IS NULL/)
  })
})
