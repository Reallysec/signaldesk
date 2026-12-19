// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 版本与商业特征的核心门面。
 *
 * 核心只认这里：特征键、hasFeature、版本判定、当前授权状态快照。许可证本身（在线 / 离线
 * 激活、心跳吊销、主机指纹、密封特征解封、读模型）是企业版，实现在
 * server/ee/license/runtime.ts，加载 ee 时经 registerLicenseProvider() 挂进来。
 * 开源版里没有那段代码：没有提供方时一律是社区版，商业特征关闭。
 *
 * 发版更新检查社区版也要，留在核心（release-update.ts），这里只负责起停与转发。
 */
import { logger } from '../lib/logger'
import {
  RELEASE_PUBLIC_KEYS,
  resolveTrustedPems,
  type EndorsementBundle,
} from '../lib/rstlic'
import {
  checkGithubRelease,
  getReleaseOffer,
  getReleaseStore,
  isUpdateCheckEnabled,
  resetReleaseOffer,
  setReleaseOffer,
  startReleaseUpdates,
  stopReleaseUpdates,
} from './release-update'

export { checkGithubRelease, getReleaseOffer, getReleaseStore, isUpdateCheckEnabled, setReleaseOffer }

export type LicenseStatus =
  | 'UNKNOWN'
  | 'COMMUNITY'
  | 'ACTIVE'
  | 'GRACE'
  | 'EXPIRED'
  | 'REVOKED'
  | 'INVALID'

// --- 版本与特征键(见 EDITIONS.md)-------------------------------------
/**
 * 商业特征键。**一旦发证即不可改名** —— 老许可证的 payload 里烧死了这些字符串。
 * 新增键必须同步更新 EDITIONS.md 与许可证服务器的特征清单。
 *
 * 两类强制方式:
 *  - 密封(SEC-CC-1):纯决策核加密成 dist-premium/*.sealed,无 keyring 解不开。
 *  - hasFeature():碰 DB/IO 的能力无法密封,用明文判断 —— 必须在**后端**判,
 *    前端只隐藏入口(与 src/lib/roles.ts 同一分层)。
 */
export const FEATURES = {
  // 原专业版的 7 项,2026-10-01 起并入企业版(老证 license_type 可能是 standard / professional,判定只看特征)
  // 键名沿用 ai_triage（已发证书里烧死了），2026-12 起管的是 AI 调查；建单自动分诊已开源
  AI_TRIAGE: 'ai_triage', // 明文（调查全程碰 DB + AI provider，无纯决策核可密封）
  AI_GUARDRAIL: 'ai_guardrail',
  AUTO_ASSIGNMENT: 'auto_assignment', // 密封(已实现)
  AUTOMATION_RULES: 'automation_rules', // 密封（条件求值核；规则引擎其余部分碰 DB/队列，明文在 server/ee）
  REPORTS_SCHEDULED: 'reports_scheduled',
  // Enterprise
  SSO: 'sso',
  SCIM: 'scim',
  MULTI_TENANT: 'multi_tenant',
  // 2026-12 新增：跨实例实时推送（多实例部署）。老证不带此键，多副本客户升级前需重签
  HIGH_AVAILABILITY: 'high_availability',
  // teams_groups / asset_cmdb / api_keys 已改为社区版能力(2026-09-28)。老证 payload
  // 里还带着这三个字符串,不再读取即可,无需重签。
  // sla_escalation（多级升级、多层值班）与 audit_retention_unlimited（审计保留期）同理，
  // 2026-12 起改为社区版能力。
} as const

export type FeatureKey = (typeof FEATURES)[keyof typeof FEATURES]

/**
 * 对外展示的版本名。2026-10-01 起只卖两档：社区版（无证）与企业版，原专业版的 7 项
 * 并入企业版。判定只看特征，不看档名：
 * 老的 standard / professional 证书带着付费键，一样显示企业版，能用的仍只是证上的特征。
 */
export type Edition = 'COMMUNITY' | 'TRIAL' | 'ENTERPRISE'

/** 当前授权状态快照(展示/健康检查用)。 */
export interface LicenseState {
  status: LicenseStatus
  mode: 'online' | 'offline' | 'unlicensed'
  licenseId?: string
  licenseType?: string
  expiryDate?: string
  features: string[]
  reason?: string
}

/** 许可证页额外展示的排错信息(只有企业版有) */
export interface LicenseDetails {
  fingerprint: string | null
  lastValidatedAt: Date | null
  /** 编排里给了 RSTLIC_LICENSE_TOKEN：以环境变量为准，界面不给改 */
  tokenFromEnv: boolean
}

/** 企业版许可证实现(server/ee/license/runtime.ts)向核心提供的能力 */
export interface LicenseProvider {
  /** 启动期与产品内激活 / 解绑后调用。fail-safe:验签失败只关商业特征,不抛 */
  init(): Promise<void>
  /** 停心跳等定时器 */
  stop(): void
  state(): LicenseState
  /** 许可证此刻是否仍然有效(吊销 / 过期 / 无效 / 证面到期都算否) */
  live(): boolean
  /** 证上带了这个特征且证有效。不含开发期覆盖,那个由核心判 */
  licensed(feature: string): boolean
  /** 解封并加载密封的决策核;锁定返回 null(调用方 fail-safe) */
  loadSealedModule(feature: string, sealedPath: string): Record<string, unknown> | null
  /** 手动「检查更新」前刷新授权(在线证补一次心跳) */
  refresh(): Promise<void>
  details(): Promise<LicenseDetails>
}

let provider: LicenseProvider | null = null

/** ee 加载时调用，只该调一次 */
export function registerLicenseProvider(p: LicenseProvider) {
  provider = p
}

