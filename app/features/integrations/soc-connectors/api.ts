// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 外部连接器（AWS / Splunk）子页数据层。接口在 server/services/soc/connectors/routes.ts：
 * 读 SOC_MANAGER | OPS_ADMIN，写与测试只给 OPS_ADMIN。读 403 照 mutate.ts 的 fetchList
 * 吞成 forbidden，页面显示说明。
 *
 * Splunk token 永不回前端（后端只回 hasSecret），编辑时留空即不改；改地址时后端要求重填。
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"

import { fetchList, mutate, type ListResult } from "../mutate"

export type ConnectorKind = "AWS" | "SPLUNK"

export interface AwsConnectorConfig {
  accountId: string
  regions: string[]
  investigateRoleArn: string
  respondRoleArn?: string
  externalId: string
  /** 处置资源（WAF IP Set / DNS 域名列表 / 隔离组），结构见 server/services/soc/connectors/schemas.ts */
  respond?: Record<string, unknown>
}

export interface SplunkConnectorConfig {
  baseUrl: string
  verifyTls: boolean
  enterpriseSecurity: boolean
  /** 经内网 / VPN 访问：放行私网地址（环回、链路本地仍拦） */
  privateNetwork?: boolean
  statusMap?: Record<string, string>
  /** 调查 Agent 只能查的索引；不填 = 不限 */
  allowedIndexes?: string[]
  /** 建单后认领 notable 的 ES 用户名 */
  esOwner?: string
  /** 告警状态 → ES disposition id（结案时写） */
  dispositionMap?: Partial<Record<"FALSE_POSITIVE" | "RESOLVED" | "CLOSED", string>>
}

interface ConnectorBase {
  id: string
  name: string
  enabled: boolean
  hasSecret: boolean
  lastTestedAt: string | null
  lastTestResult: boolean | null
  lastTestError: string | null
  createdAt: string
  updatedAt: string
}

export type SocConnector =
  | (ConnectorBase & { kind: "AWS"; config: AwsConnectorConfig })
  | (ConnectorBase & { kind: "SPLUNK"; config: SplunkConnectorConfig })

export type SocConnectorsResult = ListResult<SocConnector>

export type ConnectorCreateInput =
  | { kind: "AWS"; name: string; enabled: boolean; config: AwsConnectorConfig }
  | { kind: "SPLUNK"; name: string; enabled: boolean; config: SplunkConnectorConfig; token: string }

export interface ConnectorUpdateInput {
  name?: string
  enabled?: boolean
  config?: AwsConnectorConfig | SplunkConnectorConfig
  token?: string
}

export interface ConnectorTestResult {
  ok: boolean
  /** 失败分类：ASSUME_ROLE_FAILED / ACCOUNT_MISMATCH / AUTH_FAILED / OUTBOUND_BLOCKED / TIMEOUT … */
  code?: string
  message: string
}

const PATH = "/api/soc/connectors"

export const socConnectorKeys = {
  list: ["soc-connectors"] as const,
}

export function fetchSocConnectors(): Promise<SocConnectorsResult> {
  return fetchList<SocConnector>(PATH)
}

export function useSocConnectors(initialData?: SocConnectorsResult) {
  return useQuery({
    queryKey: socConnectorKeys.list,
    queryFn: fetchSocConnectors,
    initialData,
  })
}

function useInvalidate() {
  const queryClient = useQueryClient()
  return () => queryClient.invalidateQueries({ queryKey: socConnectorKeys.list })
}

export function useSaveSocConnector() {
  const invalidate = useInvalidate()
  return useMutation({
    mutationFn: (input: { id: string; patch: ConnectorUpdateInput } | { id?: undefined; create: ConnectorCreateInput }) =>
      "create" in input
        ? mutate<SocConnector>(PATH, "POST", input.create)
        : mutate<SocConnector>(`${PATH}/${input.id}`, "PATCH", input.patch),
    onSettled: invalidate,
  })
}

export function useDeleteSocConnector() {
  const invalidate = useInvalidate()
  return useMutation({
    mutationFn: (id: string) => mutate<null>(`${PATH}/${id}`, "DELETE"),
    onSettled: invalidate,
  })
}

/** 测试结果写回 lastTested*，成功失败都刷新列表 */
export function useTestSocConnector() {
  const invalidate = useInvalidate()
  return useMutation({
    mutationFn: (id: string) => mutate<ConnectorTestResult>(`${PATH}/${id}/test`, "POST"),
    onSettled: invalidate,
  })
}
