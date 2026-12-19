// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect } from 'vitest'
import { Hono } from 'hono'
import {
  isSafeAvatarFilename,
  avatarMimeFor,
  sniffImageMime,
  extForImageMime,
  safeDownloadContentType,
} from '../../server/lib/upload-guard'

/**
 * 回归护栏：头像路由曾经是「未认证任意文件读取」。
 *
 * 根因不是路由写错，而是 Hono 会对 path param 做 decodeURIComponent，而路由分段
 * 匹配跑在**未解码**的原始路径上 —— `%2F` 因此能穿过 `:filename` 再变回真斜杠。
 * 下面第一个 describe 把这个前提本身固化成断言：哪天 Hono 改了行为，这里会先响。
 */
describe('Hono path param 解码行为（路径穿越的前提）', () => {
  it('%2F 能穿过 :filename 段并被解码成真斜杠', async () => {
    const app = new Hono().basePath('/api')
    const sub = new Hono()
    sub.get('/avatars/:filename', (c) => c.text(c.req.param('filename')))
    app.route('/auth', sub)

    const res = await app.request('http://x/api/auth/avatars/..%2F..%2F..%2Fetc%2Fpasswd')

    expect(res.status).toBe(200)
    // 就是这个解码结果曾经被直接 join 进文件系统路径
    expect(await res.text()).toBe('../../../etc/passwd')
  })
})

describe('isSafeAvatarFilename', () => {
  it('接受正常的 <id>.<ext>', () => {
    expect(isSafeAvatarFilename('clx1a2b3c0000abcd.png')).toBe(true)
    expect(isSafeAvatarFilename('user-1_2.jpeg')).toBe(true)
    expect(isSafeAvatarFilename('u.webp')).toBe(true)
  })

  it('拒绝一切路径穿越形态', () => {
    const traversals = [
      '../../../etc/passwd',
      '../../.env',
      '..%2F..%2F.env',
      '..\\..\\windows\\win.ini',
      '/etc/passwd',
      './x.png',
      '..png',
      'a/b.png',
      'a\\b.png',
      '.env',
      'x.png/../../../.env',
    ]
    for (const name of traversals) {
      expect(isSafeAvatarFilename(name), name).toBe(false)
    }
  })

  it('拒绝白名单外的扩展名（含 svg / html）', () => {
    for (const name of ['x.svg', 'x.html', 'x.js', 'x.exe', 'x', 'x.']) {
      expect(isSafeAvatarFilename(name), name).toBe(false)
    }
  })

  it('拒绝过长文件名', () => {
    expect(isSafeAvatarFilename(`${'a'.repeat(65)}.png`)).toBe(false)
  })
})

describe('avatarMimeFor', () => {
  it('按扩展名映射到规范 MIME', () => {
    expect(avatarMimeFor('a.png')).toBe('image/png')
    expect(avatarMimeFor('a.jpg')).toBe('image/jpeg')
    expect(avatarMimeFor('a.jpeg')).toBe('image/jpeg')
    expect(avatarMimeFor('a.WEBP')).toBe('image/webp')
  })
})

describe('sniffImageMime', () => {
  const pad = (head: number[]) => Buffer.concat([Buffer.from(head), Buffer.alloc(16)])

  it('识别 PNG / JPEG / GIF / WEBP 魔数', () => {
    expect(sniffImageMime(pad([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe('image/png')
    expect(sniffImageMime(pad([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg')
    expect(sniffImageMime(pad([...Buffer.from('GIF89a')]))).toBe('image/gif')
    expect(
      sniffImageMime(Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBPVP8 ')]))
    ).toBe('image/webp')
  })

  it('拒绝伪装成图片的非图片内容', () => {
    // 扩展名说是 png，内容其实是 HTML —— 这正是 file.name/file.type 不可信的场景
    expect(sniffImageMime(Buffer.from('<html><script>alert(1)</script></html>'))).toBeNull()
    expect(sniffImageMime(Buffer.from('<svg onload="alert(1)"></svg>'))).toBeNull()
    expect(sniffImageMime(Buffer.from('MZ\x90\x00'))).toBeNull()
    expect(sniffImageMime(Buffer.alloc(4))).toBeNull() // 太短
  })

  it('魔数与存储扩展名一一对应', () => {
    expect(extForImageMime('image/jpeg')).toBe('jpg')
    expect(extForImageMime('image/png')).toBe('png')
    expect(extForImageMime('image/webp')).toBe('webp')
  })
})

describe('safeDownloadContentType', () => {
  it('白名单内按原样返回', () => {
    expect(safeDownloadContentType('image/png')).toBe('image/png')
    expect(safeDownloadContentType('application/pdf; charset=utf-8')).toBe('application/pdf')
    expect(safeDownloadContentType('TEXT/PLAIN')).toBe('text/plain')
  })

  it('可被浏览器当作代码执行的类型一律降级', () => {
    for (const mime of [
      'text/html',
      'image/svg+xml',
      'application/xhtml+xml',
      'text/javascript',
      'application/javascript',
    ]) {
      expect(safeDownloadContentType(mime), mime).toBe('application/octet-stream')
    }
  })

  it('缺失或畸形声明降级为八位字节流', () => {
    expect(safeDownloadContentType(null)).toBe('application/octet-stream')
    expect(safeDownloadContentType('')).toBe('application/octet-stream')
    expect(safeDownloadContentType('garbage')).toBe('application/octet-stream')
  })
})
