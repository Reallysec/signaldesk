// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import type { Lang } from '../lib/locale'

/**
 * 内置邮件模板的文案，中英两版。
 *
 * why：邮件是产品里唯一**主动送到客户面前**的文案 —— 界面还能靠语言开关，
 * 邮件发出去就是那个语言。7 个内置模板此前全是中文（连页脚「请勿直接回复」
 * 都是），英文客户收到的 SLA 预警是一封中文邮件。
 *
 * 自定义模板（NotificationTemplate）可以覆盖内置模板，但那是「客户自己去配」，
 * 不能拿它当开箱即用的理由。
 *
 * 与 ai-prompts 分开放：那边是送进模型的指令，这边是发给人看的文案，
 * 改动频率和审稿人都不一样。
 */

export const PRIORITY_LABELS: Record<Lang, Record<string, string>> = {
  // 纯文字：同一份标签既进 HTML 表格也进纯文本 text 分支，不能带标记或图形字符。
  zh: { P1: 'P1 紧急', P2: 'P2 高', P3: 'P3 中', P4: 'P4 低' },
  en: { P1: 'P1 Critical', P2: 'P2 High', P3: 'P3 Medium', P4: 'P4 Low' },
}

export const STATUS_LABELS: Record<Lang, Record<string, string>> = {
  zh: {
    NEW: '新建',
    TRIAGE: '分诊',
    IN_PROGRESS: '处理中',
    PENDING: '挂起',
    RESOLVED: '已解决',
    CLOSED: '已关闭',
    REOPENED: '重开',
  },
  en: {
    NEW: 'New',
    TRIAGE: 'Triage',
    IN_PROGRESS: 'In progress',
    PENDING: 'Pending',
    RESOLVED: 'Resolved',
    CLOSED: 'Closed',
    REOPENED: 'Reopened',
  },
}

/** SLA 节点名。 */
export const SLA_NODE_LABELS: Record<Lang, Record<string, string>> = {
  zh: {
    firstResponse: '首次响应',
    firstHandle: '首次处理',
    resolve: '解决',
    close: '关闭',
  },
  en: {
    firstResponse: 'first response',
    firstHandle: 'first action',
    resolve: 'resolution',
    close: 'closure',
  },
}

interface EmailStrings {
  // 外壳
  footer: (domain: string) => string
  portalLink: string
  viewTicket: string
  fieldTicketNumber: string
  fieldTitle: string
  fieldPriority: string
  fieldStatus: string
  fieldAssignee: string

  // 建单
  createdHeading: string
  createdSubject: (num: string, title: string) => string
  createdBanner: string
  createdText: (num: string, title: string, priority: string) => string

  // 分派
  assignedHeading: string
  assignedLead: (num: string, assignee: string) => string
  assignedSubject: (num: string, title: string) => string
  assignedBanner: string
  assignedText: (num: string, assignee: string) => string

  // 解决
  resolvedHeading: string
  resolvedLead: (num: string) => string
  surveyPrompt: string
  surveyCta: string
  resolvedSubject: (num: string, title: string) => string
  resolvedBanner: string
  resolvedText: (num: string, title: string) => string

  // 评论
  /** 发给报单人的评论通知里，服务台成员统一署这个名字 */
  serviceDesk: string
  commentedHeading: string
  commentedLead: (author: string, num: string) => string
  commentedSubject: (num: string, author: string, title: string) => string
  commentedBanner: string
  commentedText: (author: string, num: string, preview: string) => string

  // 邮件建单的出站回信（services/mail-reply.ts）
  /** 回信正文末尾的提示：保留主题里的工单号，回复才能落回同一张单 */
  mailReplyKeepSubject: string
  /** 正文超长截断时附的说明 */
  mailReplyTruncated: string

  // SLA 预警
  slaWarningHeading: string
  slaWarningLead: (num: string, node: string) => string
  slaWarningDue: (at: string) => string
  slaWarningSubject: (num: string, node: string, title: string) => string
  slaWarningBanner: string
  slaWarningText: (num: string, node: string, dueAt: string) => string

  // SLA 违约
  slaBreachedHeading: string
  slaBreachedLead: (num: string, node: string, minutes: number) => string
  slaBreachedSubject: (num: string, node: string, title: string) => string
  slaBreachedBanner: string
  slaBreachedText: (num: string, node: string, minutes: number) => string

  // 升级
  escalatedHeading: string
  escalatedLead: (num: string, from: string, to: string) => string
  escalatedReason: (reason: string) => string
  escalatedSubject: (num: string, from: string, to: string, title: string) => string
  escalatedBanner: string
  escalatedText: (num: string, from: string, to: string, reason: string) => string

