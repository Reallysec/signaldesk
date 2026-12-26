// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 自动分派引擎(SEC-CC-1 密封版)
 *
 * 根据 AssignmentRule 条件匹配工单、选择最佳分析师。
 *
 * 规则匹配与轮询 / 最小负载 / 手动三种策略是社区版能力，明文在 assignment-basic.ts。
 * 技能匹配与客户归属两种策略是 auto_assignment 付费特征，评分算法加密在
 * dist-premium/auto_assignment.sealed，运行时由 license 服务用许可证 keyring 在内存解封。
 *
 * Fail-safe(红线):特征解不开(未授权/换机/吊销/无 keyring)时,付费策略的规则
 * 不参与匹配,工单按其余规则继续匹配,都不中则留在手动队列;绝不用明文算法顶替
 * 付费策略。社区版策略不受影响。
 */

import { join } from 'node:path'

import { serverTimezone, tr } from '../lib/locale'
import { prisma } from '../lib/prisma'
import { logger } from '../lib/logger'
import { loadSealedModule } from './license'
import { isPremiumStrategy, matchRule, selectBasicCandidate, skillNames } from './assignment-basic'
import { describeOwnershipChange, ownershipMetadata, type OwnershipChange } from './ownership-change'
import { isWithinBusinessHours } from './sla'
import {
  checkGroupAssignable,
  countOpenTicketsByGroup,
  findResponsibleGroup,
  getGroupConfig,
} from './user-group'
import { OPEN_TICKET_STATUSES } from './ticket-state-machine'

// ========== 类型定义 ==========

interface AssignResult {
  assigneeId: string
  ruleName: string
}

interface Candidate {
  id: string
  name: string
  currentWip: number
  maxWip: number
  lastAssignedAt: Date | null
  skills: unknown
}

interface MatchedRule {
  id: string
  name: string
  isDefault: boolean
  conditions: unknown
  strategy: string
  targetGroup: string
  skillRequirements: unknown
  respectMaxWip: boolean
  respectWorkSchedule: boolean
  onlyAvailableUsers: boolean
}

// 密封决策核的导出形状:只有付费策略的选人。规则匹配与社区版策略在 assignment-basic.ts。
interface AutoAssignmentCore {
  selectCandidate: (
    strategy: string,
    skillRequirements: unknown,
    respectMaxWip: boolean,
    candidates: Candidate[]
  ) => { id: string; name: string } | null
}

const FEATURE = 'auto_assignment'
// 密封 blob 随发布产物一起 ship(dist-premium 由 Dockerfile COPY 进运行镜像)。
const SEALED_PATH = join(process.cwd(), 'dist-premium', 'auto_assignment.sealed')

// 仅在锁定时告警一次,避免每张工单刷屏。
let lockedWarned = false


/**
 * 实时统计每个分析师的在手工单数。
 *
 * why 不再有 User.currentWip 列:它只在自动分派时 `increment: 1`,**任何地方都不减** ——
 * 工单解决/关闭/改派/取消分派都不回滚。于是每个人的计数只涨不跌,开了 respectMaxWip 的
 * 规则在累计 maxWip 次分派后会把所有人都判成「已满」,自动分派从此静默停摆,日志只留一句
 * 「无可用候选人」,根本指不到根因。
 *
 * 与其到处补 decrement(每个漏掉的分支都是同一个 bug 的复发),不如让工单表成为唯一真源:
 * 一次 groupBy 就能算准,天然不会漂。API 响应里的 currentWip 也由这里派生。
 */
export async function countOpenTicketsByAssignee(
  tenantId: string,
  assigneeIds: string[]
): Promise<Map<string, number>> {
  if (assigneeIds.length === 0) return new Map()

  const rows = await prisma.ticket.groupBy({
    by: ['assigneeId'],
    where: {
      tenantId,
      isDeleted: false,
      assigneeId: { in: assigneeIds },
      status: { in: OPEN_TICKET_STATUSES as unknown as never },
    },
    _count: { _all: true },
  })

  return new Map(rows.map((r) => [r.assigneeId as string, r._count._all]))
}

