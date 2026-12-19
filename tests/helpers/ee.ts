// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 企业模块（server/ee、app/ee）在不在当前检出里。
 *
 * 社区版源码不带 ee/：依赖企业代码的用例按这两个开关跳过，只测核心。
 * 带 ee/ 的检出里这些用例照常跑。
 */
import { existsSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = join(import.meta.dirname, '..', '..')

export const HAS_SERVER_EE = existsSync(join(ROOT, 'server', 'ee', 'index.ts'))
export const HAS_APP_EE = existsSync(join(ROOT, 'app', 'ee', 'register.ts'))
