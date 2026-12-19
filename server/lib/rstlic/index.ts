// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * RST 授权 SDK(TS port,Recipe B)—— 核心部分的公共出口:验签原语、信任锚与轮换背书、
 * 受信时间。发版清单验签与在线更新(release-store / staged-verify)也用它们,所以留在核心。
 *
 * 激活 / 心跳客户端、主机指纹、密封特征解封在企业版 server/ee/license/rstlic/,
 * 装配与产品 gate 在 server/ee/license/runtime.ts;核心的门面是 server/services/license.ts。
 */
export * from './errors'
export * from './verifier'
export * from './storage'
export * from './time'
export * from './trusted-keys'
export { RELEASE_PUBLIC_KEYS } from './embedded-key'

/** 本产品在 license-server 上的稳定 app_id。 */
export const APP_ID = 'signaldesk'
