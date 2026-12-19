// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * SignalDesk updater 侧车 —— 后台「立即安装」的执行端。
 *
 * 安全边界(先读这段):
 *   - 本容器挂着 /var/run/docker.sock,被攻破 = 宿主 root。所以它只做一件事:安装**当前已暂存**
 *     的版本,输入面压到最小。
 *   - 只在 compose 的 internal 网络上监听,不发布端口;只有 app 能连到。
 *   - 每个请求都要 `Authorization: Bearer $UPDATER_TOKEN`(安装时随机生成在 .env,app 与本容器共享)。
 *     令牌绝不打印、不写日志、不传给子进程。
 *   - POST /install 只收 {version, requestedBy}:version 必须是数字点分且等于暂存版本(由
 *     rst-update.sh 再核一次),requestedBy 只用于显示。不接受镜像名、路径、参数或任何其他字段。
 *   - 真正的信任判断在 rst-update.sh --verify-install:暂存文件拷到私有目录,用当前运行的 app
 *     镜像里的 verify-release 重新验签 + 核对 sha256、拒绝降级,通过才 docker load。app 被攻破
 *     最多能「让 updater 安装一个签名合法、比当前新的版本」,装不了任意镜像。
 *
 * 不轮询、不定时:点一下 → app 调 POST /install → 这里立刻 spawn 安装。
 *
 * 只用 Node 内置模块;导出 createUpdater 供测试,直接运行时才监听。
 */
import { createServer } from 'node:http'
import { createHash, timingSafeEqual } from 'node:crypto'
import { spawn, execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { basename, isAbsolute, join } from 'node:path'
import { hostname } from 'node:os'
import { fileURLToPath } from 'node:url'

const VERSION_RE = /^[0-9]+(\.[0-9]+){1,3}$/
const ACTIVE = new Set(['queued', 'verifying', 'installing'])
const MAX_BODY = 1024

const digest = (s) => createHash('sha256').update(String(s)).digest()

/** 常量时间比较令牌(先各自哈希成等长再比,长度不同也不提前返回)。 */
export function tokenMatches(expected, header) {
  const m = /^Bearer (.+)$/.exec(header || '')
  if (!expected || !m) return false
  return timingSafeEqual(digest(expected), digest(m[1]))
}

/** 校验 POST /install 的 body;返回 {version, requestedBy} 或错误文案。 */
export function parseInstallBody(raw) {
  let body
  try {
    body = JSON.parse(raw || '{}')
  } catch {
    return { error: 'body 不是合法 JSON' }
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { error: 'body 必须是对象' }
  const extra = Object.keys(body).filter((k) => k !== 'version' && k !== 'requestedBy')
  if (extra.length) return { error: `不接受的字段: ${extra.join(', ')}` }
  if (typeof body.version !== 'string' || !VERSION_RE.test(body.version)) return { error: 'version 不合法' }
  const who = body.requestedBy ?? ''
  if (typeof who !== 'string' || who.length > 128) return { error: 'requestedBy 不合法' }
  return { version: body.version, requestedBy: who.replace(/[^A-Za-z0-9@._+-]/g, '') }
}

function readText(file) {
  try {
    return readFileSync(file, 'utf-8')
  } catch {
    return null
  }
}

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf-8'))
  } catch {
    return null
  }
}

function safeList(dir) {
  try {
    return readdirSync(dir)
  } catch {
    return []
  }
}

/** 锁 owner 文件:`<pid> <主机名> <持有者标识>`;标识 updater = 本侧车起的子进程。 */
export function parseLockOwner(text) {
  const [pid = '', host = '', tag = ''] = String(text || '').trim().split(/\s+/)
  return { pid, host, tag }
}

/**
 * @param {object} o
 * @param {string} o.token        共享密钥(UPDATER_TOKEN)
 * @param {string} o.installDir   安装目录(与宿主同一绝对路径)
 * @param {string} [o.script]     rst-update.sh 路径
 * @param {() => Record<string,string>} [o.childEnv] 子进程额外环境(COMPOSE_PROJECT_NAME 等)
 * @param {(args: string[], opts: object) => import('node:child_process').ChildProcess} [o.spawnFn]
 */
