// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 启动时的 Node 版本门禁 —— 必须是 server/index.ts 的第一个 import。
 *
 * why：二进制安装（npm start）跑在客户自己装的 Node 上，engines 只在 npm install 时告警，
 * 装完照样能起。Node 20 已 EOL、不在 CI 与镜像的测试范围内，出问题只会是依赖深处难懂的异常
 * （部分依赖要求 >=22.12）。这里在任何业务模块求值前
 * 直接给出明确报错并退出。Docker 镜像自带 Node 24，永远满足。
 *
 * ESM 按 import 顺序求值，放在第一个 import 就早于所有业务模块（含 validateEnv）。
 * 局限：产物是 packages: external，第三方包会先于整个 bundle 求值；生产依赖都声明
 * node>=20，在 Node 20 上能正常加载、走到这里报错（已实测），更老的版本可能先在依赖里崩。
 */

export const MIN_NODE_VERSION = '22.12.0'

/** 纯函数：version 形如 "22.12.0"（process.versions.node，不带 v） */
export function isSupportedNodeVersion(version: string, min = MIN_NODE_VERSION): boolean {
  const cur = version.split('.').map((n) => Number.parseInt(n, 10) || 0)
  const req = min.split('.').map((n) => Number.parseInt(n, 10) || 0)
  for (let i = 0; i < 3; i++) {
    if ((cur[i] ?? 0) !== (req[i] ?? 0)) return (cur[i] ?? 0) > (req[i] ?? 0)
  }
  return true
}

if (!isSupportedNodeVersion(process.versions.node)) {
  // 不用 logger：门禁要早于一切模块，不引入任何依赖
  console.error(
    `[SignalDesk] Node.js ${process.versions.node} 不受支持，需要 >= ${MIN_NODE_VERSION}（推荐 Node 24 LTS）。` +
      `请升级 Node 后再启动。 / Unsupported Node.js ${process.versions.node}; ` +
      `SignalDesk requires >= ${MIN_NODE_VERSION} (Node 24 LTS recommended).`,
  )
  process.exit(1)
}
