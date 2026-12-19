// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, expect, it } from 'vitest'

import { ee } from '../../app/ee-registry'
import { HAS_APP_EE } from '../helpers/ee'

/**
 * app/ee-registry.ts 用 import.meta.glob 按路径字符串加载 app/ee/register.ts，
 * 路径写错不会有任何报错：付费页面只是悄悄消失。有 app/ee/ 时钉住「一定加载到」，
 * 社区版（没有 app/ee/）钉住「注册表为空，不报错」。
 */
describe('前端 ee 注册表', () => {
  it.runIf(HAS_APP_EE)('加载到付费页面', () => {
    expect('settings.sso' in ee.pages).toBe(true)
    expect(Object.keys(ee.reportsViews).length).toBeGreaterThan(0)
  })

  it.skipIf(HAS_APP_EE)('社区版：注册表为空', () => {
    expect(Object.keys(ee.pages)).toEqual([])
    expect(Object.keys(ee.reportsViews)).toEqual([])
  })
})
