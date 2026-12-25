// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import './lib/node-version-guard'
import { validateEnv } from './lib/env'
validateEnv()

import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { serve } from '@hono/node-server'
import { serveStatic } from '@hono/node-server/serve-static'
import { Hono } from 'hono'
import { cors } from 'hono/cors'
import { logger } from 'hono/logger'
import { secureHeaders } from 'hono/secure-headers'
import { bodyLimit } from 'hono/body-limit'
import { errorHandler } from './middleware/error-handler'
import { logger as appLogger } from './lib/logger'
import { csrfProtection } from './middleware/csrf'
import { rejectNulBytes } from './middleware/reject-nul-bytes'
import { jsonBodyErrors } from './middleware/json-body'
import { rateLimiter, sessionOrIpKey } from './middleware/rate-limit'
import { startSlaWorkers } from './workers/sla.worker'
import { startNotificationWorker } from './workers/notification.worker'
import { startTriageWorker } from './workers/triage.worker'
import { startRetentionWorker } from './workers/retention.worker'
import { startEscalationPolicyWorker } from './workers/escalation-policy.worker'
import { startRecurringTicketWorker } from './workers/recurring-ticket.worker'
import { startInboundMailWorker } from './workers/inbound-mail.worker'
import { startMailReplyWorker } from './services/mail-reply'
import { startAlertSuppressionSummaryWorker } from './workers/alert-suppression-summary.worker'
import { startOnCallWorker } from './workers/oncall.worker'
import { initLicense, stopLicense } from './services/license'
import { startUpdateHistory } from './services/update-history'
import { startInstanceHeartbeat, stopInstanceHeartbeat } from './services/instance-heartbeat'
import { Queue } from 'bullmq'
import { runShutdown, workers } from './lib/shutdown'
import type { AppEnv } from './types'
import { eeHooks } from './ee-hooks'
import { loadEe } from './ee-loader'
import { startSoc } from './services/soc'
import { CORE_ROUTES } from './route-table'
import { demoGuard } from './middleware/demo-guard'

// 全局上限取「最大的上传路由 + 余量」——附件 20MB 是目前的天花板。
const MAX_BODY_BYTES = Number(process.env.MAX_BODY_BYTES) || 25 * 1024 * 1024

const app = new Hono<AppEnv>().basePath('/api')

// 全局中间件
app.use('*', logger())
app.use('*', secureHeaders())
app.use(
  '*',
  cors({
    origin: process.env.CORS_ORIGIN || 'http://localhost:5173',
    credentials: true,
    allowHeaders: ['Content-Type', 'X-Requested-With'],
  })
)

// 全局请求体上限。
// why:c.req.json() / c.req.formData() 都会把**整个** body 读进内存后才让业务代码
// 看到大小,所以「解析完再判 file.size」等于先让攻击者把堆撑爆。这里在读流的
// 层面掐断;上传路由另有各自更严的 bodyLimit,业务侧的 size 校验保留做兜底。
app.use('*', bodyLimit({ maxSize: MAX_BODY_BYTES }))

// CSRF 防护（检查 JSON Content-Type 或 X-Requested-With）
app.use('*', csrfProtection())

// 全局速率限制（每分钟 200 次）：已登录按会话计，未登录按 IP 计。
//
// why 不能只按 IP：SSR 那一趟的 loader 是 Start 进程自己打 Hono，Hono 看到的永远是
// 127.0.0.1 —— 所有用户的整页加载共用一个桶，几十次页面加载就 429；一个 SOC 机房
// 的分析师也都在同一个出口 IP 后面。带 session cookie 的请求按 cookie 哈希分桶，
// 每个会话 200/分钟，未登录（登录、健康检查、Open API）仍按 IP。
//
// SCIM 走自己的配额（按 API Key 计数，见 ee/routes/scim.ts）:Azure AD 首轮全量同步
// 会连续打上千次请求,而且全部来自同一个出口 IP —— 按 IP 的 200/分钟会把客户上线
// 当天就打成 429。豁免的不是「没有限流」,是「换了一把更合适的尺子」。
const globalLimiter = rateLimiter({
  name: 'global',
  windowMs: 60_000,
  max: 200,
  keyGenerator: sessionOrIpKey,
})
app.use('*', (c, next) =>
  c.req.path.startsWith('/api/scim/') ? next() : globalLimiter(c, next)
)

// 带 NUL 的查询串 / 路径 / JSON 请求体一律 400（Postgres 存不了 NUL，放进去就是 500）。
// 告警入站例外：外部报文里的 NUL 在路由里剥掉后照常入库，不能因此丢告警
app.use('*', rejectNulBytes({ skip: (path) => path.startsWith('/api/alerts/webhook/') }))

// 路由里 c.req.json() 解析失败（客户端发了坏 JSON）回 400；服务端自己的 SyntaxError 仍是 500
app.use('*', jsonBodyErrors())

// 公开演示模式（DEMO_MODE=true）只放行工单处置类写操作，平时直接放过
app.use('*', demoGuard())

// 全局错误处理
app.onError(errorHandler)

// 业务路由：挂载表见 route-table.ts（守护测试读同一张表）
for (const [prefix, routes] of CORE_ROUTES) app.route(prefix, routes)
// 登录页探测哪些身份源可用：公开且不返回任何凭据。
// 必须排在 ee 挂的 /sso 之前(ee 在核心路由之后才挂) —— 否则被它的 use('*', auth()) 拦成 401。
// 留在核心：社区版登录页照样探测，拿到空列表。
app.get('/sso/available', async (c) =>
  c.json({ success: true, data: await eeHooks.listLoginProviders() })
)