/**
 * 判断某人在给定时刻是否在排班内。
 *
 * why 复用 sla.ts 的 isWithinBusinessHours:SLA 时钟和派工用的必须是同一套
 * 工作时间口径,否则会出现「按 SLA 已经开始计时、按派工却认为没人上班」的错位。
 *
 * why 解析失败一律返回 true(放行):workSchedule 是 JSON 列,历史数据/手工改库都
 * 可能是畸形值。此处判 false 的后果是把人排除出候选池 —— 一个字段写坏就能让整个
 * 分组夜里彻底没人可派。宁可放行,交给 availableForAssignment 这类显式开关兜底。
 *
 * 时区取 workSchedule.timezone(缺失时回落 DEFAULT_TIMEZONE),不用服务器本地时间 ——
 * 容器跑 UTC 时按本地时间判会把 09:00-18:00 整体挪 8 小时。
 */
export function isOnDuty(workSchedule: unknown, at: Date): boolean {
  if (!workSchedule || typeof workSchedule !== 'object') return true
  const ws = workSchedule as Record<string, unknown>

  const workDays = ws.workDays
  const startTime = ws.startTime
  const endTime = ws.endTime
  if (!Array.isArray(workDays) || typeof startTime !== 'string' || typeof endTime !== 'string') {
    return true
  }
  const days = workDays.filter((d): d is number => typeof d === 'number')
  if (days.length === 0) return false // 明确配了「一天都不上班」,尊重它

  const timezone = typeof ws.timezone === 'string' && ws.timezone ? ws.timezone : serverTimezone()
  const holidays = Array.isArray(ws.holidays)
    ? ws.holidays.filter((h): h is string => typeof h === 'string')
    : []

  try {
    return isWithinBusinessHours(at, { workDays: days, startTime, endTime, timezone, holidays })
  } catch {
    // 非法时区串会让 toLocaleString 抛错
    return true
  }
}

/** 取已解封的决策核;锁定时返回 null(调用方禁用自动分派)。 */
function getCore(): AutoAssignmentCore | null {
  const mod = loadSealedModule(FEATURE, SEALED_PATH) as unknown as AutoAssignmentCore | null
  if (!mod || typeof mod.selectCandidate !== 'function') {
    if (!lockedWarned) {
      logger.warn(
        '[Assignment] auto_assignment 特征未解封 —— 技能匹配 / 客户归属规则已跳过,按其余规则匹配。请检查许可证授权/激活状态。'
      )
      lockedWarned = true
    }
    return null
  }
  return mod
}

// ========== 主函数 ==========

