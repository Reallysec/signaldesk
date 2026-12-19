// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 评论正文上限。页面输入框、会话接口、开放接口共用这一处。
 * 工单描述另有 64KB 上限，评论更短：它会出现在通知、邮件和时间线里。
 */
export const COMMENT_BODY_MAX = 20_000