/** 这个构建能不能激活许可证(有没有企业版许可证实现) */
export function isLicensingAvailable(): boolean {
  return provider !== null
}

const COMMUNITY_STATE: LicenseState = {
  status: 'COMMUNITY',
  mode: 'unlicensed',
  features: [],
  reason: '社区版:未激活许可证,商业特征关闭',
}

/**
 * 发版清单的信任锚:内嵌发版公钥 + RSTLIC_ENDORSED_KEYS 里经它背书的轮换 key。
 * 许可证不用这组锚,企业版按自己的许可证公钥另算(server/ee/license/runtime.ts)。
 */
export function releaseTrustedPems(): Buffer[] {
  return resolveTrustedPems({
    embeddedPems: [...RELEASE_PUBLIC_KEYS],
    endorsements: parseEndorsements(process.env.RSTLIC_ENDORSED_KEYS),
  })
}

/** RSTLIC_ENDORSED_KEYS:base64(json) 背书包,逗号分隔;坏条目跳过。 */
export function parseEndorsements(raw?: string): EndorsementBundle[] {
  if (!raw) return []
  const out: EndorsementBundle[] = []
  for (const part of raw.split(',').map((s) => s.trim()).filter(Boolean)) {
    try {
      out.push(JSON.parse(Buffer.from(part, 'base64').toString('utf-8')) as EndorsementBundle)
    } catch {
      logger.warn('[License] 跳过无法解析的 RSTLIC_ENDORSED_KEYS 条目')
    }
  }
  return out
}

// --- 起停 --------------------------------------------------------------------
/**
 * 启动期调用;企业版的产品内激活 / 解绑也经这里重来一遍。
 * 更新提示随授权模式重新得出(换成离线证时旧提示不该留着),更新检查只起一次。
 */
export async function initLicense(): Promise<void> {
  resetReleaseOffer()
  if (provider) {
    await provider.init()
  } else {
    logger.info(`[License] ${COMMUNITY_STATE.reason}`)
  }
  startReleaseUpdates({
    trustedPems: releaseTrustedPems,
    isOffline: () => getLicenseState().mode === 'offline',
    // 验证失败不自动查(见 release-update.ts);状态随心跳 / 重新激活变化,每次现判
    autoCheckAllowed: () => {
      const { status } = getLicenseState()
      return status !== 'INVALID' && status !== 'EXPIRED' && status !== 'REVOKED'
    },
  })
}

export function stopLicense(): void {
  provider?.stop()
  stopReleaseUpdates()
}

/**
 * operator 主动"检查更新":在线证先补一次心跳(刷新吊销 / grace 状态与 keyring),
 * 再查一次 GitHub 签名清单。离线证不出网,直接返回当前 offer。
 */
export async function checkForUpdateNow() {
  if (getLicenseState().mode === 'offline') return getReleaseOffer()
  await provider?.refresh()
  return checkGithubRelease()
}

// --- 对外:特征判断 -----------------------------------------------------------
/**
 * 该商业特征当前是否可用。
 *
 * 用于**碰 DB/IO、无法密封**的能力(SSO、多租户、报表、企业连接器…)。
 * 纯决策核请走密封(loadSealedModule),那是加密强制,比这强。
 *
 * 吊销/过期一律为 false —— fail-safe 与密封路径一致。
 */
export function hasFeature(feature: FeatureKey | string): boolean {
  if (DEV_FEATURES.includes('*') || DEV_FEATURES.includes(feature)) return true
  return provider?.licensed(feature) ?? false
}

/**
 * 开发期特征覆盖:LICENSE_DEV_FEATURES=* 或逗号分隔的键列表。
 *
 * why:在源码上开发商业特征不该先去生产 license 服务器签一张证。只覆盖 hasFeature
 * 这条明文门禁(B 类);密封特征(auto_assignment)没有 keyring 照样解不开,这里
 * 伪造不了,也不该伪造。NODE_ENV=production 下一律忽略,镜像里配了也不生效。
 */
const DEV_FEATURES: string[] =
  process.env.NODE_ENV === 'production'
    ? []
    : (process.env.LICENSE_DEV_FEATURES || '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)

/**
 * 解封并加载一个密封的 premium 决策核(SEC-CC-1)。社区版没有解封实现,恒为 null,
 * 调用方按「特征锁定」fail-safe。
 */
export function loadSealedModule(feature: string, sealedPath: string): Record<string, unknown> | null {
  return provider?.loadSealedModule(feature, sealedPath) ?? null
}

/**
 * 前端展示用的有效特征列表:逐个过 hasFeature,所以 LICENSE_DEV_FEATURES 覆盖与
 * 吊销/过期 fail-safe 都体现在里面。直接下发证上的特征会让开发期界面
 * 把全部商业能力当未授权画成占位卡。
 */
export function getEffectiveFeatures(): string[] {
  return Object.values(FEATURES).filter((key) => hasFeature(key))
}

/** 当前版本(对外展示用;真正的门禁是 hasFeature / 密封解封)。 */
export function getEdition(): Edition {
  const s = getLicenseState()
  // 试用发的是企业版全功能，按档名单独标出来，界面才能提示「试用剩 N 天」
  if (s.licenseType === 'trial' && s.mode !== 'unlicensed' && provider?.live()) return 'TRIAL'
  return Object.values(FEATURES).some((k) => hasFeature(k)) ? 'ENTERPRISE' : 'COMMUNITY'
}

/** 当前授权状态快照(展示/健康检查用)。 */
export function getLicenseState(): Readonly<LicenseState> {
  return provider?.state() ?? COMMUNITY_STATE
}

/** 许可证页的排错信息;社区版构建里没有 */
export async function getLicenseDetails(): Promise<LicenseDetails | null> {
  return provider ? provider.details() : null
}
