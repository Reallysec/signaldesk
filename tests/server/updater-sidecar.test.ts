// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { createServer, type Server } from 'node:http'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'

import { createUpdater, parseInstallBody, parseLockOwner, tokenMatches } from '../../docker/updater/server.mjs'

/**
 * updater 侧车的 HTTP 面:它握着 docker.sock,所以鉴权与参数拒绝是这里唯一要钉死的东西。
 * spawn 换成假的,不真跑 rst-update.sh。
 */
const TOKEN = 'a'.repeat(48)

describe('updater 侧车 HTTP', () => {
  let dir: string
  let server: Server
  let base: string
  let spawned: Array<{ args: string[]; opts: { cwd: string; env: Record<string, string> } }>
  let child: EventEmitter

  async function start(token = TOKEN, installDir?: string) {
    spawned = []
    child = new EventEmitter()
    const u = createUpdater({
      token,
      installDir: installDir ?? dir,
      script: join(dir, 'rst-update.sh'),
      childEnv: () => ({ COMPOSE_PROJECT_NAME: 'signaldesk' }),
      spawnFn: (args: string[], opts: { cwd: string; env: Record<string, string> }) => {
        spawned.push({ args, opts })
        return child
      },
    })
    server = createServer(u.handler)
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    return u
  }

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'updater-'))
    writeFileSync(join(dir, 'docker-compose.yml'), 'services: {}\n')
    writeFileSync(join(dir, 'rst-update.sh'), 'UPDATER_VERSION="${UPDATER_VERSION:-3}"\n')
    process.env.UPDATER_TOKEN = TOKEN // 确认不会漏给子进程
  })
  afterEach(async () => {
    delete process.env.UPDATER_TOKEN
    await new Promise<void>((r) => (server ? server.close(() => r()) : r()))
    rmSync(dir, { recursive: true, force: true })
  })

  const auth = { authorization: `Bearer ${TOKEN}` }
  const post = (body: unknown, headers: Record<string, string> = auth) =>
    fetch(`${base}/install`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    })

  it('没带令牌 / 令牌不对:401,不安装', async () => {
    await start()
    expect((await fetch(`${base}/status`)).status).toBe(401)
    expect((await post({ version: '1.2.5' }, {})).status).toBe(401)
    expect((await post({ version: '1.2.5' }, { authorization: `Bearer ${'b'.repeat(48)}` })).status).toBe(401)
    expect((await post({ version: '1.2.5' }, { authorization: TOKEN })).status).toBe(401)
    expect(spawned).toHaveLength(0)
  })

  it('令牌未配置或太短:所有接口 503(app 退回手动提示)', async () => {
    await start('short')
    expect((await fetch(`${base}/status`, { headers: { authorization: 'Bearer short' } })).status).toBe(503)
  })

  it('安装目录没按同一路径挂载:503', async () => {
    await start(TOKEN, join(dir, 'missing'))
    expect((await fetch(`${base}/status`, { headers: auth })).status).toBe(503)
  })

  it('只认 GET /status 与 POST /install', async () => {
    await start()
    expect((await fetch(`${base}/install`, { headers: auth })).status).toBe(404)
    expect((await fetch(`${base}/exec`, { method: 'POST', headers: auth })).status).toBe(404)
  })

  it.each([
    [{ version: '1.2.5', image: 'evil/image:latest' }, /不接受的字段/],
    [{ version: '1.2.5', path: '/etc' }, /不接受的字段/],
    [{ version: '1.2.5; rm -rf /' }, /version/],
    [{ version: '../../x' }, /version/],
    [{}, /version/],
    [['1.2.5'], /对象/],
    ['not json', /JSON/],
  ])('参数拒绝 %j', async (body, msg) => {
    await start()
    const res = await post(body)
    expect(res.status).toBe(400)
    expect(((await res.json()) as { error: string }).error).toMatch(msg)
    expect(spawned).toHaveLength(0)
  })

  it('body 过大:413', async () => {
    await start()
    const res = await post({ version: '1.2.5', requestedBy: 'x'.repeat(2000) })
    expect(res.status).toBe(413)
  })

  it('合法请求:立即 spawn rst-update.sh --verify-install,子进程拿不到令牌;重复点击幂等', async () => {
    const u = await start()
    const res = await post({ version: '1.2.5', requestedBy: 'admin@example.com' })
    expect(res.status).toBe(202)
    expect(spawned).toHaveLength(1)
    expect(spawned[0].args).toEqual([join(dir, 'rst-update.sh'), '--verify-install', '1.2.5', 'admin@example.com'])
    expect(spawned[0].opts.cwd).toBe(dir)
    expect(spawned[0].opts.env.UPDATER_TOKEN).toBeUndefined()
    expect(spawned[0].opts.env.COMPOSE_PROJECT_NAME).toBe('signaldesk')
    const status = JSON.parse(readFileSync(join(dir, '.rst-update', 'install-status.json'), 'utf-8'))
    expect(status).toMatchObject({ state: 'queued', version: '1.2.5', requested_by: 'admin@example.com' })

    // 第二次点击:不再起第二个安装,返回当前进度
    const again = await post({ version: '1.2.5' })
    expect(again.status).toBe(200)
    expect(await again.json()).toMatchObject({ accepted: false, busy: true })
    expect(spawned).toHaveLength(1)

    const st = (await (await fetch(`${base}/status`, { headers: auth })).json()) as Record<string, unknown>
    expect(st).toMatchObject({ busy: true, updater_version: 3 })
    expect(JSON.stringify(st)).not.toContain(TOKEN)

    // 脚本没写状态就失败退出:补成 failed
    child.emit('exit', 1)
    expect(u.isBusy()).toBe(false)
    const after = JSON.parse(readFileSync(join(dir, '.rst-update', 'install-status.json'), 'utf-8'))
    expect(after.state).toBe('failed')
  })

  it('安装进程被信号杀掉(code=null)而状态停在 installing:补成 failed 并写明信号', async () => {
    await start()
    await post({ version: '1.2.5' })
    writeFileSync(join(dir, '.rst-update', 'install-status.json'), JSON.stringify({ state: 'installing', version: '1.2.5' }))
    child.emit('exit', null, 'SIGKILL')
    const s = JSON.parse(readFileSync(join(dir, '.rst-update', 'install-status.json'), 'utf-8'))
    expect(s.state).toBe('failed')
    expect(s.message).toMatch(/SIGKILL/)
    expect(s.message).toMatch(/installing/)
  })

  it('脚本自己写了结局(rolled_back)再非 0 退出:不覆盖', async () => {
    await start()
    await post({ version: '1.2.5' })
    writeFileSync(join(dir, '.rst-update', 'install-status.json'), JSON.stringify({ state: 'rolled_back', version: '1.2.5' }))
    child.emit('exit', 1, null)
    const s = JSON.parse(readFileSync(join(dir, '.rst-update', 'install-status.json'), 'utf-8'))
    expect(s.state).toBe('rolled_back')
  })

  it('启动善后:上次停在 installing 且锁是本侧车留下的 → 清锁、清工作区、交给 rst-update.sh --recover 收尾', async () => {
    const u = await start()
    const { mkdirSync, existsSync } = await import('node:fs')
    const sd = join(dir, '.rst-update')
    mkdirSync(join(sd, 'work.abc123', 'verify'), { recursive: true })
    writeFileSync(join(sd, 'work.abc123', 'verify', 'image'), 'x')
    mkdirSync(join(sd, 'lock'))
    // 容器重建后 hostname 变了:靠持有者标识 updater 认出是自己的陈旧锁
    writeFileSync(join(sd, 'lock', 'owner'), '4242 old-container-id updater\n')
    writeFileSync(join(sd, 'install-status.json'), JSON.stringify({ state: 'installing', version: '1.2.5' }))
    expect(u.recoverInterrupted()).toBe('recover')
    expect(existsSync(join(sd, 'work.abc123'))).toBe(false)
    expect(existsSync(join(sd, 'lock'))).toBe(false)
    expect(spawned).toHaveLength(1)
    expect(spawned[0].args).toEqual([join(dir, 'rst-update.sh'), '--recover'])
    expect(spawned[0].opts.env.RST_LOCK_OWNER).toBe('updater')
    expect(spawned[0].opts.env.UPDATER_TOKEN).toBeUndefined()
    expect(u.isBusy()).toBe(true)
    // 收尾期间页面仍是进行中,不会误报失败
    expect(JSON.parse(readFileSync(join(sd, 'install-status.json'), 'utf-8')).state).toBe('installing')
    // 收尾脚本写了 rolled_back 再非 0 退出:保留它
    writeFileSync(join(sd, 'install-status.json'), JSON.stringify({ state: 'rolled_back', version: '1.2.5' }))
    child.emit('exit', 1, null)
    expect(JSON.parse(readFileSync(join(sd, 'install-status.json'), 'utf-8')).state).toBe('rolled_back')
    expect(u.isBusy()).toBe(false)
  })

  it('启动善后:锁被宿主上手动跑的 rst-update.sh 持有 → 不清工作区、不收尾,只说明情况', async () => {
    const u = await start()
    const { mkdirSync, existsSync } = await import('node:fs')
    const sd = join(dir, '.rst-update')
    mkdirSync(join(sd, 'work.manual1'), { recursive: true })
    mkdirSync(join(sd, 'lock'))
    writeFileSync(join(sd, 'lock', 'owner'), '777 the-host manual\n')
    writeFileSync(join(sd, 'install-status.json'), JSON.stringify({ state: 'installing', version: '1.2.5' }))
    expect(u.recoverInterrupted()).toBe('foreign-lock')
    expect(existsSync(join(sd, 'work.manual1'))).toBe(true)
    expect(existsSync(join(sd, 'lock'))).toBe(true)
    expect(spawned).toHaveLength(0)
    const s = JSON.parse(readFileSync(join(sd, 'install-status.json'), 'utf-8'))
    expect(s.state).toBe('failed')
    expect(s.message).toMatch(/宿主上另有 rst-update\.sh/)
  })

  it('启动善后:停在 verifying(还没动站点)→ 标 failed 说明可重装,不跑收尾', async () => {
    const u = await start()
    const { mkdirSync } = await import('node:fs')
    mkdirSync(join(dir, '.rst-update'), { recursive: true })
    writeFileSync(join(dir, '.rst-update', 'install-status.json'), JSON.stringify({ state: 'verifying', version: '1.2.5' }))
    expect(u.recoverInterrupted()).toBe('aborted')
    expect(spawned).toHaveLength(0)
    const s = JSON.parse(readFileSync(join(dir, '.rst-update', 'install-status.json'), 'utf-8'))
    expect(s.state).toBe('failed')
    expect(s.message).toMatch(/还没改动站点/)
  })

  it('启动善后:没有中断的安装 → 不改状态', async () => {
    const u = await start()
    const { mkdirSync } = await import('node:fs')
    mkdirSync(join(dir, '.rst-update'), { recursive: true })
    writeFileSync(join(dir, '.rst-update', 'install-status.json'), JSON.stringify({ state: 'healthy', version: '1.2.5' }))
    expect(u.recoverInterrupted()).toBe('idle')
    expect(spawned).toHaveLength(0)
    expect(JSON.parse(readFileSync(join(dir, '.rst-update', 'install-status.json'), 'utf-8')).state).toBe('healthy')
  })
})

describe('parseLockOwner', () => {
  it('解析 pid / 主机名 / 持有者标识,旧格式没有标识', () => {
    expect(parseLockOwner('12 host updater\n')).toEqual({ pid: '12', host: 'host', tag: 'updater' })
    expect(parseLockOwner('12 host')).toEqual({ pid: '12', host: 'host', tag: '' })
    expect(parseLockOwner(null)).toEqual({ pid: '', host: '', tag: '' })
  })
})

describe('updater 工具函数', () => {
  it('tokenMatches 只认 Bearer + 完全一致', () => {
    expect(tokenMatches(TOKEN, `Bearer ${TOKEN}`)).toBe(true)
    expect(tokenMatches(TOKEN, `Bearer ${TOKEN}x`)).toBe(false)
    expect(tokenMatches('', 'Bearer ')).toBe(false)
    expect(tokenMatches(TOKEN, undefined)).toBe(false)
  })
  it('parseInstallBody 清洗 requestedBy', () => {
    expect(parseInstallBody('{"version":"1.2.5","requestedBy":"a b;$(x)@c.d"}')).toEqual({
      version: '1.2.5',
      requestedBy: 'abx@c.d',
    })
  })
})
