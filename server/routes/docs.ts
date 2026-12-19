// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { Hono } from 'hono'
import type { AppEnv } from '../types'
import { TICKET_STATUSES } from '../services/ticket-state-machine'
import { HUMAN_CLOSURE_CODES } from '../domain/enums'
import { APP_VERSION } from '../lib/version'

export const docsRoutes = new Hono<AppEnv>()

// ========== OpenAPI 3.0 Spec ==========

const openApiSpec = {
  openapi: '3.0.3',
  info: {
    title: 'SignalDesk API',
    description: 'AI 原生安全运营工单平台 — SOC 团队智能工单管理、告警处理 API',
    version: APP_VERSION,
    contact: { name: 'SignalDesk Team' },
  },
  servers: [
    { url: '/api', description: 'Default API base path' },
  ],
  tags: [
    { name: 'Auth', description: '认证与会话管理' },
    { name: 'Tickets', description: '工单 CRUD 与状态管理' },
    { name: 'Alerts', description: '告警管理与 Webhook 接收' },
    { name: 'Dashboard', description: '仪表盘统计与趋势' },
    { name: 'Health', description: '健康检查' },
  ],
  paths: {
    // ========== Auth ==========
    '/auth/signin': {
      post: {
        tags: ['Auth'],
        summary: '用户登录',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['email', 'password'],
                properties: {
                  email: { type: 'string', format: 'email' },
                  password: { type: 'string', minLength: 1 },
                },
              },
            },
          },
        },
        responses: {
          200: { description: '登录成功，设置 httpOnly Cookie' },
          401: { description: '邮箱或密码错误' },
        },
      },
    },
    '/auth/signup': {
      post: {
        tags: ['Auth'],
        summary: '用户注册',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['email', 'password', 'name'],
                properties: {
                  email: { type: 'string', format: 'email' },
                  password: { type: 'string', minLength: 8 },
                  name: { type: 'string' },
                },
              },
            },
          },
        },
        responses: {
          201: { description: '注册成功' },
          409: { description: '邮箱已注册' },
        },
      },
    },
    '/auth/signout': {
      post: {
        tags: ['Auth'],
        summary: '退出登录',
        responses: {
          200: { description: '退出成功，清除 Cookie' },
        },
      },
    },
    '/auth/refresh': {
      post: {
        tags: ['Auth'],
        summary: '刷新 Access Token',
        description: '使用 Refresh Token Cookie 自动续期',
        responses: {
          200: { description: '刷新成功' },
          401: { description: 'Refresh Token 无效或过期' },
        },
      },
    },
    '/auth/me': {
      get: {
        tags: ['Auth'],
        summary: '获取当前用户信息',
        security: [{ cookieAuth: [] }],
        responses: {
          200: {
            description: '当前用户信息',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/UserInfo' },
              },
            },
          },
          401: { description: '未认证' },
        },
      },
    },
    '/auth/forgot-password': {
      post: {
        tags: ['Auth'],
        summary: '忘记密码 — 发送重置邮件',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['email'],
                properties: {
                  email: { type: 'string', format: 'email' },
                },
              },
            },
          },
        },
        responses: {
          200: { description: '已发送重置邮件（如邮箱存在）' },
        },
      },
    },
    '/auth/reset-password': {
      post: {
        tags: ['Auth'],
        summary: '重置密码',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['token', 'password'],
                properties: {
                  token: { type: 'string' },
                  password: { type: 'string', minLength: 8 },
                },
              },
            },
          },
        },
        responses: {
          200: { description: '密码重置成功' },
          400: { description: 'Token 无效或过期' },
        },
      },
    },

    // ========== Tickets ==========
    '/tickets': {
      get: {
        tags: ['Tickets'],
        summary: '工单列表',
        security: [{ cookieAuth: [] }],
        parameters: [
          { name: 'page', in: 'query', schema: { type: 'integer', default: 1 } },
          { name: 'limit', in: 'query', schema: { type: 'integer', default: 25 } },
          { name: 'status', in: 'query', schema: { type: 'string' }, description: '逗号分隔的状态过滤' },
          { name: 'priority', in: 'query', schema: { type: 'string' }, description: '逗号分隔的优先级过滤' },
          { name: 'assigneeId', in: 'query', schema: { type: 'string' } },
          { name: 'search', in: 'query', schema: { type: 'string' } },
          { name: 'sortBy', in: 'query', schema: { type: 'string', default: 'createdAt' } },
          { name: 'sortOrder', in: 'query', schema: { type: 'string', enum: ['asc', 'desc'], default: 'desc' } },
        ],
        responses: {
          200: {
            description: '分页工单列表',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean' },
                    data: {
                      type: 'object',
                      properties: {
                        items: { type: 'array', items: { $ref: '#/components/schemas/Ticket' } },
                        total: { type: 'integer' },
                        page: { type: 'integer' },
                        limit: { type: 'integer' },
                        totalPages: { type: 'integer' },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
      post: {
        tags: ['Tickets'],
        summary: '创建工单',
        security: [{ cookieAuth: [] }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/CreateTicket' },
            },
          },
        },
        responses: {
          201: { description: '工单创建成功' },
        },
      },
    },
    '/tickets/{id}': {
      get: {
        tags: ['Tickets'],
        summary: '工单详情',
        security: [{ cookieAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          200: { description: '工单详细信息' },
          404: { description: '工单不存在' },
        },
      },
      patch: {
        tags: ['Tickets'],
        summary: '更新工单',
        security: [{ cookieAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/UpdateTicket' },
            },
          },
        },
        responses: {
          200: { description: '更新成功' },
          404: { description: '工单不存在' },
        },
      },
      delete: {
        tags: ['Tickets'],
        summary: '删除工单（软删除）',
        security: [{ cookieAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          200: { description: '删除成功' },
          404: { description: '工单不存在' },
        },
      },
    },
    '/tickets/{id}/status': {
      patch: {
        tags: ['Tickets'],
        summary: '变更工单状态',
        security: [{ cookieAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['status'],
                properties: {
                  status: { type: 'string', enum: [...TICKET_STATUSES] },
                  reason: { type: 'string' },
                  closureCode: {
                    type: 'string',
                    enum: [...HUMAN_CLOSURE_CODES],
                    description: '结案码：status 为 RESOLVED / CLOSED 时必填（工单已有结案码时可省）',
                  },
                  closureNote: { type: 'string', maxLength: 2000 },
                },
              },
            },
          },
        },
        responses: {
          200: { description: '状态变更成功' },
          400: { description: '非法状态转换，或关单缺结案码' },
        },
      },
    },

    // ========== Alerts ==========
    '/alerts': {
      get: {
        tags: ['Alerts'],
        summary: '告警列表',
        security: [{ cookieAuth: [] }],
        parameters: [
          { name: 'page', in: 'query', schema: { type: 'integer', default: 1 } },
          { name: 'limit', in: 'query', schema: { type: 'integer', default: 25 } },
          { name: 'status', in: 'query', schema: { type: 'string' } },
          { name: 'severity', in: 'query', schema: { type: 'string' } },
          { name: 'sourcePlatform', in: 'query', schema: { type: 'string' } },
          { name: 'search', in: 'query', schema: { type: 'string' } },
        ],
        responses: {
          200: { description: '分页告警列表' },
        },
      },
    },
    '/alerts/{id}': {
      get: {
        tags: ['Alerts'],
        summary: '告警详情',
        security: [{ cookieAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          200: { description: '告警详细信息' },
          404: { description: '告警不存在' },
        },
      },
    },
    '/open/webhook/{configId}': {
      post: {
        tags: ['Alerts'],
        summary: 'Webhook 告警接收',
        description: '接收外部 SIEM/监控系统推送的告警（无需认证，使用签名验证）',
        parameters: [{ name: 'configId', in: 'path', required: true, schema: { type: 'string' } }],
        requestBody: {
          required: true,
          content: { 'application/json': { schema: { type: 'object' } } },
        },
        responses: {
          200: { description: '告警接收成功' },
          401: { description: '签名验证失败' },
        },
      },
    },

    // ========== Dashboard ==========
    '/dashboard/stats': {
      get: {
        tags: ['Dashboard'],
        summary: '仪表盘统计概览',
        security: [{ cookieAuth: [] }],
        responses: {
          200: { description: '工单/告警统计数据' },
        },
      },
    },
    '/dashboard/trends': {
      get: {
        tags: ['Dashboard'],
        summary: '趋势数据',
        security: [{ cookieAuth: [] }],
        parameters: [
          { name: 'days', in: 'query', schema: { type: 'integer', default: 7 } },
        ],
        responses: {
          200: { description: '按日分组的趋势数据' },
        },
      },
    },
    '/dashboard/reports': {
      get: {
        tags: ['Dashboard'],
        summary: '报表数据',
        security: [{ cookieAuth: [] }],
        responses: {
          200: { description: '报表统计数据' },
        },
      },
    },

    // ========== Health ==========
    '/health': {
      get: {
        tags: ['Health'],
        summary: '健康检查',
        responses: {
          200: {
            description: '服务运行正常',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    status: { type: 'string', example: 'ok' },
                    timestamp: { type: 'string', format: 'date-time' },
                  },
                },
              },
            },
          },
        },
      },
    },
    '/health/ready': {
      get: {
        tags: ['Health'],
        summary: '就绪检查（含数据库/Redis 连通性）',
        responses: {
          200: { description: '所有依赖就绪' },
          503: { description: '部分依赖不可用' },
        },
      },
    },
  },
  components: {
    securitySchemes: {
      cookieAuth: {
        type: 'apiKey',
        in: 'cookie',
        name: 'session',
        description: 'httpOnly JWT Cookie（登录后自动设置）',
      },
    },
    schemas: {
      UserInfo: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          email: { type: 'string', format: 'email' },
          name: { type: 'string' },
          role: { type: 'string' },
          tenantId: { type: 'string' },
        },
      },
      Ticket: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          ticketNumber: { type: 'string', example: 'TKT-202604-000001' },
          title: { type: 'string' },
          description: { type: 'string' },
          status: { type: 'string', enum: [...TICKET_STATUSES] },
          priority: { type: 'string', enum: ['P1', 'P2', 'P3', 'P4'] },
          source: { type: 'string', enum: ['SIEM', 'API', 'MANUAL', 'CUSTOMER'] },
          category: { type: 'string', nullable: true },
          tags: { type: 'array', items: { type: 'string' } },
          assigneeId: { type: 'string', nullable: true },
          createdAt: { type: 'string', format: 'date-time' },
          updatedAt: { type: 'string', format: 'date-time' },
        },
      },
      CreateTicket: {
        type: 'object',
        required: ['title', 'description', 'priority', 'source'],
        properties: {
          title: { type: 'string', minLength: 1, maxLength: 200 },
          description: { type: 'string', minLength: 1 },
          priority: { type: 'string', enum: ['P1', 'P2', 'P3', 'P4'] },
          source: { type: 'string', enum: ['SIEM', 'API', 'MANUAL', 'CUSTOMER'] },
          category: { type: 'string' },
          subcategory: { type: 'string' },
          tags: { type: 'array', items: { type: 'string' } },
          assigneeId: { type: 'string' },
        },
      },
      UpdateTicket: {
        type: 'object',
        properties: {
          title: { type: 'string', minLength: 1, maxLength: 200 },
          description: { type: 'string' },
          priority: { type: 'string', enum: ['P1', 'P2', 'P3', 'P4'] },
          category: { type: 'string' },
          tags: { type: 'array', items: { type: 'string' } },
          assigneeId: { type: 'string', nullable: true },
        },
      },
    },
  },
}

