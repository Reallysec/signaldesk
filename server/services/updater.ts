// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * updater 侧车客户端(一键安装)。
 *
 * updater 是 compose 里唯一挂 docker.sock 的容器,只在 internal 网络上监听;app 用 .env 里的
 * UPDATER_TOKEN 调它的两个接口:GET /status、POST /install(只安装当前已暂存的版本)。
 * 真正的信任判断不在这里——updater 装前会用当前运行镜像里的 verify-release 复核签名与 sha256,
 * 这里只负责转发和把「连不上 / 没配置」翻译成页面能退回手动提示的状态。
 *
 * 令牌只放在 Authorization 头里,绝不写日志、不进响应、不进审计。
 */
export type InstallState = 'queued' | 'verifying' | 'installing' | 'healthy' | 'rolled_back' | 'failed'

export interface InstallStatus {
  state: InstallState
  version?: string
  from_version?: string
  requested_by?: string
  started_at?: string
  updated_at?: string
  message?: string
  log?: string[]
}

export type UpdaterUnavailableReason = 'not_configured' | 'unreachable' | 'unauthorized' | 'misconfigured'

export type UpdaterState =
  | { available: true; updaterVersion: number | null; busy: boolean; install: InstallStatus | null }
  | { available: false; reason: UpdaterUnavailableReason; detail?: string }

type FetchFn = typeof fetch

function config() {
  return {
    url: (process.env.UPDATER_URL || 'http://updater:8080').replace(/\/+$/, ''),
    token: process.env.UPDATER_TOKEN || '',
  }
}

/** 只挑已知字段,updater 回什么都不原样透传给浏览器。 */
function pickInstall(raw: unknown): InstallStatus | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const str = (k: string) => (typeof r[k] === 'string' ? (r[k] as string) : undefined)
  const state = str('state')
  if (!state || !['queued', 'verifying', 'installing', 'healthy', 'rolled_back', 'failed'].includes(state)) return null
  return {
    state: state as InstallState,
    version: str('version'),
    from_version: str('from_version'),
    requested_by: str('requested_by'),
    started_at: str('started_at'),
    updated_at: str('updated_at'),
    message: str('message'),
    log: Array.isArray(r.log) ? r.log.filter((l): l is string => typeof l === 'string').slice(-20) : undefined,
  }
}

async function call(
  method: 'GET' | 'POST',
  path: string,
  body: unknown,
  timeoutMs: number,
  fetchFn: FetchFn
): Promise<{ ok: true; status: number; json: Record<string, unknown> } | { ok: false; state: UpdaterState }> {
  const { url, token } = config()
  if (token.length < 32) return { ok: false, state: { available: false, reason: 'not_configured' } }
  let res: Response
  try {
    res = await fetchFn(`${url}${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch {
    return { ok: false, state: { available: false, reason: 'unreachable' } }
  }
  let json: Record<string, unknown> = {}
  try {
    json = (await res.json()) as Record<string, unknown>
  } catch {
    /* 非 JSON:按状态码处理 */
  }
  if (res.status === 401) return { ok: false, state: { available: false, reason: 'unauthorized' } }
  if (res.status === 503) {
    return {
      ok: false,
      state: { available: false, reason: 'misconfigured', detail: typeof json.error === 'string' ? json.error : undefined },
    }
  }
  return { ok: true, status: res.status, json }
}

export async function getUpdaterState(fetchFn: FetchFn = fetch): Promise<UpdaterState> {
  const r = await call('GET', '/status', null, 3_000, fetchFn)
  if (!r.ok) return r.state
  if (r.status !== 200) return { available: false, reason: 'unreachable' }
  return {
    available: true,
    updaterVersion: typeof r.json.updater_version === 'number' ? r.json.updater_version : null,
    busy: r.json.busy === true,
    install: pickInstall(r.json.install),
  }
}

export type InstallRequestResult =
  | { ok: true; accepted: boolean; install: InstallStatus | null }
  | { ok: false; state?: UpdaterState; error?: string }

export async function requestUpdaterInstall(
  version: string,
  requestedBy: string,
  fetchFn: FetchFn = fetch
): Promise<InstallRequestResult> {
  const r = await call('POST', '/install', { version, requestedBy }, 5_000, fetchFn)
  if (!r.ok) return { ok: false, state: r.state }
  if (r.status === 202 || r.status === 200) {
    return { ok: true, accepted: r.json.accepted === true, install: pickInstall(r.json.install) }
  }
  return { ok: false, error: typeof r.json.error === 'string' ? r.json.error : `updater HTTP ${r.status}` }
}
