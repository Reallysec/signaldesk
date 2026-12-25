// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { makeMinter } from './minter'

/**
 * 发现新版本:读公开仓最新 Release 的签名清单 release-manifest.token(与 EAC 网关同一做法)。
 * 社区版启动即查;比运行版本新才出 offer,地址指向该版本 Release;签名不对、清单还没传(404)、
 * 断网、限流都静默且 offer 不动;SIGNALDESK_UPDATE_CHECK=0 一次都不发。
 *
 * 这里是没有许可证实现的社区版构建(不 import ee),走真实的 initLicense 与
 * ReleaseStore.verifyManifest,只替换两处:信任锚换成测试铸币器的公钥、fetch 换成假的。
 * 离线证不查更新那条在 tests/ee/license-offline-update.test.ts。
 */

const BASE = 'https://github.com/reallysec/signaldesk/releases'

const { trust } = vi.hoisted(() => ({ trust: { keys: [] as string[] } }))

vi.mock('../../../server/lib/rstlic', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../server/lib/rstlic')>()
  return { ...actual, RELEASE_PUBLIC_KEYS: trust.keys }
})
vi.mock('../../../server/lib/prisma', () => ({
  prisma: { license: { upsert: vi.fn(async () => ({})) } },
}))

const minter = makeMinter(2048)
const stranger = makeMinter(2048)
const lic = await import('../../../server/services/license')
const { APP_VERSION } = await import('../../../server/lib/version')

const SHA = 'c'.repeat(64)
const manifest = (version: string, signer = minter, over: Record<string, unknown> = {}) =>
  signer.signToken({
    app_id: 'signaldesk',
    release_version: version,
    artifacts: [{ kind: 'bundle', sha256: SHA, size: 42 }],
    min_updater_version: 1,
    ...over,
  })

const fetchMock = vi.fn()
const serve = (body: string, status = 200) => fetchMock.mockResolvedValue(new Response(body, { status }))

beforeAll(() => {
  trust.keys.push(minter.publicPem)
})

beforeEach(() => {
  process.env.RSTLIC_DATA_DIR = mkdtempSync(join(tmpdir(), 'sd-update-'))
  delete process.env.RSTLIC_LICENSE_TOKEN
  delete process.env.SIGNALDESK_UPDATE_CHECK
  delete process.env.SIGNALDESK_UPDATE_URL
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  lic.stopLicense()
  vi.unstubAllGlobals()
})

describe('从 GitHub 签名清单发现新版本', () => {
  it('SIGNALDESK_UPDATE_CHECK=0:启动与手动检查都不发请求', async () => {
    process.env.SIGNALDESK_UPDATE_CHECK = '0'
    serve(manifest('9.9.9'))
    await lic.initLicense()
    await lic.checkForUpdateNow()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(lic.isUpdateCheckEnabled()).toBe(false)
  })

  it('社区版启动即查最新 Release 的清单,不带任何参数;与运行版本相同 → 无 offer', async () => {
    serve(manifest(APP_VERSION))
    await lic.initLicense()
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    expect(String(fetchMock.mock.calls[0][0])).toBe(`${BASE}/latest/download/release-manifest.token`)
    await vi.waitFor(() => expect(lic.getReleaseOffer()).toBeNull())
  })

  it('有新版 → offer 指向该版本 Release 的清单与交付包,手动检查同样生效', async () => {
    serve(manifest(APP_VERSION))
    await lic.initLicense()
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    serve(manifest('9.9.9'))
    const offer = await lic.checkForUpdateNow()
    expect(offer).toEqual({
      version: '9.9.9',
      manifest_url: `${BASE}/download/v9.9.9/release-manifest.token`,
      artifacts: [{ kind: 'bundle', sha256: SHA, size: 42, url: `${BASE}/download/v9.9.9/SignalDesk-9.9.9.tar.gz` }],
      notes: [],
    })
    expect(lic.getReleaseOffer()?.version).toBe('9.9.9')
  })

  it('别的密钥签的清单 → 不提示,offer 不动,不抛错', async () => {
    serve(manifest('9.9.9', stranger))
    await lic.initLicense()
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    await expect(lic.checkForUpdateNow()).resolves.toBeNull()
  })

  it('别的产品的清单 → 不提示', async () => {
    serve(manifest('9.9.9', minter, { app_id: 'rst_elastic_ai_copilot' }))
    await lic.initLicense()
    await expect(lic.checkForUpdateNow()).resolves.toBeNull()
  })

  it('清单还没上传(404)、断网、限流 → 静默,已有 offer 不变', async () => {
    serve(manifest('9.9.9'))
    await lic.initLicense()
    await vi.waitFor(() => expect(lic.getReleaseOffer()?.version).toBe('9.9.9'))
    serve('Not Found', 404)
    await expect(lic.checkForUpdateNow()).resolves.toMatchObject({ version: '9.9.9' })
    fetchMock.mockRejectedValue(new TypeError('fetch failed'))
    await expect(lic.checkForUpdateNow()).resolves.toMatchObject({ version: '9.9.9' })
    serve('rate limited', 429)
    await expect(lic.checkForUpdateNow()).resolves.toMatchObject({ version: '9.9.9' })
  })

  it('SIGNALDESK_UPDATE_URL 换成镜像,下载地址跟着换', async () => {
    process.env.SIGNALDESK_UPDATE_URL = 'https://mirror.test/sd/releases/'
    serve(manifest('9.9.9'))
    await lic.initLicense()
    await vi.waitFor(() => expect(lic.getReleaseOffer()?.version).toBe('9.9.9'))
    expect(String(fetchMock.mock.calls[0][0])).toBe('https://mirror.test/sd/releases/latest/download/release-manifest.token')
    expect(lic.getReleaseOffer()?.artifacts?.[0].url).toBe('https://mirror.test/sd/releases/download/v9.9.9/SignalDesk-9.9.9.tar.gz')
  })

  it('已经起过再 initLicense(产品内激活 / 解绑):马上重查一次,不等 24 小时', async () => {
    serve(manifest(APP_VERSION))
    await lic.initLicense()
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    serve(manifest('9.9.9'))
    await lic.initLicense()
    await vi.waitFor(() => expect(lic.getReleaseOffer()?.version).toBe('9.9.9'))
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })
})
