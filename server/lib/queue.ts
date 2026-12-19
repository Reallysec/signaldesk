// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { JobQueue } from './job-queue'
import { getRedisConnection } from './redis'

const connection = getRedisConnection()

/**
 * 一次性任务队列的默认 job 选项。
 *
 * 集中在此，让每个 queue.add() 无需重复传 opts —— 入队处忘了带，
 * 就退化成:失败不重试、完成/失败记录永不清理(Redis 无限堆积)。
 * 单次 add 仍可覆盖(如 notification 用更长 backoff、更小 jobId 幂等)。
 */
const defaultJobOptions = {
  attempts: 3,
  backoff: { type: 'exponential' as const, delay: 5000 },
  removeOnComplete: 100, // 只留最近 100 条完成记录
  removeOnFail: 500, // 失败记录多留些便于排障
}

/**
 * SLA 挂载队列 — 工单创建时投递，匹配规则并计算截止时间
 */
export const slaAttachQueue = new JobQueue('sla-attach', {
  connection,
  defaultJobOptions,
})

/**
 * SLA 巡检队列 — 每 60s 一次的可重复调度任务。
 * 高频完成,记录清理要更激进;失败无需重试(下一 tick 自然重跑)。
 */
export const slaCheckQueue = new JobQueue('sla-check', {
  connection,
  defaultJobOptions: {
    attempts: 1,
    removeOnComplete: 20,
    removeOnFail: 50,
  },
})

/**
 * 升级策略巡检队列 — 每 60s 一次的可重复调度任务（worker 在 workers/escalation-policy.worker.ts）。
 * 与 sla-check 同一套取舍：失败不重试，下一 tick 自然重跑；幂等由 TicketEscalation 唯一键保证。
 */
export const escalationCheckQueue = new JobQueue('escalation-check', {
  connection,
  defaultJobOptions: {
    attempts: 1,
    removeOnComplete: 20,
    removeOnFail: 50,
  },
})

/**
 * 通知队列 — 处理邮件等通知发送任务
 */
export const notificationQueue = new JobQueue('notification', {
  connection,
  defaultJobOptions,
})

/**
 * AI 自动分诊队列 — 工单创建后异步触发，生成建议优先级/分类/摘要
 */
export const aiTriageQueue = new JobQueue('ai-triage', {
  connection,
  defaultJobOptions,
})

/**
 * 数据保留清理队列 — 每日一次的可重复调度任务，删除超过保留期的日志。
 * 失败无需重试(次日自然重跑),完成记录清理更激进。
 */
export const ldapSyncQueue = new JobQueue('ldap-sync', {
  connection,
  defaultJobOptions: {
    // 失败无需重试：下一轮同步（30 分钟后）自然重跑，重试只会在目录不可达时
    // 连着打三次已经打不通的目录
    attempts: 1,
    removeOnComplete: 20,
    removeOnFail: 50,
  },
})

export const retentionQueue = new JobQueue('retention', {
  connection,
  defaultJobOptions: {
    attempts: 1,
    removeOnComplete: 10,
    removeOnFail: 30,
  },
})

/**
 * 自动化规则队列 —— 工单/告警事件异步触发规则匹配与动作执行。
 *
 * 与 SCHEDULED 规则共用一条队列：定时规则用 BullMQ 自带的 job scheduler
 * 按 cron 排期（不额外引 cron 解析依赖，也不自己搭 60s 轮询算下次执行时间）。
 */
export const automationQueue = new JobQueue('automation', {
  connection,
  defaultJobOptions: {
    // 失败不重试：动作里有建评论/加标签这类写操作，重试等于重复执行。
    // 幂等已在动作层做（标签取并集、评论按内容去重、通知按 jobId 去重），
    // 但重试仍会重复写 RuleExecutionLog，把执行历史搅浑。
    attempts: 1,
    removeOnComplete: 200,
    removeOnFail: 500,
  },
})

/**
 * 报表队列 —— 定时报告的 cron 排期与生成任务共用一条。
 * 生成过程是若干聚合查询 + 一封邮件，失败重试一次即可（幂等由
 * report:<id> 的 jobId 与 Report.status 保证）。
 */
export const reportQueue = new JobQueue('report', {
  connection,
  defaultJobOptions: {
    attempts: 2,
    backoff: { type: 'exponential' as const, delay: 30_000 },
    removeOnComplete: 50,
    removeOnFail: 100,
  },
})

/**
 * 邮件建单队列 —— IMAP 收件箱轮询。单条 scheduler 按固定间隔 tick，
 * 一次 tick 里遍历所有启用中的邮箱（见 services/inbound-mail.ts）。
 */
export const inboundMailQueue = new JobQueue('inbound-mail', {
  connection,
  defaultJobOptions: {
    // 失败不重试：一次轮询失败下一个间隔（默认 2 分钟）自然重跑，
    // 重试只会在 IMAP 已经连不上时连着敲三次。失败原因落在
    // InboundMailbox.lastError 上（见 services/inbound-mail.ts）。
    attempts: 1,
    removeOnComplete: 50,
    removeOnFail: 100,
  },
})

/**
 * 周期工单队列 —— 巡检 / 定期检修的 cron 排期，与报表调度同一套 scheduler 语义。
 */
export const recurringTicketQueue = new JobQueue('recurring-ticket', {
  connection,
  defaultJobOptions: {
    // 失败不重试：一次 tick 就该建一张巡检单，重试只会在同一个周期里建出第二张。
    // 失败原因落在 RecurringTicket.lastError 上（见 services/recurring-ticket.ts），
    // 下一个 cron 点自然重跑。
    attempts: 1,
    removeOnComplete: 50,
    removeOnFail: 100,
  },
})

/**
 * 值班巡检队列 —— 每 30s 一次：推进到点的呼叫（重呼 / 升层 / 结束）、到点生成交接单。
 * 与 sla-check 同一套取舍：失败不重试，下一 tick 自然重跑；
 * 幂等由 OnCallPage.seq 乐观锁与 OnCallHandover 唯一键保证（services/oncall）。
 */
export const oncallQueue = new JobQueue('oncall', {
  connection,
  defaultJobOptions: {
    attempts: 1,
    removeOnComplete: 20,
    removeOnFail: 50,
  },
})
