// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect } from 'vitest'
import { awsConfigSchema } from '../../server/services/soc/connectors/schemas'

/**
 * AWS 连接器的处置资源（config.respond）。
 *
 * why 守着：处置模块从这里读 WAF IP Set / DNS 域名列表 / 隔离组；连接器的 strictObject
 * 一度把 respond 当多余字段拒掉，结果是所有 AWS 处置动作永远「不可用」，而且不报错。
 */
const base = {
  accountId: '123456789012',
  regions: ['ap-southeast-1'],
  investigateRoleArn: 'arn:aws:iam::123456789012:role/SignalDesk-Investigate',
  respondRoleArn: 'arn:aws:iam::123456789012:role/SignalDesk-Respond',
  externalId: 'sd-ext-0001',
}

describe('AWS 连接器的处置资源', () => {
  it('不填 respond 照常通过（只读调查不需要它）', () => {
    expect(awsConfigSchema.safeParse(base).success).toBe(true)
  })

  it('respond 能存进 config，缺的项补默认空值', () => {
    const r = awsConfigSchema.safeParse({
      ...base,
      respond: { wafIpSets: [{ region: 'ap-southeast-1', name: 'sd-block', id: 'abc-123' }] },
    })
    expect(r.success).toBe(true)
    expect(r.success && r.data.respond).toEqual({
      wafIpSets: [{ region: 'ap-southeast-1', scope: 'REGIONAL', name: 'sd-block', id: 'abc-123' }],
      dnsFirewallDomainLists: [],
      isolationSecurityGroups: {},
    })
  })

  it('respond 里的多余字段拒掉 —— 不能借它把凭据塞进不加密的 config', () => {
    expect(
      awsConfigSchema.safeParse({ ...base, respond: { wafIpSets: [], secretAccessKey: 'x' } }).success
    ).toBe(false)
    expect(
      awsConfigSchema.safeParse({
        ...base,
        respond: { wafIpSets: [{ region: 'ap-southeast-1', name: 'n', id: 'i', token: 'x' }] },
      }).success
    ).toBe(false)
  })

  it('隔离组的 VPC / SG id 格式不对就拒', () => {
    expect(
      awsConfigSchema.safeParse({ ...base, respond: { isolationSecurityGroups: { 'vpc-123': 'not-an-sg' } } })
        .success
    ).toBe(false)
  })
})
