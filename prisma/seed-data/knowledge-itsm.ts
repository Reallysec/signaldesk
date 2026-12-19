// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/* eslint-disable no-console -- 种子脚本是 CLI 工具，进度输出走 stdout 是正确做法 */
/**
 * 知识库 / 处置剧本 / 问题与变更 / 审批的示例数据。
 *
 * why 补这一份：seed 原本覆盖了 22 张表，但这 5 张一条都没有。
 * 后果不是「演示不好看」——是 /knowledge、/playbooks、/itsm、/approvals
 * 四个页面装完就是空状态，改了布局、改了权限过滤都没法验证，
 * 只能靠类型检查过了当作没问题。
 *
 * 每个函数都先数一遍表：非空就整段跳过。其余 seed-data 模块用的是裸 create，
 * 重跑一次数据翻倍；这一份要能在已有数据的开发库上安全重跑。
 *
 * 文案只有中文 —— 与既有 SEED_SAMPLES 示例数据一致（见
 * tests/server/seed-i18n.test.ts 守的边界）。
 */
import type { PrismaClient } from '@prisma/client'

const AUTHOR = '系统管理员'

const ARTICLES = [
  {
    title: '钓鱼邮件研判速查',
    summary: '五分钟内判断一封可疑邮件是否为钓鱼，以及该走哪条处置线。',
    category: '钓鱼攻击',
    status: 'PUBLISHED',
    tags: ['phishing', 'email', 'triage'],
    viewCount: 342,
    helpfulCount: 28,
    notHelpfulCount: 2,
    content: `## 先看信封，再看正文

1. **发件域名**：核对 From 与 Return-Path 是否同域，注意形近字符（rn/m、l/I）。
2. **SPF / DKIM / DMARC**：三项中任意一项 fail，直接按可疑处理。
3. **显示名欺骗**：显示名是内部高管、地址却是外部域，是最常见的一类。

## 正文里的三个信号

- 制造时间压力（「今天下班前」「账号将被冻结」）。
- 要求脱离常规流程（改收款账号、私下转账、发送验证码）。
- 链接文本与真实 href 不一致。

## 判定之后

判为钓鱼 → 走《钓鱼邮件处置》剧本；判为误报 → 关单时写明依据，
否则同一封邮件会被不同的人重复上报三次。`,
  },
  {
    title: 'SLA 时钟什么时候会停',
    summary: '挂起、等待客户、非工作时间——哪些状态会暂停 SLA 计时。',
    category: '流程规范',
    status: 'PUBLISHED',
    tags: ['sla', 'process'],
    viewCount: 210,
    helpfulCount: 19,
    notHelpfulCount: 1,
    content: `## 会停表的情况

- 工单进入 **挂起（PENDING）**：等待客户回复、等待第三方厂商、等待变更窗口。
- 工单进入终态（已解决 / 已关闭）：对应的到期点不再计算。

## 不会停表的情况

- 非工作时间。SOC 是 7×24，夜间不减免。
- 处理人在忙别的工单。SLA 是对报单人的承诺，不是对处理人的排班表。

## 常见误解

「我把单子改成挂起就不算超时了」—— 挂起要有**明确的等待对象**，
审计日志会记录谁在什么时候挂起。无故挂起在复盘里比超时更难解释。`,
  },
  {
    title: '勒索软件早期迹象',
    summary: '加密动作发生前，通常已经有这几个可观测信号。',
    category: '恶意软件',
    status: 'PUBLISHED',
    tags: ['ransomware', 'edr', 'detection'],
    viewCount: 508,
    helpfulCount: 47,
    notHelpfulCount: 3,
    content: `## 加密前 24 小时

- **卷影副本被删**：\`vssadmin delete shadows\`、\`wmic shadowcopy delete\`。
- **备份服务被停**：针对备份代理进程的批量 kill。
- **安全工具被禁用**：尝试卸载 EDR、修改防护策略。
- **横向扫描**：短时间内对大量 445/3389 的探测。

## 看到这些先做什么

先隔离，**不要关机**。关机会丢掉内存里的密钥材料与注入痕迹，
而隔离已经能阻断横向扩散。`,
  },
  {
    title: '资产台账为什么要维护负责人字段',
    summary: '没有负责人的资产，在应急那一刻等于没有资产。',
    category: '资产管理',
    status: 'PUBLISHED',
    tags: ['cmdb', 'asset'],
    viewCount: 96,
    helpfulCount: 11,
    notHelpfulCount: 0,
    content: `告警打到一台主机上，第一个问题永远是「这台机器谁在用、能不能断网」。

台账里 IP、主机名、系统版本齐全但负责人为空时，
应急响应会卡在「找人」这一步，而这一步通常比技术处置本身更久。

新增资产时负责人必填，人员离职走变更流程转移，不要留空。`,
  },
  {
    title: '告警降噪的三条原则',
    summary: '不是所有告警都值得成为工单。',
    category: '流程规范',
    status: 'DRAFT',
    tags: ['alert', 'tuning'],
    viewCount: 34,
    helpfulCount: 4,
    notHelpfulCount: 1,
    content: `1. **同源聚合**：同一规则、同一主机、短时间内的重复告警合并成一条，带出现次数。
2. **可处置性**：一条告警如果没有任何人能对它做点什么，它就不该进队列。
3. **调优要留痕**：每一次抑制规则的变更都要记录原因，否则半年后没人敢动它。`,
  },
  {
    title: '旧版 VPN 网关排障手册',
    summary: '已下线设备的历史资料，仅供追溯。',
    category: '网络安全',
    status: 'ARCHIVED',
    tags: ['vpn', 'legacy'],
    viewCount: 12,
    helpfulCount: 0,
    notHelpfulCount: 0,
    content: '该网关已于 2025 年退役，内容仅保留用于历史工单追溯。',
  },
] as const

