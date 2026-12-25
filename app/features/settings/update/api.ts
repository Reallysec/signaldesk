// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 在线更新页数据层：/api/admin/release/status | check | download | install。
 *
 * 这三个接口不走 `{ data }` 包装，body 就是 ReleaseStatus 本体（server/routes/
 * release.ts），所以不用 apiJson 而是 apiFetch + 自己解析。403 照团队页
 * fetchUserGroups 吞成 `{ status: null, forbidden }`。
 */
import { useRef } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"

import { apiFetch } from "@/lib/api"

/** 与 server/lib/release-notes.ts 同形 */
export interface ReleaseNote {
  version: string
  published_at: string
  notes_zh: string
  notes_en: string
}

export interface ReleaseStatus {
  license: { status: string; mode: string }
  /** notes：当前版本到可用版本之间每一版的说明，新的在前；取不到时为空 */
  available: { version: string; notes: ReleaseNote[] } | null
  staged: {
    running_version: string
    staged_version: string | null
    staged_at: string | null
    artifacts: Array<{ kind?: string; sha256: string }>
  } | null
  /** 无证且 SIGNALDESK_UPDATE_CHECK=0 时为 disabled：不检查更新，页面提示并禁用检查 */
  updateCheck?: "enabled" | "disabled"
}

export interface ReleaseResult {
  status: ReleaseStatus | null
  /** 403 时后端给的说明，页面原样显示 */
  forbidden: string | null
}

export const releaseKeys = {
  status: ["release", "status"] as const,
  history: ["release", "history"] as const,
  notice: ["release", "notice"] as const,
}

function errorMessage(raw: any, fallback: string): string {
  const err = raw?.error
  if (typeof err === "string") return err
  return err?.message || raw?.message || fallback
}

async function call(path: string, method: "GET" | "POST") {
  const res = await apiFetch(path, { method })
  const text = await res.text()
  let parsed: any = null
  try {
    parsed = text ? JSON.parse(text) : null
  } catch {
    parsed = { message: text }
  }
  return { res, parsed }
}

export async function fetchReleaseStatus(): Promise<ReleaseResult> {
  const { res, parsed } = await call("/api/admin/release/status", "GET")
  if (res.status === 403) {
    return { status: null, forbidden: errorMessage(parsed, "403") }
  }
  if (!res.ok || !parsed) {
    throw new Error(errorMessage(parsed, "GET /api/admin/release/status 失败"))
  }
  return { status: parsed as ReleaseStatus, forbidden: null }
}

export function useReleaseStatus(initialData?: ReleaseResult) {
  return useQuery({
    queryKey: releaseKeys.status,
    queryFn: fetchReleaseStatus,
    initialData,
  })
}

async function post<T>(path: string): Promise<T> {
  const { res, parsed } = await call(path, "POST")
  if (!res.ok) throw new Error(errorMessage(parsed, `HTTP ${res.status}`))
  return parsed as T
}

/**
 * 主动检查：向许可服务端发一次心跳，否则要等下一个整点心跳才拿到 release 提示。
 * 返回同 /status 形状，直接写进缓存省一次 GET。
 */
export function useCheckRelease() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: () => post<ReleaseStatus>("/api/admin/release/check"),
    onSuccess: (status) => {
      queryClient.setQueryData<ReleaseResult>(releaseKeys.status, {
        status,
        forbidden: null,
      })
    },
  })
}

// ---------------------------------------------------------------------------
// 一键安装：/api/admin/release/install（后端转发给 updater 侧车）
// ---------------------------------------------------------------------------

export type InstallState =
  | "queued"
  | "verifying"
  | "installing"
  | "healthy"
  | "rolled_back"
  | "failed"

export interface InstallInfo {
  running_version: string
  staged_version: string | null
  /** updater 不可用（没配令牌 / 连不上）时页面退回手动 rst-update.sh 提示 */
  updater:
    | { available: true; updaterVersion: number | null; busy: boolean }
    | { available: false; reason: string }
  install: {
    state: InstallState
    version?: string
    from_version?: string
    message?: string
    log?: string[]
    updated_at?: string
  } | null
  /** 仅前端：跟进太久没有任何进展，放弃轮询（见 useInstallStatus） */
  stalled?: boolean
}

export const ACTIVE_INSTALL_STATES: ReadonlySet<InstallState> = new Set([
  "queued",
  "verifying",
  "installing",
])

export const installKeys = {
  status: ["release", "install"] as const,
}

/**
 * 安装到了结局：失败 / 回滚，或 healthy 且回答这次请求的进程已经是目标版本
 * （只看 healthy 可能读到的还是重启前的旧进程）。
 */
export function installFinished(info: InstallInfo | undefined): boolean {
  if (info?.stalled) return true
  const s = info?.install
  if (!s) return false
  if (s.state === "failed" || s.state === "rolled_back") return true
  return s.state === "healthy" && info.running_version === s.version
}

/** 进行中阶段（含等每日备份跑完、拷镜像）允许长时间不变；其余卡住的形态 5 分钟就放弃跟进 */
const STALL_ACTIVE_MS = 45 * 60_000
const STALL_OTHER_MS = 5 * 60_000

