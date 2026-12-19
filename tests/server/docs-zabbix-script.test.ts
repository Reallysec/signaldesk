// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * 文档里的 Zabbix Media Type 脚本是客户照抄的代码：拿出来真跑一遍。
 * SignalDesk 新告警回 201、重复告警去重回 200，脚本必须都当成功；只认 200 时
 * Zabbix 会把每条新告警标成失败并重试（E2E D6）。
 */
const DOCS = ['docs/alert-ingestion.md', 'docs-site/content/docs/usage/alert-ingestion.mdx']

function zabbixScript(path: string): string {
  const text = readFileSync(join(process.cwd(), path), 'utf8')
  const m = /```javascript\r?\n(\/\/ Zabbix → SignalDesk[\s\S]*?)```/.exec(text)
  if (!m) throw new Error(`${path} 里找不到 Zabbix 脚本`)
  return m[1]
}

function run(script: string, status: number): { ok: boolean; error?: unknown } {
  class HttpRequest {
    addHeader() {}
    post() {
      return '{"success":true}'
    }
    getStatus() {
      return status
    }
  }
  const value = JSON.stringify({ token: 't', url: 'https://sd', eventId: '1', eventName: 'e', eventSeverity: 'High' })
  try {
    // Zabbix 把脚本当函数体执行，value 是参数
    new Function('value', 'HttpRequest', script)(value, HttpRequest)
    return { ok: true }
  } catch (error) {
    return { ok: false, error }
  }
}

describe.each(DOCS)('Zabbix 脚本（%s）', (path) => {
  const script = zabbixScript(path)

  it.each([200, 201])('HTTP %i 视为成功', (status) => {
    expect(run(script, status).ok).toBe(true)
  })

  it.each([400, 401, 429, 500])('HTTP %i 抛错让 Zabbix 重试', (status) => {
    const r = run(script, status)
    expect(r.ok).toBe(false)
    expect(String(r.error)).toContain(String(status))
  })
})
