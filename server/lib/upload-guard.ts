// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 上传/下载的类型安全工具。
 *
 * why：multipart 里的 `file.name` 和 `file.type` 全部由客户端声明，不可信。
 * 直接拿去拼路径会路径穿越，直接回显成 Content-Type 会把浏览器变成攻击者的执行环境。
 * 这里只做两件事：① 头像走严格白名单（扩展名 + 魔数双校验）；
 * ② 附件不限类型（SOC 证据本来就可能是 pcap/样本/可执行体），但下载时绝不回显
 *    客户端声明的 MIME —— 白名单外一律降级成 application/octet-stream。
 */

/** 头像允许的扩展名 → 规范 MIME */
export const AVATAR_MIME_BY_EXT: Readonly<Record<string, string>> = Object.freeze({
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
})

/**
 * 头像文件名白名单：`<cuid>.<ext>`。
 *
 * 这条正则同时承担防路径穿越的职责 —— 字符类里没有 `.` `/` `\`，
 * 所以 `..`、`../`、以及 URL 解码后的 `%2F` 都无法通过（Hono 会把 `%2F`
 * 解码进 path param，仅靠路由分段匹配挡不住）。
 */
const AVATAR_FILENAME_RE = /^[A-Za-z0-9_-]{1,64}\.(png|jpe?g|gif|webp)$/

export function isSafeAvatarFilename(name: string): boolean {
  return AVATAR_FILENAME_RE.test(name)
}

export function avatarMimeFor(filename: string): string {
  const ext = filename.slice(filename.lastIndexOf('.') + 1).toLowerCase()
  return AVATAR_MIME_BY_EXT[ext] ?? 'application/octet-stream'
}

/**
 * 图片魔数嗅探。返回规范 MIME，非图片返回 null。
 * 只认头像白名单里的五种格式，够用即可，不引入 file-type 依赖。
 */
export function sniffImageMime(buf: Buffer): string | null {
  if (buf.length < 12) return null

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png'
  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg'
  // GIF: "GIF8"
  if (buf.toString('ascii', 0, 4) === 'GIF8') return 'image/gif'
  // WEBP: "RIFF" ....(4B size) "WEBP"
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') {
    return 'image/webp'
  }

  return null
}

/** 规范 MIME → 头像存储用的扩展名 */
export function extForImageMime(mime: string): string {
  if (mime === 'image/jpeg') return 'jpg'
  if (mime === 'image/svg+xml') return 'svg'
  return mime.slice('image/'.length)
}

/**
 * 租户 logo：头像那五种之外再收 SVG（品牌 logo 基本都是矢量）。
 * SVG 里可以带脚本，所以出口处必须以 `Content-Security-Policy: sandbox` 交付，
 * 并且只允许 <img> 引用，不能当页面打开执行；这里只做识别。
 */
export function sniffLogoMime(buf: Buffer): string | null {
  const raster = sniffImageMime(buf)
  if (raster) return raster
  const head = buf.toString('utf8', 0, Math.min(buf.length, 512)).trimStart()
  if (head.startsWith('<svg') || (head.startsWith('<?xml') && head.includes('<svg'))) {
    return 'image/svg+xml'
  }
  return null
}

const LOGO_FILENAME_RE = /^[A-Za-z0-9_-]{1,64}\.(png|jpe?g|gif|webp|svg)$/

export function isSafeLogoFilename(name: string): boolean {
  return LOGO_FILENAME_RE.test(name)
}

export function logoMimeFor(filename: string): string {
  const ext = filename.slice(filename.lastIndexOf('.') + 1).toLowerCase()
  return ext === 'svg' ? 'image/svg+xml' : (AVATAR_MIME_BY_EXT[ext] ?? 'application/octet-stream')
}

/**
 * 附件下载时的安全 Content-Type。
 *
 * 白名单里的类型按原样返回（让浏览器能内联预览截图/PDF），其余一律
 * application/octet-stream。配合 `Content-Disposition: attachment` 与
 * `X-Content-Type-Options: nosniff`，杜绝上传 HTML/SVG 当成页面渲染。
 */
const SAFE_DOWNLOAD_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/bmp',
  'application/pdf',
  'text/plain',
  'text/csv',
  'application/json',
  'application/zip',
])

export function safeDownloadContentType(declared: string | null | undefined): string {
  const mime = (declared || '').split(';')[0].trim().toLowerCase()
  return SAFE_DOWNLOAD_MIMES.has(mime) ? mime : 'application/octet-stream'
}
