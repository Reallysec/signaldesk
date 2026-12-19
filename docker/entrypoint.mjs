#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * Container entrypoint — runs DB migrations then starts the server.
 *
 * Why a JS entrypoint:
 *   distroless images have no shell, so `sh -c "migrate && start"` won't work.
 *   We run Prisma's CLI via the bundled Node script and then exec the server.
 *
 * Environment hooks:
 *   SKIP_MIGRATIONS=1   — bypass the migrate step (for read-replica replicas
 *                         or if migrations are applied out-of-band).
 *   SEED_ON_BOOT=1      — run `prisma/seed.ts` after migrations. Off by
 *                         default in production.
 *   MIGRATE_BACKUP_WAIT_SECONDS — 迁移前等正在运行的 pg_dump 结束的上限（默认 1800）。
 *   MIGRATE_LOCK_RETRY_SECONDS  — 锁等待超时后退避重试的总预算（默认 125，见 migrate()）。
 */
import { spawn, spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import process from 'node:process'
import { fileURLToPath, pathToFileURL } from 'node:url'

// 相对本文件定位（镜像里即 /app/node_modules/...），本机联调也能直接跑
const PRISMA_CLI = fileURLToPath(new URL('../node_modules/prisma/build/index.js', import.meta.url))
const MIGRATIONS_DIR = new URL('../prisma/migrations/', import.meta.url)

function log(...parts) {
  console.log('[entrypoint]', ...parts)
}

function runSync(args, { allowFailure = false } = {}) {
  const result = spawnSync(process.execPath, args, { stdio: 'inherit' })
  if (result.status !== 0 && !allowFailure) {
    console.error(`[entrypoint] subprocess exited ${result.status} for ${args.join(' ')}`)
    process.exit(result.status ?? 1)
  }
  return result.status === 0
}

// ---------- 迁移失败的自动恢复（纯函数，tests/server/entrypoint.test.ts 覆盖） ----------

/** prisma 写进 _prisma_migrations.logs 的错误里带 SQLSTATE；55P03 = lock_not_available（lock_timeout 触发） */
export function isLockTimeout(logs) {
  return typeof logs === 'string' && /\b55P03\b|canceling statement due to lock timeout/i.test(logs)
}

/**
 * 迁移文件是不是「只有一条 CREATE [UNIQUE] INDEX CONCURRENTLY IF NOT EXISTS」：是则返回索引名。
 * 这种文件不在事务里跑，失败（或进程被杀）可能留下 INVALID 的半成品索引；而 IF NOT EXISTS 会把它当成已存在，
 * 直接重跑等于把坏索引当好的用。所以要先删掉 INVALID 的那个再重跑。
 */
export function concurrentIndexName(sql) {
  const body = sql
    .replace(/--[^\n]*/g, '')
    .trim()
    .replace(/;\s*$/, '')
  if (body.includes(';')) return null
  const m = /^CREATE\s+(?:UNIQUE\s+)?INDEX\s+CONCURRENTLY\s+IF\s+NOT\s+EXISTS\s+"([A-Za-z0-9_]+)"\s+ON\s/i.exec(body)
  return m ? m[1] : null
}

/**
 * 对一条失败的迁移记录决定怎么办：
 *   - CONCURRENTLY 建索引的单语句文件：删掉 INVALID 的残留（如有）后标记 rolled-back 重跑，语句本身可重入；
 *   - 因 lock_timeout 失败：整份文件是一个隐式事务，已整体回滚，标记 rolled-back 后可以安全重跑；
 *   - 其他：不认识的失败一律不碰，照旧退出，等人处理。
 */
export function recoveryFor({ logs, sql }) {
  const index = sql == null ? null : concurrentIndexName(sql)
  if (index) return { action: 'rebuild-index', index }
  if (isLockTimeout(logs)) return { action: 'retry' }
  return { action: 'fail' }
}

/** 第 n 次（从 1 起）失败后等多久再试：5s、10s、20s，之后每次 30s */
export function backoffMs(attempt) {
  return Math.min(30_000, 5_000 * 2 ** (attempt - 1))
}

/** 已用 elapsedMs、下一次还要等 waitMs：超出预算就不再重试 */
export function withinRetryBudget({ elapsedMs, waitMs, budgetMs }) {
  return elapsedMs + waitMs <= budgetMs
}

/**
 * 迁移前等正在运行的 pg_dump（每日备份）结束。
 *
 * why 等而不是撞：pg_dump 在整个导出期间持有每张表的 ACCESS SHARE 锁，迁移的 ALTER TABLE 拿不到锁，
 * 2 秒超时重试几轮也只是空转；CONCURRENTLY 建索引还要等它的快照结束。撞上时停机时长本来就等于
 * dump 剩下的时长（实测 285–327 秒），不如明明白白地等，日志里写清在等什么。
 * 超过上限照常开始迁移（由锁超时重试兜底），不无限等下去。
 *
 * 依赖都注入，便于测试：listDumps() 返回正在运行的 pg_dump 会话（查不了库时返回 []）。
 */
export async function waitForBackup({ listDumps, sleep, now = Date.now, limitMs, pollMs = 5_000, logEveryMs = 60_000, log: say = log }) {
  const start = now()
  let lastLog = -Infinity
  for (;;) {
    const dumps = await listDumps()
    if (!dumps.length) return 'clear'
    const waited = now() - start
    if (waited >= limitMs) {
      say('等备份已到上限（MIGRATE_BACKUP_WAIT_SECONDS），pg_dump 仍在运行，照常开始迁移（拿不到锁会自动重试）')
      return 'timeout'
    }
    if (waited - lastLog >= logEveryMs) {
      lastLog = waited
      const desc = dumps.map((d) => `pid=${d.pid} 已运行 ${d.secs ?? '?'}s`).join('，')
      say(`数据库备份（pg_dump）正在运行，等它结束后再迁移：${desc}（已等 ${Math.round(waited / 1000)}s，上限 ${Math.round(limitMs / 1000)}s）`)
    }
    await sleep(pollMs)
  }
}

/** pg_stat_activity 行 → 一行日志。不打印 query 文本（可能带业务数据） */
export function describeBlocker(r) {
  const age = r.xact_secs ?? r.query_secs
  return `pid=${r.pid} app=${r.application_name || '-'} user=${r.usename ?? '-'} state=${r.state ?? '-'}` +
    `${age != null ? ` 事务已持续 ${age}s` : ''}${r.wait_event_type ? ` wait=${r.wait_event_type}` : ''}`
}

// ---------- 数据库查询（只在容器里执行时用） ----------

async function withDb(fn) {
  const require = createRequire(import.meta.url)
  const { PrismaClient } = require('@prisma/client')
  const db = new PrismaClient()
  try {
    return await fn(db)
  } finally {
    await db.$disconnect().catch(() => {})
  }
}

/**
 * 迁移前看一眼有没有会挡住 DDL 的会话：pg_dump（每日备份）或持续超过 30 秒的查询 / 事务。
 * 它们持有的锁会让 ALTER TABLE 排队，CONCURRENTLY 建索引也要等它们的快照结束。只打日志，不处理。
 */
async function reportBlockers() {
  try {
    const rows = await withDb((db) =>
      db.$queryRawUnsafe(`
        SELECT pid, usename, application_name, state, wait_event_type,
               EXTRACT(EPOCH FROM now() - query_start)::int AS query_secs,
               EXTRACT(EPOCH FROM now() - xact_start)::int AS xact_secs
          FROM pg_stat_activity
         WHERE datname = current_database() AND pid <> pg_backend_pid() AND backend_type = 'client backend'
           AND (application_name = 'pg_dump'
                OR (state = 'active' AND query_start < now() - interval '30 seconds')
                OR (state LIKE 'idle in transaction%' AND xact_start < now() - interval '30 seconds'))
         ORDER BY xact_start NULLS LAST`)
    )
    if (!rows.length) return
    log(`迁移前检查：发现 ${rows.length} 个可能挡住迁移的会话（pg_dump 或运行超过 30 秒的查询 / 事务）：`)
    for (const r of rows) log(`  ${describeBlocker(r)}`)
    log('  迁移语句拿不到锁 2 秒即失败并自动重试。')
  } catch (err) {
    log(`迁移前检查跳过（查询 pg_stat_activity 失败：${err?.message ?? err}）`)
  }
}

/** 正在运行的 pg_dump 会话（compose 的 pg-backup 用默认 application_name=pg_dump） */
async function runningDumps() {
  try {
    return await withDb((db) =>
      db.$queryRawUnsafe(`
        SELECT pid, EXTRACT(EPOCH FROM now() - backend_start)::int AS secs
          FROM pg_stat_activity
         WHERE datname = current_database() AND pid <> pg_backend_pid()
           AND application_name IN ('pg_dump', 'pg_dumpall')`)
    )
  } catch {
    return [] // 查不了库就不等，交给 migrate deploy 报错
  }
}

async function failedMigrations() {
  try {
    return await withDb((db) =>
      db.$queryRawUnsafe(
        `SELECT migration_name, logs FROM _prisma_migrations
          WHERE finished_at IS NULL AND rolled_back_at IS NULL ORDER BY started_at`
      )
    )
  } catch {
    return [] // 全新库还没有 _prisma_migrations
  }
}

function migrationSql(name) {
  try {
    return readFileSync(new URL(`${name}/migration.sql`, MIGRATIONS_DIR), 'utf8')
  } catch {
    return null
  }
}

async function dropInvalidIndex(index) {
  return withDb(async (db) => {
    const rows = await db.$queryRawUnsafe(
      `SELECT i.indisvalid AS valid FROM pg_index i
         JOIN pg_class c ON c.oid = i.indexrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = current_schema() AND c.relname = $1`,
      index
    )
    if (rows.length && !rows[0].valid) {
      log(`删除中断留下的 INVALID 索引 "${index}"，随后重建`)
      // index 只可能是 concurrentIndexName 从本镜像自带的迁移文件里认出的 [A-Za-z0-9_]+
      await db.$executeRawUnsafe(`DROP INDEX CONCURRENTLY IF EXISTS "${index}"`)
    }
  })
}

/**
 * 处理 _prisma_migrations 里的失败记录。能安全重跑的标记 rolled-back 并返回 true；
 * 遇到不认识的失败返回 false（交给 migrate deploy 照常报 P3009 退出）。
 */
async function recoverFailedMigrations() {
  for (const row of await failedMigrations()) {
    const plan = recoveryFor({ logs: row.logs, sql: migrationSql(row.migration_name) })
    if (plan.action === 'fail') {
      log(`迁移 ${row.migration_name} 失败且不是锁等待超时，不自动处理；恢复步骤见部署文档`)
      return false
    }
    if (plan.action === 'rebuild-index') await dropInvalidIndex(plan.index)
    log(`迁移 ${row.migration_name} ${plan.action === 'retry' ? '因锁等待超时失败，已整体回滚' : '是可重入的建索引语句'}，标记 rolled-back 后重跑`)
    if (!runSync([PRISMA_CLI, 'migrate', 'resolve', '--rolled-back', row.migration_name], { allowFailure: true })) {
      return false
    }
  }
  return true
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const envSeconds = (name, dflt) => {
  const n = parseInt(process.env[name] || '', 10)
  return (Number.isFinite(n) && n >= 0 ? n : dflt) * 1000
}

export async function migrate() {
  // 重试总预算 125s：与 lock_timeout 5s 时「最多 6 次 × 5s + 退避 5/10/20/30/30s」一致；
  // lock_timeout 降到 2s 后每次少挡 3s 读写，总等待时长不变
  const budgetMs = envSeconds('MIGRATE_LOCK_RETRY_SECONDS', 125)
  const backupWaitMs = envSeconds('MIGRATE_BACKUP_WAIT_SECONDS', 1800)
  const backupDeadline = Date.now() + backupWaitMs // 等备份的上限是整个启动过程合计，不是每次重试各等一轮
  let spentMs = 0 // 只算迁移尝试与退避，不算等备份的时间
  for (let attempt = 1; ; attempt++) {
    await waitForBackup({ listDumps: runningDumps, sleep, limitMs: Math.max(0, backupDeadline - Date.now()) })
    await reportBlockers()
    const t0 = Date.now()
    // 先清掉上一次（或上一个容器）留下的可重跑失败记录，否则 deploy 直接报 P3009
    const recoverable = await recoverFailedMigrations()
    log(`running prisma migrate deploy...${attempt > 1 ? `（第 ${attempt} 次）` : ''}`)
    if (runSync([PRISMA_CLI, 'migrate', 'deploy'], { allowFailure: true })) return
    const failed = await failedMigrations()
    const retryable =
      recoverable && failed.length > 0 &&
      failed.every((r) => recoveryFor({ logs: r.logs, sql: migrationSql(r.migration_name) }).action !== 'fail')
    spentMs += Date.now() - t0
    const wait = backoffMs(attempt)
    if (!retryable || !withinRetryBudget({ elapsedMs: spentMs, waitMs: wait, budgetMs })) {
      console.error(
        retryable
          ? `[entrypoint] 迁移 ${attempt} 次失败（锁等待超时或建索引中断），已用完 ${budgetMs / 1000}s 重试预算，退出；容器重启后会继续重试。请检查上面列出的长事务。`
          : '[entrypoint] prisma migrate deploy failed'
      )
      process.exit(1)
    }
    log(`迁移失败但可以安全重跑（锁等待超时或建索引中断），${wait / 1000}s 后重试（第 ${attempt} 次失败）`)
    await sleep(wait)
    spentMs += wait
  }
}

// ---------- main（被测试 import 时不执行） ----------
const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href
if (isMain) {
  // ---------- 1. Prisma migrate deploy ----------
  if (process.env.SKIP_MIGRATIONS === '1') {
    log('SKIP_MIGRATIONS=1 set — skipping prisma migrate deploy')
  } else {
    await migrate()
  }

  // ---------- 2. Optional seed ----------
  if (process.env.SEED_ON_BOOT === '1') {
    // 运行镜像没有 tsx（devDependency，npm ci --omit=dev 装不上），此前这里指向
    // node_modules/tsx 等于永远失败。seed 在构建期已用 esbuild 打成 dist-server/seed.js。
    log('SEED_ON_BOOT=1 — running dist-server/seed.js...')
    runSync(['/app/dist-server/seed.js'], { allowFailure: true })
  }

  // ---------- 3. Start the server ----------
  log('starting SignalDesk API server...')
  const server = spawn(process.execPath, ['/app/dist-server/index.js'], { stdio: 'inherit' })

  let shuttingDown = false
  function forward(signal) {
    if (shuttingDown) return
    shuttingDown = true
    log(`received ${signal} — forwarding to server...`)
    server.kill(signal)
  }
  for (const sig of ['SIGINT', 'SIGTERM']) {
    process.on(sig, () => forward(sig))
  }

  server.on('exit', (code, signal) => {
    log(`server exited (code=${code}, signal=${signal})`)
    process.exit(code ?? (signal ? 128 : 1))
  })
}
