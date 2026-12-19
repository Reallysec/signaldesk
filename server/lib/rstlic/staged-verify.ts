// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 一键安装前的复核:用**当前运行的可信镜像**重新验证 app 暂存的 release。
 *
 * why:release-store 在 app 进程里验过签,但一键安装让 app 能直接触发 updater(updater
 * 握着 docker.sock,等于宿主 root)。app 被攻破不能等于能装任意镜像,所以 updater 在
 * docker load 之前,把签名原文与镜像拷到 app 写不到的私有目录,再用正在跑的那版镜像里的
 * 这段代码(dist-server/cli/verify-release.js,`docker run --network none`,只读挂载)
 * 重走一遍信任链:
 *
 *   签名 manifest(内嵌公钥,同 license 信任锚)
 *     → manifest 里的 bundle sha256 == 交付包的 sha256
 *     → 交付包里唯一的 SignalDesk-images-<v>.tar 成员的 sha256 == 待加载镜像拷贝的 sha256
 *
 * (manifest 若直接列 kind=image 构件,镜像 sha256 在签名集里即可,不需要包。)
 * 另外拒绝降级:签名合法的旧版本(可能带已知漏洞)不能借一键安装装回来,版本必须比
 * 本镜像自己的 APP_VERSION 新。
 *
 * 只读文件,不联网;任何不符都抛 ReleaseError / ManifestVerifyError。
 */
import { createHash } from 'node:crypto'
import { closeSync, constants, createReadStream, existsSync, fstatSync, openSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { basename } from 'node:path'
import { Transform, Writable } from 'node:stream'

import { ManifestVerifyError, ReleaseError, ReleaseStore, verLte } from './release-store'
import { extractTarGz } from './tar-extract'
import type { Pem } from './verifier'

export interface StagedVerifyInput {
  /** 信任锚(内嵌公钥 + 经内嵌公钥背书的轮换 key)。 */
  pems: Pem | Iterable<Pem>
  /** 签名 manifest 原文(release-store 落在 staging/manifest.token)。 */
  tokenFile: string
  /** 待 docker load 的镜像 tar(私有拷贝)。 */
  imageFile: string
  /**
   * 交付包;manifest 直接列 image 构件时可缺。可以是 app 可写的原件(不拷贝,省一份包的磁盘):
   * 以 O_NOFOLLOW|O_NONBLOCK 打开、fstat 确认是普通文件,再用同一个 fd 一遍读完,包的 sha256
   * 与包内镜像成员的 sha256 出自同一串字节,读的过程中原件被改只会让结果对不上而被拒。
   */
  bundleFile?: string
  /** 调用方要装的版本(请求里的版本,也必须等于暂存指针的 staged_version)。 */
  expectedVersion: string
  /** 本镜像自己的版本(APP_VERSION),用于拒绝降级与重装。 */
  runningVersion: string
  /** 执行安装的 rst-update.sh 能力版本,过 min_updater_version 门禁。 */
  updaterVersion: number
}

export interface StagedVerifyResult {
  version: string
  image_sha256: string
}

/**
 * 打开普通文件:不跟随最后一级符号链接、不在 FIFO 上阻塞,fstat 不是普通文件就拒绝。
 * (Windows 上没有这两个标志,按 0 处理;只影响本地跑测试。)
 */
function openRegular(file: string): number {
  let fd: number
  try {
    fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
  } catch (e) {
    throw new ManifestVerifyError(`无法打开 ${basename(file)}: ${(e as NodeJS.ErrnoException).code ?? 'error'}`)
  }
  if (!fstatSync(fd).isFile()) {
    closeSync(fd)
    throw new ManifestVerifyError(`${basename(file)} 不是普通文件`)
  }
  return fd
}

async function sha256File(file: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream('', { fd: openRegular(file) })) hash.update(chunk as Buffer)
  return hash.digest('hex')
}

/** 同一个 fd 一遍读完交付包:整包 sha256 + 包内镜像成员(可能 0 个或多个)的 sha256。 */
async function digestBundle(bundle: string, version: string): Promise<{ sha256: string; members: string[] }> {
  const wanted = `SignalDesk-images-${version}.tar`
  const whole = createHash('sha256')
  const members: string[] = []
  const raw = createReadStream('', { fd: openRegular(bundle) })
  const tee = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      whole.update(chunk)
      cb(null, chunk)
    },
  })
  raw.on('error', (e) => tee.destroy(e))
  try {
    await extractTarGz(raw.pipe(tee), (name) => {
      // 与 release-store.unpackBundle 同一匹配规则:去掉顶层目录后按成员名比
      const rel = name.includes('/') ? name.slice(name.indexOf('/') + 1) : name
      if (rel !== wanted) return null
      const hash = createHash('sha256')
      const stream = new Writable({
        write(chunk: Buffer, _enc, cb) {
          hash.update(chunk)
          cb()
        },
        final(cb) {
          members.push(hash.digest('hex'))
          cb()
        },
      })
      return { stream }
    })
  } catch (e) {
    throw new ManifestVerifyError(`交付包无法读取: ${(e as Error).message}`)
  } finally {
    raw.destroy()
  }
  return { sha256: whole.digest('hex'), members }
}

export async function verifyStagedRelease(input: StagedVerifyInput): Promise<StagedVerifyResult> {
  const token = (await readFile(input.tokenFile, 'utf-8')).trim()
  // 复用 release-store 的验签 + 信封 + updater 门禁,保证两边判定一致
  const manifest = new ReleaseStore({
    pems: input.pems,
    appVersion: input.runningVersion,
    updaterVersion: input.updaterVersion,
  }).verifyManifest(token)

  const version = manifest.release_version
  if (version !== input.expectedVersion) {
    throw new ManifestVerifyError(`签名 manifest 的版本 ${version} 与请求安装的 ${input.expectedVersion} 不符`)
  }
  if (verLte(version, input.runningVersion)) {
    throw new ReleaseError(`拒绝安装 ${version}:不比运行中的 ${input.runningVersion} 新(防降级)`)
  }

  const imageSha = await sha256File(input.imageFile)
  const signed = (kind: string, sha: string) =>
    manifest.artifacts.some((a) => a.kind === kind && a.sha256 === sha)

  if (signed('image', imageSha)) return { version, image_sha256: imageSha }

  if (!input.bundleFile || !existsSync(input.bundleFile)) {
    throw new ManifestVerifyError('镜像不在签名 manifest 中,且没有可复核的交付包')
  }
  const bundle = await digestBundle(input.bundleFile, version)
  if (!signed('bundle', bundle.sha256)) {
    throw new ManifestVerifyError('交付包 sha256 与签名 manifest 不符')
  }
  const wanted = `SignalDesk-images-${version}.tar`
  if (bundle.members.length === 0) throw new ManifestVerifyError(`交付包里没有 ${wanted}`)
  if (bundle.members.length > 1) throw new ManifestVerifyError(`交付包里有 ${bundle.members.length} 个 ${wanted}`)
  if (bundle.members[0] !== imageSha) {
    throw new ManifestVerifyError('镜像 tar 与交付包里的不一致')
  }
  return { version, image_sha256: imageSha }
}
