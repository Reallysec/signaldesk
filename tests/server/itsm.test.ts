// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { purgeAuditLogs } from '../helpers/audit-log'

/**
 * 问题管理与变更管理（5-4）的回归测试。
 *
 * 纯函数层钉住两个状态机与三道变更闸门 —— 这一项的价值全在闸门上：
 * 没有回退计划就送审、审批没过就开干、失败了不写原因，是变更管理里最贵的三种事故，
 * 而它们都只能在流转的那一刻拦住。
 *
 * 真库层验：编号原子自增、审批状态**现查**而不是读副本、
 * 终态变更不可再改、跨租户的工单/资产挂不进来。
 */

process.env.JWT_SECRET ||= 'test-jwt-secret-at-least-32-chars-long-xxxx'

vi.mock('../../server/lib/queue', () => {
  const fake = {
    add: vi.fn(async () => ({ id: 'job' })),
    upsertJobScheduler: vi.fn(async () => ({})),
    removeJobScheduler: vi.fn(async () => true),
  }
  return {
    slaAttachQueue: fake, slaCheckQueue: fake, notificationQueue: fake,
    aiTriageQueue: fake, ldapSyncQueue: fake, retentionQueue: fake,
    automationQueue: fake, reportQueue: fake,
  }
})

let authTenantId = ''
vi.mock('../../server/middleware/auth', () => ({
  auth: () => async (c: any, next: any) => {
    c.set('tenantId', authTenantId)
    c.set('user', { userId: 'u-l3', name: 'L3', role: 'L3_EXPERT', tenantId: authTenantId })
    await next()
  },
  requireRoles: () => async (_c: any, next: any) => next(),
}))

const {
  canTransitionProblem, checkProblemStatusPayload, isProblemTerminal,
  canTransitionChange, checkChangeGate, isEnteringExecution, isChangeTerminal,
} = await import('../../server/services/itsm')

// ============================ 纯函数层 ============================

describe('问题状态机', () => {
  it('正常路径：新建 → 调查 → 已知错误 → 已解决 → 关闭', () => {
    expect(canTransitionProblem('NEW', 'INVESTIGATING')).toBe(true)
    expect(canTransitionProblem('INVESTIGATING', 'KNOWN_ERROR')).toBe(true)
    expect(canTransitionProblem('KNOWN_ERROR', 'RESOLVED')).toBe(true)
    expect(canTransitionProblem('RESOLVED', 'CLOSED')).toBe(true)
  })

  it('根因判错了可以从已知错误退回调查', () => {
    expect(canTransitionProblem('KNOWN_ERROR', 'INVESTIGATING')).toBe(true)
  })

  it('关闭是终点：同一个根因再出现应该开新问题', () => {
    expect(canTransitionProblem('CLOSED', 'INVESTIGATING')).toBe(false)
    expect(canTransitionProblem('CLOSED', 'NEW')).toBe(false)
    expect(isProblemTerminal('CLOSED')).toBe(true)
    expect(isProblemTerminal('RESOLVED')).toBe(false)
  })

  it('不能从新建直接跳到已知错误 —— 中间那步是查根因', () => {
    expect(canTransitionProblem('NEW', 'KNOWN_ERROR')).toBe(false)
  })

  it('非法状态串不放行', () => {
    expect(canTransitionProblem('NEW', 'DONE')).toBe(false)
    expect(canTransitionProblem('', '')).toBe(false)
  })

  it('进「已知错误」必须已经写了根因 —— 这一档的定义就是根因已查明', () => {
    expect(checkProblemStatusPayload('KNOWN_ERROR', { rootCause: null })).toContain('根因')
    expect(checkProblemStatusPayload('KNOWN_ERROR', { rootCause: '   ' })).toContain('根因')
    expect(checkProblemStatusPayload('KNOWN_ERROR', { rootCause: '连接池耗尽' })).toBeNull()
    // 其它状态不强制
    expect(checkProblemStatusPayload('INVESTIGATING', { rootCause: null })).toBeNull()
  })
})

