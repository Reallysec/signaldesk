// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 最小 tar.gz 读取器:流式遍历普通文件成员,把选中的成员内容交给调用方的 sink。
 *
 * why 手写:项目没有 tar 依赖,运行镜像(distroless)也没有 tar 命令,而交付包
 * (kind=bundle)要在容器里拆出镜像 tar 与 rst-update.sh。只按**成员名**匹配,
 * 内容写到调用方自己起的文件,绝不按包内路径落盘,构造过的成员名逃不出暂存区。
 *
 * 支持 ustar(含 prefix 字段)与 GNU 的 'L' 长文件名扩展;其余成员类型(目录、链接、
 * pax 头)跳过。size 字段只认八进制 ASCII(单成员 < 8 GB,交付包远小于此)。
 */
import { createReadStream } from 'node:fs'
import { createGunzip } from 'node:zlib'
import type { Readable, Writable } from 'node:stream'
import { once } from 'node:events'

const BLOCK = 512

function field(h: Buffer, start: number, len: number): string {
  const raw = h.subarray(start, start + len)
  const end = raw.indexOf(0)
  return (end < 0 ? raw : raw.subarray(0, end)).toString('utf-8')
}

function parseSize(h: Buffer): number {
  const s = field(h, 124, 12).trim()
  return s ? parseInt(s, 8) : 0
}

export interface TarSink {
  /** 成员内容的写入目标;可返回 false 表示要等 drain(与 Writable.write 同语义)。 */
  stream: Writable
}

/**
 * 遍历 file(tar.gz 路径,或已打开的原始字节流)。每个普通文件成员调用 select(name, size);
 * 返回 sink 则把内容写进 sink.stream 并在成员结束时 end();返回 null 则跳过。
 * 归档结束标记之后的字节也会读完(不提前关流):调用方可能在同一条流上算整个文件的哈希。
 */
export async function extractTarGz(
  file: string | Readable,
  select: (name: string, size: number) => TarSink | null
): Promise<void> {
  const src = (typeof file === 'string' ? createReadStream(file) : file).pipe(createGunzip())
  let ended = false
  let pending: Buffer = Buffer.alloc(0)
  let remaining = 0 // 当前成员还没读完的内容字节
  let padding = 0 // 内容之后补齐到 512 的填充
  let sink: Writable | null = null
  let longName: string | null = null
  let longNameBuf: Buffer[] | null = null
  let zeroBlocks = 0

  const finishMember = async () => {
    if (sink) {
      sink.end()
      await once(sink, 'finish')
      sink = null
    }
    if (longNameBuf) {
      longName = field(Buffer.concat(longNameBuf), 0, Buffer.concat(longNameBuf).length)
      longNameBuf = null
    }
  }

  for await (const chunk of src as AsyncIterable<Buffer>) {
    if (ended) continue
    pending = pending.length ? Buffer.concat([pending, chunk]) : chunk
    for (;;) {
      if (remaining > 0) {
        const take = pending.subarray(0, Math.min(remaining, pending.length))
        pending = pending.subarray(take.length)
        remaining -= take.length
        if (sink) {
          if (!sink.write(take)) await once(sink, 'drain')
        } else if (longNameBuf) {
          longNameBuf.push(Buffer.from(take))
        }
        if (remaining === 0) {
          await finishMember()
          remaining = padding
          padding = 0
          // 填充字节不属于任何 sink:把它当作一个「丢弃」成员读掉
          if (remaining > 0) {
            sink = null
            longNameBuf = null
            continue
          }
        }
        if (pending.length === 0) break
        continue
      }
      if (pending.length < BLOCK) break
      const header = pending.subarray(0, BLOCK)
      pending = pending.subarray(BLOCK)
      if (header.every((b) => b === 0)) {
        // 归档以两个全零块结束
        if (++zeroBlocks >= 2) {
          ended = true
          break
        }
        continue
      }
      zeroBlocks = 0
      const type = String.fromCharCode(header[156])
      const size = parseSize(header)
      padding = (BLOCK - (size % BLOCK)) % BLOCK
      remaining = size
      if (type === 'L') {
        longNameBuf = []
        sink = null
      } else if (type === '0' || type === '\0') {
        let name = field(header, 0, 100)
        const magic = field(header, 257, 6)
        const prefix = magic.startsWith('ustar') ? field(header, 345, 155) : ''
        if (longName) {
          name = longName
          longName = null
        } else if (prefix) {
          name = `${prefix}/${name}`
        }
        const chosen = select(name, size)
        sink = chosen ? chosen.stream : null
      } else {
        // 目录 / 链接 / pax 头等:读掉内容,不交给任何人
        sink = null
        longName = null
      }
      if (remaining === 0) {
        await finishMember()
        remaining = padding
        padding = 0
      }
      if (pending.length === 0) break
    }
  }
  if (remaining > 0 && sink) {
    throw new Error('tar 归档不完整:成员内容在流结束前被截断')
  }
}
