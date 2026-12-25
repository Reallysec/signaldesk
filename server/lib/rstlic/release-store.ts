// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * P2 在线更新:release 下载器 + 暂存(TS port of release_store.py)。
 *
 * 消费心跳带回的 `release` 提示(client.ts 的 ReleaseOffer),把镜像/构件 tar 下载到
 * 暂存区,并在任何东西落地前验签名 manifest + 逐构件 sha256。它**不安装** —— 安装是
 * 宿主上的 scripts/rst-update.sh。本模块只负责把一个**已验证、完整**的 release 落到磁盘,
 * fail-closed。
 *
 * 保证(与 Python 版一致):
 *  - manifest 用 RSA-PSS 验签(复用 verifier.verifyToken,发版信任锚)后才使用。
 *  - min_updater_version 门禁:本机 rst-update.sh 太旧则拒绝并给可操作提示。
 *  - 每个构件边流式下载边算 sha256,写到 `<sha>.part`;任一 sha256 不符 → 清空暂存,
 *    当前安装/指针原封不动(fail-closed 核心不变量)。
 *  - 指针(current.json)在全部构件验证通过后才原子翻转。
 */
import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { mkdir, readFile, rename, rm, writeFile, readdir, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { Readable, Writable } from 'node:stream'
import { once } from 'node:events'

import { type LicenseError } from './errors'
import { verifyToken, type Pem } from './verifier'
import { extractTarGz } from './tar-extract'
import { APP_VERSION } from '../version'
import { sanitizeReleaseNotes, type ReleaseNote } from '../release-notes'

/** P2 在线更新:更新提示(企业版心跳带回,或社区版读 GitHub 签名清单得出,design §4.1)。 */
export interface ReleaseArtifact {
  kind?: string
  sha256?: string
  size?: number
  url?: string
}
export interface ReleaseOffer {
  version?: string
  manifest_url?: string
  artifacts?: ReleaseArtifact[]
  /** 签名清单里的更新说明；心跳带回的提示没有 */
  notes?: ReleaseNote[]
}

/** 本产品稳定 app_id;manifest 的 app_id 必须等于它。 */
const APP_ID = 'signaldesk'
const HEX = /^[0-9a-f]{64}$/
/** 暂存区里签名 manifest 原文的文件名(verify-release 复核时读它)。 */
export const MANIFEST_TOKEN_FILE = 'manifest.token'

export class ReleaseError extends Error {}
/** 签名 / app_id / sha256 校验失败 —— 入侵信号(传输篡改或探测),上报 license server(§11)。 */
export class ManifestVerifyError extends ReleaseError {}

export interface VerifiedManifest {
  app_id: string
  release_version: string
  artifacts: Array<{ kind?: string; sha256: string; size?: number }>
  min_updater_version: number
  /** 1.3.3 起的清单才有；同一签名覆盖 */
  release_notes: ReleaseNote[]
}

export interface ReleaseStatus {
  running_version: string
  updater_version: number
  staged_version: string | null
  artifacts: Array<{ kind?: string; sha256: string; size?: number }>
  staged_at: string | null
  min_updater_version?: number
}

export interface ReleaseStoreDeps {
  /** 发版信任锚 PEM(embedded-key.ts 的发版公钥,由 resolveTrustedPems 解析;不含许可证公钥)。 */
  pems: Pem | Iterable<Pem>
  /** release 暂存根目录(默认 cwd/data/release)。 */
  releaseDir?: string
  /** 本机运行版本(与心跳上报的 app_version 一致,默认 package.json 的 version)。 */
  appVersion?: string
  /** 本机 rst-update.sh 的能力版本(默认 1)。 */
  updaterVersion?: number
  /** 拉 manifest 文本(注入便于测试;默认全局 fetch)。 */
  fetchText?: (url: string) => Promise<string>
  /** 流式下载 url→dest 并返回实际写入的 sha256(注入便于测试)。 */
  downloadTo?: (url: string, dest: string) => Promise<string>
  /** 验签失败上报钩子(§11);其自身异常被吞,绝不掩盖原始失败。 */
  onVerifyFailed?: (reason: string) => void
  logger?: { warn: (m: string) => void; info: (m: string) => void }
}

/** 版本号 → 数字元组,逐段比较(忽略非数字后缀,如 1.2.0-rc1 的 rc1)。 */
function verTuple(v: string): number[] {
  return String(v || '')
    .split('.')
    .map((part) => parseInt(part, 10) || 0)
}
export function verLte(a: string, b: string): boolean {
  const ta = verTuple(a)
  const tb = verTuple(b)
  const n = Math.max(ta.length, tb.length)
  for (let i = 0; i < n; i++) {
    const x = ta[i] ?? 0
    const y = tb[i] ?? 0
    if (x < y) return true
    if (x > y) return false
  }
  return true // 相等 → a <= b
}

async function defaultFetchText(url: string): Promise<string> {
  const r = await fetch(url, { signal: AbortSignal.timeout(30_000) })
  if (!r.ok) throw new ReleaseError(`fetch manifest failed: HTTP ${r.status}`)
  return r.text()
}

async function defaultDownloadTo(url: string, dest: string): Promise<string> {
  const r = await fetch(url, { signal: AbortSignal.timeout(300_000) })
  if (!r.ok || !r.body) throw new ReleaseError(`download failed: HTTP ${r.status}`)
  const hash = createHash('sha256')
  const out = createWriteStream(dest)
  const nodeStream = Readable.fromWeb(r.body as Parameters<typeof Readable.fromWeb>[0])
  for await (const chunk of nodeStream) {
    hash.update(chunk)
    if (!out.write(chunk)) await once(out, 'drain')
  }
  out.end()
  await once(out, 'finish')
  return hash.digest('hex')
}

export class ReleaseStore {
  private readonly pems: Pem | Iterable<Pem>
  private readonly dir: string
  private readonly appVersion: string
  private readonly updaterVersion: number
  private readonly fetchText: (url: string) => Promise<string>
  private readonly downloadTo: (url: string, dest: string) => Promise<string>
  private readonly onVerifyFailed?: (reason: string) => void
  private readonly log: NonNullable<ReleaseStoreDeps['logger']>

  constructor(deps: ReleaseStoreDeps) {
    this.pems = deps.pems
    this.dir = deps.releaseDir ?? join(process.cwd(), 'data', 'release')
    this.appVersion = deps.appVersion ?? APP_VERSION
    this.updaterVersion = deps.updaterVersion ?? 1
    this.fetchText = deps.fetchText ?? defaultFetchText
    this.downloadTo = deps.downloadTo ?? defaultDownloadTo
    this.onVerifyFailed = deps.onVerifyFailed
    this.log = deps.logger ?? { warn() {}, info() {} }
  }

  private get staging(): string {
    return join(this.dir, 'staging')
  }
  private get pointer(): string {
    return join(this.dir, 'current.json')
  }

  /** RSA-PSS 验签 manifest + 信封校验。抛 ReleaseError / ManifestVerifyError。 */
  verifyManifest(token: string): VerifiedManifest {
    let payload: Record<string, unknown>
    try {
      payload = verifyToken(token.trim(), this.pems) as Record<string, unknown>
    } catch (e) {
      throw new ManifestVerifyError(`manifest 验签失败: ${(e as LicenseError).message}`)
    }
    if (payload.app_id !== APP_ID) {
      throw new ManifestVerifyError(`manifest app_id 不符: ${String(payload.app_id)}`)
    }
    const version = payload.release_version
    if (typeof version !== 'string' || !version.trim()) {
      throw new ReleaseError('manifest 缺 release_version')
    }
    const arts = payload.artifacts
    if (!Array.isArray(arts) || arts.length === 0) {
      throw new ReleaseError('manifest 缺 artifacts')
    }
    for (const a of arts) {
      const sha = (a as { sha256?: unknown }).sha256
      if (typeof sha !== 'string' || !HEX.test(sha)) {
        throw new ManifestVerifyError('manifest artifact sha256 必须是 64 位小写 hex')
      }
    }
    const minUp = Number(payload.min_updater_version) || 0
    if (minUp > this.updaterVersion) {
      throw new ReleaseError(
        `此 release 需要 updater 版本 >= ${minUp},本机为 ${this.updaterVersion}。` +
          `请从客户控制台下载更新的 rst-update.sh 后重试。`
      )
    }
    return {
      app_id: APP_ID,
      release_version: version,
      artifacts: arts as VerifiedManifest['artifacts'],
      min_updater_version: minUp,
      release_notes: sanitizeReleaseNotes(payload.release_notes),
    }
  }

  /** 已暂存版本的更新说明：读暂存区里的签名原文重新验签，读不到或验不过就当没有 */
  async stagedNotes(): Promise<{ version: string; notes: ReleaseNote[] } | null> {
    try {
      const m = this.verifyManifest(await readFile(join(this.staging, MANIFEST_TOKEN_FILE), 'utf-8'))
      return { version: m.release_version, notes: m.release_notes }
    } catch {
      return null
    }
  }

  /**
   * 拉取 + 验证 manifest,再把每个构件下载 + 验证到全新暂存区。返回 status()。
   * 任一环节失败抛 ReleaseError(fail-closed);验签失败额外触发 onVerifyFailed(§11)。
   */
  async downloadAndStage(release: ReleaseOffer): Promise<ReleaseStatus> {
    try {
      return await this._downloadAndStage(release)
    } catch (e) {
      if (e instanceof ManifestVerifyError && this.onVerifyFailed) {
        try {
          this.onVerifyFailed(e.message)
        } catch (err) {
          this.log.warn(`verify-failed 上报钩子异常: ${(err as Error).message}`)
        }
      }
      throw e
    }
  }

  private async _downloadAndStage(release: ReleaseOffer): Promise<ReleaseStatus> {
    if (!release || !release.manifest_url) {
      throw new ReleaseError('release 提示缺 manifest_url')
    }

    // 1. manifest:拉取 + 验签 + 信封 + updater 门禁。
    const token = (await this.fetchText(release.manifest_url)).trim()
    const manifest = this.verifyManifest(token)
    if (verLte(manifest.release_version, this.appVersion)) {
      throw new ReleaseError(`release ${manifest.release_version} 不比运行中的 ${this.appVersion} 新`)
    }
    const signedShas = new Set(manifest.artifacts.map((a) => a.sha256))

    // ponytail: 略去下载前的磁盘余量预检(Node 跨平台 statfs 不稳)。
    // 磁盘写满 → 下载抛错 → catch 清空暂存,指针原封不动,fail-closed 不变。
    // 若日后 release 体积很大要快速失败,再加 fs.statfs 预检。

    // 2. 全新暂存,逐个下载心跳广告的构件。
    await this.resetStaging()
    const staged: Array<{ kind?: string; sha256: string; size?: number }> = []
    for (const a of release.artifacts ?? []) {
      const sha = a.sha256
      if (!sha || !signedShas.has(sha)) {
        // 服务端元数据谎报了构件 —— 签名 manifest 才是权威。fail-closed 中止。
        await this.resetStaging()
        throw new ManifestVerifyError(`构件 ${sha} 不在签名 manifest 中`)
      }
      const part = join(this.staging, `${sha}.part`)
      const got = await this.downloadTo(a.url!, part)
      if (got !== sha) {
        await this.resetStaging() // 清掉半成品;指针/current 不动
        throw new ManifestVerifyError(`${a.kind} 构件 sha256 不符`)
      }
      await rename(part, join(this.staging, sha))
      if (a.kind === 'bundle') {
        // 交付包本身(与公开 Release 同一个文件):sha256 刚对上签名 manifest,包内内容
        // 由同一签名覆盖。拆出 rst-update.sh 要装的 image(+ updater)构件。
        // 1.2.5 起包本身保留:签名只覆盖包的 sha256,镜像 tar 的 sha256 是这里自己算的。
        // 一键安装前,updater 要用当前运行的可信镜像重走「签名 → 包 → 包内镜像」这条链
        // (verify-release),包删了链就断了。代价是暂存区多占一份包,下次下载时整体清空。
        staged.push({ kind: 'bundle', sha256: sha, size: a.size })
        staged.push(...(await this.unpackBundle(join(this.staging, sha), manifest.release_version)))
      } else {
        staged.push({ kind: a.kind, sha256: sha, size: a.size })
      }
    }

    // 签名原文一并落盘:指针里的 manifest 是解码后的明文,不带签名,宿主侧无从复核。
    await writeFile(join(this.staging, MANIFEST_TOKEN_FILE), token + '\n', 'utf-8')

    // 3. 全部验证通过后才原子翻转指针 —— rst-update.sh 读它安装,内嵌已验 manifest 免重取。
    // 更新说明不写进指针：rst-update.sh 用 sed 按键名取值，说明正文里出现同名键会取错
    const { release_notes: _notes, ...pointerManifest } = manifest
    await this.writePointer({
      staged_version: manifest.release_version,
      manifest: pointerManifest,
      artifacts: staged,
      min_updater_version: manifest.min_updater_version,
      staged_at: new Date().toISOString(),
    })
    this.log.info(`release 已暂存: ${manifest.release_version}(${staged.length} 构件)`)
    return this.status()
  }

  /**
   * 从已验证的交付包里取出镜像 tar 与 rst-update.sh,写成暂存区里按内容 sha256 命名的
   * 'image' / 'updater' 构件(包本身留给 verify-release 复核)。只按成员名匹配、写到我们自己
   * 起的文件名,不按包内路径解压。磁盘占用:包 + 镜像 tar 约为包体积的 4 倍。
   */
  private async unpackBundle(
    bundle: string,
    version: string
  ): Promise<Array<{ kind?: string; sha256: string; size?: number }>> {
    // 包内布局:SignalDesk-<version>/<path>
    const wanted: Record<string, string> = {
      [`SignalDesk-images-${version}.tar`]: 'image',
      'rst-update.sh': 'updater',
    }
    const out: Array<{ kind: string; sha256: string; size: number; part: string }> = []
    try {
      await extractTarGz(bundle, (name, size) => {
        const rel = name.includes('/') ? name.slice(name.indexOf('/') + 1) : name
        const kind = wanted[rel]
        if (!kind) return null
        const part = join(this.staging, `${kind}.part`)
        const hash = createHash('sha256')
        const file = createWriteStream(part)
        const entry = { kind, sha256: '', size, part }
        out.push(entry)
        // 边写边算 sha256:构件文件名就是它的内容哈希,rst-update.sh 按名取
        const stream = new Writable({
          write(chunk: Buffer, _enc, cb) {
            hash.update(chunk)
            if (file.write(chunk)) cb()
            else file.once('drain', () => cb())
          },
          final(cb) {
            file.end(() => {
              entry.sha256 = hash.digest('hex')
              cb()
            })
          },
        })
        return { stream }
      })
    } catch (e) {
      await this.resetStaging()
      throw new ReleaseError(`交付包无法拆包: ${(e as Error).message}`)
    }
    if (!out.some((a) => a.kind === 'image')) {
      await this.resetStaging()
      throw new ReleaseError(`交付包里没有 ${version} 的镜像 tar`)
    }
    const staged: Array<{ kind?: string; sha256: string; size?: number }> = []
    for (const a of out) {
      await rename(a.part, join(this.staging, a.sha256))
      staged.push({ kind: a.kind, sha256: a.sha256, size: a.size })
    }
    return staged
  }

  /** 当前暂存态(供 admin UI)。副作用:清扫孤儿 .part(如被重启打断的下载)。 */
  async status(): Promise<ReleaseStatus> {
    await this.sweepParts()
    const out: ReleaseStatus = {
      running_version: this.appVersion,
      updater_version: this.updaterVersion,
      staged_version: null,
      artifacts: [],
      staged_at: null,
    }
    let ptr: Record<string, unknown>
    try {
      ptr = JSON.parse(await readFile(this.pointer, 'utf-8'))
    } catch {
      return out
    }
    out.staged_version = (ptr.staged_version as string) ?? null
    out.artifacts = (ptr.artifacts as ReleaseStatus['artifacts']) ?? []
    out.staged_at = (ptr.staged_at as string) ?? null
    out.min_updater_version = ptr.min_updater_version as number | undefined
    return out
  }

  private async resetStaging(): Promise<void> {
    await rm(this.staging, { recursive: true, force: true })
    await mkdir(this.staging, { recursive: true })
  }

  private async writePointer(payload: Record<string, unknown>): Promise<void> {
    await mkdir(this.dir, { recursive: true })
    const tmp = this.pointer + '.tmp'
    await writeFile(tmp, JSON.stringify(payload), 'utf-8')
    await rename(tmp, this.pointer) // 原子替换
  }

  private async sweepParts(): Promise<void> {
    let entries: string[]
    try {
      entries = await readdir(this.staging)
    } catch {
      return
    }
    for (const name of entries) {
      if (name.endsWith('.part')) {
        try {
          await unlink(join(this.staging, name))
        } catch {
          /* 忽略 */
        }
      }
    }
  }
}
