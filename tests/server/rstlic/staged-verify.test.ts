// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'

import { verifyStagedRelease } from '../../../server/lib/rstlic/staged-verify'
import { makeMinter } from './minter'
import { tarGz } from './tar-fixture'

/**
 * 一键安装前的复核(updater 用当前运行镜像里的 verify-release 跑这段)。
 * app 被攻破时它能改暂存区里的任何东西:换镜像、换包、伪造签名、塞旧版本——都必须拒。
 */
const m = makeMinter(2048)
const other = makeMinter(2048)
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex')

describe('verifyStagedRelease', () => {
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'stagedverify-'))
  })
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  const IMAGE = Buffer.from('docker save output '.repeat(50))

  /** 写一套暂存拷贝:manifest.token + bundle + image,返回 verify 调用参数。 */
  function stage(opts: {
    version?: string
    image?: Buffer
    bundleImage?: Buffer
    bundle?: Buffer
    signer?: typeof m
    appId?: string
    extraMembers?: Array<{ name: string; content: Buffer }>
    signImageDirectly?: boolean
  } = {}) {
    const version = opts.version ?? '1.3.0'
    const bundle =
      opts.bundle ??
      tarGz([
        { name: `SignalDesk-${version}/docker-compose.yml`, content: Buffer.from('services: {}') },
        { name: `SignalDesk-${version}/SignalDesk-images-${version}.tar`, content: opts.bundleImage ?? IMAGE },
        ...(opts.extraMembers ?? []),
      ])
    const token = (opts.signer ?? m).signToken({
      app_id: opts.appId ?? 'signaldesk',
      release_version: version,
      artifacts: opts.signImageDirectly
        ? [{ kind: 'image', sha256: sha(IMAGE), size: IMAGE.length }]
        : [{ kind: 'bundle', sha256: sha(bundle), size: bundle.length }],
      min_updater_version: 2,
    })
    writeFileSync(join(dir, 'manifest.token'), token + '\n')
    writeFileSync(join(dir, 'bundle'), bundle)
    writeFileSync(join(dir, 'image'), opts.image ?? IMAGE)
    return {
      pems: m.publicPem,
      tokenFile: join(dir, 'manifest.token'),
      imageFile: join(dir, 'image'),
      bundleFile: join(dir, 'bundle'),
      expectedVersion: version,
      runningVersion: '1.2.5',
      updaterVersion: 3,
    }
  }

  it('签名 → 包 → 包内镜像全链对上:通过', async () => {
    const res = await verifyStagedRelease(stage())
    expect(res).toEqual({ version: '1.3.0', image_sha256: sha(IMAGE) })
  })

  it('manifest 直接列 image 构件时不需要包', async () => {
    const input = stage({ signImageDirectly: true })
    const res = await verifyStagedRelease({ ...input, bundleFile: join(dir, 'missing') })
    expect(res.image_sha256).toBe(sha(IMAGE))
  })

  it('镜像被换掉(包没动):拒绝', async () => {
    await expect(verifyStagedRelease(stage({ image: Buffer.from('evil image') }))).rejects.toThrow(/不一致/)
  })

  it('包被篡改(镜像与包内一致但包不是签名的那个):拒绝', async () => {
    const input = stage()
    const evil = Buffer.from('evil image')
    writeFileSync(
      input.bundleFile,
      tarGz([{ name: 'SignalDesk-1.3.0/SignalDesk-images-1.3.0.tar', content: evil }])
    )
    writeFileSync(input.imageFile, evil)
    await expect(verifyStagedRelease(input)).rejects.toThrow(/交付包 sha256/)
  })

  it('别的私钥签的 manifest:拒绝', async () => {
    await expect(verifyStagedRelease(stage({ signer: other }))).rejects.toThrow(/验签失败/)
  })

  it('签名被改过一个字节:拒绝', async () => {
    const input = stage()
    const { readFileSync } = await import('node:fs')
    const [p, s] = readFileSync(input.tokenFile, 'utf-8').trim().split('.')
    const flipped = (s[0] === 'A' ? 'B' : 'A') + s.slice(1)
    writeFileSync(input.tokenFile, `${p}.${flipped}`)
    await expect(verifyStagedRelease(input)).rejects.toThrow(/验签失败/)
  })

  it('错 app_id:拒绝', async () => {
    await expect(verifyStagedRelease(stage({ appId: 'other-app' }))).rejects.toThrow(/app_id/)
  })

  it('降级(签名合法的旧版本):拒绝', async () => {
    await expect(verifyStagedRelease(stage({ version: '1.2.3' }))).rejects.toThrow(/防降级/)
  })

  it('重装同一版本:拒绝', async () => {
    await expect(verifyStagedRelease(stage({ version: '1.2.5' }))).rejects.toThrow(/防降级/)
  })

  it('请求的版本与签名版本不符:拒绝', async () => {
    const input = stage()
    await expect(verifyStagedRelease({ ...input, expectedVersion: '1.4.0' })).rejects.toThrow(/不符/)
  })

  it('包里镜像成员重名(构造过的包):拒绝', async () => {
    const input = stage({
      extraMembers: [{ name: 'SignalDesk-1.3.0/SignalDesk-images-1.3.0.tar', content: Buffer.from('x') }],
    })
    await expect(verifyStagedRelease(input)).rejects.toThrow(/2 个/)
  })

  it('真实 tar 的结束标记后还有记录填充:整包 sha256 仍按全部字节算,通过', async () => {
    const { gzipSync, gunzipSync } = await import('node:zlib')
    const tar = gunzipSync(
      tarGz([{ name: 'SignalDesk-1.3.0/SignalDesk-images-1.3.0.tar', content: IMAGE }])
    )
    // GNU tar 把归档补齐到 10240 字节的记录;结束标记之后的零也在包的 sha256 里
    const padded = gzipSync(Buffer.concat([tar, Buffer.alloc(10240 - (tar.length % 10240))]))
    const res = await verifyStagedRelease(stage({ bundle: padded }))
    expect(res.image_sha256).toBe(sha(IMAGE))
  })

  it.skipIf(process.platform === 'win32')('交付包是符号链接:拒绝(O_NOFOLLOW)', async () => {
    const input = stage()
    const { renameSync, symlinkSync } = await import('node:fs')
    renameSync(input.bundleFile, join(dir, 'real-bundle'))
    symlinkSync(join(dir, 'real-bundle'), input.bundleFile)
    await expect(verifyStagedRelease(input)).rejects.toThrow(/无法打开|不是普通文件/)
  })

  it('交付包是目录(不是普通文件):拒绝', async () => {
    const input = stage()
    const { mkdirSync } = await import('node:fs')
    rmSync(input.bundleFile)
    mkdirSync(input.bundleFile)
    await expect(verifyStagedRelease(input)).rejects.toThrow(/无法打开|不是普通文件/)
  })

  it('updater 太旧(min_updater_version 门禁):拒绝', async () => {
    await expect(verifyStagedRelease({ ...stage(), updaterVersion: 1 })).rejects.toThrow(/updater/)
  })
})
