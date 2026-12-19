// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 持久化后端 —— TS port of rstlic_storage(Storage 协议)。
 *
 * lifecycle/time 通过简单的 get/set(string)读写一组 key。提供三种实现:
 *   - MemoryStorage:测试用。
 *   - FileStorage:落盘到一个 JSON 文件(install 级状态的自然载体,对标 Python
 *     SDK 的 FileStorage("/var/lib/my-product/license.json"))。
 *   - CachedStorage:内存快照 + 自定义异步落盘(供 Prisma 冗余写等)。
 *
 * 注意 SignalDesk 是单安装本地服务端,授权状态是进程级/安装级的,不按 tenant 分。
 */
import { mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs'
import { dirname } from 'node:path'

export interface Storage {
  get(key: string): string
  set(key: string, value: string): void
}

export class MemoryStorage implements Storage {
  private readonly m = new Map<string, string>()
  get(key: string): string {
    return this.m.get(key) ?? ''
  }
  set(key: string, value: string): void {
    this.m.set(key, value)
  }
}

/**
 * 单 JSON 文件持久化(原子写:写临时文件再 rename)。
 * 含敏感字段(session_secret 等),应放在仅 root/服务账户可读的目录。
 */
export class FileStorage implements Storage {
  private readonly cache = new Map<string, string>()

  constructor(private readonly filePath: string) {
    try {
      const raw = readFileSync(filePath, 'utf-8')
      const obj = JSON.parse(raw) as Record<string, string>
      for (const [k, v] of Object.entries(obj)) {
        if (typeof v === 'string') this.cache.set(k, v)
      }
    } catch {
      // 文件不存在/损坏 → 空状态起步(首装)
    }
  }

  get(key: string): string {
    return this.cache.get(key) ?? ''
  }

  set(key: string, value: string): void {
    if (this.cache.get(key) === value) return
    this.cache.set(key, value)
    this.flush()
  }

  private flush(): void {
    const obj = Object.fromEntries(this.cache.entries())
    try {
      mkdirSync(dirname(this.filePath), { recursive: true })
      const tmp = this.filePath + '.tmp'
      writeFileSync(tmp, JSON.stringify(obj, null, 2), { mode: 0o600 })
      renameSync(tmp, this.filePath)
    } catch {
      // 落盘失败不致命:进程内状态仍正确,下次 set 再试。
    }
  }
}

/**
 * JSON 文件支持的同步缓存 + 异步落盘。lifecycle 的调用是同步 get/set,
 * 我们在内存里维护一份快照,set 时异步 flush 到 License 表(best-effort)。
 *
 * flush 失败不致命 —— 进程内状态仍正确,下个心跳会再写。
 */
export class CachedStorage implements Storage {
  private readonly cache = new Map<string, string>()
  private dirty = false

  constructor(
    initial: Record<string, string> | null,
    private readonly persist: (snapshot: Record<string, string>) => void
  ) {
    for (const [k, v] of Object.entries(initial ?? {})) this.cache.set(k, v)
  }

  get(key: string): string {
    return this.cache.get(key) ?? ''
  }

  set(key: string, value: string): void {
    if (this.cache.get(key) === value) return
    this.cache.set(key, value)
    this.dirty = true
    this.flush()
  }

  snapshot(): Record<string, string> {
    return Object.fromEntries(this.cache.entries())
  }

  private flush(): void {
    if (!this.dirty) return
    this.dirty = false
    try {
      this.persist(this.snapshot())
    } catch {
      this.dirty = true // 下次 set 再试
    }
  }
}
