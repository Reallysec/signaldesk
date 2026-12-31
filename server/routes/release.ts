// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * P2 在线更新 —— admin release 端点。
 *
 * GET  /api/admin/release/status   查看当前版本 / 可用更新 / 暂存态
 * POST /api/admin/release/download 下载并验证暂存最新 release(不安装)
 * GET  /api/admin/release/install  一键安装状态(updater 侧车是否可用 + 进度)
 * POST /api/admin/release/install  安装当前已暂存的版本(转发给 updater;不可用时页面退回手动 rst-update.sh)
 * GET  /api/admin/release/history  最近三次更新(含每一版说明);没有记录时给最近三版说明
 * GET  /api/admin/release/notice   更新后的提示;POST /notice/ack 点「知道了」,对所有管理员生效
 *
 * 仅 OPS_ADMIN 可操作。下载会验签 manifest + 逐构件 sha256,fail-closed。
 */
import { Hono, type Context } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { z } from 'zod'

import { auth, requireRoles, type AuthUser } from '../middleware/auth'
import { writeAuditLog } from '../services/audit'
import { auditRequestContext } from '../services/audit-view'
import { getUpdaterState, requestUpdaterInstall, type UpdaterState } from '../services/updater'
import { APP_VERSION } from '../lib/version'
import { resolveLang } from '../lib/locale'
import { toEnglish } from '../lib/messages'
import { notesBetween } from '../lib/release-notes'
import {
  acknowledgeUpdateNotice,
  getUpdateHistory,
  getUpdateNotice,
  safeReconcile,
} from '../services/update-history'
import {
  checkForUpdateNow,
  getLicenseState,
  getReleaseOffer,
  getReleaseStore,
  isUpdateCheckEnabled,
} from '../services/license'
import { ReleaseError, verLte, type ReleaseOffer } from '../lib/rstlic/release-store'
import type { AppEnv } from '../types'

export const releaseRoutes = new Hono<AppEnv>()

releaseRoutes.use('*', auth())
releaseRoutes.use('*', requireRoles('OPS_ADMIN'))

/** GET /status —— license 状态 + 可用更新提示 + 已暂存 release。 */
releaseRoutes.get('/status', async (c) => {
  const store = getReleaseStore()
  const offer = getReleaseOffer()
  const staged = store ? await store.status() : null
  return c.json({
    license: getLicenseState(),
    // 公开仓最新 Release 的签名清单比运行版本新(在线证的心跳也可能带回)→ 有 offer。
    available: await availableView(offer),
    staged,
    updateCheck: updateCheckState(),
  })
})

/** 可用版本 + 当前版本到它之间每一版的说明;取不到说明时 notes 为空,页面照实写,不挡更新 */
async function availableView(offer: ReleaseOffer | null) {
  if (!offer?.version) return null
  let notes = offer.notes ?? []
  if (!notes.length) {
    // 心跳带回的提示不含说明:已经下载过的话,从暂存的签名清单取
    const staged = await getReleaseStore()?.stagedNotes()
    if (staged?.version === offer.version) notes = staged.notes
  }
  return { version: offer.version, notes: notesBetween(notes, APP_VERSION, offer.version) }
}

/** 无证且 SIGNALDESK_UPDATE_CHECK=0 时为 disabled:设置页据此提示并禁用「检查更新」。 */
function updateCheckState(): 'enabled' | 'disabled' {
  return getLicenseState().mode === 'unlicensed' && !isUpdateCheckEnabled() ? 'disabled' : 'enabled'
}

/**
 * POST /check —— 立即查一次更新:读 GitHub 签名清单;在线证先补一次心跳;离线证不出网。
 * 返回同 /status 形状。
 */
releaseRoutes.post('/check', async (c) => {
  const offer = await checkForUpdateNow()
  const store = getReleaseStore()
  const staged = store ? await store.status() : null
  return c.json({
    license: getLicenseState(),
    available: await availableView(offer),
    staged,
    updateCheck: updateCheckState(),
  })
})

/** POST /download —— 下载并验证暂存最新 release。 */
releaseRoutes.post('/download', async (c) => {
  const store = getReleaseStore()
  const offer = getReleaseOffer()
  if (!store) throw new HTTPException(503, { message: 'release 暂存器未初始化' })
  if (!offer) throw new HTTPException(400, { message: '当前无可用更新' })

  try {
    const staged = await store.downloadAndStage(offer)
    return c.json({ ok: true, staged })
  } catch (e) {
    if (e instanceof ReleaseError) {
      // 验签/sha/版本/updater 门禁失败 —— 客户端可纠正的拒绝。
      throw new HTTPException(422, { message: e.message })
    }
    throw e
  }
})