export async function seedKnowledge(
  prisma: PrismaClient,
  tenantId: string,
  createdById: string
) {
  const existing = await prisma.knowledgeArticle.count({ where: { tenantId } })
  if (existing > 0) {
    console.log(`Knowledge articles already present (${existing}), skipping`)
    return 0
  }
  for (const a of ARTICLES) {
    await prisma.knowledgeArticle.create({
      data: {
        tenantId,
        title: a.title,
        summary: a.summary,
        content: a.content,
        status: a.status as 'DRAFT' | 'PUBLISHED' | 'ARCHIVED',
        category: a.category,
        tags: [...a.tags],
        viewCount: a.viewCount,
        helpfulCount: a.helpfulCount,
        notHelpfulCount: a.notHelpfulCount,
        createdById,
        createdByName: AUTHOR,
        updatedById: createdById,
        updatedByName: AUTHOR,
      },
    })
  }
  console.log(`Created ${ARTICLES.length} knowledge articles`)
  return ARTICLES.length
}

const PLAYBOOKS = [
  {
    title: '钓鱼邮件处置',
    description: '收到疑似钓鱼邮件告警后的标准处置流程。',
    status: 'PUBLISHED',
    tags: ['phishing', 'email'],
    estimatedDuration: 30,
    usageCount: 23,
    steps: [
      { order: 1, title: '确认邮件真实性', description: '核对发件域名、SPF/DKIM/DMARC、显示名欺骗。' },
      { order: 2, title: '提取 IOC', description: '收集发件人、URL、附件哈希、C2 域名。' },
      { order: 3, title: '判定影响范围', description: '搜索邮件网关日志，统计收到同邮件的用户。' },
      { order: 4, title: '拦截与清除', description: '网关加黑发件人 / URL，从收件箱批量撤回邮件。' },
      { order: 5, title: '排查凭据泄露', description: '核对是否有用户点击链接或提交凭据，必要时强制改密。' },
      { order: 6, title: '通知与复盘', description: '通知受影响用户，记录 IOC 到威胁情报库。' },
    ],
  },
  {
    title: '勒索软件响应',
    description: '疑似勒索软件加密行为的应急响应。',
    status: 'PUBLISHED',
    tags: ['ransomware', 'malware'],
    estimatedDuration: 120,
    usageCount: 6,
    steps: [
      { order: 1, title: '隔离受影响主机', description: '断网隔离阻止横向扩散，勿关机（保留内存证据）。' },
      { order: 2, title: '固定证据', description: '抓取内存镜像、勒索信、加密样本、可疑进程。' },
      { order: 3, title: '确定家族与入口', description: '样本比对、勒索信特征，定位初始入侵向量。' },
      { order: 4, title: '阻断 C2 与横向', description: '防火墙封禁 C2，禁用被盗账号，重置相关凭据。' },
      { order: 5, title: '评估扩散范围', description: 'EDR 全网排查同 IOC，确认其他受害主机。' },
      { order: 6, title: '恢复与重建', description: '从离线备份恢复，重装受害主机，验证备份完整性。' },
      { order: 7, title: '根因加固', description: '修补入口漏洞，收敛 RDP/VPN 暴露面，强化备份策略。' },
      { order: 8, title: '复盘归档', description: '编写事件报告，更新检测规则与响应预案。' },
    ],
  },
  {
    title: '暴力破解处置',
    description: '账号暴力破解 / 密码喷洒告警处置。',
    status: 'PUBLISHED',
    tags: ['bruteforce', 'credential'],
    estimatedDuration: 25,
    usageCount: 41,
    steps: [
      { order: 1, title: '确认攻击特征', description: '核对源 IP、失败次数、目标账号、时间分布。' },
      { order: 2, title: '判断是否得手', description: '排查是否有成功登录，尤其攻击后的首次成功。' },
      { order: 3, title: '封禁源与锁定账号', description: '防火墙封源 IP，锁定 / 强制改密受攻击账号。' },
      { order: 4, title: '加固认证', description: '开启 / 强制 MFA，收紧锁定策略，限制暴露面。' },
      { order: 5, title: '溯源与情报', description: '记录源 IP 情报，关联是否已知恶意基础设施。' },
    ],
  },
  {
    title: '高危漏洞应急',
    description: '在野利用中的高危漏洞（如 Confluence RCE）的应急流程。',
    status: 'DRAFT',
    tags: ['vulnerability', 'emergency'],
    estimatedDuration: 60,
    usageCount: 0,
    steps: [
      { order: 1, title: '确认暴露面', description: '资产台账筛出受影响版本，区分公网可达与内网。' },
      { order: 2, title: '临时缓解', description: '无补丁时先上 WAF 规则或限制访问来源。' },
      { order: 3, title: '排查已被利用痕迹', description: '检索利用特征日志，确认是否已经落地 webshell。' },
      { order: 4, title: '打补丁并验证', description: '走变更流程升级，升级后复验版本与利用可行性。' },
    ],
  },
] as const

