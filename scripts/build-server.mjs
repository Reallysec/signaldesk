// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
// 后端打包。server/ee/ 存在时作为第二个入口一起打（社区版源码不带 ee/），开 splitting
// 让两个入口共用同一份核心代码块：否则 ee 产物里会再带一份 prisma 客户端、许可证状态等
// 模块实例，付费路由读到的授权状态和核心的不是同一个。
import { copyFileSync, existsSync, rmSync } from 'node:fs'
import { build } from 'esbuild'

// cli/verify-release:updater 一键安装前用当前镜像复核暂存的 release(见 server/cli/verify-release.ts)
const entryPoints = ['server/index.ts', 'server/cli/verify-release.ts']
if (existsSync('server/ee/index.ts')) entryPoints.push('server/ee/index.ts')

// 先清空：esbuild 不删旧分块，残留的旧版本分块会被一起打进交付包。
rmSync('dist-server', { recursive: true, force: true })

await build({
  entryPoints,
  outbase: 'server',
  outdir: 'dist-server',
  bundle: true,
  splitting: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  packages: 'external',
  // 交付物不带可读源码；属性名不受影响，密封核在 vm 里按属性名调宿主函数照常可用。
  minify: true,
})

// 更新说明随镜像发布，断网也能看（server/lib/release-notes.ts 按产物所在目录读）
copyFileSync('docs/RELEASE-NOTES.md', 'dist-server/RELEASE-NOTES.md')
