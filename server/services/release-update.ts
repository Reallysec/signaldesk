// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 发现新版本 + 在线更新的下载暂存器。社区版与企业版都有。
 *
 * 每天读公开仓最新 Release 里的签名清单 release-manifest.token(与 EAC 网关同一做法)。
 * 只向 GitHub 发一个不带任何参数的 GET,不向版权人发送任何
 * 数据(LICENSE-COMMERCIAL.md 第 6 条)。信任锚是内嵌公钥,GitHub 只是存放处:签名不过不提示,下载时
 * ReleaseStore 还会再验一次签名并逐字节核对 sha256。
 *
 * 企业版在线证的心跳也可能带回更新提示(setReleaseOffer)。离线证不出网;
 * SIGNALDESK_UPDATE_CHECK=0 关掉(气隙环境),SIGNALDESK_UPDATE_URL 换成镜像
 * (形如 https://github.com/<owner>/<repo>/releases)。
 */
import { logger } from '../lib/logger'
import { APP_VERSION } from '../lib/version'
import { ManifestVerifyError, ReleaseStore, verLte, type ReleaseOffer } from '../lib/rstlic/release-store'

const UPDATE_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000
const UPDATE_URL = 'https://github.com/reallysec/signaldesk/releases'
const MANIFEST_ASSET = 'release-manifest.token'

let releaseOffer: ReleaseOffer | null = null
let releaseStore: ReleaseStore | null = null
let updateCheckTimer: ReturnType<typeof setInterval> | null = null
let started = false
let isOffline: () => boolean = () => false
let autoCheckAllowed: () => boolean = () => true

/** 自动检查(启动、重新 init、每日定时)。手动「检查更新」不受 autoCheckAllowed 限制 */
function autoCheck(): void {
  if (autoCheckAllowed()) void checkGithubRelease()
}

function updateBaseUrl(): string {
  return ((process.env.SIGNALDESK_UPDATE_URL || '').trim() || UPDATE_URL).replace(/\/+$/, '')
}

export function isUpdateCheckEnabled(): boolean {
  const v = (process.env.SIGNALDESK_UPDATE_CHECK || '').trim().toLowerCase()
  return !(v === '0' || v === 'false' || v === 'off')
}

/**
 * 建下载暂存器并开始定期检查。信任锚由调用方给:与许可证验签同一套(内嵌公钥 + 轮换背书)。
 *
 * 产品内激活 / 解绑会再走一遍 initLicense:定时器不重复起,但要马上重查一次 ——
 * initLicense 刚清掉了 offer(授权模式可能变了),不重查就要等下一个 24 小时周期。
 */
export function startReleaseUpdates(opts: {
  trustedPems: () => Buffer[]
  /** 离线证:任何时候都不出网(气隙环境) */
  isOffline: () => boolean
  /** 此刻能不能自动查。许可证验证失败时不自动查:与拆分前一致(失败分支从不排更新检查);
   *  产品内贴错证时会按在线证试验一遍再换回原证,原证是离线证的话这一查就让气隙环境出了网 */
  autoCheckAllowed: () => boolean
}): void {
  isOffline = opts.isOffline
  autoCheckAllowed = opts.autoCheckAllowed
  if (started) {
    if (isUpdateCheckEnabled()) autoCheck()
    return
  }
  started = true
  releaseStore = new ReleaseStore({
    pems: opts.trustedPems(),
    appVersion: APP_VERSION,
    // 宿主 rst-update.sh 的能力版本。1.2.0 起随包的是 2（升级时暂停备份、已迁移不回滚），发版清单要求 >= 2：
    // 1.1.x 带的 v1 脚本会在健康超时后切回旧镜像、跑在新 schema 上，所以 1.1.x 只能重跑 install.sh 升级。
    updaterVersion: parseInt(process.env.RST_UPDATER_VERSION || '2', 10) || 2,
    logger: { warn: (m) => logger.warn(`[Release] ${m}`), info: (m) => logger.info(`[Release] ${m}`) },
  })
  if (!isUpdateCheckEnabled()) {
    logger.info('[Release] SIGNALDESK_UPDATE_CHECK=0,不检查更新(离线环境用交付包升级)')
    return
  }
  // 启动时查一次但不等它:断网时 15 秒超时不该拖慢启动
  autoCheck()
  updateCheckTimer = setInterval(autoCheck, UPDATE_CHECK_INTERVAL_MS)
  if (typeof updateCheckTimer.unref === 'function') updateCheckTimer.unref()
}

export function stopReleaseUpdates(): void {
  if (updateCheckTimer) {
    clearInterval(updateCheckTimer)
    updateCheckTimer = null
  }
  started = false
}

/** 最新可用更新提示(无则 null)。 */
export function getReleaseOffer(): ReleaseOffer | null {
  return releaseOffer
}

/** 企业版心跳带回的更新提示 */
export function setReleaseOffer(offer: ReleaseOffer | null): void {
  releaseOffer = offer
}

export function resetReleaseOffer(): void {
  releaseOffer = null
}

/** release 下载暂存器(未初始化则 null)。 */
export function getReleaseStore(): ReleaseStore | null {
  return releaseStore
}

/**
 * 读公开仓最新 Release 的签名清单,比运行版本新则生成与心跳同形状的 offer
 * (清单与交付包都指向该版本的 Release 下载地址),否则清空 offer。
 * 清单还没上传(404)、断网、限流、验签失败:只记日志、offer 不动 —— 更新检查绝不能
 * 变成错误,也不阻塞启动。验签失败记 warn:GitHub 上的文件被换过才会这样。
 */
export async function checkGithubRelease(): Promise<ReleaseOffer | null> {
  if (isOffline() || !isUpdateCheckEnabled() || !releaseStore) return releaseOffer
  const base = updateBaseUrl()
  try {
    const r = await fetch(`${base}/latest/download/${MANIFEST_ASSET}`, {
      signal: AbortSignal.timeout(15_000),
      headers: { 'User-Agent': `signaldesk/${APP_VERSION}` },
    })
    if (r.status === 404) {
      logger.info('[Release] 最新 Release 还没有签名清单,暂不提示更新')
      return releaseOffer
    }
    if (!r.ok) throw new Error(`HTTP ${r.status}`)
    // 请求在路上时授权可能换成了离线证(产品内激活):结果丢掉,气隙环境不该有更新提示
    if (isOffline()) return releaseOffer
    const manifest = releaseStore.verifyManifest(await r.text())
    const v = manifest.release_version
    if (verLte(v, APP_VERSION)) {
      releaseOffer = null
      logger.info(`[Release] 已是最新版本(最新 ${v})`)
      return null
    }
    const dl = `${base}/download/v${v}`
    // 只认交付包:各版本是同一个包,ReleaseStore 从里面拆出镜像与 rst-update.sh。
    const artifacts = manifest.artifacts
      .filter((a) => a.kind === 'bundle')
      .map((a) => ({ ...a, url: `${dl}/SignalDesk-${v}.tar.gz` }))
    if (artifacts.length === 0) throw new Error(`签名清单 ${v} 里没有交付包`)
    releaseOffer = { version: v, manifest_url: `${dl}/${MANIFEST_ASSET}`, artifacts, notes: manifest.release_notes }
    logger.info(`[Release] 可更新至 ${v}`)
  } catch (e) {
    const level = e instanceof ManifestVerifyError ? 'warn' : 'info'
    logger[level](`[Release] 检查更新失败(忽略,下次再试): ${(e as Error).message}`)
  }
  return releaseOffer
}
