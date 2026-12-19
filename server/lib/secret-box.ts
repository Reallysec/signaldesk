// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 配置类凭据的静态加密（AES-256-GCM）。
 *
 * why 要有这层：SSO 的 clientSecret、LDAP 的 bindCredentials、SAML 私钥这些
 * 一旦落库就是「拿到库就等于拿到整个身份源」。出站掩码挡的是浏览器侧泄露，
 * 挡不住数据库备份、只读副本、误导出。AI apiKey、SMTP 口令（configs 路由）
 * 和收件邮箱口令同样走这里，读取方各自在把凭据发出去的那一处 decryptSecret。
 *
 * why 密钥从 JWT_SECRET 派生而不是新加一个环境变量：多一个必配密钥就多一条
 * 「忘了配 / 配错 / 两台机器不一致」的运维事故路径。JWT_SECRET 已经是本安装
 * 的根密钥，且它的轮换语义（换了就所有会话失效）与这里一致：换了 JWT_SECRET
 * 之后已存的 SSO 密钥读不回来，需要重新填一次。这个连带影响写在这里，
 * 不要在没准备好的时候轮换。
 *
 * why 带版本前缀：将来换算法/换派生参数时要能区分老密文。解不出来的老数据
 * 要能被识别成「需要重填」，而不是静默返回乱码。
 */

import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto'

const PREFIX = 'enc:v1:'
const IV_LEN = 12
const TAG_LEN = 16

let cachedKey: Buffer | null = null

function key(): Buffer {
  if (cachedKey) return cachedKey
  const root = process.env.JWT_SECRET
  if (!root) {
    // 与 lib/auth.ts 同一约定：正常启动路径 validateEnv() 已把密钥写回 process.env。
    // 走到这里说明绕过了启动校验（脚本/测试），此时不该用一个已知常量当密钥。
    throw new Error('[secret-box] JWT_SECRET 未设置，无法派生加密密钥')
  }
  cachedKey = Buffer.from(hkdfSync('sha256', root, 'signaldesk-secret-box', 'config-secret-v1', 32))
  return cachedKey
}

/** 仅测试用：改了 JWT_SECRET 之后强制重新派生 */
export function resetSecretBoxKey(): void {
  cachedKey = null
}

export function isEncrypted(value: unknown): value is string {
  return typeof value === 'string' && value.startsWith(PREFIX)
}

export function encryptSecret(plain: string): string {
  // 已经是密文就别套第二层 —— 更新配置时字段可能原样回传
  if (isEncrypted(plain)) return plain
  const iv = randomBytes(IV_LEN)
  const cipher = createCipheriv('aes-256-gcm', key(), iv)
  const ct = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
  return PREFIX + Buffer.concat([iv, cipher.getAuthTag(), ct]).toString('base64')
}

/**
 * 解密。非密文原样返回 —— 兼容加密上线前写入的历史明文，
 * 让老配置继续可用，下次保存时自动升级成密文。
 */
export function decryptSecret(stored: string): string {
  if (!isEncrypted(stored)) return stored
  const raw = Buffer.from(stored.slice(PREFIX.length), 'base64')
  const iv = raw.subarray(0, IV_LEN)
  const tag = raw.subarray(IV_LEN, IV_LEN + TAG_LEN)
  const ct = raw.subarray(IV_LEN + TAG_LEN)
  const decipher = createDecipheriv('aes-256-gcm', key(), iv)
  decipher.setAuthTag(tag)
  return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8')
}
