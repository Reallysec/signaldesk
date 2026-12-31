// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 面向客户的错误文案：中文原文 → 英文。
 *
 * why 以中文原文为键，而不是改成错误码：抛错点有 180 多处、散在 28 个文件里，
 * 改成 `apiError(404, 'ticket.notFound')` 要动每一处，而且日志里从此只剩码、
 * 排错要反查表。用原文当键（gettext 的老做法）翻译集中在这一个文件，
 * 抛错点一行不动，日志照旧可读。
 *
 * 代价是文案一改键就失配。用 tests/server/error-messages-en.test.ts 兜住：
 * 它扫全部 server/**.ts，任何中文 HTTPException 文案没进这张表（也不匹配下面的
 * 模式）就红。新增抛错点必须同时补一条英文。
 *
 * 只翻**面向客户**的文案。日志、注释、内部 logger 输出不在此列 —— 那是给运维和
 * 我们自己看的，中文更省事。
 */

import { updateMessageToEnglish } from './update-messages'

/** 逐字命中的文案。 */
export const ERROR_EN: Record<string, string> = {
  // ===== 账号与认证 =====
  '当前密码错误': 'Current password is incorrect',
  '演示环境不支持此操作': 'This action is disabled in the public demo',
  '2FA 已启用，请先禁用后再重新设置':
    'Two-factor auth is already enabled. Disable it before setting it up again.',
  '请先调用 setup 生成密钥': 'Call setup first to generate a secret',
  '2FA 已启用': 'Two-factor auth is already enabled',
  '验证码错误，请重试': 'Invalid verification code. Try again.',
  '2FA 未启用': 'Two-factor auth is not enabled',
  '验证码错误': 'Invalid verification code',
  '验证码错误，无法禁用': 'Invalid verification code — cannot disable',
  '该邮箱已注册': 'That email address is already registered',
  '该邮箱域名未被允许注册，请联系管理员': 'This email domain is not allowed to sign up. Contact your administrator.',
  '重置链接无效或已过期': 'This reset link is invalid or has expired',
  '未配置邮件渠道，无法发送邀请': 'No email channel is configured, so invitations cannot be sent',
  '未认证，请登录': 'Not authenticated — please sign in',
  '会话已失效，请重新登录': 'Your session has expired. Please sign in again.',
  '邮箱或密码错误': 'Incorrect email or password',
  '请退出后重新登录，并在 10 分钟内设置双因素认证': 'Sign out, sign in again, then set up two-factor authentication within 10 minutes.',
  '刷新令牌缺失': 'Refresh token is missing',
  '刷新令牌无效或已过期': 'Refresh token is invalid or has expired',
  '用户不存在或已停用': 'User does not exist or has been deactivated',
  '只有文章作者或管理员可以修改': 'Only the article author or an administrator can modify it',
  '本平台未开放自助注册，请联系管理员开通账号':
    'Self-service sign-up is disabled. Contact your administrator to have an account created.',
  '账户已被临时锁定，请15分钟后重试':
    'This account is temporarily locked. Try again in 15 minutes.',

  // ===== 权限 =====
  '权限不足': 'Insufficient permissions',
  '当前账号没有访问该功能的权限': 'Your account cannot access this feature',
  '报单人没有该操作的权限': 'Reporters are not allowed to perform this action',
  '只有申请人本人可以撤回': 'Only the requester can withdraw this request',
  '审批对象工单不存在': 'The ticket under approval does not exist',
  '审批对象用户不存在': 'The user under approval does not exist',
  '工单已关闭，无需再发起关单审批': 'The ticket is already closed; no close approval is needed',
  '只能删除自己上传的附件': 'You can only delete attachments you uploaded yourself',
  '只能修改自己登记的工时': 'You can only change worklog entries you logged yourself',

  // ===== API Key =====
  '缺少 API Key。请通过 Authorization: Bearer <key> 或 X-API-Key 请求头传递。':
    'Missing API key. Pass it via the Authorization: Bearer <key> or X-API-Key header.',
  'API Key 无效或已停用': 'API key is invalid or has been disabled',
  'API Key 不存在': 'API key not found',
  '该接口需要在「API Key」页签发的 Key': 'This endpoint requires a key issued on the API Keys page',
  // Telegram 群里 /ask 受理后的提示（services/soc/telegram/commands.ts CMD_MSG.askHint）。群消息目前不分语言，
  // 一律中文；先把英文备在这里，群消息按租户语言发送时直接取用
  '追问请用 IP 或告警里已有的对象指代，避免写新的账号名 / 主机名（这些不会脱敏）。':
    'Refer to things by IP or by objects already in the alert; avoid typing new account or host names (those are not masked).',
  '签名验证失败': 'Signature verification failed',
  '请求体不是合法的 JSON': 'Request body is not valid JSON',
  '请求包含非法的空字符（NUL）': 'The request contains an invalid NUL character',
  '请求或数据包含非法的空字符（NUL）': 'The request or its data contains an invalid NUL character',

  // ===== 不存在 =====
  '用户不存在': 'User not found',
  '告警不存在': 'Alert not found',
  '审批不存在': 'Approval not found',
  '资产不存在': 'Asset not found',
  '公告不存在': 'Announcement not found',
  'Webhook 配置不存在': 'Webhook configuration not found',
  '通知渠道不存在': 'Notification channel not found',
  'SLA 规则不存在': 'SLA rule not found',
  'SLA 工作时间的时区无效': 'The SLA business-hours time zone is invalid',
  'SLA 工作时间格式应为 HH:MM': 'SLA business hours must use the HH:MM format',
  'SLA 工作时间的开始必须早于结束，夜间也需计时请选择 7x24':
    'SLA business hours must start before they end. Choose 24x7 if the clock should also run overnight.',
  'SLA 工作日至少选择一天': 'Select at least one SLA working day',
  'SLA 节假日格式应为 YYYY-MM-DD': 'SLA holidays must use the YYYY-MM-DD format',
  // ===== SLA 升级策略 =====
  '升级级别的 ID 不能重复': 'Escalation level IDs must be unique',
  '按 SLA 百分比触发的升级级别必须选择 SLA 节点和百分比':
    'An escalation level triggered by SLA percentage needs both an SLA milestone and a percentage',
  '按时长触发的升级级别必须填写分钟数': 'An escalation level triggered by elapsed time needs a number of minutes',
  '改派到用户组的升级级别必须选择目标组': 'An escalation level that reassigns to a group needs a target group',
  '每个升级级别至少要配置一个动作': 'Each escalation level needs at least one action',
  '升级级别引用的用户组不存在': 'An escalation level refers to a user group that does not exist',
  '升级通知对象中有用户不存在': 'An escalation level notifies a user that does not exist',
  // ===== 值班排班、呼叫与交接班 =====
  '值班层的 ID 不能重复': 'On-call layer IDs must be unique',
  '值班层的呼叫顺序不能重复': 'Each on-call layer needs its own paging order',
  '按周轮换的值班层必须选择交接日': 'A weekly rotation needs a handoff day',
  '自定义轮换的值班层必须填写每班时长': 'A custom rotation needs a shift length',
  '同一值班层的参与者不能重复': 'A person can appear only once in an on-call layer',
  '值班参与者必须是本租户在职的内部人员': 'On-call participants must be active staff in this workspace',
  '值班表不存在': 'On-call schedule not found',
  '值班主管表的参与者必须是 L3 专家、SOC 主管或平台管理员':
    'Participants of the duty manager schedule must be L3 experts, SOC managers or platform administrators',
  '每个租户只能有一张启用中的值班主管表': 'A workspace can have only one active duty manager schedule',
  '不能为已经结束的时段创建覆盖': 'You cannot create an override for a period that has already ended',
  '只能在自己参与的值班层里顶班': 'You can only cover shifts on layers you are part of',
  '分析员单条顶班最长 7 天': 'An analyst cover shift can last at most 7 days',
  '没有权限查看这次呼叫': 'You do not have permission to view this page',
  '交接单里有你无权查看的工单，不能生成 AI 摘要':
    'This handover includes tickets you cannot view, so you cannot generate an AI summary for it',
  '时间范围无效': 'Invalid time range',
  '时间范围最多 31 天': 'The time range can span at most 31 days',
  '只能为自己创建顶班': 'You can only create a cover shift for yourself',
  '覆盖的结束时间必须晚于开始时间': 'An override must end after it starts',
  '单条覆盖最长 31 天': 'An override can last at most 31 days',
  '值班层不存在': 'On-call layer not found',
  '覆盖不存在': 'Override not found',
  '只能删除自己创建的顶班': 'You can only delete cover shifts you created',
  '呼叫不存在': 'Page not found',
  '没有权限确认这次呼叫': 'You do not have permission to acknowledge this page',
  '交接单不存在': 'Handover not found',
  '只有交接双方或管理层可以操作交接单': 'Only the outgoing or incoming person, or a manager, can work on this handover',
  '交班人不能自己确认接班': 'The outgoing person cannot accept their own handover',
  '交接单已确认接班，不能再修改': 'This handover has already been accepted and can no longer be changed',
  '未配置可用的 AI 模型': 'No AI model is configured',
  '模型没有返回内容，可能是输出 Token 上限太小（推理模型需要更大的上限）':
    'The model returned no content. The output token limit may be too low (reasoning models need a higher one).',
  'AI 摘要生成失败，请稍后重试': 'Could not generate the AI summary. Try again later.',
  '分派规则不存在': 'Assignment rule not found',
  '技能匹配规则至少要填一项技能': 'A skill-match rule needs at least one skill',
  'AI 配置不存在': 'AI configuration not found',
  'Azure OpenAI 必须填写资源端点 baseUrl': 'Azure OpenAI requires the resource endpoint baseUrl',
  '问题不存在': 'Problem not found',
  '变更不存在': 'Change not found',
  '文章不存在': 'Article not found',
  '通知模板不存在': 'Notification template not found',
  '剧本不存在': 'Playbook not found',
  '周期工单规则不存在': 'Recurring ticket rule not found',
  '周期工单规则已停用': 'This recurring ticket rule is disabled',
  '工单模板不存在或已停用': 'The ticket template does not exist or is disabled',
  '收件邮箱不存在': 'Inbound mailbox not found',
  '开启邮件回复需要回信 Reply-To 地址：否则客户的回复不会回到收件箱。请填写 Reply-To，或把用户名设为收件箱的邮箱地址':
    'Email replies need a Reply-To address, otherwise customer replies will not reach this mailbox. Enter a Reply-To, or use the mailbox email address as the username',
  '收件邮箱已停用': 'This inbound mailbox is disabled',
  '周期工单引用的模板不存在或已停用':
    'The ticket template this recurring rule points to no longer exists or is disabled',
  '用户组不存在': 'User group not found',
  '模板不存在': 'Template not found',
  '租户不存在': 'Tenant not found',
  '工单不存在': 'Ticket not found',
  '附件不存在': 'Attachment not found',
  '工时记录不存在': 'Worklog entry not found',
  // 满意度评价：过期 / 已提交 / 不存在共用同一句，故意不区分
  '评价链接无效或已过期': 'This survey link is invalid or has expired',
  '该用户未关注此工单': 'That user is not watching this ticket',
  '文件不存在': 'File not found',
  '关联不存在': 'Link not found',
  '目标工单不存在': 'Target ticket not found',
  '关联的问题不存在': 'The linked problem does not exist',
  '该工单未套用剧本或步骤不存在':
    'This ticket has no playbook applied, or that step does not exist',

  // ===== 租户隔离 =====
  '指定的审批人不存在或不属于当前租户':
    'The specified approver does not exist or belongs to another tenant',
  '指派对象不存在或不属于当前租户':
    'The assignee does not exist or belongs to another tenant',
  '关注人不存在或不属于当前租户':
    'That user does not exist or belongs to another tenant',
  '存在不属于当前租户的工单': 'Some tickets belong to another tenant',
  '存在不属于当前租户的资产': 'Some assets belong to another tenant',
  '组长必须是本租户的用户': 'The group leader must be a user in this tenant',
  '客户联系人无处置权限，不能作为工单负责人':
    'Customer contacts cannot handle tickets and cannot be set as the assignee',
  '客户联系人不能作为工单关注人':
    'Customer contacts cannot be added as ticket watchers — watchers receive internal handling updates',
  '该用户无权查看此工单，不能作为关注人':
    'That user cannot see this ticket and cannot be added as a watcher',

  // ===== 状态与冲突 =====
  '步序非法': 'Invalid step order',
  '该审批已结束，无法撤回': 'This approval is already closed and cannot be withdrawn',
  '已结束的变更不能再修改': 'A closed change can no longer be modified',
  '已关闭的问题不能再修改': 'A closed problem can no longer be modified',
  '关联的审批不存在或不是本变更的授权审批': 'The approval does not exist or is not the authorization approval for this change',
  '请先创建变更，再关联授权审批': 'Create the change first, then link its authorization approval',
  '变更送审后不能再修改类型': 'The change type cannot be modified after it has been submitted for approval',
  '当前无可用更新': 'No update is currently available',
  '没有待安装的暂存版本': 'No staged version is waiting to be installed',
  '参数不合法': 'Invalid parameters',
  '不能关联工单自身': 'A ticket cannot be linked to itself',
  '不能删除自己': 'You cannot delete your own account',
  '修改自己的密码请到账户安全页': 'Change your own password from Account > Security',
  '不能修改自己的角色或状态': 'You cannot change your own role or status',
  '不能操作高于自身等级的角色': 'You cannot manage a role above your own level',
  '修改 API 端点时必须重新填写 API Key': 'The API key must be re-entered when the API endpoint changes',
  '内置模板不可修改，请复制一份后再改':
    'Built-in templates cannot be edited. Duplicate it first.',
  '内置模板不可删除，可改为停用':
    'Built-in templates cannot be deleted. Disable it instead.',
  '告警状态已被其他人变更，请刷新后重试':
    'This alert was changed by someone else. Refresh and try again.',
  '同一指纹已有活跃告警（再次触发后新建），不能重新打开这条':
    'An active alert with the same fingerprint already exists (created when it fired again), so this one cannot be reopened.',
  '工单状态已被其他人变更，请刷新后重试':
    'This ticket was changed by someone else. Refresh and try again.',
  // 结案码 / AI 调查抽检
  '关闭工单必须选择结案码': 'A closure code is required to resolve or close a ticket.',
  '系统结案码不能人工选择': 'System closure codes cannot be chosen manually.',
  '开始时间不能晚于结束时间': 'The start time cannot be later than the end time.',
  '统计时间范围不能超过一年': 'The reporting range cannot exceed one year.',
  '时间范围格式不正确': 'The time range is not in a valid format.',
  '工单已结案，请先重开工单再修改': 'This ticket is closed. Reopen it before making changes.',
  '工单已结案，只能修改标签和自定义字段，其他修改请先重开工单':
    'This ticket is closed. Only tags and custom fields can be changed; reopen it for anything else.',
  '工单已结案，不能再登记或修改工时': 'This ticket is closed. Worklog entries can no longer be added or changed.',
  '该对象已有进行中的同类审批':
    'This object already has an approval of the same type in progress',
  '同名用户组已存在': 'A user group with this name already exists',
  '邮箱或用户名已存在': 'That email address or username is already taken',

  // ===== 上传 =====
  '未选择文件': 'No file selected',
  '头像不能超过 2MB': 'Avatar must be 2MB or smaller',
  '头像必须是 PNG / JPEG / GIF / WebP 图片':
    'Avatar must be a PNG, JPEG, GIF or WebP image',
  'Logo 不能超过 1MB': 'The logo must be 1MB or smaller',
  'Logo 必须是 SVG / PNG / JPEG / GIF / WebP 图片': 'The logo must be an SVG, PNG, JPEG, GIF or WebP image',
  '文件不能超过 20MB': 'File must be 20MB or smaller',

  // ===== 配置 =====
  '未配置 AI 模型，请先在\"运营 > AI 模型\"中配置':
    'No AI model is configured. Set one up under Operations > AI models first.',
  '未配置 webhookUrl': 'webhookUrl is not configured',
  'SMTP 配置不完整': 'SMTP configuration is incomplete',
  'release 暂存器未初始化':
    'The release stager is not initialized',
  // ===== soc.telegram =====
  'Telegram 配置不完整：需要 Bot Token 与数字 Chat ID':
    'Telegram configuration is incomplete: a Bot Token and a numeric Chat ID are required',
  'Bot Token 格式不正确': 'The Bot Token format is invalid',
  '「话题模式」与「指定话题」不能同时设置': 'Topic mode and a fixed topic cannot be set at the same time',
  '指定话题 ID 必须是正整数': 'The fixed topic ID must be a positive integer',
  'General 话题无需填写，留空即可': 'No ID is needed for the General topic; leave it empty',

  // ===== AI 值班助手：外部连接器（soc/connectors） =====
  '连接器不存在': 'Connector not found',
  'AWS 连接器不接受 Token': 'AWS connectors do not take a token',
  '修改 Splunk 地址时必须重新填写 Token': 'Re-enter the token when changing the Splunk URL',

  // ===== AI 值班助手：调查 =====

  // ===== 其他 =====
  '实时连接数已达上限，请关闭多余的页面':
    'Too many live connections. Close some open tabs.',

  // ===== 审计日志（防篡改 / 导出 / 保留期） =====
  '审计记录写入失败，已中止导出': 'Could not write the audit record, so the export was aborted',
  '审计记录写入失败，设置未保存': 'Could not write the audit record, so the setting was not saved',
  '审计导出或全量校验的并发数已达上限，请稍后再试':
    'Too many audit exports or full verifications are running. Try again shortly.',

  // ===== errorHandler 自己的两条 =====
  '请求参数验证失败': 'Request validation failed',
  '服务器内部错误': 'Internal server error',

  // ===== soc.actions =====

  // ===== 告警策略：维护窗口 / 静默 / 建单阈值 =====
  '匹配条件至少填一项': 'Fill in at least one match condition',
  '匹配值去掉 * 和分隔符后至少要有 3 个字符':
    'Each match value needs at least 3 characters besides * and separators',
  '只有 SOC 主管或平台管理员可以压制安全告警': 'Only a SOC manager or platform admin can suppress security alerts',
  '这是安全告警，静默需由 SOC 主管或平台管理员勾选「包括安全告警」':
    'This is a security alert. A SOC manager or platform admin must tick "Include security alerts" to silence it',
  '恢复事件必须带指纹或规则名': 'A recovery event must include a fingerprint or a rule name',
  '匹配条件里的资产不存在': 'An asset in the match conditions does not exist',
  '时区无效': 'Invalid time zone',
  '一次性维护窗口必须填写结束时间': 'A one-time maintenance window needs an end time',
  '结束时间必须晚于开始时间': 'The end time must be later than the start time',
  '维护窗口不存在': 'Maintenance window not found',
  '静默规则不存在': 'Silence not found',
  '静默规则已结束': 'This silence has already ended',
  '请填写静默截止时间或时长': 'Enter an end time or a duration for the silence',
  '静默截止时间必须晚于现在': 'The silence must end in the future',
  '静默时长不能超过 30 天': 'A silence cannot last longer than 30 days',
  '这条告警没有规则名，只能按指纹静默': 'This alert has no rule name; it can only be silenced by fingerprint',
  '规则名含 *，只能按指纹静默': 'The rule name contains *; this alert can only be silenced by fingerprint',
}

