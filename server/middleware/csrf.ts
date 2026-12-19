// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import type { Context, Next } from 'hono'

const STATE_CHANGING_METHODS = ['POST', 'PATCH', 'PUT', 'DELETE']

/**
 * 需要跳过 CSRF 检查的路径前缀。
 *
 * SAML 的断言消费端点由 IdP 用自动提交的表单 POST 过来，Content-Type 是
 * application/x-www-form-urlencoded —— 上面那条「必须是 JSON 或带 XHR 头」的
 * 判断会把正常登录也拒掉。这不是把防护摘掉：SAML 自己的 CSRF 防线是
 * RelayState + InResponseTo，而且断言必须验签才算数（见 ee/routes/sso-saml.ts）。
 */
/**
 * SCIM 端点用的 Content-Type 是 application/scim+json，过不了下面那条「必须是 JSON
 * 或带 XHR 头」的判断。摘掉是安全的：SCIM 走 Bearer API Key、完全不吃 Cookie，
 * 浏览器跨站发过来的请求带不上凭据，本来就不在 CSRF 的威胁模型里。
 */
const SKIP_PREFIXES = ['/api/alerts/webhook/', '/api/health', '/api/sso/saml/acs', '/api/scim/']

/**
 * CSRF 防护中间件（SPA 自定义头检查）
 *
 * 对所有状态变更请求（POST/PATCH/PUT/DELETE）检查：
 * - Content-Type 包含 application/json，或
 * - 携带 X-Requested-With: XMLHttpRequest 头
 *
 * 跳过 webhook 回调和健康检查路径。
 */
export const csrfProtection = () => {
  return async (c: Context, next: Next) => {
    const method = c.req.method.toUpperCase()

    // 仅对状态变更方法进行检查
    if (!STATE_CHANGING_METHODS.includes(method)) {
      return next()
    }

    // 跳过白名单路径
    const path = c.req.path
    if (SKIP_PREFIXES.some((prefix) => path.startsWith(prefix))) {
      return next()
    }

    const contentType = c.req.header('content-type') ?? ''
    const xRequestedWith = c.req.header('x-requested-with') ?? ''

    // 只看媒体类型本身：text/plain; a=application/json 是跨站表单也能发的「简单请求」
    const hasJsonContent = contentType.split(';')[0].trim().toLowerCase() === 'application/json'
    const hasXhr = xRequestedWith.toLowerCase() === 'xmlhttprequest'

    if (!hasJsonContent && !hasXhr) {
      return c.json(
        {
          success: false,
          error: {
            code: 'CSRF_ERROR',
            message: 'CSRF 验证失败',
          },
        },
        403
      )
    }

    return next()
  }
}