/**
 * GET /api/docs/openapi.json — 返回 OpenAPI 3.0 规范
 */
docsRoutes.get('/openapi.json', (c) => {
  return c.json(openApiSpec)
})

/**
 * Swagger UI 从 jsdelivr 拉取，版本与 SRI 都钉死：不锁版本等于让 CDN 上任意一次发布
 * 直接跑在本站页面里（CDN 被投毒或上游发了破坏性版本都会影响到这里）。
 * 升级时三个常量一起换，SRI 用 sha384 对文件字节算。
 * why 不加认证：只是接口说明，没有租户数据；接口本身仍要 auth()。
 */
const SWAGGER_UI_VERSION = '5.17.14'
const SWAGGER_UI_JS_SRI = 'sha384-wmyclcVGX/WhUkdkATwhaK1X1JtiNrr2EoYJ+diV3vj4v6OC5yCeSu+yW13SYJep'
const SWAGGER_UI_CSS_SRI = 'sha384-wxLW6kwyHktdDGr6Pv1zgm/VGJh99lfUbzSn6HNHBENZlCN7W602k9VkGdxuFvPn'

/**
 * GET /api/docs — Swagger UI 页面
 */
docsRoutes.get('/', (c) => {
  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>SignalDesk API Documentation</title>
  <link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/swagger-ui-dist@${SWAGGER_UI_VERSION}/swagger-ui.css" integrity="${SWAGGER_UI_CSS_SRI}" crossorigin="anonymous">
  <style>
    body { margin: 0; padding: 0; }
    .topbar { display: none; }
  </style>
</head>
<body>
  <div id="swagger-ui"></div>
  <script src="https://cdn.jsdelivr.net/npm/swagger-ui-dist@${SWAGGER_UI_VERSION}/swagger-ui-bundle.js" integrity="${SWAGGER_UI_JS_SRI}" crossorigin="anonymous"></script>
  <script>
    SwaggerUIBundle({
      url: '/api/docs/openapi.json',
      dom_id: '#swagger-ui',
      presets: [SwaggerUIBundle.presets.apis, SwaggerUIBundle.SwaggerUIStandalonePreset],
      layout: 'BaseLayout',
      deepLinking: true,
    })
  </script>
</body>
</html>`

  return c.html(html)
})