/**
 * 带插值的文案。用捕获组把变量原样搬过去。
 * 顺序无关（各不相交），但都必须锚定首尾，避免误伤。
 */
export type MessagePattern = { re: RegExp; en: (m: RegExpMatchArray) => string }

const PATTERNS: MessagePattern[] = [
  { re: /^该 API Key 缺少 (.+) 作用域$/, en: (m) => `This API key is missing the ${m[1]} scope` },
  { re: /^关单审批人只能是 (.+)$/, en: (m) => `Close approvers must be one of: ${m[1]}` },
  { re: /^不允许从 (.+) 转换到 (.+)$/, en: (m) => `Transition from ${m[1]} to ${m[2]} is not allowed` },
  // routes/release.ts 一键安装
  { re: /^updater 不可用\((.+)\),请在宿主执行 rst-update\.sh 安装$/, en: (m) => `Updater unavailable (${m[1]}); run rst-update.sh on the host to install` },
  { re: /^暂存的版本已变为 (.+),请刷新页面后再确认$/, en: (m) => `The staged version is now ${m[1]}; refresh the page and confirm again` },
  // lib/outbound-url.ts：抛出时是 `${field}: ${err}`，按 err 逐条翻
  { re: /^(.+): 地址格式不合法$/, en: (m) => `${m[1]}: malformed URL` },
  { re: /^(.+): 出站地址只允许 https$/, en: (m) => `${m[1]}: only https outbound URLs are allowed` },
  { re: /^(.+): 出站地址不能指向内网、环回或链路本地主机$/, en: (m) => `${m[1]}: outbound URL must not point to a private, loopback or link-local host` },
  { re: /^(.+): 出站地址解析到内网、环回或链路本地地址$/, en: (m) => `${m[1]}: outbound host resolves to a private, loopback or link-local address` },
  { re: /^(.+): 出站主机名无法解析$/, en: (m) => `${m[1]}: outbound hostname cannot be resolved` },
  { re: /^(.+): (SMTP|IMAP) 主机不能为空$/, en: (m) => `${m[1]}: ${m[2]} host is required` },
  { re: /^(.+): (SMTP|IMAP) 主机不能是环回或链路本地地址$/, en: (m) => `${m[1]}: ${m[2]} host must not be a loopback or link-local address` },
  { re: /^(.+): (SMTP|IMAP) 主机解析到环回或链路本地地址$/, en: (m) => `${m[1]}: ${m[2]} host resolves to a loopback or link-local address` },
  { re: /^(.+): (SMTP|IMAP) 主机名无法解析$/, en: (m) => `${m[1]}: ${m[2]} hostname cannot be resolved` },
  { re: /^缺少签名头: (.+)$/, en: (m) => `Missing signature header: ${m[1]}` },
  { re: /^(.+) 渠道暂不支持测试发送$/, en: (m) => `Test delivery is not supported for the ${m[1]} channel` },
  { re: /^收尾报告生成失败: (.+)$/, en: (m) => `Failed to generate the closing report: ${m[1]}` },
  {
    re: /^仍有 (\d+) 条派工规则指向该组，请先改派工规则再删除$/,
    en: (m) => `${m[1]} assignment rule(s) still target this group — update them before deleting it`,
  },
  // ===== AI 值班助手：连接器删除 / 停用前的依赖检查 =====
  {
    re: /^仍有 (\d+) 条处置动作依赖该 AWS 连接器（工单 (.+)），请先回滚后再(删除|停用)$/,
    en: (m) =>
      `${m[1]} response action(s) still depend on this AWS connector (tickets ${m[2]}). Roll them back before ${m[3] === '删除' ? 'deleting' : 'disabling'} it.`,
  },
  // ===== 邮件建单 =====
  {
    re: /^邮箱连接失败: (.+)$/s,
    en: (m) => `Could not connect to the mailbox: ${m[1]}`,
  },
  {
    re: /^邮箱拉取失败: (.+)$/s,
    en: (m) => `Could not fetch from the mailbox: ${m[1]}`,
  },
  // ===== 周期工单 =====
  {
    re: /^cron 表达式或时区无效: (.+)$/s,
    en: (m) => `Invalid cron expression or timezone: ${m[1]}`,
  },
  { re: /^邀请邮件发送失败：(.+)$/, en: (m) => `Failed to send the invitation email: ${m[1]}` },
]

/** 供守卫用例读取，不用把正则再抄一份。 */
export const ERROR_PATTERNS = PATTERNS

/**
 * 付费模块（server/ee/）的文案不写在这里，跟着付费代码放在 ee/messages.ts。
 * 由 ee/messages.ts 在加载时并进来。
 */
export function registerMessages(exact: Record<string, string>, patterns: MessagePattern[] = []): void {
  Object.assign(ERROR_EN, exact)
  PATTERNS.push(...patterns)
}

/**
 * 翻不出来就原样返回 —— 显示中文也好过显示一个空串或错误码。
 */
export function toEnglish(message: string): string {
  const exact = ERROR_EN[message]
  if (exact) return exact
  for (const { re, en } of PATTERNS) {
    const m = re.exec(message)
    if (m) return en(m)
  }
  return updateMessageToEnglish(message) ?? message
}
