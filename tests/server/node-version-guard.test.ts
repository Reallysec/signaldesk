// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect } from 'vitest'
import { isSupportedNodeVersion, MIN_NODE_VERSION } from '../../server/lib/node-version-guard'

describe('isSupportedNodeVersion', () => {
  it('当前测试运行的 Node 满足门禁（否则 import 时已退出）', () => {
    expect(isSupportedNodeVersion(process.versions.node)).toBe(true)
  })

  it.each([
    ['20.19.5', false],
    ['22.11.9', false],
    ['22.12.0', true],
    ['22.22.2', true],
    ['24.14.0', true],
    ['26.0.0', true],
    ['18.20.8', false],
  ])('%s → %s', (v, ok) => {
    expect(isSupportedNodeVersion(v)).toBe(ok)
  })

  it('下限与 package.json engines 一致', async () => {
    const pkg = (await import('../../package.json', { with: { type: 'json' } })).default
    expect(pkg.engines.node).toBe(`>=${MIN_NODE_VERSION}`)
  })
})
