// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import type { Hono } from 'hono'
import type { AppEnv } from './types'

/**
 * 付费模块入口（server/ee/index.ts）的形状。
 *
 * 核心代码不静态 import ee/，付费能力只经这里挂进来。开源的社区版源码不带 ee/，
 * 缺了就按社区版启动；企业镜像漏打 ee/ 由 scripts/build-release.sh 在构建时拦下，
 * 不靠运行期报错。
 */
export interface EeModule {
  /** 挂付费路由。必须在 root.route('/', app) 之前调用：Hono 的 route() 只拷贝当时已注册的路由 */
  mountRoutes(app: Hono<AppEnv>): void
  /** 起付费 worker。在 initLicense 之后调用，worker 启动时按 hasFeature 决定挂不挂 */
  startWorkers(): Promise<void>
}

/** 加载 ee/。不存在（社区版源码）返回 null。 */
export async function loadEe(): Promise<EeModule | null> {
  // 开发态 tsx 直跑 .ts，生产态是 esbuild 产物 dist-server/*.js，入口扩展名跟着自己走。
  // 路径放在变量里：写成字面量的话，ee/ 不存在时 tsc 报找不到模块，esbuild 也会去解析它。
  const ext = import.meta.url.endsWith('.ts') ? 'ts' : 'js'
  const entry = new URL(`./ee/index.${ext}`, import.meta.url)
  if (!existsSync(fileURLToPath(entry))) return null
  return (await import(entry.href)) as EeModule
}