export function createUpdater(o) {
  const script = o.script ?? '/usr/local/bin/rst-update.sh'
  const stateDir = join(o.installDir || '/nonexistent', '.rst-update')
  const statusFile = join(stateDir, 'install-status.json')
  const spawnFn = o.spawnFn ?? ((args, opts) => spawn('bash', args, opts))
  let busy = false

  const updaterVersion = (() => {
    try {
      const m = /UPDATER_VERSION="\$\{UPDATER_VERSION:-(\d+)\}"/.exec(readFileSync(script, 'utf-8'))
      return m ? Number(m[1]) : null
    } catch {
      return null
    }
  })()

  /** 配置问题:令牌太短 / 安装目录没挂进来。有问题时所有接口 503,app 退回手动提示。 */
  function misconfigured() {
    if (!o.token || o.token.length < 32) return 'updater 未配置 UPDATER_TOKEN(至少 32 字符)'
    if (!o.installDir || !isAbsolute(o.installDir) || !existsSync(join(o.installDir, 'docker-compose.yml'))) {
      return 'updater 看不到安装目录(SIGNALDESK_DIR 未按同一绝对路径挂载)'
    }
    return null
  }

  function writeStatus(s) {
    mkdirSync(stateDir, { recursive: true, mode: 0o700 })
    const tmp = `${statusFile}.${process.pid}.tmp`
    writeFileSync(tmp, JSON.stringify(s) + '\n', { mode: 0o644 })
    renameSync(tmp, statusFile)
  }

  /**
   * 跑一次 rst-update.sh。子进程拿不到令牌(用不上);RST_LOCK_OWNER=updater 写进锁的持有者,
   * 容器重建后 hostname 变了也认得出是本侧车的陈旧锁。
   */
  function runScript(args, fallback) {
    busy = true
    const env = { ...process.env, ...(o.childEnv ? o.childEnv() : {}), RST_LOCK_OWNER: 'updater' }
    delete env.UPDATER_TOKEN
    const fail = (message) => {
      const s = readJson(statusFile)
      if (!s || ACTIVE.has(s.state)) {
        writeStatus({ ...(s || fallback), state: 'failed', updated_at: new Date().toISOString(), message })
      }
    }
    let child
    try {
      child = spawnFn([script, ...args], { cwd: o.installDir, env, stdio: ['ignore', 'inherit', 'inherit'] })
    } catch (e) {
      busy = false
      fail(`无法启动安装: ${e.message}`)
      return
    }
    child.on('exit', (code, signal) => {
      busy = false
      // 非 0 退出(含被信号杀掉,code 为 null)而状态还停在进行中:脚本没来得及写结局
      // (bash / 脚本缺失、被 OOM 杀、超时)。补一条失败,别让页面一直转圈
      if (code !== 0) {
        const s = readJson(statusFile)
        fail(`安装进程异常退出(${signal ? `信号 ${signal}` : `退出码 ${code}`}),停在「${s?.state ?? 'queued'}」阶段`)
      }
    })
    child.on('error', (e) => {
      busy = false
      fail(`无法启动安装: ${e.message}`)
    })
  }

  /**
   * 启动时的善后。上次停在进行中说明 updater 被重启过,它跑的 rst-update.sh 已经死了。
   *   - 锁被**别人**持有(宿主上有人在手动跑 rst-update.sh):什么都不动——不清工作区、不碰备份、
   *     不回滚,只说明情况;
   *   - 锁是本侧车留下的(标识 updater,或旧格式且同主机名)→ 陈旧,删掉;清掉私有工作区 work.*;
   *   - 停在 installing:站点可能已切到新版本而新版本起不来,交给 `rst-update.sh --recover` 收尾
   *     (健康就补记成功;不健康且没有新迁移就回到原版本并过健康门禁;有新迁移不回滚、给指引;
   *     顺带恢复被暂停的 pg-backup);
   *   - 停在 queued / verifying:还没动站点,标成 failed 说明可以重新安装。
   * 返回做了什么,便于测试与日志。
   */
  function recoverInterrupted() {
    const lockDir = join(stateDir, 'lock')
    const lockHeld = existsSync(lockDir)
    const owner = parseLockOwner(readText(join(lockDir, 'owner')))
    const ours = owner.tag === 'updater' || (!owner.tag && owner.host && owner.host === hostname())
    const s = readJson(statusFile)
    const interrupted = !!s && ACTIVE.has(s.state)

    if (lockHeld && !ours) {
      if (interrupted) {
        writeStatus({
          ...s,
          state: 'failed',
          updated_at: new Date().toISOString(),
          message: `updater 重启时宿主上另有 rst-update.sh 在运行(锁持有者 ${owner.tag || '未知'} pid ${owner.pid || '?'}),本次一键安装已中断;等它结束后刷新页面查看结果`,
        })
      }
      return 'foreign-lock'
    }
    if (lockHeld) rmSync(lockDir, { recursive: true, force: true })
    for (const name of safeList(stateDir)) {
      if (name.startsWith('work.')) rmSync(join(stateDir, name), { recursive: true, force: true })
    }
    if (!interrupted) return 'idle'
    if (s.state === 'installing') {
      writeStatus({ ...s, updated_at: new Date().toISOString(), message: 'updater 重启,正在检查被中断的安装并收尾 ...' })
      runScript(['--recover'], s)
      return 'recover'
    }
    writeStatus({
      ...s,
      state: 'failed',
      updated_at: new Date().toISOString(),
      message: `updater 重启,安装 ${s.version ?? ''} 在「${s.state}」阶段被中断;这时还没改动站点,可以重新安装`,
    })
    return 'aborted'
  }

  function startInstall(version, requestedBy) {
    const now = new Date().toISOString()
    const queued = { state: 'queued', version, requested_by: requestedBy, started_at: now, updated_at: now, message: '', log: [] }
    writeStatus(queued)
    runScript(['--verify-install', version, requestedBy], queued)
  }

  function send(res, code, body) {
    const text = JSON.stringify(body)
    res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
    res.end(text)
  }

  async function handle(req, res) {
    const url = new URL(req.url || '/', 'http://updater')
    const route = `${req.method} ${url.pathname}`
    if (route !== 'GET /status' && route !== 'POST /install') return send(res, 404, { error: 'not found' })

    // 令牌没配置时谁也认证不了,只能如实 503;配置了就先鉴权,其余配置问题只告诉持令牌的 app
    if (!o.token || o.token.length < 32) return send(res, 503, { error: misconfigured() })
    if (!tokenMatches(o.token, req.headers.authorization)) return send(res, 401, { error: 'unauthorized' })
    const bad = misconfigured()
    if (bad) return send(res, 503, { error: bad })

    if (route === 'GET /status') {
      return send(res, 200, { updater_version: updaterVersion, busy, install: readJson(statusFile) })
    }

    // POST /install
    let raw = ''
    let size = 0
    for await (const chunk of req) {
      size += chunk.length
      if (size > MAX_BODY) return send(res, 413, { error: 'body 太大' })
      raw += chunk
    }
    const parsed = parseInstallBody(raw)
    if (parsed.error) return send(res, 400, { error: parsed.error })
    // 幂等:正在装就把当前进度还回去,不再起第二个
    if (busy) return send(res, 200, { accepted: false, busy: true, install: readJson(statusFile) })
    startInstall(parsed.version, parsed.requestedBy)
    return send(res, 202, { accepted: true, install: readJson(statusFile) })
  }

  return {
    recoverInterrupted,
    handler: (req, res) => {
      handle(req, res).catch(() => {
        if (!res.headersSent) send(res, 500, { error: 'internal error' })
      })
    },
    isBusy: () => busy,
  }
}

