// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * verify-release —— updater 在一键安装前调用的复核入口(打包为 dist-server/cli/verify-release.js)。
 *
 *   docker run --rm --network none --read-only -v <私有拷贝>:/verify:ro -v <暂存区>:/staging:ro \
 *     --entrypoint /nodejs/bin/node <当前运行的 app 镜像> \
 *     /app/dist-server/cli/verify-release.js /verify <version> <updater_version> /staging/<bundle sha>
 *
 * /verify 下:manifest.token、image(私有拷贝)。交付包读暂存区原件(只读挂载、单 fd,见 staged-verify),
 * 不再拷贝,省一份包的磁盘。信任锚只用编进本镜像的内嵌发版公钥,外加经它背书的轮换 key
 * (RSTLIC_ENDORSED_KEYS,背书本身由内嵌公钥验过,传进来也无害)。不读任何 app 可写的配置。
 *
 * 输出一行 JSON;退出码 0 = 通过,1 = 拒绝,2 = 用法错误。
 * 只 import rstlic 的纯模块:不能牵进 prisma / server 启动代码。
 */
import { join } from 'node:path'

import { RELEASE_PUBLIC_KEYS } from '../lib/rstlic/embedded-key'
import { resolveTrustedPems, type EndorsementBundle } from '../lib/rstlic/trusted-keys'
import { verifyStagedRelease } from '../lib/rstlic/staged-verify'
import { APP_VERSION } from '../lib/version'

function endorsements(raw?: string): EndorsementBundle[] {
  const out: EndorsementBundle[] = []
  for (const part of (raw || '').split(',').map((s) => s.trim()).filter(Boolean)) {
    try {
      out.push(JSON.parse(Buffer.from(part, 'base64').toString('utf-8')) as EndorsementBundle)
    } catch {
      /* 坏条目跳过:背书不过本来也不会被接受 */
    }
  }
  return out
}

async function main(): Promise<number> {
  const [dir, version, updater, bundle] = process.argv.slice(2)
  if (!dir || !version || !/^\d+$/.test(updater ?? '')) {
    process.stdout.write(JSON.stringify({ ok: false, error: 'usage: verify-release <dir> <version> <updater_version> [bundle]' }) + '\n')
    return 2
  }
  try {
    const res = await verifyStagedRelease({
      pems: resolveTrustedPems({
        embeddedPems: [...RELEASE_PUBLIC_KEYS],
        endorsements: endorsements(process.env.RSTLIC_ENDORSED_KEYS),
      }),
      tokenFile: join(dir, 'manifest.token'),
      imageFile: join(dir, 'image'),
      // 交付包不拷贝(省磁盘):updater 把暂存区只读挂进来,传原件路径,单 fd 一遍读完
      bundleFile: bundle || join(dir, 'bundle'),
      expectedVersion: version,
      runningVersion: APP_VERSION,
      updaterVersion: parseInt(updater, 10),
    })
    process.stdout.write(JSON.stringify({ ok: true, ...res, verified_by: APP_VERSION }) + '\n')
    return 0
  } catch (e) {
    process.stdout.write(JSON.stringify({ ok: false, error: (e as Error).message }) + '\n')
    return 1
  }
}

main().then((code) => process.exit(code))
