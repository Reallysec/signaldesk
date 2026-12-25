// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync, existsSync, readdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'

import { ReleaseStore, ReleaseError, ManifestVerifyError } from '../../../server/lib/rstlic/release-store'
import { makeMinter } from './minter'

const m = makeMinter(2048)

/** 造一个签名 manifest + 对应的假构件字节 + release 提示。 */
function makeRelease(opts: { version: string; content: string; kind?: string; appId?: string; notes?: unknown }) {
  const bytes = Buffer.from(opts.content, 'utf-8')
  const sha = createHash('sha256').update(bytes).digest('hex')
  const manifest = m.signToken({
    app_id: opts.appId ?? 'signaldesk',
    release_version: opts.version,
    artifacts: [{ kind: opts.kind ?? 'image', sha256: sha, size: bytes.length }],
    min_updater_version: 1,
    ...(opts.notes === undefined ? {} : { release_notes: opts.notes }),
  })
  const release = {
    version: opts.version,
    manifest_url: 'https://x/manifest',
    artifacts: [{ kind: opts.kind ?? 'image', sha256: sha, size: bytes.length, url: 'https://x/art' }],
  }
  return { manifest, release, sha, bytes }
}

describe('ReleaseStore(P2 在线更新暂存)', () => {
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'relstore-'))
  })
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it('签名清单里的更新说明:暂存后能读出来,不写进 current.json;形状不对的条目丢掉', async () => {
    const good = { version: '2.0.0', published_at: '2027-01-01T00:00:00Z', notes_zh: '中', notes_en: 'en' }
    const { manifest, release, bytes } = makeRelease({
      version: '2.0.0',
      content: 'IMG',
      notes: [good, { version: '1.9"; rm -rf /', notes_en: 'x' }, 'junk', { version: '1.8.0' }],
    })
    const s = store({ manifest, bytes })
    await s.downloadAndStage(release)
    expect(await s.stagedNotes()).toEqual({ version: '2.0.0', notes: [good] })
    expect(readFileSync(join(dir, 'current.json'), 'utf-8')).not.toContain('release_notes')
  })

  it('旧清单没有更新说明:照常暂存,说明为空', async () => {
    const { manifest, release, bytes } = makeRelease({ version: '2.0.0', content: 'IMG' })
    const s = store({ manifest, bytes })
    expect(await s.stagedNotes()).toBeNull()
    await s.downloadAndStage(release)
    expect(await s.stagedNotes()).toEqual({ version: '2.0.0', notes: [] })
  })

  function store(deps: { manifest: string; bytes?: Buffer; onVerifyFailed?: (r: string) => void }) {
    return new ReleaseStore({
      pems: m.publicPem,
      releaseDir: dir,
      appVersion: '1.0.0',
      updaterVersion: 1,
      fetchText: async () => deps.manifest,
      // 下载器:写入构件字节并返回其真实 sha256(bytes 被替换即模拟传输篡改)。
      downloadTo: async (_url, dest) => {
        const b = deps.bytes ?? Buffer.from('')
        const { writeFileSync } = await import('node:fs')
        writeFileSync(dest, b)
        return createHash('sha256').update(b).digest('hex')
      },
      onVerifyFailed: deps.onVerifyFailed,
    })
  }

  it('happy path:验证通过 → 写指针 + 落构件', async () => {
    const { manifest, release, sha, bytes } = makeRelease({ version: '1.1.0', content: 'new-image' })
    const s = store({ manifest, bytes })
    const st = await s.downloadAndStage(release)
    expect(st.staged_version).toBe('1.1.0')
    expect(existsSync(join(dir, 'staging', sha))).toBe(true)
    const ptr = JSON.parse(readFileSync(join(dir, 'current.json'), 'utf-8'))
    expect(ptr.staged_version).toBe('1.1.0')
    expect(ptr.manifest.app_id).toBe('signaldesk')
  })

  it('sha256 不符(传输篡改)→ 清空暂存 + 触发 onVerifyFailed', async () => {
    const { manifest, release } = makeRelease({ version: '1.1.0', content: 'real' })
    let reported = ''
    // 下载器返回不同字节 → 算出的 sha 与 manifest 不符
    const s = store({ manifest, bytes: Buffer.from('TAMPERED'), onVerifyFailed: (r) => (reported = r) })
    await expect(s.downloadAndStage(release)).rejects.toBeInstanceOf(ManifestVerifyError)
    expect(reported).toContain('sha256')
    // 暂存被清空,指针从未写
    expect(readdirSync(join(dir, 'staging'))).toHaveLength(0)
    expect(existsSync(join(dir, 'current.json'))).toBe(false)
  })

  it('manifest app_id 不符 → ManifestVerifyError,不下载', async () => {
    const { manifest, release, bytes } = makeRelease({ version: '1.1.0', content: 'x', appId: 'other-app' })
    const s = store({ manifest, bytes })
    await expect(s.downloadAndStage(release)).rejects.toBeInstanceOf(ManifestVerifyError)
    expect(existsSync(join(dir, 'current.json'))).toBe(false)
  })

  it('release 不比运行版本新 → ReleaseError', async () => {
    const { manifest, release, bytes } = makeRelease({ version: '1.0.0', content: 'x' })
    const s = store({ manifest, bytes })
    await expect(s.downloadAndStage(release)).rejects.toBeInstanceOf(ReleaseError)
  })

  it('构件不在签名 manifest 中 → ManifestVerifyError', async () => {
    const { manifest, release, bytes } = makeRelease({ version: '1.1.0', content: 'x' })
    // 篡改 release 提示,声称一个 manifest 里没有的构件 sha
    const forged = {
      ...release,
      artifacts: [{ kind: 'image', sha256: 'b'.repeat(64), size: 1, url: 'https://x/art' }],
    }
    const s = store({ manifest, bytes })
    await expect(s.downloadAndStage(forged)).rejects.toBeInstanceOf(ManifestVerifyError)
  })
})