export async function autoAssignTicket(
  ticketId: string,
  tenantId: string
): Promise<AssignResult | null> {
  // 1. 加载工单
  const ticket = await prisma.ticket.findFirst({
    where: { id: ticketId, tenantId },
    select: {
      id: true,
      ticketNumber: true,
      priority: true,
      category: true,
      source: true,
      tags: true,
      customerId: true,
      customerName: true,
      assigneeId: true,
      assignmentGroup: true,
    },
  })

  if (!ticket) {
    logger.error(`[Assignment] 工单 ${ticketId} 不存在`)
    return null
  }

  // 已分配的工单不自动分派
  if (ticket.assigneeId) {
    return null
  }

  // 2. 加载所有激活的分派规则，按优先级降序
  const rules = await prisma.assignmentRule.findMany({
    where: { tenantId, isActive: true, isDeleted: false },
    orderBy: { priority: 'desc' },
  })

  if (rules.length === 0) return null

  // 构建工单数据用于条件匹配
  const ticketData: Record<string, unknown> = {
    priority: ticket.priority,
    category: ticket.category,
    source: ticket.source,
    tags: ticket.tags,
    customerName: ticket.customerName,
  }

  // 3. 规则匹配(社区版明文)。
  // 付费策略 gate:只有存在付费规则时才去解封;解不开就把付费规则剔出匹配,
  // 工单落到后面的规则(通常是一条轮询 / 最小负载默认规则)。
  // why 不直接留手动队列:许可证过期的客户若配了技能匹配规则,会整批工单没人接,
  // 而他们往往还配着社区版可用的默认规则,跳过比停摆更符合「退回社区版行为」。
  const hasPremiumRule = rules.some((r) => isPremiumStrategy(r.strategy))
  const core = hasPremiumRule ? getCore() : null
  const usableRules = core ? rules : rules.filter((r) => !isPremiumStrategy(r.strategy))
  const matchedRule = matchRule(usableRules as unknown as MatchedRule[], ticketData)
  if (!matchedRule) return null

  // 3b-0. 客户归属:目标组换成负责该客户的组;没登记负责组时用规则配置的目标组。
  // 选人仍交给密封核(在负责组的候选人里按负载取),这里只决定候选池从哪个组来。
  let targetGroup = matchedRule.targetGroup
  let ownerNote = ''
  if (matchedRule.strategy === 'CUSTOMER_OWNER') {
    const owner = await findResponsibleGroup(tenantId, ticket)
    if (owner) {
      targetGroup = owner
      ownerNote = `, 客户归属: ${ticket.customerName ?? ticket.customerId} → ${owner}`
    }
  }

  // 3b. 组级闸门(2-3):目标组停用 / 不可派工 / 组级在手量已满时,整条规则跳过。
  //
  // why 在选人之前拦:组级上限是「这个组现在还能不能再接活」,与具体派给谁无关。
  // 组未建档时 getGroupConfig 返回 null → 放行,保持启用 UserGroup 实体前的行为;
  // 迁移出来的组 maxWip 默认 0(不限),所以现有派工规则迁移后行为不变。
  const groupConfig = await getGroupConfig(tenantId, targetGroup)
  if (groupConfig) {
    const openByGroup = await countOpenTicketsByGroup(tenantId, [targetGroup])
    const blocked = checkGroupAssignable(groupConfig, openByGroup.get(targetGroup) ?? 0)
    if (blocked) {
      logger.warn(
        `[Assignment] 规则 "${matchedRule.name}" 目标组 ${targetGroup} 暂不可派工 (${blocked})`
      )
      return null
    }
  }

  // 4. 加载目标分组的候选人(DB I/O 在包装层;评分在密封核)
  //
  // ponytail: 组级 skills 只作为组的技能画像展示/配置参考,**不参与候选人过滤** ——
  // 现有组的技能标签(如 l1-triage 的 triage/edr-alert)与成员实际技能标签并不重合,
  // 拿它硬过滤会让候选池直接清空、派工静默停摆。技能匹配仍走规则的 skillRequirements。
  const where: Record<string, unknown> = {
    tenantId,
    status: 'ACTIVE',
    isActive: true,
    isDeleted: false,
    assignmentGroups: { has: targetGroup },
  }
  if (matchedRule.onlyAvailableUsers) {
    where.availableForAssignment = true
  }
  const rawCandidates = await prisma.user.findMany({
    where: where as never,
    select: {
      id: true,
      name: true,
      maxWip: true,
      lastAssignedAt: true,
      skills: true,
      workSchedule: true,
    },
  })

  // 4b. 排班过滤 —— respectWorkSchedule 此前在界面上可勾选、默认为真,后端却零处引用,
  // 夜间和休假照常派单。降级策略:全员都不在排班内时**忽略该限制**继续派单,
  // 并在 AssignmentHistory.selectionReason 留痕。
  // why 不挂起:SOC 的高危告警在凌晨最需要有人接,把工单压在待派队列里等天亮,
  // 比派给一个下班的人危险得多。留痕是为了让排班问题在复盘时看得见。
  const now = new Date()
  let scheduleNote = ''
  let pool = rawCandidates
  if (matchedRule.respectWorkSchedule) {
    const onDuty = rawCandidates.filter((u) => isOnDuty(u.workSchedule, now))
    if (onDuty.length > 0) {
      pool = onDuty
    } else if (rawCandidates.length > 0) {
      scheduleNote = ', 降级: 全员不在排班内, 已忽略工作时间限制'
      logger.warn(
        `[Assignment] 规则 "${matchedRule.name}" 目标分组 ${targetGroup} 全员不在排班内, 降级为忽略工作时间`
      )
    }
  }

  // currentWip 实时算(见 countOpenTicketsByAssignee 的注释)
  const wipByUser = await countOpenTicketsByAssignee(
    tenantId,
    pool.map((u) => u.id)
  )
  const candidates: Candidate[] = pool.map(({ workSchedule: _ws, ...u }) => ({
    ...u,
    skills: skillNames(u.skills),
    currentWip: wipByUser.get(u.id) ?? 0,
  }))

  // 5. 策略选人:付费策略走密封核,其余走社区版明文
  const candidate = core && isPremiumStrategy(matchedRule.strategy)
    ? core.selectCandidate(
        matchedRule.strategy,
        skillNames(matchedRule.skillRequirements),
        matchedRule.respectMaxWip,
        candidates
      )
    : selectBasicCandidate(matchedRule.strategy, matchedRule.respectMaxWip, candidates)

  if (!candidate) {
    logger.warn(
      `[Assignment] 规则 "${matchedRule.name}" 匹配但无可用候选人 (targetGroup: ${targetGroup})`
    )
    return null
  }

  // 6. 执行分配：更新工单 + 记录历史
  // 条件更新 + 检查受影响行数,顶掉「读 assigneeId 与写入之间的空档」:
  // 两个并发触发(SSE 建单 + triage worker)会各自看到 assigneeId=null,
  // 双双分派、写两条历史、把工单派给后写入的那个人。
  const claimed = await prisma.ticket.updateMany({
    where: { id: ticketId, tenantId, assigneeId: null },
    data: {
      assigneeId: candidate.id,
      assignmentGroup: targetGroup,
      assignmentExplanation: {
        strategy: matchedRule.strategy,
        ruleName: matchedRule.name,
        ruleId: matchedRule.id,
        assignedTo: candidate.name,
        assignedAt: now.toISOString(),
      },
    },
  })
  if (claimed.count === 0) {
    // 已被另一个并发分派抢先，本次静默退出（不是错误）
    return null
  }

  // 只在 assigneeId 为空时才会走到这里（上面的条件更新），所以转出方总是「未指派」
  const change: OwnershipChange = {
    fromAssigneeId: null,
    fromAssigneeName: null,
    toAssigneeId: candidate.id,
    toAssigneeName: candidate.name,
    fromGroup: ticket.assignmentGroup,
    toGroup: targetGroup,
  }
  await prisma.$transaction([
    prisma.user.update({
      where: { id: candidate.id },
      data: { lastAssignedAt: now },
    }),
    prisma.assignmentHistory.create({
      data: {
        tenantId,
        ticketId,
        ticketNumber: ticket.ticketNumber,
        ruleId: matchedRule.id,
        ruleName: matchedRule.name,
        strategy: matchedRule.strategy as never,
        assignedToId: candidate.id,
        assignedToName: candidate.name,
        assignmentGroup: targetGroup,
        selectionReason: `策略: ${matchedRule.strategy}, 规则: ${matchedRule.name}${ownerNote}${scheduleNote}`,
        isAutomatic: true,
        assignedAt: now,
      },
    }),
    prisma.ticketTimeline.create({
      data: {
        ticketId,
        action: 'ASSIGNED',
        description: tr(
          `系统自动分派：${describeOwnershipChange(change)} (规则: ${matchedRule.name}, 策略: ${matchedRule.strategy})`,
          `Assigned automatically: ${describeOwnershipChange(change)} (rule: ${matchedRule.name}, strategy: ${matchedRule.strategy})`
        ),
        isAutomatic: true,
        metadata: { ...ownershipMetadata(change), ruleName: matchedRule.name, strategy: matchedRule.strategy },
      },
    }),
  ])

  logger.info(
    `[Assignment] 工单 ${ticket.ticketNumber} → ${candidate.name} (规则: ${matchedRule.name}, 策略: ${matchedRule.strategy})`
  )

  return { assigneeId: candidate.id, ruleName: matchedRule.name }
}