describe('变更状态机', () => {
  it('正常路径：草稿 → 送审 → 已批 → 排期 → 实施 → 完成', () => {
    const path = [
      ['DRAFT', 'PENDING_APPROVAL'], ['PENDING_APPROVAL', 'APPROVED'],
      ['APPROVED', 'SCHEDULED'], ['SCHEDULED', 'IN_PROGRESS'], ['IN_PROGRESS', 'COMPLETED'],
    ] as const
    for (const [a, b] of path) expect(canTransitionChange(a, b)).toBe(true)
  })

  it('失败与回退是两件事 —— 失败后没能回退是真实存在的最坏情况', () => {
    expect(canTransitionChange('IN_PROGRESS', 'FAILED')).toBe(true)
    expect(canTransitionChange('FAILED', 'ROLLED_BACK')).toBe(true)
    // 失败后也可能再试一次
    expect(canTransitionChange('FAILED', 'IN_PROGRESS')).toBe(true)
    expect(canTransitionChange('ROLLED_BACK', 'IN_PROGRESS')).toBe(false)
  })

  it('批完了也能取消 —— 不留这条边，运维只能硬推成 FAILED 污染成功率统计', () => {
    expect(canTransitionChange('APPROVED', 'CANCELLED')).toBe(true)
    expect(canTransitionChange('SCHEDULED', 'CANCELLED')).toBe(true)
  })

  it('不能跳过审批直接开干', () => {
    expect(canTransitionChange('DRAFT', 'IN_PROGRESS')).toBe(false)
    expect(canTransitionChange('PENDING_APPROVAL', 'IN_PROGRESS')).toBe(false)
  })

  it('终态判定', () => {
    for (const s of ['COMPLETED', 'FAILED', 'ROLLED_BACK', 'CANCELLED']) {
      expect(isChangeTerminal(s)).toBe(true)
    }
    for (const s of ['DRAFT', 'APPROVED', 'IN_PROGRESS']) {
      expect(isChangeTerminal(s)).toBe(false)
    }
    expect(isEnteringExecution('SCHEDULED', 'IN_PROGRESS')).toBe(true)
    expect(isEnteringExecution('IN_PROGRESS', 'IN_PROGRESS')).toBe(false)
  })
})

describe('变更闸门', () => {
  const base = { type: 'NORMAL', implementationPlan: '步骤一二三', rollbackPlan: '回滚脚本' }

  it('送审必须同时有实施计划和回退计划', () => {
    expect(checkChangeGate(base, 'PENDING_APPROVAL', {})).toBeNull()
    expect(checkChangeGate({ ...base, rollbackPlan: null }, 'PENDING_APPROVAL', {})).toBe(
      'NO_ROLLBACK_PLAN'
    )
    expect(checkChangeGate({ ...base, implementationPlan: '  ' }, 'PENDING_APPROVAL', {})).toBe(
      'NO_IMPLEMENTATION_PLAN'
    )
  })

  it('应急变更不豁免回退计划 —— 它才是最可能需要回退的那一类', () => {
    expect(
      checkChangeGate({ ...base, type: 'EMERGENCY', rollbackPlan: null }, 'PENDING_APPROVAL', {})
    ).toBe('NO_ROLLBACK_PLAN')
  })

  it('实施前审批必须已通过', () => {
    expect(checkChangeGate(base, 'IN_PROGRESS', { approvalStatus: 'APPROVED' })).toBeNull()
    expect(checkChangeGate(base, 'IN_PROGRESS', { approvalStatus: 'PENDING' })).toBe(
      'APPROVAL_NOT_PASSED'
    )
    expect(checkChangeGate(base, 'IN_PROGRESS', { approvalStatus: 'REJECTED' })).toBe(
      'APPROVAL_NOT_PASSED'
    )
    // 压根没挂审批也算没过
    expect(checkChangeGate(base, 'IN_PROGRESS', {})).toBe('APPROVAL_NOT_PASSED')
  })

  it('标准变更（预授权）跳过审批闸门 —— 它的定义就是事先批过一次', () => {
    expect(checkChangeGate({ ...base, type: 'STANDARD' }, 'IN_PROGRESS', {})).toBeNull()
  })

  it('失败或回退必须写结果说明 —— 这是复盘唯一的输入', () => {
    expect(checkChangeGate(base, 'FAILED', {})).toBe('OUTCOME_REQUIRED')
    expect(checkChangeGate(base, 'ROLLED_BACK', { outcome: ' ' })).toBe('OUTCOME_REQUIRED')
    expect(checkChangeGate(base, 'FAILED', { outcome: '数据库迁移超时' })).toBeNull()
    // 成功不强制
    expect(checkChangeGate(base, 'COMPLETED', {})).toBeNull()
  })
})