// ---------------------------------------------------------------------------
// 一键安装(1.2.5 起):转发给 updater 侧车。updater 装前用当前运行镜像复核签名与 sha256,
// 这里只做门禁(管理员、版本对得上、updater 可用)、幂等与审计。
// ---------------------------------------------------------------------------

/** 确认框里展示的版本原样带回:确认期间若重新下载了别的版本,拒绝而不是装错。 */
const installSchema = z.object({ version: z.string().regex(/^[0-9]+(\.[0-9]+){1,3}$/) }).strict()

/** 返回给页面的 updater 状态;不可用时页面退回「在宿主执行 rst-update.sh」的老提示。 */
function updaterView(state: UpdaterState) {
  return state.available
    ? { available: true as const, updaterVersion: state.updaterVersion, busy: state.busy }
    : { available: false as const, reason: state.reason }
}

/** updater / 宿主脚本写的 message 是中文，按请求语言翻译后再给页面；存库与日志仍是原文 */
function localizeMessage<T extends { message?: string | null }>(c: Context, item: T): T {
  return item.message && resolveLang(c) === 'en' ? { ...item, message: toEnglish(item.message) } : item
}

function unavailable(reason: string): never {
  throw new HTTPException(503, { message: `updater 不可用(${reason}),请在宿主执行 rst-update.sh 安装` })
}

/**
 * GET /install —— updater 是否可用 + 最近一次安装进度 + 本进程版本。
 * 页面在 app 重启期间轮询它:请求失败当成「重启中」,恢复后 running_version 即新版本。
 */
releaseRoutes.get('/install', async (c) => {
  const state = await getUpdaterState()
  const store = getReleaseStore()
  const staged = store ? await store.status() : null
  return c.json({
    running_version: APP_VERSION,
    staged_version: staged?.staged_version ?? null,
    updater: updaterView(state),
    install: state.available && state.install ? localizeMessage(c, state.install) : null,
  })
})

/** POST /install —— 安装当前已暂存的版本。重复点击幂等:进行中直接返回当前进度,不再触发。 */
releaseRoutes.post('/install', async (c) => {
  const parsed = installSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) throw new HTTPException(400, { message: '参数不合法' })
  const { version } = parsed.data

  const store = getReleaseStore()
  const staged = store ? await store.status() : null
  if (!staged?.staged_version || verLte(staged.staged_version, APP_VERSION)) {
    throw new HTTPException(409, { message: '没有待安装的暂存版本' })
  }
  if (staged.staged_version !== version) {
    throw new HTTPException(409, { message: `暂存的版本已变为 ${staged.staged_version},请刷新页面后再确认` })
  }

  const state = await getUpdaterState()
  if (!state.available) unavailable(state.reason)
  // 幂等只认 updater 自己的 busy:状态文件停在进行中但 updater 并没在装(被杀后没来得及恢复),
  // 不能因此永远拒绝;交给 updater 判断(它在跑就回 busy,没跑就重新开始)
  if (state.busy) {
    return c.json({ accepted: false, install: state.install && localizeMessage(c, state.install) })
  }

  // updater 只留最近一次的结果,新的安装会盖掉它:先把上一次的记下来
  await safeReconcile(state)

  const user = c.get('user') as AuthUser
  const res = await requestUpdaterInstall(version, user.email)
  if (!res.ok) {
    if (res.state && !res.state.available) unavailable(res.state.reason)
    throw new HTTPException(502, { message: res.error ?? 'updater 拒绝了安装请求' })
  }
  if (res.accepted) {
    // 安装是整站级动作,审计按租户分链:记在操作人当前作用域租户下,与其他管理操作一致
    writeAuditLog({
      tenantId: c.get('tenantId') as string,
      userId: user.userId,
      userName: user.name,
      type: 'SYSTEM_UPDATE',
      action: `一键安装更新 ${APP_VERSION} → ${version}`,
      severity: 'WARNING',
      resourceType: 'Release',
      resourceId: version,
      resourceName: `SignalDesk ${version}`,
      metadata: { from: APP_VERSION, to: version },
      ...auditRequestContext(c),
    })
  }
  return c.json({ accepted: res.accepted, install: res.install && localizeMessage(c, res.install) }, res.accepted ? 202 : 200)
})

/** GET /history —— 最近三次更新;顺带把 updater 的最新结果记下来。 */
releaseRoutes.get('/history', async (c) => {
  const { records, recent } = await getUpdateHistory()
  return c.json({ records: records.map((r) => localizeMessage(c, r)), recent })
})

/** GET /notice —— 更新后的提示,没有则 null。 */
releaseRoutes.get('/notice', async (c) => c.json({ notice: await getUpdateNotice() }))

/** POST /notice/ack —— 任意一位管理员点过「知道了」,所有管理员都不再提示。 */
releaseRoutes.post('/notice/ack', async (c) => {
  await acknowledgeUpdateNotice()
  return c.json({ ok: true })
})
