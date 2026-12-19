// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * asset_lookup：这是哪台机器、什么角色、资产等级（EC2 DescribeInstances + SignalDesk 资产库）。
 *
 * 资产等级以 SignalDesk 资产库为准（§6.3：客户的分级在部署时录入资产库，不进代码）；
 * EC2 侧给运行时事实（状态、网络、标签、实例角色）。两边各查各的，一边失败不影响另一边。
 */
import { isIP } from 'node:net'
import { z } from 'zod'
import { DescribeInstancesCommand, EC2Client, type Filter, type Instance } from '@aws-sdk/client-ec2'
import { prisma } from '../../../../lib/prisma'
import { withAwsClient } from '../aws'
import { defineTool, errorText } from './common'
import { accountIdArg, pickAwsConnector, regionArg } from './aws-shared'

const MAX_INSTANCES = 5
const MAX_ASSETS = 5

const schema = z
  .strictObject({
    accountId: accountIdArg,
    region: regionArg,
    instanceId: z
      .string()
      .regex(/^i-[0-9a-f]{8,17}$/)
      .optional()
      .describe('EC2 instance ID'),
    ip: z
      .string()
      .refine((v) => isIP(v) !== 0, 'must be an IPv4 or IPv6 address')
      .optional()
      .describe('Private or public IP of the host'),
    hostname: z
      .string()
      .regex(/^[\w.-]{1,253}$/)
      .optional()
      .describe('Hostname / FQDN / EC2 Name tag'),
  })
  .refine((a) => a.instanceId || a.ip || a.hostname, 'Provide at least one of instanceId, ip, hostname')

function summarizeInstance(i: Instance) {
  return {
    instanceId: i.InstanceId,
    state: i.State?.Name,
    instanceType: i.InstanceType,
    launchTime: i.LaunchTime,
    platform: i.PlatformDetails,
    imageId: i.ImageId,
    privateIp: i.PrivateIpAddress,
    publicIp: i.PublicIpAddress,
    privateDns: i.PrivateDnsName,
    vpcId: i.VpcId,
    subnetId: i.SubnetId,
    availabilityZone: i.Placement?.AvailabilityZone,
    iamProfile: i.IamInstanceProfile?.Arn,
    securityGroups: i.SecurityGroups?.map((g) => `${g.GroupId} (${g.GroupName})`),
    tags: Object.fromEntries((i.Tags ?? []).filter((t) => t.Key).map((t) => [t.Key as string, t.Value ?? ''])),
  }
}

async function describeEc2(
  tenantId: string,
  args: z.infer<typeof schema>,
  signal: AbortSignal
): Promise<{ accountId: string; region: string; instances: ReturnType<typeof summarizeInstance>[] }> {
  const { conn, accountId, region } = await pickAwsConnector(tenantId, args.accountId, args.region)
  return withAwsClient(EC2Client, conn, { region, signal }, async (client) => {
    // 同名 Filter 之间是 AND；私网 / 公网 IP 是两个字段，只能分两次查
    const attempts: Array<{ InstanceIds?: string[]; Filters?: Filter[] }> = []
    if (args.instanceId) attempts.push({ InstanceIds: [args.instanceId] })
    if (args.ip) {
      attempts.push({ Filters: [{ Name: 'private-ip-address', Values: [args.ip] }] })
      attempts.push({ Filters: [{ Name: 'ip-address', Values: [args.ip] }] })
    }
    if (args.hostname) {
      attempts.push({ Filters: [{ Name: 'tag:Name', Values: [args.hostname] }] })
      attempts.push({ Filters: [{ Name: 'private-dns-name', Values: [args.hostname] }] })
    }
    for (const a of attempts) {
      // MaxResults 不能和 InstanceIds 同时用
      const out = await client.send(new DescribeInstancesCommand(a.InstanceIds ? a : { ...a, MaxResults: MAX_INSTANCES }), {
        abortSignal: signal,
      })
      const instances = (out.Reservations ?? []).flatMap((r) => r.Instances ?? []).slice(0, MAX_INSTANCES)
      if (instances.length) return { accountId, region, instances: instances.map(summarizeInstance) }
    }
    return { accountId, region, instances: [] }
  })
}

async function findAssets(tenantId: string, args: z.infer<typeof schema>) {
  const or: object[] = []
  if (args.instanceId) or.push({ cloudResourceId: args.instanceId })
  if (args.ip) or.push({ ipAddresses: { has: args.ip } })
  if (args.hostname) {
    or.push({ hostname: { equals: args.hostname, mode: 'insensitive' } })
    or.push({ fqdn: { equals: args.hostname, mode: 'insensitive' } })
    or.push({ name: { equals: args.hostname, mode: 'insensitive' } })
  }
  return prisma.asset.findMany({
    where: { tenantId, OR: or },
    take: MAX_ASSETS,
    select: {
      id: true,
      name: true,
      type: true,
      status: true,
      criticality: true,
      hostname: true,
      fqdn: true,
      ipAddresses: true,
      owner: true,
      department: true,
      cloudProvider: true,
      cloudAccountId: true,
      cloudRegion: true,
      cloudResourceId: true,
      tags: true,
      description: true,
    },
  })
}

export const assetLookupTool = defineTool({
  name: 'asset_lookup',
  description:
    'Identify a host by EC2 instance ID, IP or hostname: EC2 runtime facts (state, network, tags, instance role, security groups) plus the SignalDesk asset record (owner, criticality tier, tags).',
  schema,
  kind: 'AWS',
  maxMs: 15_000,
  async run(ctx, args, signal) {
    const [ec2, assets] = await Promise.allSettled([describeEc2(ctx.tenantId, args, signal), findAssets(ctx.tenantId, args)])
    const ec2Data = ec2.status === 'fulfilled' ? ec2.value : { error: errorText(ec2.reason) }
    const assetData = assets.status === 'fulfilled' ? assets.value : { error: errorText(assets.reason) }
    if (ec2.status === 'rejected' && assets.status === 'rejected') throw ec2.reason

    const nInst = ec2.status === 'fulfilled' ? ec2.value.instances.length : 0
    const nAsset = assets.status === 'fulfilled' ? assets.value.length : 0
    const key = args.instanceId ?? args.ip ?? args.hostname
    return {
      data: { query: { instanceId: args.instanceId, ip: args.ip, hostname: args.hostname }, ec2: ec2Data, signaldeskAssets: assetData },
      summary: `asset_lookup ${key}: ${nInst} EC2 instances, ${nAsset} SignalDesk assets`,
    }
  },
})
