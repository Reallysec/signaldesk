// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { mkdirSync, writeFileSync, readFileSync, existsSync, unlinkSync } from 'node:fs'
import { join, isAbsolute, dirname } from 'node:path'
import { logger } from './logger'

/**
 * 对象存储抽象层
 *
 * 支持两种后端：
 *  - local：写本地磁盘（默认，开发用）
 *  - s3：S3 / MinIO 等兼容对象存储（生产推荐）
 *
 * 为什么需要它：生产环境 App 是多实例 + 容器无状态，附件若落在某个
 * 容器的本地磁盘，重启即丢、副本之间还互相看不到。SOC 工单的截图/
 * 抓包/IOC 样本是核心证据，必须放在共享的对象存储里。
 *
 * Attachment.path 列存储的是"存储键"(key)，如 `<tenant>/<ticket>/<file>`，
 * 与具体后端解耦。历史数据里存的是本地绝对路径，下载/删除时做向后兼容。
 */

export type StorageDriver = 'local' | 's3'

const DRIVER = (process.env.STORAGE_DRIVER || 'local').toLowerCase() as StorageDriver
const LOCAL_ROOT = process.env.STORAGE_LOCAL_ROOT || join(process.cwd(), 'uploads')

const S3_BUCKET = process.env.S3_BUCKET || ''
const S3_REGION = process.env.S3_REGION || 'us-east-1'
const S3_ENDPOINT = process.env.S3_ENDPOINT // MinIO 等自建服务需要
const S3_FORCE_PATH_STYLE = (process.env.S3_FORCE_PATH_STYLE || 'true') === 'true'

export function storageDriver(): StorageDriver {
  return DRIVER === 's3' ? 's3' : 'local'
}

// ---------- S3 客户端（懒加载，仅在使用 s3 驱动时才 require SDK） ----------

let _s3Client: any = null

async function getS3Client() {
  if (_s3Client) return _s3Client
  if (!S3_BUCKET) {
    throw new Error('STORAGE_DRIVER=s3 但未配置 S3_BUCKET')
  }
  // 动态导入：local 驱动下完全不依赖 @aws-sdk/client-s3
  const { S3Client } = await import('@aws-sdk/client-s3')
  _s3Client = new S3Client({
    region: S3_REGION,
    endpoint: S3_ENDPOINT || undefined,
    forcePathStyle: S3_FORCE_PATH_STYLE,
    credentials:
      process.env.S3_ACCESS_KEY_ID && process.env.S3_SECRET_ACCESS_KEY
        ? {
            accessKeyId: process.env.S3_ACCESS_KEY_ID,
            secretAccessKey: process.env.S3_SECRET_ACCESS_KEY,
          }
        : undefined, // 留空则走默认凭证链（IAM Role 等）
  })
  return _s3Client
}

// ---------- 公共 API ----------

/** 保存对象 */
export async function saveObject(key: string, body: Buffer, contentType: string): Promise<void> {
  if (storageDriver() === 's3') {
    const client = await getS3Client()
    const { PutObjectCommand } = await import('@aws-sdk/client-s3')
    await client.send(
      new PutObjectCommand({ Bucket: S3_BUCKET, Key: key, Body: body, ContentType: contentType })
    )
    return
  }

  // local
  const filePath = localPath(key)
  mkdirSync(dirname(filePath), { recursive: true })
  writeFileSync(filePath, body)
}

/** 读取对象。`storedPath` 为 Attachment.path（新数据是 key，旧数据可能是绝对路径） */
export async function readObject(storedPath: string): Promise<Buffer> {
  // 向后兼容：历史数据存的是本地绝对路径
  if (isAbsolute(storedPath) && existsSync(storedPath)) {
    return readFileSync(storedPath)
  }

  if (storageDriver() === 's3') {
    const client = await getS3Client()
    const { GetObjectCommand } = await import('@aws-sdk/client-s3')
    const res = await client.send(new GetObjectCommand({ Bucket: S3_BUCKET, Key: storedPath }))
    const bytes = await res.Body.transformToByteArray()
    return Buffer.from(bytes)
  }

  // local
  const filePath = localPath(storedPath)
  if (!existsSync(filePath)) throw new Error(`文件不存在: ${storedPath}`)
  return readFileSync(filePath)
}

/** 删除对象 */
export async function deleteObject(storedPath: string): Promise<void> {
  // 向后兼容：历史绝对路径直接删本地文件
  if (isAbsolute(storedPath) && existsSync(storedPath)) {
    try {
      unlinkSync(storedPath)
    } catch (err: any) {
      logger.warn({ err: err.message, storedPath }, '[Storage] 删除本地文件失败')
    }
    return
  }

  if (storageDriver() === 's3') {
    const client = await getS3Client()
    const { DeleteObjectCommand } = await import('@aws-sdk/client-s3')
    await client.send(new DeleteObjectCommand({ Bucket: S3_BUCKET, Key: storedPath }))
    return
  }

  // local
  const filePath = localPath(storedPath)
  if (existsSync(filePath)) {
    try {
      unlinkSync(filePath)
    } catch (err: any) {
      logger.warn({ err: err.message, storedPath }, '[Storage] 删除本地文件失败')
    }
  }
}

function localPath(key: string): string {
  // key 已是相对存储键；若误传绝对路径则原样使用
  return isAbsolute(key) ? key : join(LOCAL_ROOT, key)
}
