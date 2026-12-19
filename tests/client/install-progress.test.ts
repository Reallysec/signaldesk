// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect } from 'vitest'

import {
  installFinished,
  trackInstallProgress,
  type InstallInfo,
  type ProgressTracker,
} from '@/features/settings/update/api'

/**
 * 一键安装页的轮询不能无限进行:进度长时间不变就给出 stalled 结局。
 * 重启期间请求失败照常当成「重启中」,但 app 一直起不来也要有尽头。
 */
const info = (install: InstallInfo['install'], running = '1.2.5'): InstallInfo => ({
  running_version: running,
  staged_version: '1.2.6',
  updater: { available: true, updaterVersion: 3, busy: false },
  install,
})
const MIN = 60_000

describe('installFinished', () => {
  it('healthy 只有在回答请求的已是目标版本时才算完成', () => {
    expect(installFinished(info({ state: 'healthy', version: '1.2.6' }, '1.2.5'))).toBe(false)
    expect(installFinished(info({ state: 'healthy', version: '1.2.6' }, '1.2.6'))).toBe(true)
    expect(installFinished(info({ state: 'rolled_back', version: '1.2.6' }))).toBe(true)
    expect(installFinished({ ...info(null), stalled: true })).toBe(true)
    expect(installFinished(info(null))).toBe(false)
  })
})

describe('trackInstallProgress', () => {
  it('重启期间请求失败:5 分钟内返回 null(当成重启中),超过即 stalled', () => {
    const p: ProgressTracker = { key: '', since: 0 }
    expect(trackInstallProgress(p, info({ state: 'installing', version: '1.2.6', updated_at: 'a' }), true, 0)?.stalled).toBeFalsy()
    expect(trackInstallProgress(p, null, true, 1 * MIN)).toBeNull()
    expect(trackInstallProgress(p, null, true, 5 * MIN)).toBeNull()
    const out = trackInstallProgress(p, null, true, 7 * MIN)
    expect(out?.stalled).toBe(true)
    expect(installFinished(out ?? undefined)).toBe(true)
  })

  it('healthy 但一直是旧进程回答:5 分钟后 stalled', () => {
    const p: ProgressTracker = { key: '', since: 0 }
    const stuck = info({ state: 'healthy', version: '1.2.6', updated_at: 'b' }, '1.2.5')
    expect(trackInstallProgress(p, stuck, true, 0)?.stalled).toBeFalsy()
    expect(trackInstallProgress(p, stuck, true, 6 * MIN)?.stalled).toBe(true)
  })

  it('点了安装但状态一直为空:5 分钟后 stalled', () => {
    const p: ProgressTracker = { key: '', since: 0 }
    expect(trackInstallProgress(p, info(null), true, 0)?.stalled).toBeFalsy()
    expect(trackInstallProgress(p, info(null), true, 6 * MIN)?.stalled).toBe(true)
  })

  it('进行中阶段只要状态在变就不算卡住;不变也给到 45 分钟(等每日备份、拷镜像)', () => {
    const p: ProgressTracker = { key: '', since: 0 }
    trackInstallProgress(p, info({ state: 'verifying', version: '1.2.6', updated_at: 't0' }), true, 0)
    expect(trackInstallProgress(p, info({ state: 'installing', version: '1.2.6', updated_at: 't1' }), true, 30 * MIN)?.stalled).toBeFalsy()
    expect(trackInstallProgress(p, info({ state: 'installing', version: '1.2.6', updated_at: 't1' }), true, 70 * MIN)?.stalled).toBeFalsy()
    expect(trackInstallProgress(p, info({ state: 'installing', version: '1.2.6', updated_at: 't1' }), true, 80 * MIN)?.stalled).toBe(true)
  })

  it('没在跟进时原样返回,失败照常抛(null)', () => {
    const p: ProgressTracker = { key: '', since: 0 }
    const done = info({ state: 'healthy', version: '1.2.5' })
    expect(trackInstallProgress(p, done, false, 0)).toBe(done)
    expect(trackInstallProgress(p, null, false, 99 * MIN)).toBeNull()
  })
})
