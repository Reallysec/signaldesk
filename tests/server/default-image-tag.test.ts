// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 交付包编排文件的默认镜像 tag 必须等于当前版本。
 * why：默认值曾停在从未发布过的 1.0.0，照文档安装会在拉镜像那一步失败。
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = join(import.meta.dirname, '..', '..')
const read = (f: string) => readFileSync(join(ROOT, f), 'utf8')
const version = JSON.parse(read('package.json')).version as string

describe('默认镜像 tag 与 package.json 版本一致', () => {
  it.each([
    ['docker-compose.release.yml', /(?:APP|UPDATER)_IMAGE_TAG:-([^}]*)\}/g, 2],
  ])('%s', (file, re, count) => {
    const tags = [...read(file).matchAll(re)].map((m) => m[1])
    expect(tags).toEqual(Array(count).fill(version))
  })
})
