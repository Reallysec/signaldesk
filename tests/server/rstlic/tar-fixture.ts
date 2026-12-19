// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/** 手拼 ustar 归档再 gzip:项目没有 tar 依赖,测试也不引。release-store / staged-verify 测试共用。 */
import { gzipSync } from 'node:zlib'

export function tarGz(entries: Array<{ name: string; content: Buffer }>): Buffer {
  const blocks: Buffer[] = []
  for (const e of entries) {
    const h = Buffer.alloc(512)
    h.write(e.name, 0, 100, 'utf-8')
    h.write('0000644\0', 100)
    h.write('0000000\0', 108)
    h.write('0000000\0', 116)
    h.write(e.content.length.toString(8).padStart(11, '0') + '\0', 124)
    h.write('00000000000\0', 136)
    h.write('        ', 148) // 校验和先占位为空格
    h.write('0', 156)
    h.write('ustar\0', 257)
    h.write('00', 265)
    let sum = 0
    for (const b of h) sum += b
    h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148)
    blocks.push(h, e.content, Buffer.alloc((512 - (e.content.length % 512)) % 512))
  }
  blocks.push(Buffer.alloc(1024))
  return gzipSync(Buffer.concat(blocks))
}