/**
 * 安装进度。follow（本页点过安装）或服务端报告安装进行中时每 2 秒查一次，到结局即停。
 * app 重启期间请求会失败（连接被拒 / 反代 502），页面把失败当成「重启中」：这里不重试、
 * 失败时沿用上次的数据继续轮询。
 *
 * 不能无限轮询：进度（状态 / 更新时间 / 回答请求的版本 / 请求失败）超过时限没有任何变化，
 * 就返回带 stalled 的数据当作结局（app 一直起不来、状态丢了、healthy 却一直是旧进程等）。
 */
export interface ProgressTracker {
  key: string
  since: number
  last?: InstallInfo
}

/**
 * 每次轮询的结果过一遍：返回要交给页面的数据（可能带 stalled），或 null 表示请求失败、
 * 照常抛错（页面显示「重启中」）。info 为 null 即这次请求失败。纯函数（除了改 p），便于测试。
 */
export function trackInstallProgress(
  p: ProgressTracker,
  info: InstallInfo | null,
  follow: boolean,
  now: number
): InstallInfo | null {
  const base = info ?? p.last
  const s = base?.install
  const watching = follow || (!!s && ACTIVE_INSTALL_STATES.has(s.state))
  if (!watching || (info && installFinished(info))) {
    p.key = ""
    if (info) p.last = info
    return info
  }
  const key = info ? `${s?.state}|${s?.updated_at}|${info.running_version}` : `error|${s?.state}`
  if (key !== p.key) {
    p.key = key
    p.since = now
  }
  const limit = info && s && ACTIVE_INSTALL_STATES.has(s.state) ? STALL_ACTIVE_MS : STALL_OTHER_MS
  if (base && now - p.since > limit) return { ...base, stalled: true }
  if (info) p.last = info
  return info
}

export function useInstallStatus(follow: boolean) {
  const progress = useRef<ProgressTracker>({ key: "", since: 0 })
  // follow 与进度跟踪只影响何时放弃轮询，不是数据身份：放进 key 会拆成两份缓存，
  // 点安装后写入的 queued 就落不到正在轮询的那份上
  // eslint-disable-next-line @tanstack/query/exhaustive-deps
  return useQuery({
    queryKey: installKeys.status,
    queryFn: async (): Promise<InstallInfo> => {
      let info: InstallInfo | null = null
      let failure: Error | null = null
      try {
        const { res, parsed } = await call("/api/admin/release/install", "GET")
        if (!res.ok || !parsed) throw new Error(errorMessage(parsed, `HTTP ${res.status}`))
        info = parsed as InstallInfo
      } catch (e) {
        failure = e instanceof Error ? e : new Error(String(e))
      }
      const out = trackInstallProgress(progress.current, info, follow, Date.now())
      if (!out) throw failure ?? new Error("install status unavailable")
      return out
    },
    refetchInterval: (query) => {
      const data = query.state.data
      const failed = query.state.status === "error"
      if (!failed && installFinished(data)) return false
      const active = !!data?.install && ACTIVE_INSTALL_STATES.has(data.install.state)
      return follow || active ? 2000 : false
    },
    retry: false,
  })
}

export function useInstallRelease() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (version: string) => {
      const res = await apiFetch("/api/admin/release/install", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ version }),
      })
      const parsed = await res.json().catch(() => null)
      if (!res.ok) throw new Error(errorMessage(parsed, `HTTP ${res.status}`))
      return parsed as { accepted: boolean; install: InstallInfo["install"] }
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: installKeys.status }),
  })
}

/** 下载并验签暂存，不安装；安装由后台「立即安装」（updater 侧车）或宿主 rst-update.sh 完成 */
export function useDownloadRelease() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: () => post<{ ok: true }>("/api/admin/release/download"),
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: releaseKeys.status }),
  })
}

// ---------------------------------------------------------------------------
// 更新记录与更新后的提示
// ---------------------------------------------------------------------------

export interface UpdateRecord {
  id: string
  from: string | null
  to: string
  result: "SUCCESS" | "FAILED" | "ROLLED_BACK"
  /** 这次操作结束后在跑的版本 */
  running: string
  method: "ONLINE" | "INSTALLER" | "CLI" | null
  operator: string | null
  message: string | null
  finishedAt: string
  notes: ReleaseNote[]
}

export interface UpdateHistoryData {
  records: UpdateRecord[]
  /** 没有记录时：当前及之前共三个版本的说明 */
  recent: ReleaseNote[]
}

async function getJson<T>(path: string): Promise<T> {
  const { res, parsed } = await call(path, "GET")
  if (!res.ok || !parsed) throw new Error(errorMessage(parsed, `HTTP ${res.status}`))
  return parsed as T
}

export function useUpdateHistory() {
  return useQuery({
    queryKey: releaseKeys.history,
    queryFn: () => getJson<UpdateHistoryData>("/api/admin/release/history"),
  })
}

export interface UpdateNoticeData {
  from: string | null
  to: string
  notes: ReleaseNote[]
}

/** 每次进后台查一次，不随导航重查 */
export function useUpdateNotice() {
  return useQuery({
    queryKey: releaseKeys.notice,
    queryFn: async () =>
      (await getJson<{ notice: UpdateNoticeData | null }>("/api/admin/release/notice")).notice,
    staleTime: Infinity,
    retry: false,
  })
}

export function useAckUpdateNotice() {
  return useMutation({ mutationFn: () => post<{ ok: true }>("/api/admin/release/notice/ack") })
}
