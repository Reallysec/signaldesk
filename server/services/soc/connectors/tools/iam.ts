// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * iam_context：这个身份平时做什么、权限有多大（IAM Get* / List*，只读）。
 *
 * IAM 是全局服务，用连接器的第一个 Region 建客户端即可。各子查询 allSettled：
 * 只读角色可能没授某一项（如 ListMFADevices），缺一项不该让整次查询失败。
 */
import { z } from 'zod'
import {
  GetAccessKeyLastUsedCommand,
  GetRoleCommand,
  GetUserCommand,
  IAMClient,
  ListAccessKeysCommand,
  ListAttachedRolePoliciesCommand,
  ListAttachedUserPoliciesCommand,
  ListGroupsForUserCommand,
  ListMFADevicesCommand,
  ListRolePoliciesCommand,
  ListUserPoliciesCommand,
} from '@aws-sdk/client-iam'
import { withAwsClient } from '../aws'
import { defineTool, errorText } from './common'
import { accountIdArg, pickAwsConnector } from './aws-shared'

const IAM_NAME = /^[\w+=,.@-]{1,128}$/
const MAX_KEYS = 5

const schema = z
  .strictObject({
    accountId: accountIdArg,
    userName: z.string().regex(IAM_NAME).optional().describe('IAM user name'),
    roleName: z.string().regex(IAM_NAME).optional().describe('IAM role name (not the ARN)'),
  })
  .refine((a) => !!a.userName !== !!a.roleName, 'Provide exactly one of userName, roleName')

function settled<T>(r: PromiseSettledResult<T>): T | { error: string } {
  return r.status === 'fulfilled' ? r.value : { error: errorText(r.reason) }
}

/** 信任策略在 GetRole 里是 URL 编码的 JSON；只抽出「谁能扮演」这一点 */
function trustPrincipals(doc: string | undefined): unknown {
  if (!doc) return undefined
  try {
    const parsed = JSON.parse(decodeURIComponent(doc)) as { Statement?: Array<{ Effect?: string; Principal?: unknown; Condition?: unknown }> }
    return parsed.Statement?.map((s) => ({ effect: s.Effect, principal: s.Principal, condition: s.Condition }))
  } catch {
    return undefined
  }
}

export const iamContextTool = defineTool({
  name: 'iam_context',
  description:
    'Describe an IAM user or role: creation date, attached and inline policy names, groups, MFA, access keys with last-used time/service/region (users), trust policy principals and last use (roles).',
  schema,
  kind: 'AWS',
  maxMs: 20_000,
  async run(ctx, args, signal) {
    const { conn, accountId, region } = await pickAwsConnector(ctx.tenantId, args.accountId, undefined)
    const opt = { abortSignal: signal }

    const data = await withAwsClient(IAMClient, conn, { region, signal }, async (iam) => {
      if (args.userName) {
        const UserName = args.userName
        const [user, keys, attached, inline, groups, mfa] = await Promise.allSettled([
          iam.send(new GetUserCommand({ UserName }), opt),
          iam.send(new ListAccessKeysCommand({ UserName, MaxItems: MAX_KEYS }), opt),
          iam.send(new ListAttachedUserPoliciesCommand({ UserName, MaxItems: 50 }), opt),
          iam.send(new ListUserPoliciesCommand({ UserName, MaxItems: 50 }), opt),
          iam.send(new ListGroupsForUserCommand({ UserName, MaxItems: 50 }), opt),
          iam.send(new ListMFADevicesCommand({ UserName, MaxItems: 10 }), opt),
        ])
        if (user.status === 'rejected') throw user.reason

        const keyMeta = keys.status === 'fulfilled' ? (keys.value.AccessKeyMetadata ?? []).slice(0, MAX_KEYS) : []
        const lastUsed = await Promise.allSettled(
          keyMeta.map((k) => iam.send(new GetAccessKeyLastUsedCommand({ AccessKeyId: k.AccessKeyId }), opt))
        )
        const u = user.value.User
        return {
          kind: 'user',
          userName: u?.UserName,
          arn: u?.Arn,
          createdAt: u?.CreateDate,
          passwordLastUsed: u?.PasswordLastUsed,
          tags: u?.Tags?.map((t) => `${t.Key}=${t.Value}`),
          accessKeys:
            keys.status === 'fulfilled'
              ? keyMeta.map((k, i) => {
                  const lu = lastUsed[i]
                  const info = lu.status === 'fulfilled' ? lu.value.AccessKeyLastUsed : undefined
                  return {
                    accessKeyId: k.AccessKeyId,
                    status: k.Status,
                    createdAt: k.CreateDate,
                    lastUsedAt: info?.LastUsedDate,
                    lastUsedService: info?.ServiceName,
                    lastUsedRegion: info?.Region,
                    ...(lu.status === 'rejected' ? { lastUsedError: errorText(lu.reason) } : {}),
                  }
                })
              : settled(keys),
          attachedPolicies:
            attached.status === 'fulfilled' ? attached.value.AttachedPolicies?.map((p) => p.PolicyArn) : settled(attached),
          inlinePolicies: inline.status === 'fulfilled' ? inline.value.PolicyNames : settled(inline),
          groups: groups.status === 'fulfilled' ? groups.value.Groups?.map((g) => g.GroupName) : settled(groups),
          mfaEnabled: mfa.status === 'fulfilled' ? (mfa.value.MFADevices ?? []).length > 0 : settled(mfa),
        }
      }

      const RoleName = args.roleName as string
      const [role, attached, inline] = await Promise.allSettled([
        iam.send(new GetRoleCommand({ RoleName }), opt),
        iam.send(new ListAttachedRolePoliciesCommand({ RoleName, MaxItems: 50 }), opt),
        iam.send(new ListRolePoliciesCommand({ RoleName, MaxItems: 50 }), opt),
      ])
      if (role.status === 'rejected') throw role.reason
      const r = role.value.Role
      return {
        kind: 'role',
        roleName: r?.RoleName,
        arn: r?.Arn,
        description: r?.Description,
        createdAt: r?.CreateDate,
        maxSessionDurationSec: r?.MaxSessionDuration,
        lastUsedAt: r?.RoleLastUsed?.LastUsedDate,
        lastUsedRegion: r?.RoleLastUsed?.Region,
        trust: trustPrincipals(r?.AssumeRolePolicyDocument),
        tags: r?.Tags?.map((t) => `${t.Key}=${t.Value}`),
        attachedPolicies:
          attached.status === 'fulfilled' ? attached.value.AttachedPolicies?.map((p) => p.PolicyArn) : settled(attached),
        inlinePolicies: inline.status === 'fulfilled' ? inline.value.PolicyNames : settled(inline),
      }
    })

    const who = args.userName ? `user ${args.userName}` : `role ${args.roleName}`
    return { data: { accountId, ...data }, summary: `iam_context ${who} (${accountId})` }
  },
})