/**
 * compose 项目名:优先 .env / 环境里显式的 COMPOSE_PROJECT_NAME;否则读本容器的 compose 标签
 * (容器名默认就是 hostname);再不行按 compose 的规则从目录名推。updater 里的 compose 必须
 * 操作宿主上同一个项目,项目名错了就会另起一套容器。
 */
function composeProjectName(installDir) {
  if (process.env.COMPOSE_PROJECT_NAME) return process.env.COMPOSE_PROJECT_NAME
  try {
    const label = execFileSync(
      'docker',
      ['inspect', '--format', '{{index .Config.Labels "com.docker.compose.project"}}', hostname()],
      { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 10_000 }
    ).trim()
    if (label) return label
  } catch {
    /* 落到目录名 */
  }
  return basename(installDir).toLowerCase().replace(/[^a-z0-9_-]/g, '')
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const installDir = process.env.SIGNALDESK_DIR || ''
  const token = process.env.UPDATER_TOKEN || ''
  // 读完就从本进程环境里拿掉,免得被任何子进程或诊断输出带出去
  delete process.env.UPDATER_TOKEN
  let project = ''
  const updater = createUpdater({
    token,
    installDir,
    childEnv: () => {
      project ||= composeProjectName(installDir)
      return { COMPOSE_PROJECT_NAME: project }
    },
  })
  try {
    process.stdout.write(`[updater] startup recovery: ${updater.recoverInterrupted()}\n`)
  } catch {
    /* 安装目录没挂好时 misconfigured() 会如实报;善后失败不影响服务起来 */
  }
  const port = Number(process.env.UPDATER_PORT || 8080)
  createServer(updater.handler).listen(port, '0.0.0.0', () => {
    process.stdout.write(`[updater] listening on :${port}, install dir ${installDir || '(unset)'}\n`)
  })
}