export async function seedPlaybooks(
  prisma: PrismaClient,
  tenantId: string,
  createdById: string
) {
  const existing = await prisma.playbook.count({ where: { tenantId } })
  if (existing > 0) {
    console.log(`Playbooks already present (${existing}), skipping`)
    return 0
  }
  for (const p of PLAYBOOKS) {
    await prisma.playbook.create({
      data: {
        tenantId,
        title: p.title,
        description: p.description,
        status: p.status as 'DRAFT' | 'PUBLISHED' | 'ARCHIVED',
        steps: p.steps as unknown as object,
        tags: [...p.tags],
        estimatedDuration: p.estimatedDuration,
        usageCount: p.usageCount,
        createdById,
        createdByName: AUTHOR,
      },
    })
  }
  console.log(`Created ${PLAYBOOKS.length} playbooks`)
  return PLAYBOOKS.length
}

/**
 * 问题与变更。
 *
 * 刻意让一条变更挂在问题下（problemId）：变更页面把「这条变更是为了根治哪个问题」
 * 显示出来，两张表分开种就永远验不到这条关联。
 */
export async function seedItsm(
  prisma: PrismaClient,
  tenantId: string,
  createdById: string
) {
  const existing = await prisma.problem.count({ where: { tenantId } })
  if (existing > 0) {
    console.log(`Problems already present (${existing}), skipping`)
    return 0
  }

  // 关联工单用真实 id：问题详情要列出「这个根因下挂了哪些工单」
  const tickets = await prisma.ticket.findMany({
    where: { tenantId },
    select: { id: true },
    take: 6,
    orderBy: { createdAt: 'desc' },
  })
  const ids = tickets.map((x) => x.id)

  const problems = [
    {
      problemNumber: 'PRB-202609-0001',
      title: '邮件网关对内部转发误判为外发',
      description:
        '内部转发的邮件被网关判定为外发并触发 DLP，近一个月产生 30 余张误报工单。',
      status: 'KNOWN_ERROR' as const,
      priority: 'P2' as const,
      rootCause: '网关的内部域列表未包含并购后新增的子域，转发被当作外部投递。',
      workaround: '把 corp-新子域 加入网关白名单可临时消除误报，根治需等厂商补丁。',
      ticketIds: ids.slice(0, 3),
    },
    {
      problemNumber: 'PRB-202609-0002',
      title: 'VPN 网关高峰期反复掉线',
      description: '每天 09:00-10:00 出现集中掉线，办公区无线用户受影响最明显。',
      status: 'INVESTIGATING' as const,
      priority: 'P2' as const,
      rootCause: null,
      workaround: null,
      ticketIds: ids.slice(3, 5),
    },
    {
      problemNumber: 'PRB-202609-0003',
      title: '终端 EDR 与备份代理冲突导致 CPU 打满',
      description: '备份窗口内 EDR 实时扫描与备份代理互相扫描对方文件，CPU 长时间 100%。',
      status: 'RESOLVED' as const,
      priority: 'P3' as const,
      rootCause: '两侧都未把对方的工作目录加入排除列表。',
      workaround: '互相加排除目录后 CPU 回落到正常水位。',
      ticketIds: [],
    },
  ]

  const created: Record<string, string> = {}
  for (const p of problems) {
    const row = await prisma.problem.create({
      data: {
        tenantId,
        problemNumber: p.problemNumber,
        title: p.title,
        description: p.description,
        status: p.status,
        priority: p.priority,
        rootCause: p.rootCause,
        workaround: p.workaround,
        ticketIds: p.ticketIds,
        createdById,
        createdByName: AUTHOR,
        resolvedAt: p.status === 'RESOLVED' ? new Date() : null,
      },
    })
    created[p.problemNumber] = row.id
  }

  const changes = [
    {
      changeNumber: 'CHG-202609-0001',
      title: '邮件网关升级至 12.4（修复内部域误判）',
      description: '厂商 12.4 修复了内部域列表在多域场景下的匹配缺陷。',
      type: 'NORMAL' as const,
      status: 'PENDING_APPROVAL' as const,
      risk: 'MEDIUM' as const,
      implementationPlan: '维护窗口内滚动升级两台网关，先备再升，逐台验证收发。',
      rollbackPlan: '保留升级前快照，异常时 30 分钟内回滚到 12.3 并切回主备。',
      problemNumber: 'PRB-202609-0001',
    },
    {
      changeNumber: 'CHG-202609-0002',
      title: '防火墙策略清理：下线 47 条无命中规则',
      description: '近半年零命中的策略，评估后批量下线以收敛暴露面。',
      type: 'STANDARD' as const,
      status: 'SCHEDULED' as const,
      risk: 'LOW' as const,
      implementationPlan: '先禁用观察 7 天，无影响后删除。',
      rollbackPlan: '禁用期内一键恢复；删除后从配置备份恢复。',
      problemNumber: null,
    },
    {
      changeNumber: 'CHG-202609-0003',
      title: 'Confluence 紧急升级（CVE-2024-21683）',
      description: '在野利用中的 RCE，走紧急变更流程。',
      type: 'EMERGENCY' as const,
      status: 'COMPLETED' as const,
      risk: 'HIGH' as const,
      implementationPlan: '停服务 → 备份数据目录 → 升级 → 复验版本与利用可行性。',
      rollbackPlan: '数据目录与数据库同时备份，失败则整体回滚到升级前版本。',
      problemNumber: null,
    },
  ]

  for (const c of changes) {
    await prisma.changeRequest.create({
      data: {
        tenantId,
        changeNumber: c.changeNumber,
        title: c.title,
        description: c.description,
        type: c.type,
        status: c.status,
        risk: c.risk,
        implementationPlan: c.implementationPlan,
        rollbackPlan: c.rollbackPlan,
        problemId: c.problemNumber ? created[c.problemNumber] : null,
        createdById,
        createdByName: AUTHOR,
      },
    })
  }

  console.log(`Created ${problems.length} problems + ${changes.length} changes`)
  return problems.length + changes.length
}

