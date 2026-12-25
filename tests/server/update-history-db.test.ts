// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from 'vitest'

/**
 * services/update-history.ts 的真库测试：updater 的结果与当前版本怎样变成更新记录和更新后提示。
 * updater 状态与运行版本用替身，去重（唯一键）、排序走真实数据库。
 * 需要可达的 Postgres（TEST_DATABASE_URL 或 DATABASE_URL），否则跳过。
 */
process.env.JWT_SECRET ||= 'test-jwt-secret-at-least-32-chars-long-xxxx'
const DB_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || ''
const hasDb = /:\/\/[^@]+@[^:/]+:\d+\//.test(DB_URL)
if (hasDb) process.env.DATABASE_URL = DB_URL

const h = vi.hoisted(() => ({ version: '1.1.0', state: null as any, staged: null as any }))
vi.mock('../../server/lib/version', () => ({
  get APP_VERSION() {
    return h.version
  },
}))
vi.mock('../../server/services/updater', () => ({ getUpdaterState: async () => h.state }))
vi.mock('../../server/services/license', () => ({
  getReleaseStore: () => ({ stagedNotes: async () => h.staged }),
}))
const note = (version: string) => ({ version, published_at: '', notes_zh: `zh ${version}`, notes_en: `en ${version}` })
vi.mock('../../server/lib/release-notes', async (orig) => ({
  ...(await orig<typeof import('../../server/lib/release-notes')>()),
  // 镜像里只有到当前版本为止的说明
  packagedReleaseNotes: () =>
    ['1.6.0', '1.5.0', '1.4.0', '1.3.0', '1.2.0', '1.1.0']
      .filter((v) => v <= h.version)
      .map((version) => ({ version, published_at: '', notes_zh: `zh ${version}`, notes_en: `en ${version}` })),
}))

let prisma: any
let svc: typeof import('../../server/services/update-history')

let clock = 0
/** updater 的一次结局；时间总比已有记录晚 */
const status = (over: Record<string, unknown>) => {
  clock += 1000
  const at = new Date(Date.now() + clock).toISOString()
  h.state = {
    available: true,
    updater_version: 3,
    busy: false,
    install: { state: 'healthy', requested_by: 'admin@example.com', started_at: at, updated_at: at, message: '', ...over },
  }
}
const idle = () => (h.state = { available: true, updater_version: 3, busy: false, install: null })
const upgrade = async (from: string, to: string, over: Record<string, unknown> = {}) => {
  h.version = to
  status({ version: to, from_version: from, ...over })
  await svc.reconcileUpdates()
}
const versions = (notes: Array<{ version: string }>) => notes.map((n) => n.version)

beforeAll(async () => {
  if (!hasDb) return
  prisma = (await import('../../server/lib/prisma')).prisma
  svc = await import('../../server/services/update-history')
})
beforeEach(async () => {
  if (!hasDb) return
  await prisma.systemUpdate.deleteMany()
  h.version = '1.1.0'
  h.staged = null
  clock = 0
  idle()
})
afterAll(async () => {
  if (hasDb) await prisma.systemUpdate.deleteMany()
})