// 付费模块(server/ee/)：社区版源码不带 ee/，loadEe 返回 null，按社区版启动
const ee = await loadEe()
if (ee) ee.mountRoutes(app)
else appLogger.info('[EE] 未包含企业模块，以社区版启动')

// 启动服务
const port = parseInt(process.env.PORT || '3000', 10)

// 生产环境：同一进程同一端口托管前端。
// 前端是 TanStack Start SSR，vite build 产物是 dist/client(静态资源)+
// dist/server/server.js(SSR handler，导出 { fetch })，没有 index.html 可兜底。
// 把 Start 的 handler 挂进 Hono 而不是另起一个进程反代：一个端口、一个 healthcheck、
// docker-compose 不用改；API 路由已 basePath('/api')，未命中的请求自然落到 Start。
// 动态 import 是为了让 esbuild 不去打包 Vite 产物，开发模式(tsx 直跑)也不需要 dist 存在。
const root = new Hono()
root.route('/', app)

if (process.env.NODE_ENV === 'production') {
  // SSR 阶段的 loader 用绝对地址回调本进程的 /api(见 app/lib/api.ts 的 apiBase)，
  // 端口跟着 PORT 走，避免默认 3000 与实际监听端口不一致。
  process.env.API_INTERNAL_URL ||= `http://127.0.0.1:${port}`
  const startEntry = pathToFileURL(resolve('dist/server/server.js')).href
  const { default: start } = (await import(startEntry)) as {
    default: { fetch: (req: Request) => Promise<Response> }
  }
  root.use('*', serveStatic({ root: './dist/client' }))
  root.all('*', (c) => start.fetch(c.req.raw))
}

appLogger.info(`SignalDesk API server running on http://localhost:${port}`)

const server = serve({ fetch: root.fetch, port })

// RST 授权 gate(SEC-CC-1):本地验签 + 主机绑定 + 在线/离线激活 + 心跳吊销。
// fail-safe:验证失败只关闭 premium 特征,核心功能照常运行,绝不阻断启动。
// 必须在 workers 之前 await:automation / report worker 启动时按 hasFeature 决定挂不挂，
// 此前 initLicense 不等就起 worker，企业版客户重启后规则引擎与定时报告永远「未授权」。
try {
  await initLicense()
} catch (err) {
  appLogger.error({ err }, '[License] 初始化失败(premium 特征不可用)')
}

// 多实例检测(提示用,见 services/instance-heartbeat.ts)。在 initLicense 之后:警告要看许可证
startInstanceHeartbeat()

// 系统更新记录:启动时比对版本,并等 updater 给出这次安装的结果
startUpdateHistory()

// 启动后台 Workers
startSlaWorkers().catch((err) => {
  appLogger.error({ err }, '[SLA] Workers 启动失败')
})
startNotificationWorker().catch((err) => {
  appLogger.error({ err }, '[Notification] Worker 启动失败')
})
startTriageWorker().catch((err) => {
  appLogger.error({ err }, '[Triage] Worker 启动失败')
})
startRetentionWorker().catch((err) => {
  appLogger.error({ err }, '[Retention] Worker 启动失败')
})
startEscalationPolicyWorker().catch((err) => {
  appLogger.error({ err }, '[EscalationPolicy] Worker 启动失败')
})
startRecurringTicketWorker().catch((err) => {
  appLogger.error({ err }, '[Recurring] Worker 启动失败')
})
startInboundMailWorker().catch((err) => {
  appLogger.error({ err }, '[InboundMail] Worker 启动失败')
})
try {
  startMailReplyWorker()
} catch (err) {
  appLogger.error({ err }, '[MailReply] Worker 启动失败')
}
startAlertSuppressionSummaryWorker().catch((err) => {
  appLogger.error({ err }, '[AlertSuppression] 压制摘要巡检启动失败')
})
startOnCallWorker().catch((err) => {
  appLogger.error({ err }, '[OnCall] 值班巡检启动失败')
})
ee?.startWorkers().catch((err) => {
  appLogger.error({ err }, '[EE] Worker 启动失败')
})
startSoc().catch((err) => {
  appLogger.error({ err }, '[SOC] 启动失败')
})

// ========== 优雅停机 ==========

// 顺序与 why 见 lib/shutdown.ts。这里只负责接信号、兜底超时、退出码。
let shuttingDown = false
async function gracefulShutdown(signal: string) {
  if (shuttingDown) return
  shuttingDown = true
  appLogger.info(`[Shutdown] 收到 ${signal}，开始优雅停机...`)

  // Worker 要等在跑的 job 收尾，给足 15 秒；超时说明有 job 卡死，强退让编排器重拉
  const timeout = setTimeout(() => {
    appLogger.error('[Shutdown] 超时强制退出')
    process.exit(1)
  }, 15_000)

  try {
    const { prisma } = await import('./lib/prisma')
    const { getRedisConnection } = await import('./lib/redis')
    const queueMod = await import('./lib/queue')
    await runShutdown({
      server,
      workers,
      queues: Object.values(queueMod).filter((q): q is Queue => q instanceof Queue),
      stopTimers: () => {
        stopLicense()
        stopInstanceHeartbeat()
      },
      disconnectDb: () => prisma.$disconnect(),
      quitRedis: () => getRedisConnection().quit(),
      log: appLogger,
    })
    clearTimeout(timeout)
    appLogger.info('[Shutdown] 优雅停机完成')
    process.exit(0)
  } catch (err) {
    appLogger.error({ err }, '[Shutdown] 停机过程出错')
    clearTimeout(timeout)
    process.exit(1)
  }
}

process.on('SIGTERM', () => gracefulShutdown('SIGTERM'))
process.on('SIGINT', () => gracefulShutdown('SIGINT'))

export default app