// ---------------------------------------------------------------------------
// kind=bundle:交付包本身作为构件,拆出 image + updater,包保留
// ---------------------------------------------------------------------------
import { tarGz } from './tar-fixture'

describe('ReleaseStore(kind=bundle 交付包)', () => {
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'relbundle-'))
  })
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  function bundleRelease(bytes: Buffer, version = '1.1.0') {
    const sha = createHash('sha256').update(bytes).digest('hex')
    const manifest = m.signToken({
      app_id: 'signaldesk',
      release_version: version,
      artifacts: [{ kind: 'bundle', sha256: sha, size: bytes.length }],
      min_updater_version: 1,
    })
    const release = {
      version,
      manifest_url: 'https://x/manifest',
      artifacts: [{ kind: 'bundle', sha256: sha, size: bytes.length, url: 'https://x/bundle.tar.gz' }],
    }
    const s = new ReleaseStore({
      pems: m.publicPem,
      releaseDir: dir,
      appVersion: '1.0.0',
      updaterVersion: 1,
      fetchText: async () => manifest,
      downloadTo: async (_url, dest) => {
        const { writeFileSync } = await import('node:fs')
        writeFileSync(dest, bytes)
        return createHash('sha256').update(bytes).digest('hex')
      },
    })
    return { s, release, sha, manifest }
  }

  it('拆出 image + updater,文件名即内容 sha256;包与签名原文保留供 verify-release 复核', async () => {
    const image = Buffer.from('fake docker save output'.repeat(100))
    const updater = Buffer.from('#!/usr/bin/env bash\necho updater\n')
    const bytes = tarGz([
      { name: 'SignalDesk-1.1.0/docker-compose.yml', content: Buffer.from('services: {}') },
      { name: 'SignalDesk-1.1.0/SignalDesk-images-1.1.0.tar', content: image },
      { name: 'SignalDesk-1.1.0/rst-update.sh', content: updater },
    ])
    const { s, release, sha, manifest } = bundleRelease(bytes)
    const st = await s.downloadAndStage(release)
    const imageSha = createHash('sha256').update(image).digest('hex')
    const updaterSha = createHash('sha256').update(updater).digest('hex')
    expect(st.artifacts.map((a) => [a.kind, a.sha256])).toEqual([
      ['bundle', sha],
      ['image', imageSha],
      ['updater', updaterSha],
    ])
    expect(readFileSync(join(dir, 'staging', imageSha))).toEqual(image)
    expect(readFileSync(join(dir, 'staging', updaterSha))).toEqual(updater)
    expect(readFileSync(join(dir, 'staging', sha))).toEqual(bytes)
    // 签名原文落盘(指针里只有解码后的明文,没有签名)
    expect(readFileSync(join(dir, 'staging', 'manifest.token'), 'utf-8').trim()).toBe(manifest)
    // rst-update.sh 按 "kind":"image"…"sha256" 在指针里找镜像
    const ptr = readFileSync(join(dir, 'current.json'), 'utf-8')
    expect(ptr).toMatch(new RegExp(`"kind":"image"[^}]*"sha256":"${imageSha}"`))
  })

  it('包里没有镜像 tar → ReleaseError,暂存清空,指针不写', async () => {
    const bytes = tarGz([{ name: 'SignalDesk-1.1.0/rst-update.sh', content: Buffer.from('x') }])
    const { s, release } = bundleRelease(bytes)
    await expect(s.downloadAndStage(release)).rejects.toThrow(/镜像 tar/)
    expect(readdirSync(join(dir, 'staging'))).toHaveLength(0)
    expect(existsSync(join(dir, 'current.json'))).toBe(false)
  })

  it('不是合法 tar.gz → ReleaseError,暂存清空', async () => {
    const { s, release } = bundleRelease(Buffer.from('definitely not gzip'))
    await expect(s.downloadAndStage(release)).rejects.toBeInstanceOf(ReleaseError)
    expect(readdirSync(join(dir, 'staging'))).toHaveLength(0)
  })
})
