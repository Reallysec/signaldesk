// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import type { InvestigationTool } from '../../contracts'
import { assetLookupTool } from './asset'
import { cloudtrailLookupTool } from './cloudtrail'
import { flowLogsQueryTool } from './flow-logs'
import { guarddutyFindingTool } from './guardduty'
import { iamContextTool } from './iam'
import { siemSearchTool } from './siem'

/** 本模块提供的全部只读调查工具 */
export const CONNECTOR_TOOLS: InvestigationTool[] = [
  cloudtrailLookupTool,
  guarddutyFindingTool,
  flowLogsQueryTool,
  assetLookupTool,
  iamContextTool,
  siemSearchTool,
]
