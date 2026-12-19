// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { purgeAuditLogs } from '../helpers/audit-log'

/**
 * 审批流（5-2）的回归测试。
 *
 * 纯函数层把「谁能批」的边界钉死 —— 这是整个特性唯一真正重要的判断，
 * 其中 SELF_APPROVAL 是最容易被「他本来就是管理员啊」的理由放过去的一条。
 *
 * 真库层验四条会真出事的性质：
 *   1. 串行推进：第 1 步没过，第 2 步的人批不动；
 *   2. 一票否决：中间一步驳回，后面没人看过的步骤置 SKIPPED 而不是 REJECTED；
 *   3. 关单闸门：有未决审批时关不掉；租户开了强制审批时没审批也关不掉；
 *      **批量关单同样过闸门**（否则它就是绕开审批的后门）；
 *   4. 跨租户：别的租户的审批看不见也批不动。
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
let authUser = { userId: 'u-admin', name: 'Admin', role: 'OPS_ADMIN' }
vi.mock('../../server/middleware/auth', () => ({
  auth: () => async (c: any, next: any) => {
    c.set('tenantId', authTenantId)
    c.set('user', { ...authUser, tenantId: authTenantId })
    await next()
  },
  requireRoles: () => async (_c: any, next: any) => next(),
}))

const { deriveStatus, nextPendingStep, checkDecidable, stepsAfterRejection, validateSteps } =
  await import('../../server/services/approval')

// ============================ 纯函数层 ============================

const APPROVAL = { status: 'PENDING' as const, currentStep: 1, requestedById: 'requester' }
const STEP = {
  stepIndex: 1,
  status: 'PENDING' as const,
  approverRole: 'SOC_MANAGER' as string | null,
  approverId: null as string | null,
}
const ACTOR = { userId: 'manager', role: 'SOC_MANAGER' }

describe('审批状态派生', () => {
  it('全部通过 = APPROVED；含跳过也算走完', () => {
    expect(deriveStatus([{ status: 'APPROVED' }, { status: 'APPROVED' }])).toBe('APPROVED')
    expect(deriveStatus([{ status: 'APPROVED' }, { status: 'SKIPPED' }])).toBe('APPROVED')
  })

  it('一票否决：任何一步驳回，整个审批 REJECTED', () => {
    expect(deriveStatus([{ status: 'APPROVED' }, { status: 'REJECTED' }, { status: 'PENDING' }])).toBe(
      'REJECTED'
    )
  })

  it('还有待决策的就是 PENDING', () => {
    expect(deriveStatus([{ status: 'APPROVED' }, { status: 'PENDING' }])).toBe('PENDING')
    expect(deriveStatus([])).toBe('PENDING')
  })

  it('下一个待决策步取最小步序，走完返回 null', () => {
    expect(
      nextPendingStep([
        { stepIndex: 3, status: 'PENDING' },
        { stepIndex: 2, status: 'PENDING' },
        { stepIndex: 1, status: 'APPROVED' },
      ])
    ).toBe(2)
    expect(nextPendingStep([{ stepIndex: 1, status: 'APPROVED' }])).toBeNull()
  })

  it('驳回后只把「还没人看过」的后续步骤标为跳过', () => {
    const steps = [
      { stepIndex: 1, status: 'APPROVED' as const },
      { stepIndex: 2, status: 'REJECTED' as const },
      { stepIndex: 3, status: 'PENDING' as const },
      { stepIndex: 4, status: 'PENDING' as const },
    ]
    expect(stepsAfterRejection(steps, 2)).toEqual([3, 4])
  })
})

describe('谁能批', () => {
  it('角色对上就能批', () => {
    expect(checkDecidable(APPROVAL, STEP, ACTOR)).toBeNull()
  })

  it('申请人自己批自己 —— 一律拦下，哪怕他角色完全对', () => {
    expect(
      checkDecidable(APPROVAL, STEP, { userId: 'requester', role: 'SOC_MANAGER' })
    ).toBe('SELF_APPROVAL')
  })

  it('还没轮到这一步就批不动', () => {
    expect(checkDecidable(APPROVAL, { ...STEP, stepIndex: 2 }, ACTOR)).toBe('NOT_CURRENT_STEP')
  })

  it('审批或步骤已终结就不能再动', () => {
    expect(checkDecidable({ ...APPROVAL, status: 'APPROVED' }, STEP, ACTOR)).toBe('NOT_PENDING')
    expect(checkDecidable(APPROVAL, { ...STEP, status: 'APPROVED' }, ACTOR)).toBe('NOT_PENDING')
  })

  it('指定到人时角色不顶用 —— 只有那个人能批', () => {
    const named = { ...STEP, approverId: 'alice', approverRole: 'SOC_MANAGER' }
    expect(checkDecidable(APPROVAL, named, { userId: 'bob', role: 'SOC_MANAGER' })).toBe('NOT_APPROVER')
    expect(checkDecidable(APPROVAL, named, { userId: 'alice', role: 'L1_ANALYST' })).toBeNull()
  })

  it('既没人也没角色的脏数据步骤一律拦下，不是放行', () => {
    expect(
      checkDecidable(APPROVAL, { ...STEP, approverId: null, approverRole: null }, ACTOR)
    ).toBe('NOT_APPROVER')
  })
})

describe('建审批时的步骤校验', () => {
  it('每一步必须有人能批，否则建出来就是死流程', () => {
    expect(validateSteps([{ approverRole: 'SOC_MANAGER' }])).toBeNull()
    expect(validateSteps([{ approverId: 'alice' }])).toBeNull()
    expect(validateSteps([{}])).toContain('第 1 步')
    expect(validateSteps([])).toContain('至少')
  })

  it('级数有上限', () => {
    const many = Array.from({ length: 11 }, () => ({ approverRole: 'OPS_ADMIN' }))
    expect(validateSteps(many)).toContain('最多')
  })
})

// ============================ 真库层 ============================

const DB_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || ''
const hasDb = /:\/\/[^@]+@[^:/]+:\d+\//.test(DB_URL)

/* eslint-disable @typescript-eslint/no-explicit-any */
let prisma: any
let approvalRoutes: any
let ticketRoutes: any
let tenantId = ''
let otherTenantId = ''
const users: Record<string, string> = {}

