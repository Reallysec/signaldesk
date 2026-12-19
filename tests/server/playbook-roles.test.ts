// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * 静态守卫：剧本的写路由必须挂角色门禁（审计 #9：此前任何登录用户可写）。
 * 只看源码，不起 Hono：requireRoles 本身由 require-roles.test.ts 覆盖。
 */
const src = readFileSync(join(process.cwd(), 'server/routes/playbooks.ts'), 'utf-8')

describe('playbooks 写路由角色门禁', () => {
  it('post / patch / delete 都带 writeOnly', () => {
    for (const line of [
      "playbookRoutes.post('/', writeOnly,",
      "playbookRoutes.patch('/:id', writeOnly,",
      "playbookRoutes.delete('/:id', writeOnly,",
    ]) {
      expect(src).toContain(line)
    }
  })

  it('写角色不含 L1 与报单人', () => {
    const m = src.match(/PLAYBOOK_WRITE_ROLES = \[([^\]]+)\]/)
    expect(m).not.toBeNull()
    expect(m![1]).not.toMatch(/L1_ANALYST|CUSTOMER_USER/)
    expect(m![1]).toMatch(/OPS_ADMIN/)
  })

  it('读路由与 use 计数不挂门禁（L1 要照着剧本执行）', () => {
    expect(src).toContain("playbookRoutes.get('/', async")
    expect(src).toContain("playbookRoutes.post('/:id/use', async")
  })
})
