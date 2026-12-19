// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * guardduty_finding：一条 GuardDuty finding 的完整上下文（ListDetectors + GetFindings，只读）。
 */
import { z } from 'zod'
import { GetFindingsCommand, GuardDutyClient, ListDetectorsCommand, type Finding } from '@aws-sdk/client-guardduty'
import { withAwsClient } from '../aws'
import { defineTool, ToolInputError } from './common'
import { accountIdArg, pickAwsConnector, regionArg } from './aws-shared'

const ID = /^[A-Za-z0-9_-]{1,128}$/

const schema = z.strictObject({
  accountId: accountIdArg,
  region: regionArg.describe('Region the finding was raised in (GuardDuty is regional)'),
  findingId: z.string().regex(ID).describe('GuardDuty finding ID'),
  detectorId: z.string().regex(ID).optional().describe('Detector ID; omit to use the region detector'),
})

/** 只挑调查要用的字段：finding 原文动辄几十 KB，大半是空壳结构 */
function summarizeFinding(f: Finding) {
  const r = f.Resource
  const action = f.Service?.Action
  return {
    id: f.Id,
    type: f.Type,
    severity: f.Severity,
    title: f.Title,
    description: f.Description,
    accountId: f.AccountId,
    region: f.Region,
    createdAt: f.CreatedAt,
    updatedAt: f.UpdatedAt,
    resource: r && {
      type: r.ResourceType,
      instance: r.InstanceDetails && {
        instanceId: r.InstanceDetails.InstanceId,
        instanceType: r.InstanceDetails.InstanceType,
        imageId: r.InstanceDetails.ImageId,
        launchTime: r.InstanceDetails.LaunchTime,
        iamProfile: r.InstanceDetails.IamInstanceProfile?.Arn,
        tags: r.InstanceDetails.Tags?.map((t) => `${t.Key}=${t.Value}`),
        network: r.InstanceDetails.NetworkInterfaces?.map((n) => ({
          privateIp: n.PrivateIpAddress,
          publicIp: n.PublicIp,
          vpcId: n.VpcId,
          subnetId: n.SubnetId,
          securityGroups: n.SecurityGroups?.map((g) => g.GroupId),
        })),
      },
      accessKey: r.AccessKeyDetails && {
        accessKeyId: r.AccessKeyDetails.AccessKeyId,
        principalId: r.AccessKeyDetails.PrincipalId,
        userName: r.AccessKeyDetails.UserName,
        userType: r.AccessKeyDetails.UserType,
      },
      s3Buckets: r.S3BucketDetails?.map((b) => ({ name: b.Name, type: b.Type })),
      eks: r.EksClusterDetails && { name: r.EksClusterDetails.Name, arn: r.EksClusterDetails.Arn },
      kubernetes: r.KubernetesDetails?.KubernetesWorkloadDetails && {
        workload: r.KubernetesDetails.KubernetesWorkloadDetails.Name,
        namespace: r.KubernetesDetails.KubernetesWorkloadDetails.Namespace,
      },
    },
    service: f.Service && {
      count: f.Service.Count,
      archived: f.Service.Archived,
      firstSeen: f.Service.EventFirstSeen,
      lastSeen: f.Service.EventLastSeen,
      actionType: action?.ActionType,
      networkConnection: action?.NetworkConnectionAction && {
        direction: action.NetworkConnectionAction.ConnectionDirection,
        protocol: action.NetworkConnectionAction.Protocol,
        blocked: action.NetworkConnectionAction.Blocked,
        remoteIp: action.NetworkConnectionAction.RemoteIpDetails?.IpAddressV4,
        remoteCountry: action.NetworkConnectionAction.RemoteIpDetails?.Country?.CountryName,
        remoteOrg: action.NetworkConnectionAction.RemoteIpDetails?.Organization?.AsnOrg,
        remotePort: action.NetworkConnectionAction.RemotePortDetails?.Port,
        localPort: action.NetworkConnectionAction.LocalPortDetails?.Port,
      },
      awsApiCall: action?.AwsApiCallAction && {
        api: action.AwsApiCallAction.Api,
        serviceName: action.AwsApiCallAction.ServiceName,
        callerType: action.AwsApiCallAction.CallerType,
        errorCode: action.AwsApiCallAction.ErrorCode,
        remoteIp: action.AwsApiCallAction.RemoteIpDetails?.IpAddressV4,
        remoteCountry: action.AwsApiCallAction.RemoteIpDetails?.Country?.CountryName,
      },
      dnsRequest: action?.DnsRequestAction && {
        domain: action.DnsRequestAction.Domain,
        blocked: action.DnsRequestAction.Blocked,
      },
      portProbe: action?.PortProbeAction?.PortProbeDetails?.map((p) => ({
        localPort: p.LocalPortDetails?.Port,
        remoteIp: p.RemoteIpDetails?.IpAddressV4,
      })),
      evidence: f.Service.Evidence?.ThreatIntelligenceDetails?.map((t) => ({
        list: t.ThreatListName,
        names: t.ThreatNames,
      })),
    },
  }
}

export const guarddutyFindingTool = defineTool({
  name: 'guardduty_finding',
  description:
    'Fetch the full context of one AWS GuardDuty finding by ID: affected resource (instance / access key / bucket / EKS), remote IP and port, API call, first/last seen and count.',
  schema,
  kind: 'AWS',
  maxMs: 15_000,
  async run(ctx, args, signal) {
    const { conn, accountId, region } = await pickAwsConnector(ctx.tenantId, args.accountId, args.region)
    const finding = await withAwsClient(GuardDutyClient, conn, { region, signal }, async (client) => {
      let detectorId = args.detectorId
      if (!detectorId) {
        const d = await client.send(new ListDetectorsCommand({ MaxResults: 5 }), { abortSignal: signal })
        detectorId = d.DetectorIds?.[0]
        if (!detectorId) throw new ToolInputError(`GuardDuty is not enabled in ${region}`)
      }
      const out = await client.send(new GetFindingsCommand({ DetectorId: detectorId, FindingIds: [args.findingId] }), {
        abortSignal: signal,
      })
      return out.Findings?.[0]
    })

    if (!finding) {
      return {
        data: { accountId, region, findingId: args.findingId, found: false },
        summary: `guardduty_finding ${args.findingId} (${accountId}/${region}): not found`,
      }
    }
    return {
      data: { found: true, finding: summarizeFinding(finding) },
      summary: `guardduty_finding ${args.findingId}: ${finding.Type ?? 'unknown type'} severity ${finding.Severity ?? '?'}`,
    }
  },
})