async function mkUser(tid: string, name: string, role: string) {
  const stamp = `${name}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`
  const u = await prisma.user.create({
    data: {
      tenantId: tid,
      username: `ap-${stamp}`,
      email: `ap-${stamp}@test.local`,
      password: 'x',
      name,
      role: role as never,
    },
    select: { id: true },
  })
  return u.id
}

async function mkTicket(tid: string, status = 'IN_PROGRESS') {
  return prisma.ticket.create({
    data: {
      tenantId: tid,
      ticketNumber: `TKT-AP-${Date.now()}-${Math.floor(Math.random() * 1e6)}`,
      title: 'approval test',
      description: 'x',
      priority: 'P3',
      source: 'API',
      status: status as never,
    },
    select: { id: true },
  })
}

function asUser(userId: string, name: string, role: string) {
  authUser = { userId, name, role }
}

/**
 * 读错误文案。
 *
 * why 不用 res.json()：这里直接 request **子路由**，不经过 server/index.ts 上挂的
 * 全局 onError —— 生产环境那层会把 HTTPException 包成
 * `{ success:false, error:{ message } }`，而子路由裸跑时 Hono 直接把 message
 * 当纯文本返回。测的是「拦没拦住、为什么拦」，所以读文本即可。
 */
async function errText(res: Response) {
  return res.text()
}

async function post(path: string, body: unknown) {
  return approvalRoutes.request(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  })
}

beforeAll(async () => {
  if (!hasDb) return
  process.env.DATABASE_URL = DB_URL
  ;({ prisma } = await import('../../server/lib/prisma'))
  ;({ approvalRoutes } = await import('../../server/routes/approvals'))
  ;({ ticketRoutes } = await import('../../server/routes/tickets'))

  const t = await prisma.tenant.create({ data: { name: 'ap-test ' + Date.now() }, select: { id: true } })
  tenantId = t.id
  authTenantId = tenantId
  const o = await prisma.tenant.create({ data: { name: 'ap-other ' + Date.now() }, select: { id: true } })
  otherTenantId = o.id

  users.requester = await mkUser(tenantId, 'Requester', 'L1_ANALYST')
  // 关单审批的审批人（含指定到人）必须是 SOC_MANAGER / OPS_ADMIN，第一级用 OPS_ADMIN
  users.l2 = await mkUser(tenantId, 'L2 Approver', 'OPS_ADMIN')
  users.manager = await mkUser(tenantId, 'Manager', 'SOC_MANAGER')
})

afterAll(async () => {
  if (!hasDb || !tenantId) return
  for (const tid of [tenantId, otherTenantId]) {
    await prisma.approvalStep.deleteMany({ where: { approval: { tenantId: tid } } })
    await prisma.approval.deleteMany({ where: { tenantId: tid } })
    await prisma.notification.deleteMany({ where: { tenantId: tid } })
    await prisma.ticketTimeline.deleteMany({ where: { ticket: { tenantId: tid } } })
    await prisma.ticket.deleteMany({ where: { tenantId: tid } })
    await purgeAuditLogs(prisma, { tenantId: tid })
    await prisma.user.deleteMany({ where: { tenantId: tid } })
    await prisma.tenant.delete({ where: { id: tid } }).catch(() => {})
  }
  await prisma.$disconnect()
})

