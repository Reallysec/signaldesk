// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect } from 'vitest'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { basename, join, relative, resolve } from 'node:path'

/**
 * Static guardrail: every Prisma query in server/routes MUST filter by tenantId.
 *
 * Why a static test rather than an integration test: a real cross-tenant test
 * needs a live Postgres and a full HTTP flow. This test is a cheap
 * smoke-detector that catches the typical regression — someone writes
 * `prisma.ticket.findMany({ where: { id } })` and forgets the tenant filter.
 *
 * Known exceptions (routes that are tenant-scoped via a different mechanism,
 * e.g. the resource itself has a unique ID, or auth/login routes that
 * legitimately span tenants) can be listed in `ALLOWED_FILES` /
 * `ALLOWED_MODELS` below.
 */

const SERVER_DIR = resolve(__dirname, '../../server')
// 付费路由在 server/ee/routes，同样要扫（社区版源码没有这个目录）
const ROUTE_DIRS = ['routes', 'ee/routes'].map((d) => join(SERVER_DIR, d)).filter((d) => existsSync(d))

// Routes that legitimately bypass tenant filtering.
const ALLOWED_FILES = new Set<string>([
  'health.ts',      // no DB
  'auth.ts',        // signin/signup/me — looks up by unique tokens, not tenant-scoped lists
  'docs.ts',        // static docs
  'open.ts',        // intentionally public ingestion endpoints
  'sse.ts',         // SSE topic dispatcher — per-user, not per-tenant list
  // SSO login endpoints: same category as auth.ts. The whole point is that they
  // run BEFORE a session exists, so there is no tenantId to filter by — the
  // tenant is *derived* from the matched SSOConfig and then used for every
  // subsequent write (user create/update).
  'sso-oidc.ts',
  // Same reason: the QR-code login endpoints for Feishu / WeCom run before a
  // session exists; the tenant comes from the matched SSOConfig.
  'sso-vendor.ts',
  'sso-saml.ts',
  // SCIM: machine-to-machine provisioning. The tenant comes from the API Key
  // (apiKeyAuth sets c.get('tenantId')), never from a session — so the queries
  // read `where: { tenantId, ... }` with a variable this scanner cannot trace
  // back to a session. Every query in scim.ts does filter by that tenantId;
  // the membership writes go through helpers that first re-fetch the target
  // users scoped by tenantId, so a forged member id from another tenant is a
  // no-op rather than a cross-tenant write.
  'scim.ts',
  // metrics.ts: Prometheus 抓取端点，**故意**跨租户聚合 —— 它回答的是「这个实例
  // 健不健康」，不是「某个租户的数据」。安全性不靠 tenantId，靠这三条：
  //   1. 只出聚合计数（groupBy _count / count），不返回任何一行业务数据；
  //   2. 输出不带租户维度的标签（有用例 metrics.test.ts 钉住），
  //      所以看不出计数是哪个租户贡献的；
  //   3. 端点本身默认关闭，需 METRICS_TOKEN 才可达，且不接受任何请求参数 ——
  //      没有可以被注入来改变查询范围的输入。
  // 按文件豁免而不是把 ticket/alert 加进 ALLOWED_MODELS：后者会让守卫在全仓失效。
  'metrics.ts',
])

// Prisma models that are inherently global (no tenantId column).
// Keep in sync with prisma/schema.prisma — if a new global model is added,
// allow it here explicitly.
const ALLOWED_MODELS = new Set<string>([
  'tenant',             // the Tenant table itself has id, not tenantId
  'session',
  '$transaction',
  '$executeRaw',
  '$queryRaw',
  '$executeRawUnsafe',
  '$queryRawUnsafe',
])

// Matches: prisma.<model>.<op>(  ...possibly multi-line...  )
const QUERY_RE =
  /prisma\.(\w+)\.(findMany|findFirst|findUnique|findFirstOrThrow|findUniqueOrThrow|update|updateMany|upsert|delete|deleteMany|count|aggregate|groupBy|create|createMany)\s*\(/g

function extractCallBody(src: string, startIdx: number): string {
  // startIdx is at the `(` after the method name.
  let depth = 0
  for (let i = startIdx; i < src.length; i++) {
    const ch = src[i]
    if (ch === '(') depth++
    else if (ch === ')') {
      depth--
      if (depth === 0) return src.slice(startIdx, i + 1)
    }
  }
  return src.slice(startIdx) // unbalanced — scan to EOF for safety
}

describe('tenant isolation guardrail', () => {
  const files = ROUTE_DIRS.flatMap((dir) =>
    readdirSync(dir)
      .filter((f) => f.endsWith('.ts'))
      .map((f) => relative(SERVER_DIR, join(dir, f)).replace(/\\/g, '/'))
  )

  it('catches at least a dozen prisma queries (sanity check)', () => {
    let total = 0
    for (const file of files) {
      const src = readFileSync(join(SERVER_DIR, file), 'utf8')
      total += (src.match(QUERY_RE) || []).length
    }
    expect(total).toBeGreaterThan(12)
  })

  for (const file of files) {
    if (ALLOWED_FILES.has(basename(file))) continue

    it(`${file} — every prisma query filters by tenantId`, () => {
      const src = readFileSync(join(SERVER_DIR, file), 'utf8')
      const offenders: string[] = []

      QUERY_RE.lastIndex = 0
      let m: RegExpExecArray | null
      while ((m = QUERY_RE.exec(src)) !== null) {
        const [, model, op] = m
        if (ALLOWED_MODELS.has(model)) continue

        // `create` / `createMany` don't have a `where`; instead the data
        // payload must include tenantId. Scan the call body for either.
        const callStart = m.index + m[0].length - 1 // position of `(`
        const body = extractCallBody(src, callStart)

        // Accept any of:
        //   where: { tenantId: X }
        //   where: { tenantId }    (ES shorthand)
        //   data:  { tenantId, ... }
        //   const where = { tenantId, ... }; prisma.x.find({ where })
        //   safe-by-auth: handler earlier validated a tenant-scoped record and
        //     is now acting on it by primary key — we accept tenantId mentioned
        //     anywhere in the surrounding handler body.
        // We widen the scan window to 120 lines before the call (covers
        // long handlers). For tighter guarantees use the explicit
        // `// tenant-safe: <reason>` escape-hatch comment directly above the call.
        const linesBefore = src.slice(0, m.index).split('\n').slice(-120).join('\n')
        const hasEscape = /\/\/\s*tenant-safe:/.test(linesBefore.split('\n').slice(-3).join('\n'))
        const hasTenant =
          hasEscape ||
          /\btenantId\b/.test(body) ||
          /\btenantId\b/.test(linesBefore) ||
          // Safe when looking up / mutating by the authenticated user's own id.
          /\buser\.userId\b/.test(body)
        if (!hasTenant) {
          const lineNum = src.slice(0, m.index).split('\n').length
          offenders.push(`  line ${lineNum}: prisma.${model}.${op}(...) — no tenantId in call body`)
        }
      }

      if (offenders.length > 0) {
        throw new Error(
          `${file} has prisma queries without tenantId filtering:\n${offenders.join('\n')}\n\n` +
            `Every query must include tenantId in its where clause (or data payload for create/createMany). ` +
            `If this model is intentionally global, add it to ALLOWED_MODELS in this test.`
        )
      }
      expect(offenders).toEqual([])
    })
  }
})