// ============================ 真库层 ============================

const DB_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || ''
const hasDb = /:\/\/[^@]+@[^:/]+:\d+\//.test(DB_URL)

/* eslint-disable @typescript-eslint/no-explicit-any */
let prisma: any
let itsmRoutes: any
let tenantId = ''
let otherTenantId = ''
const ids: Record<string, string> = {}

async function post(path: string, body: unknown) {
  return itsmRoutes.request(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}
async function patch(path: string, body: unknown) {
  return itsmRoutes.request(path, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

async function mkTicket(tid: string) {
  return (
    await prisma.ticket.create({
      data: {
        tenantId: tid,
        ticketNumber: `TKT-IT-${Date.now()}-${Math.floor(Math.random() * 1e6)}`,
        title: 'itsm test', description: 'x', priority: 'P3', source: 'API', status: 'NEW',
      },
      select: { id: true },
    })
  ).id
}

beforeAll(async () => {
  if (!hasDb) return
  process.env.DATABASE_URL = DB_URL
  ;({ prisma } = await import('../../server/lib/prisma'))
  ;({ itsmRoutes } = await import('../../server/routes/itsm'))

  const t = await prisma.tenant.create({ data: { name: 'itsm-test ' + Date.now() }, select: { id: true } })
  tenantId = t.id
  authTenantId = tenantId
  const o = await prisma.tenant.create({ data: { name: 'itsm-other ' + Date.now() }, select: { id: true } })
  otherTenantId = o.id

  ids.ticket = await mkTicket(tenantId)
  ids.otherTicket = await mkTicket(otherTenantId)
})

afterAll(async () => {
  if (!hasDb || !tenantId) return
  for (const tid of [tenantId, otherTenantId]) {
    await prisma.changeRequest.deleteMany({ where: { tenantId: tid } })
    await prisma.problem.deleteMany({ where: { tenantId: tid } })
    await prisma.approvalStep.deleteMany({ where: { approval: { tenantId: tid } } })
    await prisma.approval.deleteMany({ where: { tenantId: tid } })
    await prisma.ticket.deleteMany({ where: { tenantId: tid } })
    await prisma.ticketCounter.deleteMany({ where: { tenantId: tid } }).catch(() => {})
    await purgeAuditLogs(prisma, { tenantId: tid })
    await prisma.tenant.delete({ where: { id: tid } }).catch(() => {})
  }
  await prisma.$disconnect()
})

describe.skipIf(!hasDb)('问题（真库）', () => {
  it('编号按 PRB-YYYYMM-NNNNNN 自增，且与工单编号互不干扰', async () => {
    const a = await post('/problems', { title: '数据库连接池反复耗尽', description: 'x' })
    const b = await post('/problems', { title: '第二个问题', description: 'x' })
    expect(a.status).toBe(201)
    const na = (await a.json()).data.problemNumber
    const nb = (await b.json()).data.problemNumber
    expect(na).toMatch(/^PRB-\d{6}-\d{6}$/)
    expect(Number(nb.slice(-6))).toBe(Number(na.slice(-6)) + 1)
  })

  it('关联本租户工单可以，别的租户的整批拒绝', async () => {
    const ok = await post('/problems', {
      title: '带工单的问题', description: 'x', ticketIds: [ids.ticket],
    })
    expect(ok.status).toBe(201)
    ids.problem = (await ok.json()).data.id

    const bad = await post('/problems', {
      title: '越界', description: 'x', ticketIds: [ids.ticket, ids.otherTicket],
    })
    expect(bad.status).toBe(400)
  })

  it('详情把关联工单一并带出来', async () => {
    const res = await itsmRoutes.request(`/problems/${ids.problem}`)
    expect(res.status).toBe(200)
    const data = (await res.json()).data
    expect(data.tickets).toHaveLength(1)
    expect(data.tickets[0].id).toBe(ids.ticket)
  })

  it('没写根因就想标成「已知错误」会被拦下', async () => {
    await patch(`/problems/${ids.problem}/status`, { status: 'INVESTIGATING' })
    const bad = await patch(`/problems/${ids.problem}/status`, { status: 'KNOWN_ERROR' })
    expect(bad.status).toBe(400)

    const ok = await patch(`/problems/${ids.problem}/status`, {
      status: 'KNOWN_ERROR',
      rootCause: '连接未归还导致池耗尽',
    })
    expect(ok.status).toBe(200)
    expect((await ok.json()).data.status).toBe('KNOWN_ERROR')
  })

  it('已关闭的问题不能再改内容', async () => {
    const created = await post('/problems', { title: '要关闭的问题', description: 'x' })
    expect(created.status).toBe(201)
    const id = (await created.json()).data.id
    expect((await patch(`/problems/${id}/status`, { status: 'CLOSED' })).status).toBe(200)
    expect((await patch(`/problems/${id}`, { title: '偷偷改一下' })).status).toBe(400)
  })

  it('解决时记录 resolvedAt', async () => {
    const res = await patch(`/problems/${ids.problem}/status`, { status: 'RESOLVED' })
    expect(res.status).toBe(200)
    expect((await res.json()).data.resolvedAt).toBeTruthy()
  })
})

describe.skipIf(!hasDb)('变更（真库）', () => {
  it('没有回退计划送不了审', async () => {
    const created = await post('/changes', {
      title: '升级 GitLab', description: 'x', implementationPlan: '停机升级',
    })
    expect(created.status).toBe(201)
    ids.change = (await created.json()).data.id

    const bad = await patch(`/changes/${ids.change}/status`, { status: 'PENDING_APPROVAL' })
    expect(bad.status).toBe(400)
    expect(await bad.text()).toContain('回退计划')

    await patch(`/changes/${ids.change}`, { rollbackPlan: '回滚到 16.8.1' })
    const ok = await patch(`/changes/${ids.change}/status`, { status: 'PENDING_APPROVAL' })
    expect(ok.status).toBe(200)
  })

  it('审批状态是现查的 —— 审批通过后闸门才放行，且变更表没存副本', async () => {
    const approval = await prisma.approval.create({
      data: {
        tenantId, type: 'CHANGE_AUTHORIZATION', title: '变更授权',
        resourceType: 'ChangeRequest', resourceId: ids.change,
        requestedById: 'someone', requestedByName: 'Someone',
        steps: { create: [{ stepIndex: 1, approverRole: 'SOC_MANAGER' }] },
      },
      select: { id: true },
    })
    await patch(`/changes/${ids.change}`, { approvalId: approval.id })
    await patch(`/changes/${ids.change}/status`, { status: 'APPROVED' })

    // 审批还挂在 PENDING，不能开工
    const early = await patch(`/changes/${ids.change}/status`, { status: 'IN_PROGRESS' })
    expect(early.status).toBe(400)
    expect(await early.text()).toContain('授权尚未通过')

    // 把审批推成通过（直接改库，模拟审批流那边走完）
    await prisma.approval.update({ where: { id: approval.id }, data: { status: 'APPROVED' } })
    const go = await patch(`/changes/${ids.change}/status`, { status: 'IN_PROGRESS' })
    expect(go.status).toBe(200)
    const body = (await go.json()).data
    expect(body.actualStart).toBeTruthy()
    // 这张表上没有审批状态的副本 —— 真源只有 Approval 一处
    expect(body).not.toHaveProperty('approvalStatus')

    // 详情才把现查的状态拼上来
    const detail = await (await itsmRoutes.request(`/changes/${ids.change}`)).json()
    expect(detail.data.approvalStatus).toBe('APPROVED')
  })

  it('失败必须写结果说明，写了才放行并记 actualEnd', async () => {
    const bad = await patch(`/changes/${ids.change}/status`, { status: 'FAILED' })
    expect(bad.status).toBe(400)
    expect(await bad.text()).toContain('结果说明')

    const ok = await patch(`/changes/${ids.change}/status`, {
      status: 'FAILED', outcome: '迁移脚本超时，服务未恢复',
    })
    expect(ok.status).toBe(200)
    expect((await ok.json()).data.actualEnd).toBeTruthy()
  })

  it('已结束的变更不能再改计划 —— 否则复盘看到的是改过的版本', async () => {
    await patch(`/changes/${ids.change}/status`, {
      status: 'ROLLED_BACK', outcome: '已回滚到升级前版本',
    })
    const res = await patch(`/changes/${ids.change}`, { implementationPlan: '偷偷改一下' })
    expect(res.status).toBe(400)
    expect(await res.text()).toContain('不能再修改')
  })

  it('审批闸门不可绕过：送审后不能改 type，approvalId 只认指向本变更的授权审批', async () => {
    const created = await post('/changes', {
      title: '闸门变更', description: 'x', implementationPlan: 'p', rollbackPlan: 'r',
    })
    const changeId = (await created.json()).data.id

    // 建变更时不能带 approvalId：授权审批的 resourceId 必须指回变更，此刻还没有 id
    const withApproval = await post('/changes', {
      title: 'x', description: 'x', approvalId: 'whatever',
    })
    expect(withApproval.status).toBe(400)

    // DRAFT 时可以改 type；送审后改成 STANDARD（免审批）要被拦
    expect((await patch(`/changes/${changeId}`, { type: 'EMERGENCY' })).status).toBe(200)
    await patch(`/changes/${changeId}/status`, { status: 'PENDING_APPROVAL' })
    const retype = await patch(`/changes/${changeId}`, { type: 'STANDARD' })
    expect(retype.status).toBe(400)
    expect(await retype.text()).toContain('类型')
    // 同值回传不算修改
    expect((await patch(`/changes/${changeId}`, { type: 'EMERGENCY' })).status).toBe(200)

    // 别的变更的已通过审批、关单审批，都挂不上
    const foreign = await prisma.approval.create({
      data: {
        tenantId, type: 'CHANGE_AUTHORIZATION', title: '别的变更的授权', status: 'APPROVED',
        resourceType: 'ChangeRequest', resourceId: ids.change,
        requestedById: 'someone', requestedByName: 'Someone',
        steps: { create: [{ stepIndex: 1, approverRole: 'SOC_MANAGER', status: 'APPROVED' }] },
      },
      select: { id: true },
    })
    expect((await patch(`/changes/${changeId}`, { approvalId: foreign.id })).status).toBe(400)
    const closeApproval = await prisma.approval.create({
      data: {
        tenantId, type: 'TICKET_CLOSE', title: '关单', status: 'APPROVED',
        resourceType: 'ChangeRequest', resourceId: changeId,
        requestedById: 'someone', requestedByName: 'Someone',
        steps: { create: [{ stepIndex: 1, approverRole: 'SOC_MANAGER', status: 'APPROVED' }] },
      },
      select: { id: true },
    })
    expect((await patch(`/changes/${changeId}`, { approvalId: closeApproval.id })).status).toBe(400)

    // 指向本变更的授权审批（哪怕还 PENDING）可以挂
    const own = await prisma.approval.create({
      data: {
        tenantId, type: 'CHANGE_AUTHORIZATION', title: '本变更授权',
        resourceType: 'ChangeRequest', resourceId: changeId,
        requestedById: 'someone', requestedByName: 'Someone',
        steps: { create: [{ stepIndex: 1, approverRole: 'SOC_MANAGER' }] },
      },
      select: { id: true },
    })
    const okRes = await patch(`/changes/${changeId}`, { approvalId: own.id })
    expect([okRes.status, await okRes.text()]).toEqual([200, expect.anything()])
  })

  it('跨租户：别的租户的问题挂不上', async () => {
    const otherProblem = await prisma.problem.create({
      data: {
        tenantId: otherTenantId, problemNumber: 'PRB-OTHER-000001',
        title: '别家的问题', description: 'x',
      },
      select: { id: true },
    })
    const res = await post('/changes', {
      title: '越界变更', description: 'x', problemId: otherProblem.id,
    })
    expect(res.status).toBe(400)
  })
})