/**
 * 审批。三条覆盖三种类型与三种状态 —— 待审批那条要留在 PENDING，
 * 否则审批页的「待我审批」永远是空的，闸门逻辑也验不到。
 */
export async function seedApprovals(
  prisma: PrismaClient,
  tenantId: string,
  requestedById: string
) {
  const existing = await prisma.approval.count({ where: { tenantId } })
  if (existing > 0) {
    console.log(`Approvals already present (${existing}), skipping`)
    return 0
  }

  const ticket = await prisma.ticket.findFirst({
    where: { tenantId },
    select: { id: true, ticketNumber: true },
    orderBy: { createdAt: 'desc' },
  })
  const change = await prisma.changeRequest.findFirst({
    where: { tenantId, changeNumber: 'CHG-202609-0001' },
    select: { id: true },
  })

  const rows = [
    {
      type: 'CHANGE_AUTHORIZATION' as const,
      status: 'PENDING' as const,
      title: '变更授权：邮件网关升级至 12.4',
      reason: '修复内部域误判，消除每月 30 余张误报工单。',
      resourceType: 'CHANGE',
      resourceId: change?.id ?? 'CHG-202609-0001',
      currentStep: 1,
      steps: [
        { stepIndex: 1, approverRole: 'SOC_MANAGER', status: 'PENDING' as const },
        { stepIndex: 2, approverRole: 'OPS_ADMIN', status: 'PENDING' as const },
      ],
    },
    {
      type: 'TICKET_CLOSE' as const,
      status: 'APPROVED' as const,
      title: `关单审批：${ticket?.ticketNumber ?? 'TKT-000001'}`,
      reason: '已确认为误报，处置记录与依据已补齐。',
      resourceType: 'TICKET',
      resourceId: ticket?.id ?? 'unknown',
      currentStep: 1,
      decided: true,
      steps: [
        {
          stepIndex: 1,
          approverRole: 'SOC_MANAGER',
          status: 'APPROVED' as const,
          comment: '依据充分，同意关单。',
        },
      ],
    },
    {
      type: 'PERMISSION_REQUEST' as const,
      status: 'REJECTED' as const,
      title: '权限申请：L1 分析师申请资产台账写权限',
      reason: '希望能自行修改资产负责人字段。',
      resourceType: 'USER',
      resourceId: requestedById,
      currentStep: 1,
      decided: true,
      steps: [
        {
          stepIndex: 1,
          approverRole: 'OPS_ADMIN',
          status: 'REJECTED' as const,
          comment: '台账写权限收在 L3 以上，改负责人请走变更流程。',
        },
      ],
    },
  ]

  for (const r of rows) {
    await prisma.approval.create({
      data: {
        tenantId,
        type: r.type,
        status: r.status,
        title: r.title,
        reason: r.reason,
        resourceType: r.resourceType,
        resourceId: r.resourceId,
        requestedById,
        requestedByName: AUTHOR,
        currentStep: r.currentStep,
        decidedAt: 'decided' in r && r.decided ? new Date() : null,
        steps: {
          create: r.steps.map((s) => ({
            stepIndex: s.stepIndex,
            approverRole: s.approverRole,
            status: s.status,
            comment: 'comment' in s ? s.comment : null,
            decidedByName: s.status === 'PENDING' ? null : AUTHOR,
            decidedAt: s.status === 'PENDING' ? null : new Date(),
          })),
        },
      },
    })
  }

  console.log(`Created ${rows.length} approvals`)
  return rows.length
}
