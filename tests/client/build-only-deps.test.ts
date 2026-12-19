// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * 静态守卫：纯构建期的包必须待在 devDependencies。
 *
 * why：Dockerfile 的 prod-deps 阶段跑 `npm ci --omit=dev`，凡是挂在
 * dependencies 下的都会进运行时镜像。tailwindcss / @tailwindcss/vite 只有
 * vite.config.ts 用得到，却曾经挂在 dependencies —— 于是把 MPL-2.0 的
 * lightningcss 及其平台二进制一起带进了分发物，凭空多出一份 copyleft 的
 * 提供源码义务（THIRD-PARTY-NOTICES 里那段声明当时其实是不成立的）。
 *
 * 装错依赖块不会有任何报错：构建照过，镜像照跑，只是白白胖一圈、多一条法务义务。
 */
const ROOT = join(import.meta.dirname, '..', '..')
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))

// 只在构建/测试阶段用到，绝不能出现在 dependencies
const BUILD_ONLY = [
  'tailwindcss',
  '@tailwindcss/vite',
  'vite',
  'typescript',
  'vitest',
  'eslint',
  'prettier',
]

describe('构建期依赖不进生产依赖', () => {
  it.each(BUILD_ONLY)('%s 挂在 devDependencies 下', (name) => {
    expect(pkg.dependencies).not.toHaveProperty(name)
  })

  it('NOTICES 里对 MPL 组件的声明与依赖块一致', () => {
    const header = readFileSync(join(ROOT, 'scripts', 'notices-header.md'), 'utf8')
    // 声明说了「不随运行时分发」，那 @tailwindcss/vite 就必须在 devDependencies
    if (header.includes('lightningcss')) {
      expect(pkg.devDependencies).toHaveProperty('@tailwindcss/vite')
    }
  })
})