describe.skipIf(!hasDb)('系统更新记录', () => {
  it('全新安装：没有记录、没有提示，给当前及之前共三版说明', async () => {
    h.version = '1.4.0'
    await svc.reconcileUpdates()
    const r = await svc.getUpdateHistory()
    expect(r.records).toEqual([])
    expect(versions(r.recent)).toEqual(['1.4.0', '1.3.0', '1.2.0'])
    expect(await svc.getUpdateNotice()).toBeNull()
  })

  it('跨版本升级：记录和提示都含跳过的版本；任一管理员知道了就不再提示', async () => {
    await svc.reconcileUpdates()
    await upgrade('1.1.0', '1.4.0')
    await svc.reconcileUpdates() // 同一结果再读一次不重复
    const { records } = await svc.getUpdateHistory()
    expect(records).toHaveLength(1)
    expect(records[0]).toMatchObject({
      from: '1.1.0',
      to: '1.4.0',
      result: 'SUCCESS',
      method: 'ONLINE',
      operator: 'admin@example.com',
    })
    expect(versions(records[0].notes)).toEqual(['1.4.0', '1.3.0', '1.2.0'])
    const n = await svc.getUpdateNotice()
    expect(n).toMatchObject({ from: '1.1.0', to: '1.4.0' })
    expect(versions(n!.notes)).toEqual(['1.4.0', '1.3.0', '1.2.0'])
    await svc.acknowledgeUpdateNotice()
    expect(await svc.getUpdateNotice()).toBeNull()
  })

  it('没有 updater 结果也能从版本变化记下来，结果到了补全同一条，已看过的标记保留', async () => {
    await svc.reconcileUpdates()
    h.version = '1.2.0'
    await svc.reconcileUpdates()
    expect((await svc.getUpdateHistory()).records[0]).toMatchObject({ from: '1.1.0', to: '1.2.0', method: null })
    await svc.acknowledgeUpdateNotice()
    await upgrade('1.1.0', '1.2.0', { requested_by: 'installer' })
    const { records } = await svc.getUpdateHistory()
    expect(records).toHaveLength(1)
    expect(records[0]).toMatchObject({ method: 'INSTALLER', operator: null })
    expect(await svc.getUpdateNotice()).toBeNull()
  })

  it('失败并回滚：结果、当前版本、原因正确，说明取自签名清单；不弹提示', async () => {
    await svc.reconcileUpdates()
    h.staged = { version: '1.3.0', notes: [note('1.3.0'), note('1.2.0'), note('1.1.0')] }
    status({ state: 'rolled_back', version: '1.3.0', from_version: '1.1.0', message: '未过健康检查' })
    await svc.reconcileUpdates()
    h.staged = null // 之后暂存区换了别的版本，记录里的说明还在
    const { records } = await svc.getUpdateHistory()
    expect(records[0]).toMatchObject({ result: 'ROLLED_BACK', to: '1.3.0', running: '1.1.0', message: '未过健康检查' })
    expect(versions(records[0].notes)).toEqual(['1.3.0', '1.2.0'])
    expect(await svc.getUpdateNotice()).toBeNull()
  })

  it('四次更新只给最近三次，新的在前；连续没人看过的提示合并', async () => {
    await svc.reconcileUpdates()
    for (const [a, b] of [['1.1.0', '1.2.0'], ['1.2.0', '1.3.0'], ['1.3.0', '1.4.0'], ['1.4.0', '1.5.0']]) await upgrade(a, b)
    const { records } = await svc.getUpdateHistory()
    expect(records.map((r) => r.to)).toEqual(['1.5.0', '1.4.0', '1.3.0'])
    expect(await svc.getUpdateNotice()).toMatchObject({ from: '1.1.0', to: '1.5.0' })
  })

  it('安装进行中不下结论：新进程先起来，之后仍可能回滚', async () => {
    await svc.reconcileUpdates()
    h.version = '1.2.0'
    status({ state: 'installing', version: '1.2.0', from_version: '1.1.0' })
    expect(await svc.reconcileUpdates()).toBe('active')
    expect((await svc.getUpdateHistory()).records).toEqual([])
  })

  it('失败后由 --recover 收尾：改原来那条，不另算一次，重复读也不变', async () => {
    await svc.reconcileUpdates()
    status({ state: 'failed', version: '1.2.0', from_version: '1.1.0', message: 'x' })
    await svc.reconcileUpdates()
    status({ state: 'rolled_back', version: '1.2.0', from_version: '1.1.0', requested_by: 'recover', message: 'y' })
    await svc.reconcileUpdates()
    await svc.reconcileUpdates()
    const { records } = await svc.getUpdateHistory()
    expect(records).toHaveLength(1)
    expect(records[0]).toMatchObject({ result: 'ROLLED_BACK', operator: 'admin@example.com', message: 'y' })
  })

  it('刚升级到带此功能的版本：updater 里有这次的结果就用它，否则只立起点', async () => {
    h.version = '1.3.0'
    status({ version: '1.3.0', from_version: '1.2.0' })
    await svc.reconcileUpdates()
    expect((await svc.getUpdateHistory()).records).toMatchObject([{ from: '1.2.0', to: '1.3.0' }])
  })

  it('很久以前的失败不会被当成新记录；多节点并发只记一条', async () => {
    const old = new Date(Date.now() - 86_400_000).toISOString()
    status({ state: 'failed', version: '1.0.9', from_version: '1.0.8', started_at: old, updated_at: old })
    await svc.reconcileUpdates()
    await svc.reconcileUpdates()
    expect((await svc.getUpdateHistory()).records).toEqual([])
    h.version = '1.2.0'
    status({ version: '1.2.0', from_version: '1.1.0' })
    await Promise.all([1, 2, 3, 4].map(() => svc.reconcileUpdates()))
    expect((await svc.getUpdateHistory()).records).toHaveLength(1)
  })
})
