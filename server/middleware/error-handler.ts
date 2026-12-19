// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import type { Context } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { ZodError } from 'zod'
import { logger } from '../lib/logger'
import { resolveLang } from '../lib/locale'
import { toEnglish } from '../lib/messages'
import { isNulByteDbError, NUL_BYTE_DB_MESSAGE, NUL_BYTE_MESSAGE } from '../lib/nul-bytes'

const isProd = process.env.NODE_ENV === 'production'

/** 不按错误记日志的 HTTPException 状态码（见 errorHandler 里的说明） */
const EXPECTED_AUTH_STATUSES: ReadonlySet<number> = new Set([401, 403])

/**
 * 机器调用的入口：这里的 403 是「Key 是真的、但缺作用域」，多半是对接方配错了 Key，运维需要看得见，记 warn。
 * 浏览器侧的 403 是用户点到没权限的页面，照旧 debug
 */
const MACHINE_PREFIXES: readonly string[] = ['/api/open/', '/api/alerts/webhook/']

/**
 * 面向客户的文案在这里按请求语言翻译一次 —— 全站唯一的出口。
 *
 * why 放在这里而不是各个抛错点：抛错点有 180 多处、散在 28 个文件，逐个改成
 * 错误码要动全部，而且日志里从此只剩码。这里翻，抛错点一行不动，
 * logger 记的仍是中文原文（给运维看），只有响应体按客户语言走。
 */
function localize(c: Context, message: string): string {
  return resolveLang(c) === 'en' ? toEnglish(message) : message
}

/** 只透出 402 的 cause 里约定的两个字段，别的 cause（可能是内部错误对象）不外泄。 */
function paymentCause(err: HTTPException): Record<string, unknown> {
  if (err.status !== 402 || typeof err.cause !== 'object' || err.cause === null) return {}
  const { code, feature } = err.cause as Record<string, unknown>
  return {
    ...(typeof code === 'string' ? { code } : {}),
    ...(typeof feature === 'string' ? { feature } : {}),
  }
}

export function errorHandler(err: Error, c: Context) {
  const requestId = c.req.header('x-request-id')
  const logContext = {
    err,
    ...(requestId ? { requestId } : {}),
  }

  // 带 NUL：入口中间件拦下的（确定是请求本身），或漏到数据库被 22021 / 22P05 拒掉的（兜底）。
  // 按 400 回，只记一行 warn —— 不打堆栈，免得一串 %00 扫描刷满错误日志。
  // 兜底那条分不清 NUL 来自请求还是请求处理中读到的外部数据（AI 输出、对方服务的响应），文案用中性的
  const fromRequest = err instanceof HTTPException && err.message === NUL_BYTE_MESSAGE
  if (fromRequest || isNulByteDbError(err)) {
    logger.warn(
      { ...(requestId ? { requestId } : {}), method: c.req.method, path: c.req.path, source: fromRequest ? 'request' : 'db' },
      '[Validation] 请求或数据含 NUL 字符'
    )
    const message = fromRequest ? NUL_BYTE_MESSAGE : NUL_BYTE_DB_MESSAGE
    return c.json({ success: false, error: { code: 'HTTP_400', message: localize(c, message) } }, 400)
  }

  // Zod 验证错误
  if (err instanceof ZodError) {
    logger.error(logContext, `[Validation] ${err.message}`)
    return c.json(
      {
        success: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: localize(c, '请求参数验证失败'),
          // 生产环境不暴露字段级别的验证细节
          ...(isProd
            ? {}
            : {
                details: err.issues.map((e) => ({
                  field: e.path.join('.'),
                  message: e.message,
                })),
              }),
        },
      },
      400
    )
  }

  // HTTP 异常
  if (err instanceof HTTPException) {
    // 401 / 403 是预期内的认证 / 授权失败（未登录打开登录页时 SSR 拉 /api/auth/me、会话过期、缺作用域），
    // 按 error 记会让每打开一次登录页就多一条带堆栈的错误日志，把真正的故障淹掉。降到 debug、不带堆栈；
    // 暴力尝试另有登录失败审计与限流兜着，不靠这条日志。其余状态码照旧按 error 记
    if (EXPECTED_AUTH_STATUSES.has(err.status)) {
      const ctx = { ...(requestId ? { requestId } : {}), method: c.req.method, path: c.req.path, status: err.status }
      const machine403 = err.status === 403 && MACHINE_PREFIXES.some((p) => c.req.path.startsWith(p))
      // 带上是哪把 Key（新体系才有 apiKeyId；旧 WebhookConfig 凭据没有），运维据此找到要补作用域的那把
      const apiKeyId = c.get('apiKeyId') as string | undefined
      if (machine403) logger.warn({ ...ctx, ...(apiKeyId ? { apiKeyId } : {}) }, `[HTTP ${err.status}] ${err.message}`)
      else logger.debug(ctx, `[HTTP ${err.status}] ${err.message}`)
    } else {
      logger.error(logContext, `[HTTP ${err.status}] ${err.message}`)
    }
    return c.json(
      {
        success: false,
        error: {
          code: `HTTP_${err.status}`,
          message: localize(c, err.message),
          // 付费门禁的 402 带业务码（feature_not_licensed）
          // 与参数，前端据此弹升级框；其余异常没有 cause，形状不变
          ...paymentCause(err),
        },
      },
      err.status
    )
  }

  // 未知错误
  logger.error(logContext, `[Internal] ${err.message}`)
  return c.json(
    {
      success: false,
      error: {
        code: 'INTERNAL_ERROR',
        // 非生产环境直接透出原始错误 —— 那是给开发看的，不翻译。
        message: isProd ? localize(c, '服务器内部错误') : err.message,
      },
    },
    500
  )
}