/** 建一个两级审批（指定到人的 OPS_ADMIN -> SOC_MANAGER 角色），返回 approval id */
async function createTwoStep(resourceId: string) {
  asUser(users.requester, 'Requester', 'L1_ANALYST')
  const res = await post('/', {
    type: 'TICKET_CLOSE',
    title: '关单申请',
    resourceType: 'Ticket',
    resourceId,
    steps: [{ approverId: users.l2, approverName: 'L2 Approver' }, { approverRole: 'SOC_MANAGER' }],
  })
  expect(res.status).toBe(201)
  return (await res.json()).data.id
}

describe.skipIf(!hasDb)('串行推进（真库）', () => {
  it('第 1 步没过，第 2 步的人批不动', async () => {
    const ticket = await mkTicket(tenantId)
    const id = await createTwoStep(ticket.id)

    asUser(users.manager, 'Manager', 'SOC_MANAGER')
    const early = await post(`/${id}/steps/2/decide`, { decision: 'APPROVED' })
    expect(early.status).toBe(403)
    expect(await errText(early)).toContain('前面的审批步骤')

    // 第 1 步过了，才轮到第 2 步
    asUser(users.l2, 'L2 Approver', 'OPS_ADMIN')
    const first = await post(`/${id}/steps/1/decide`, { decision: 'APPROVED' })
    expect(first.status).toBe(200)
    expect((await first.json()).data).toMatchObject({ status: 'PENDING', currentStep: 2 })

    asUser(users.manager, 'Manager', 'SOC_MANAGER')
    const second = await post(`/${id}/steps/2/decide`, { decision: 'APPROVED' })
    expect((await second.json()).data.status).toBe('APPROVED')
  })

  it('申请人自己批自己 —— 接口层同样拦下', async () => {
    const ticket = await mkTicket(tenantId)
    const id = await createTwoStep(ticket.id)
    // 把申请人临时提成管理员，角色完全够，仍然不该放行
    asUser(users.requester, 'Requester', 'SOC_MANAGER')
    const res = await post(`/${id}/steps/1/decide`, { decision: 'APPROVED' })
    expect(res.status).toBe(403)
    expect(await errText(res)).toContain('自己发起')
  })

  it('中间一步驳回：整体 REJECTED，后续步骤是 SKIPPED 而不是 REJECTED', async () => {
    const ticket = await mkTicket(tenantId)
    const id = await createTwoStep(ticket.id)

    asUser(users.l2, 'L2 Approver', 'OPS_ADMIN')
    const res = await post(`/${id}/steps/1/decide`, { decision: 'REJECTED', comment: '证据不足' })
    expect((await res.json()).data.status).toBe('REJECTED')

    const steps = await prisma.approvalStep.findMany({
      where: { approvalId: id },
      orderBy: { stepIndex: 'asc' },
    })
    expect(steps[0].status).toBe('REJECTED')
    expect(steps[0].comment).toBe('证据不足')
    expect(steps[1].status).toBe('SKIPPED')
    expect(steps[1].decidedById).toBeNull() // 没人看过，就不该有决策人
  })

  it('同一对象上不允许并存两条未决的同类审批', async () => {
    const ticket = await mkTicket(tenantId)
    await createTwoStep(ticket.id)
    asUser(users.requester, 'Requester', 'L1_ANALYST')
    const dup = await post('/', {
      type: 'TICKET_CLOSE',
      title: '又一个关单申请',
      resourceType: 'Ticket',
      resourceId: ticket.id,
      steps: [{ approverRole: 'SOC_MANAGER' }],
    })
    expect(dup.status).toBe(409)
  })
})

describe.skipIf(!hasDb)('待办只显示轮到我的（真库）', () => {
  it('三级审批里，第 2 级的人在第 1 级没过之前看不到它', async () => {
    const ticket = await mkTicket(tenantId)
    const id = await createTwoStep(ticket.id)

    asUser(users.manager, 'Manager', 'SOC_MANAGER')
    const before = await approvalRoutes.request('/?mine=true&limit=100')
    const beforeIds = (await before.json()).data.items.map((a: any) => a.id)
    expect(beforeIds).not.toContain(id)

    asUser(users.l2, 'L2 Approver', 'OPS_ADMIN')
    const mine = await approvalRoutes.request('/?mine=true&limit=100')
    expect((await mine.json()).data.items.map((a: any) => a.id)).toContain(id)

    // 第 1 步过掉后，才轮到管理员
    await post(`/${id}/steps/1/decide`, { decision: 'APPROVED' })
    asUser(users.manager, 'Manager', 'SOC_MANAGER')
    const after = await approvalRoutes.request('/?mine=true&limit=100')
    expect((await after.json()).data.items.map((a: any) => a.id)).toContain(id)
  })
})

