// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 发版信任锚 —— 编进发布产物的发版签名公钥。在线更新(release-store)、一键安装前复核
 * (cli/verify-release)都只认这里的公钥。
 * 社区版、企业版共用,所以放在核心。
 *
 * 许可证用另一把钥匙签,公钥在企业版 server/ee/license/rstlic/license-key.ts,
 * 发版钥签不出许可证。
 *
 * - RELEASE_PUBLIC_KEY_V2:当前的发版专用钥(RSA-4096)。
 * - LEGACY_PUBLIC_KEY_V1:上一把(RSA-3072),兼容旧版本,后续版本会移除。
 *
 * 轮换:在现有锚下签背书包,经 env RSTLIC_ENDORSED_KEYS 下发(见 trusted-keys.ts),无需重发产物。
 */
const RELEASE_PUBLIC_KEY_V2 = `-----BEGIN PUBLIC KEY-----
MIICIjANBgkqhkiG9w0BAQEFAAOCAg8AMIICCgKCAgEA2Ympyc38tw+cx0qeMeFf
HMQGK5kZ+/CDTqZZ4e3r9Sqvi5hFz6lM0TdA7DXRuMPXzZC+NbCELr+DVgqRshNB
+9CKJy84cz3l5RJ0ctJ2CQzHtxGN9xKcbqYBo3cmzEy91Wkxob8/6YVaYDzn7h2R
O80L3tgxIomc4eX8apvmeMyTie4d4F4oLeCVPsfqcofE2Z1vh0pfq5vd9O2EV03c
1jDhMyalbxUhoDm1dr9r1XCwvfKIZJyTOXl5ZgZgE6MlLdimx0JIFF4ipuN4QZZx
IkcJuhI3pkVZ6qa8ygkokr+uMFD+5ru58238UmeK+xWxl2rOL9I//ye0U0oPCMp8
oLxytwoKv5v2DUV/nTOTPshy86YXDNoCYu+BNZE3DmR8QmXcjEHVdAcwosPNL0zv
coMPftREsmD08wObphCrR4iEDVSTnxEFavGoOzzy66nDcXEmDUUYY0SUJPVnlclc
aE61mmb8Wzq2leyHyNSJJQh9QeAuez6M3VlPV71loCbRVaQ+4tVf7ye4DtOdgN5/
Q4yLo+nZnit8tA+fI2VoGgFm8wfW2D9KFSLSHPLeq6H4FK0TjHpWePg3TR7fUgLK
eSJGM90YK6gyznkR0axpckM6WcmksJotrUoFnR3tJF3xfSnCPTPr9JUVvVO5PHjY
2yHc7FrA8TK3EGfKihp5bc0CAwEAAQ==
-----END PUBLIC KEY-----`

const LEGACY_PUBLIC_KEY_V1 = `-----BEGIN PUBLIC KEY-----
MIIBojANBgkqhkiG9w0BAQEFAAOCAY8AMIIBigKCAYEAlWAM9TICnaS+6NKVuMeC
vvgAX6Djk3+m1o2B0IcohZ6bNQOJquzeM76cFviU4P9Kx512C9qf650ti8SWbiFK
hrTjPxMC/YNlsdqX4nk4WYKoOksJGU6Y1UZ6vUabuwnKKt1+t0aDDFqOPq3+BzJ1
pO88BjFc68kPfbW5qAvNv01e0ergzsd5g59dm3ZiVuJcrk9Ti+R8VyRPyuF3tjjm
xxMKxGJJWcaKSdqkCfRKzW2iZskDbLhI1TUtpi4IjB7KlKT5uuvdTkiltEgLlSqh
a5jf8IKz/04lnmCd7pqHwyeiP/2tR0vKncwrE8uq4sgCLJhMhgVOc7yzO8YBSTj/
0XglunOzqkyEPidnja5LzDMenXR1cwb1H5QXl64+4O8S9sVrDUsaEoB11y8DL0YU
stFPu9CyvIFLm820mb9ySN4Z4dq3tnzYWXcgYx1rpV0BwEF2dBOYP9AXhpVDuJKL
tqmt5gcwZ4GjHYJ5Yi1/O2s0bbDdWOmC4GFVdO7abjjRAgMBAAE=
-----END PUBLIC KEY-----`

/** 发版清单的全部信任锚:verifier 接受其中任意一把验过的清单。 */
export const RELEASE_PUBLIC_KEYS: readonly string[] = [RELEASE_PUBLIC_KEY_V2, LEGACY_PUBLIC_KEY_V1]