  // 密码重置
  passwordResetSubject: (brand: string) => string
  passwordResetHeading: string
  passwordResetGreeting: (name: string) => string
  passwordResetBody: string
  passwordResetButton: string
  passwordResetHint: string
  passwordResetText: (url: string) => string

  // 邀请
  inviteSubject: (brand: string) => string
  inviteHeading: string
  inviteGreeting: (name: string) => string
  inviteBody: (brand: string, inviter: string) => string
  inviteButton: string
  inviteHint: string
  inviteText: (url: string) => string

  // SMTP 测试
  smtpTestSubject: (brand: string) => string
  smtpTestHeading: string
  smtpTestBody: (channel: string) => string
  smtpTestServer: string
  smtpTestSentAt: string
  smtpTestRecipient: string
  smtpTestOk: string
  smtpTestText: (channel: string, host: string) => string

  // 定时报表
  reportSubject: (brand: string, name: string) => string
  reportBody: (name: string, start: string, end: string) => string
  reportCreated: string
  reportResolved: string
  reportAvgResolution: (minutes: number) => string
  reportSlaCompliance: string
  reportAlerts: string
  reportAttachment: (filename: string) => string
}

export const EMAIL_TEXT: Record<Lang, EmailStrings> = {
  zh: {
    footer: (domain) =>
      `此邮件由 <a href="${domain}" style="color:#18181b;text-decoration:none">SignalDesk</a> 自动发送，请勿直接回复。`,
    portalLink: '客户门户',
    viewTicket: '查看工单',
    fieldTicketNumber: '工单编号',
    fieldTitle: '标题',
    fieldPriority: '优先级',
    fieldStatus: '状态',
    fieldAssignee: '处理人',

    createdHeading: '新工单创建',
    createdSubject: (num, title) => `[${num}] 新工单: ${title}`,
    createdBanner: '新工单通知',
    createdText: (num, title, priority) => `新工单 ${num}: ${title} (${priority})`,

    assignedHeading: '工单已分配给您',
    assignedLead: (num, assignee) =>
      `工单 <strong>${num}</strong> 已分配给 <strong>${assignee}</strong>，请尽快处理。`,
    assignedSubject: (num, title) => `[${num}] 工单已分配: ${title}`,
    assignedBanner: '工单分配通知',
    assignedText: (num, assignee) => `工单 ${num} 已分配给 ${assignee}`,

    resolvedHeading: '工单已解决',
    resolvedLead: (num) => `工单 <strong>${num}</strong> 已标记为已解决。`,
    surveyPrompt: '这次的处理是否解决了您的问题？花十秒钟评个分，我们据此改进。',
    surveyCta: '去评分',
    resolvedSubject: (num, title) => `[${num}] 已解决: ${title}`,
    resolvedBanner: '工单解决通知',
    resolvedText: (num, title) => `工单 ${num} 已解决: ${title}`,

    serviceDesk: '服务台',
    commentedHeading: '新评论',
    commentedLead: (author, num) =>
      `<strong>${author}</strong> 在工单 <strong>${num}</strong> 中发表了评论：`,
    commentedSubject: (num, author, title) => `[${num}] ${author} 发表评论: ${title}`,
    commentedBanner: '评论通知',
    commentedText: (author, num, preview) => `${author} 在 ${num} 评论: ${preview}`,
    mailReplyKeepSubject: '如需补充信息，请直接回复本邮件，并保留主题中的工单号。',
    mailReplyTruncated: '（内容过长，已截断）',

    slaWarningHeading: 'SLA 即将违约',
    slaWarningLead: (num, node) =>
      `工单 <strong>${num}</strong> 的「${node}」即将超过 SLA 时限。`,
    slaWarningDue: (at) => `截止时间：<strong>${at}</strong>`,
    slaWarningSubject: (num, node, title) => `[${num}] SLA 即将违约 (${node}): ${title}`,
    slaWarningBanner: 'SLA 预警',
    slaWarningText: (num, node, dueAt) => `SLA 即将违约: ${num} ${node} 截止 ${dueAt}`,

    slaBreachedHeading: 'SLA 已违约',
    slaBreachedLead: (num, node, minutes) =>
      `工单 <strong>${num}</strong> 的「${node}」已超过 SLA 时限，超时 <strong>${minutes} 分钟</strong>。`,
    slaBreachedSubject: (num, node, title) => `[${num}] SLA 违约 (${node}): ${title}`,
    slaBreachedBanner: 'SLA 违约通知',
    slaBreachedText: (num, node, minutes) => `SLA 违约: ${num} ${node} 超时 ${minutes} 分钟`,

    escalatedHeading: '工单已升级',
    escalatedLead: (num, from, to) =>
      `工单 <strong>${num}</strong> 已从 <strong>${from}</strong> 升级至 <strong>${to}</strong>。`,
    escalatedReason: (reason) => `原因：${reason}`,
    escalatedSubject: (num, from, to, title) => `[${num}] 工单升级 ${from} → ${to}: ${title}`,
    escalatedBanner: '工单升级通知',
    escalatedText: (num, from, to, reason) =>
      `工单升级: ${num} ${from} → ${to}${reason ? ' - ' + reason : ''}`,

    passwordResetSubject: (brand) => `[${brand}] 密码重置`,
    passwordResetHeading: '密码重置',
    passwordResetGreeting: (name) => `您好 ${name}，`,
    passwordResetBody: '我们收到了您的密码重置请求。请点击下方按钮重置密码：',
    passwordResetButton: '重置密码',
    passwordResetHint: '链接有效期 1 小时。如果您没有请求重置密码，请忽略此邮件。',
    passwordResetText: (url) => `密码重置链接：${url}（1 小时内有效）`,

    inviteSubject: (brand) => `[${brand}] 邀请您加入`,
    inviteHeading: '加入团队',
    inviteGreeting: (name) => `您好 ${name}，`,
    inviteBody: (brand, inviter) => `${inviter} 邀请您加入 ${brand}。请点击下方按钮设置密码，完成后即可登录。`,
    inviteButton: '设置密码并登录',
    inviteHint: '链接有效期 7 天。如果您不认识邀请人，请忽略此邮件。',
    inviteText: (url) => `设置密码链接：${url}（7 天内有效）`,

    smtpTestSubject: (brand) => `[${brand}] 邮件通知测试`,
    smtpTestHeading: '邮件通知测试',
    smtpTestBody: (channel) => `此邮件由「${channel}」通道发出，用于验证 SMTP 配置是否正确。`,
    smtpTestServer: 'SMTP 服务器',
    smtpTestSentAt: '发送时间',
    smtpTestRecipient: '收件人',
    smtpTestOk: '如果您收到此邮件，说明 SMTP 配置正确。',
    smtpTestText: (channel, host) => `邮件通知测试 - 通道: ${channel}, SMTP: ${host}`,

    reportSubject: (brand, name) => `[${brand}] ${name}`,
    reportBody: (name, start, end) => `${name} 已生成，统计区间 ${start} ~ ${end}。`,
    reportCreated: '新建工单',
    reportResolved: '解决工单',
    reportAvgResolution: (minutes) => `平均解决时长：${minutes} 分钟`,
    reportSlaCompliance: 'SLA 合规率',
    reportAlerts: '收到告警',
    reportAttachment: (filename) => `完整数据见附件 ${filename}。`,
  },

  en: {
    footer: (domain) =>
      `Sent automatically by <a href="${domain}" style="color:#18181b;text-decoration:none">SignalDesk</a>. Please do not reply to this message.`,
    portalLink: 'Customer portal',
    viewTicket: 'View ticket',
    fieldTicketNumber: 'Ticket',
    fieldTitle: 'Title',
    fieldPriority: 'Priority',
    fieldStatus: 'Status',
    fieldAssignee: 'Assignee',

    createdHeading: 'New ticket created',
    createdSubject: (num, title) => `[${num}] New ticket: ${title}`,
    createdBanner: 'New ticket',
    createdText: (num, title, priority) => `New ticket ${num}: ${title} (${priority})`,

    assignedHeading: 'A ticket was assigned to you',
    assignedLead: (num, assignee) =>
      `Ticket <strong>${num}</strong> has been assigned to <strong>${assignee}</strong>.`,
    assignedSubject: (num, title) => `[${num}] Assigned: ${title}`,
    assignedBanner: 'Ticket assigned',
    assignedText: (num, assignee) => `Ticket ${num} assigned to ${assignee}`,

    resolvedHeading: 'Ticket resolved',
    resolvedLead: (num) => `Ticket <strong>${num}</strong> has been marked as resolved.`,
    surveyPrompt: 'Did this resolve your issue? Rating it takes ten seconds and tells us what to fix.',
    surveyCta: 'Rate this ticket',
    resolvedSubject: (num, title) => `[${num}] Resolved: ${title}`,
    resolvedBanner: 'Ticket resolved',
    resolvedText: (num, title) => `Ticket ${num} resolved: ${title}`,

    serviceDesk: 'Service desk',
    commentedHeading: 'New comment',
    commentedLead: (author, num) =>
      `<strong>${author}</strong> commented on ticket <strong>${num}</strong>:`,
    commentedSubject: (num, author, title) => `[${num}] ${author} commented: ${title}`,
    commentedBanner: 'New comment',
    commentedText: (author, num, preview) => `${author} commented on ${num}: ${preview}`,
    mailReplyKeepSubject: 'To add information, reply to this email and keep the ticket number in the subject.',
    mailReplyTruncated: '(Content too long; truncated.)',

    slaWarningHeading: 'SLA breach approaching',
    slaWarningLead: (num, node) =>
      `Ticket <strong>${num}</strong> is about to miss its ${node} SLA target.`,
    slaWarningDue: (at) => `Due: <strong>${at}</strong>`,
    slaWarningSubject: (num, node, title) => `[${num}] SLA due soon (${node}): ${title}`,
    slaWarningBanner: 'SLA warning',
    slaWarningText: (num, node, dueAt) => `SLA due soon: ${num} ${node} by ${dueAt}`,

    slaBreachedHeading: 'SLA breached',
    slaBreachedLead: (num, node, minutes) =>
      `Ticket <strong>${num}</strong> missed its ${node} SLA target by <strong>${minutes} minutes</strong>.`,
    slaBreachedSubject: (num, node, title) => `[${num}] SLA breached (${node}): ${title}`,
    slaBreachedBanner: 'SLA breached',
    slaBreachedText: (num, node, minutes) =>
      `SLA breached: ${num} ${node}, ${minutes} minutes over`,

    escalatedHeading: 'Ticket escalated',
    escalatedLead: (num, from, to) =>
      `Ticket <strong>${num}</strong> was escalated from <strong>${from}</strong> to <strong>${to}</strong>.`,
    escalatedReason: (reason) => `Reason: ${reason}`,
    escalatedSubject: (num, from, to, title) => `[${num}] Escalated ${from} → ${to}: ${title}`,
    escalatedBanner: 'Ticket escalated',
    escalatedText: (num, from, to, reason) =>
      `Escalated: ${num} ${from} → ${to}${reason ? ' - ' + reason : ''}`,

    passwordResetSubject: (brand) => `[${brand}] Password reset`,
    passwordResetHeading: 'Password reset',
    passwordResetGreeting: (name) => `Hi ${name},`,
    passwordResetBody: 'We received a request to reset your password. Click the button below to choose a new one:',
    passwordResetButton: 'Reset password',
    passwordResetHint: 'The link expires in 1 hour. If you did not request a reset, you can ignore this email.',
    passwordResetText: (url) => `Password reset link: ${url} (valid for 1 hour)`,

    inviteSubject: (brand) => `[${brand}] You are invited`,
    inviteHeading: 'Join the team',
    inviteGreeting: (name) => `Hi ${name},`,
    inviteBody: (brand, inviter) => `${inviter} invited you to ${brand}. Click the button below to set your password and sign in.`,
    inviteButton: 'Set password and sign in',
    inviteHint: 'The link expires in 7 days. If you do not know the inviter, you can ignore this email.',
    inviteText: (url) => `Set your password: ${url} (valid for 7 days)`,

    smtpTestSubject: (brand) => `[${brand}] Email notification test`,
    smtpTestHeading: 'Email notification test',
    smtpTestBody: (channel) => `Sent through the "${channel}" channel to verify the SMTP configuration.`,
    smtpTestServer: 'SMTP server',
    smtpTestSentAt: 'Sent at',
    smtpTestRecipient: 'Recipient',
    smtpTestOk: 'If you can read this, the SMTP configuration works.',
    smtpTestText: (channel, host) => `Email notification test - channel: ${channel}, SMTP: ${host}`,

    reportSubject: (brand, name) => `[${brand}] ${name}`,
    reportBody: (name, start, end) => `${name} is ready. Period: ${start} to ${end}.`,
    reportCreated: 'Tickets created',
    reportResolved: 'Tickets resolved',
    reportAvgResolution: (minutes) => `Average resolution time: ${minutes} min`,
    reportSlaCompliance: 'SLA compliance',
    reportAlerts: 'Alerts received',
    reportAttachment: (filename) => `Full data is in the attachment ${filename}.`,
  },
}