describe.skipIf(!hasDb)('关单闸门（真库）', () => {
  async function closeTicket(ticketId: string) {
    return ticketRoutes.request(`/${ticketId}/status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      // 结案码必填（在审批闸门之前判），带上才测得到闸门本身
      body: JSON.stringify({ status: 'CLOSED', closureCode: 'TRUE_POSITIVE' }),
    })
  }

  it('租户没开强制审批、也没人发起审批时，关单行为与改动前完全一样', async () => {
    const ticket = await mkTicket(tenantId, 'RESOLVED')
    asUser(users.manager, 'Manager', 'SOC_MANAGER')
    expect((await closeTicket(ticket.id)).status).toBe(200)
  })

  it('有未决审批时关不掉 —— 直接点关闭等于绕过正在走的评审', async () => {
    const ticket = await mkTicket(tenantId, 'RESOLVED')
    const id = await createTwoStep(ticket.id)

    asUser(users.manager, 'Manager', 'SOC_MANAGER')
    const blocked = await closeTicket(ticket.id)
    expect(blocked.status).toBe(409)
    expect(await errText(blocked)).toContain('尚未完成')

    // 走完审批就能关
    asUser(users.l2, 'L2 Approver', 'OPS_ADMIN')
    await post(`/${id}/steps/1/decide`, { decision: 'APPROVED' })
    asUser(users.manager, 'Manager', 'SOC_MANAGER')
    await post(`/${id}/steps/2/decide`, { decision: 'APPROVED' })
    expect((await closeTicket(ticket.id)).status).toBe(200)
  })

  it('租户开了强制审批：没发起过审批的单子关不掉', async () => {
    await prisma.tenant.update({ where: { id: tenantId }, data: { requireCloseApproval: true } })
    try {
      const ticket = await mkTicket(tenantId, 'RESOLVED')
      asUser(users.manager, 'Manager', 'SOC_MANAGER')
      const res = await closeTicket(ticket.id)
      expect(res.status).toBe(409)
      expect(await errText(res)).toContain('必须先通过审批')
    } finally {
      await prisma.tenant.update({ where: { id: tenantId }, data: { requireCloseApproval: false } })
    }
  })

  it('批量关单同样过闸门 —— 否则它就是绕开审批的后门', async () => {
    const ticket = await mkTicket(tenantId, 'RESOLVED')
    await createTwoStep(ticket.id)

    asUser(users.manager, 'Manager', 'SOC_MANAGER')
    const res = await ticketRoutes.request('/bulk', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'status', status: 'CLOSED', closureCode: 'TRUE_POSITIVE', ids: [ticket.id] }),
    })
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.data.skipped.find((s: any) => s.id === ticket.id)?.reason).toContain('尚未完成')

    const after = await prisma.ticket.findFirst({ where: { id: ticket.id }, select: { status: true } })
    expect(after.status).toBe('RESOLVED') // 没被关掉
  })
})

describe.skipIf(!hasDb)('撤回与跨租户（真库）', () => {
  it('只有申请人本人能撤回', async () => {
    const ticket = await mkTicket(tenantId)
    const id = await createTwoStep(ticket.id)

    asUser(users.manager, 'Manager', 'SOC_MANAGER')
    expect((await post(`/${id}/cancel`, {})).status).toBe(403)

    asUser(users.requester, 'Requester', 'L1_ANALYST')
    expect((await post(`/${id}/cancel`, {})).status).toBe(200)

    const a = await prisma.approval.findFirst({
      where: { id },
      include: { steps: true },
    })
    expect(a.status).toBe('CANCELLED')
    // 撤回不留决策人 —— 否则用它「替别人否掉」就抹掉了审计线索
    expect(a.steps.every((s: any) => s.decidedById === null)).toBe(true)
  })

  it('别的租户的审批看不到也批不动', async () => {
    const otherTicket = await mkTicket(otherTenantId)
    const otherApproval = await prisma.approval.create({
      data: {
        tenantId: otherTenantId,
        type: 'TICKET_CLOSE',
        title: '别家的审批',
        resourceType: 'Ticket',
        resourceId: otherTicket.id,
        requestedById: 'x',
        requestedByName: 'X',
        steps: { create: [{ stepIndex: 1, approverRole: 'SOC_MANAGER' }] },
      },
      select: { id: true },
    })

    asUser(users.manager, 'Manager', 'SOC_MANAGER')
    expect((await approvalRoutes.request(`/${otherApproval.id}`)).status).toBe(404)
    expect((await post(`/${otherApproval.id}/steps/1/decide`, { decision: 'APPROVED' })).status).toBe(404)
  })
})
