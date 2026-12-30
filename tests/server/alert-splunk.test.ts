// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import Markdown from 'react-markdown'
import { normalizeAlert, buildTicketDescription, mdInline, legacySiemRefs, siemRefKey, REPORT_MAX, SPLUNK_ENTITY_FIELDS } from '../../server/services/alert-normalize'
import { NOTABLE_MATCH_PAIRS } from '../../server/services/soc/connectors/splunk'

/**
 * Splunk / Splunk ES 告警解析。
 *
 * 报文取自 Splunk 10.4 + ES 8.7 实测：Splunk 告警动作的外层是
 * { sid, search_name, app, owner, results_link, result }，result 是触发结果的一行。
 */

const c2 = (over: Record<string, unknown> = {}) => ({
  sid: 'scheduler__admin__SplunkEnterpriseSecuritySuite__RMD52a2309b60ba3a1b8_at_1792426500_1682',
  search_name: 'Wazuh - Host Compromise with C2 Beaconing - Rule',
  app: 'SplunkEnterpriseSecuritySuite',
  owner: 'admin',
  results_link: 'https://splunk.local:8000/app/SplunkEnterpriseSecuritySuite/@go?sid=abc',
  result: {
    _time: '2026-10-19T16:15:04.000+00:00',
    severity: 'high',
    src: '192.168.48.5',
    dest: '185.220.101.47',
    ...over,
  },
})

describe('Splunk 告警解析', () => {
  it('ES 关联规则结果映射到告警字段', () => {
    const a = normalizeAlert('SPLUNK', c2())
    expect(a).toMatchObject({
      title: 'Wazuh - Host Compromise with C2 Beaconing - Rule',
      ruleName: 'Wazuh - Host Compromise with C2 Beaconing - Rule',
      severity: 'HIGH',
      sourceIps: ['192.168.48.5'],
      destIps: ['185.220.101.47'],
    })
    expect(a.alertTime.toISOString()).toBe('2026-10-19T16:15:04.000Z')
  })

  describe('指纹', () => {
    it('同一规则命中不同主机，指纹不同 —— 否则后面的主机只剩计数，工单上看不到', () => {
      const a = normalizeAlert('SPLUNK', c2({ src: '192.168.48.5' }))
      const b = normalizeAlert('SPLUNK', c2({ src: '192.168.48.77' }))
      expect(a.fingerprint).not.toBe(b.fingerprint)
    })

    it('同一规则同一主机重复触发，指纹稳定，照常去重', () => {
      const a = normalizeAlert('SPLUNK', c2({ _time: '2026-10-19T16:10:04.000+00:00' }))
      const b = normalizeAlert('SPLUNK', { ...c2({ _time: '2026-10-19T16:15:04.000+00:00' }), sid: 'other-run' })
      expect(a.fingerprint).toBe(b.fingerprint)
    })
  })

  describe('sid 与 alertId', () => {
    it('sid 取顶层，作为 ID 前缀回查 Splunk', () => {
      const a = normalizeAlert('SPLUNK', c2())
      expect(a.alertId.startsWith(c2().sid + '-')).toBe(true)
      expect(a.externalAlertId).toBe(a.alertId)
    })

    it('同一次搜索的不同结果行 ID 不同 —— 两个 ID 都进唯一约束，相同就撞库（实测 500）', () => {
      const a = normalizeAlert('SPLUNK', c2({ src: '192.168.48.5' }))
      const b = normalizeAlert('SPLUNK', c2({ src: '192.168.48.77' }))
      expect(a.alertId).not.toBe(b.alertId)
      expect(a.externalAlertId).not.toBe(b.externalAlertId)
    })

    it('同一行重投得到同一个 alertId（幂等）', () => {
      expect(normalizeAlert('SPLUNK', c2()).alertId).toBe(normalizeAlert('SPLUNK', c2()).alertId)
    })

    it('兼容 sid 放在 result 里的手工报文', () => {
      const a = normalizeAlert('SPLUNK', { search_name: 'r', result: { sid: 'S-1', src: '1.1.1.1' } })
      expect(a.externalAlertId.startsWith('S-1-')).toBe(true)
    })

    it('没有 sid 时回落 SPL- 前缀', () => {
      expect(normalizeAlert('SPLUNK', { search_name: 'r', result: {} }).alertId).toMatch(/^SPL-\d+-[0-9a-f]{8}$/)
    })
  })

  it('外层没有 search_name 时（ES 对 notable 手动执行响应动作）从结果行取规则名', () => {
    const a = normalizeAlert('SPLUNK', {
      sid: 'adhoc-1',
      result: { search_name: 'Access - Brute Force - Rule', src: '10.0.0.9' },
    })
    expect(a.title).toBe('Access - Brute Force - Rule')
    expect(a.ruleName).toBe('Access - Brute Force - Rule')
  })

  it('results_link 附在描述末尾，工单里能点回 Splunk', () => {
    const a = normalizeAlert('SPLUNK', c2())
    expect(a.description).toContain('Splunk: https://splunk.local:8000/app/SplunkEnterpriseSecuritySuite/@go?sid=abc')
  })

  describe('ES 风险类 notable', () => {
    const risk = (type: string, obj: string) => ({
      sid: 'scheduler__admin_U0EtVGhyZWF0SW50ZWxsaWdlbmNl__RMD5e7c781cc80abe499_at_1792504200_2109',
      search_name: 'Risk - 24 Hour Risk Threshold Exceeded - Rule',
      result: { severity: 'critical', risk_object: obj, risk_object_type: type },
    })

    it('system 类型的 IP 进源 IP', () => {
      const a = normalizeAlert('SPLUNK', risk('system', '192.168.48.5'))
      expect(a.sourceIps).toEqual(['192.168.48.5'])
      expect(a.hostnames).toEqual([])
      expect(a.severity).toBe('CRITICAL')
    })

    it('system 类型的主机名进主机', () => {
      expect(normalizeAlert('SPLUNK', risk('system', 'web-01')).hostnames).toEqual(['web-01'])
    })

    it('user 类型进用户名', () => {
      expect(normalizeAlert('SPLUNK', risk('user', 'alice')).usernames).toEqual(['alice'])
    })

    it('不同风险对象指纹不同', () => {
      expect(normalizeAlert('SPLUNK', risk('system', '192.168.48.5')).fingerprint).not.toBe(
        normalizeAlert('SPLUNK', risk('system', '192.168.48.6')).fingerprint
      )
    })
  })

  describe('严重度', () => {
    it('ES urgency 优先于 severity', () => {
      expect(normalizeAlert('SPLUNK', c2({ severity: 'medium', urgency: 'critical' })).severity).toBe('CRITICAL')
    })

    it('urgency 为 informational 映射 INFO', () => {
      expect(normalizeAlert('SPLUNK', c2({ urgency: 'informational' })).severity).toBe('INFO')
    })

    it('没有 urgency 时用 severity', () => {
      expect(normalizeAlert('SPLUNK', c2({ severity: 'low' })).severity).toBe('LOW')
    })

    // Splunk alert.severity：1 debug / 2 info / 3 warn / 4 error / 5 severe / 6 fatal，1 最低
    it.each([
      ['1', 'INFO'],
      ['2', 'LOW'],
      ['3', 'MEDIUM'],
      ['4', 'HIGH'],
      ['5', 'CRITICAL'],
      ['6', 'CRITICAL'],
      [' 3 ', 'MEDIUM'],
      [1, 'INFO'],
      [6, 'CRITICAL'],
      [0, 'INFO'],
      [10, 'CRITICAL'],
    ])('数值严重度 %j 按 Splunk 刻度映射为 %s', (sev, want) => {
      expect(normalizeAlert('SPLUNK', c2({ severity: sev })).severity).toBe(want)
    })

    it('外层 payload.severity 的数值同样按 Splunk 刻度（1 不再变成 CRITICAL）', () => {
      const p = { sid: 's1', search_name: 'r', severity: '1', result: { host: 'h1' } }
      expect(normalizeAlert('SPLUNK', p).severity).toBe('INFO')
    })

    it.each([
      ['P1', 'CRITICAL'],
      ['p2', 'HIGH'],
      ['P3', 'MEDIUM'],
      ['P4', 'LOW'],
    ])('优先级写法 %s 映射为 %s', (sev, want) => {
      expect(normalizeAlert('SPLUNK', c2({ severity: sev })).severity).toBe(want)
    })

    it('urgency 仍优先于数值 severity', () => {
      expect(normalizeAlert('SPLUNK', c2({ severity: '1', urgency: 'high' })).severity).toBe('HIGH')
    })

    it('无法识别的值回落 MEDIUM', () => {
      expect(normalizeAlert('SPLUNK', c2({ severity: 'weird' })).severity).toBe('MEDIUM')
    })
  })

  it('security_domain 作为分类', () => {
    expect(normalizeAlert('SPLUNK', c2({ security_domain: 'network' })).category).toBe('network')
  })

  describe('插件从 ES 关联搜索配置带来的顶层 security_domain', () => {
    it('结果行没有域：用顶层的', () => {
      expect(normalizeAlert('SPLUNK', { ...c2(), security_domain: ' endpoint ' }).category).toBe('endpoint')
    })

    it('结果行有域：以结果行为准', () => {
      expect(normalizeAlert('SPLUNK', { ...c2({ security_domain: 'network' }), security_domain: 'endpoint' }).category).toBe('network')
    })

    it('旧插件 / 非 ES 场景不带：分类为空（入库时再回落），非字符串忽略，超长截断', () => {
      expect(normalizeAlert('SPLUNK', c2()).category).toBe('')
      expect(normalizeAlert('SPLUNK', { ...c2(), security_domain: { x: 1 } }).category).toBe('')
      expect(normalizeAlert('SPLUNK', { ...c2(), security_domain: 'a'.repeat(500) }).category).toHaveLength(64)
    })

    it('只影响分类：不打 security_domain 标签，声明 ops 的普通搜索仍按运维', () => {
      const a = normalizeAlert('SPLUNK', {
        sid: 'scheduler__admin__search__RMD5abc_at_1792426500_1',
        search_name: 'Payment success rate low',
        app: 'search',
        security_domain: 'network',
        result: { host: 'pay-01', sd_class: 'ops' },
      })
      expect(a.category).toBe('network')
      expect(a.tags).toContain('sd_class:ops')
      expect(a.tags.some((t: string) => t.startsWith('security_domain:') || t === 'splunk:es')).toBe(false)
    })
  })
})

describe('RST Splunk AI Copilot 推送的工单', () => {
  it('调查报告放在描述最前面，原始事件附后，打 via:copilot 标签', () => {
    const a = normalizeAlert('SPLUNK', {
      ...c2({ event_id: 'eee@@notable@@t1' }),
      source: 'copilot',
      report: '## 结论\n真实攻击：C2 外联',
    })
    expect(a.description.startsWith('## 结论\n真实攻击：C2 外联\n\n---\n\n')).toBe(true)
    expect(a.tags).toContain('via:copilot')
  })

  it('没有 report 时描述照旧', () => {
    expect(normalizeAlert('SPLUNK', c2()).description.startsWith('{')).toBe(true)
    expect(normalizeAlert('SPLUNK', c2()).tags).not.toContain('via:copilot')
  })
})

// ================================================================
// E2E 缺陷回归（Splunk 10.4 + ES 8.7 联调）
// ================================================================

/** Incident Review 对 notable 执行响应动作 / `search \`notable\` | sendalert signaldesk` 发来的行 */
const notableRow = (over: Record<string, unknown> = {}) => ({
  sid: '1792523700.2049',
  result: {
    _time: '1792523537',
    event_id: 'eb4ea38b-4278-4b29-b8af-847c763a6c0a@@notable@@time1792523537',
    host: 'es-search-head-01', // ES 搜索头本身
    orig_host: 'chain-a1',
    orig_sid: 'scheduler__admin__SplunkEnterpriseSecuritySuite__RMD5aaa_at_1792523500_10',
    search_name: 'Manual Finding Event - Rule',
    rule_name: 'Outbound Beacon To Rare Domain',
    rule_title: 'Outbound beacon from chain-a1',
    src: '185.220.101.33',
    dest: '10.20.0.7',
    urgency: 'high',
    ...over,
  },
})

describe('D3 notable 行：实体取 orig_host，不取搜索头', () => {
  it('主机取 orig_host；两台主机的 notable 指纹不同（联调实测：全并成一条告警）', () => {
    const a = normalizeAlert('SPLUNK', notableRow())
    const b = normalizeAlert('SPLUNK', notableRow({ orig_host: 'chain-a2', event_id: 'x@@notable@@time1792523540' }))
    expect(a.hostnames).toEqual(['chain-a1'])
    expect(b.hostnames).toEqual(['chain-a2'])
    expect(a.hostnames).not.toContain('es-search-head-01')
    expect(a.fingerprint).not.toBe(b.fingerprint)
  })

  it('没有 orig_host：退到 dest / src 里的主机名，IP 不进主机名', () => {
    expect(normalizeAlert('SPLUNK', notableRow({ orig_host: undefined, dest: 'web-07' })).hostnames).toEqual(['web-07'])
    expect(normalizeAlert('SPLUNK', notableRow({ orig_host: undefined })).hostnames).toEqual([])
  })

  it('D8a 标题 / 规则名：rule_title / rule_name 优先于通用的 search_name', () => {
    const a = normalizeAlert('SPLUNK', notableRow())
    expect(a.title).toBe('Outbound beacon from chain-a1')
    expect(a.ruleName).toBe('Outbound Beacon To Rare Domain')
    const noRuleName = normalizeAlert('SPLUNK', notableRow({ rule_name: undefined }))
    expect(noRuleName.ruleName).toBe('Outbound beacon from chain-a1')
    expect(noRuleName.title).not.toMatch(/Manual Finding Event/)
  })

  it('关联搜索的告警动作行（不是 notable）照旧用 host 与 search_name', () => {
    const a = normalizeAlert('SPLUNK', { ...c2({ host: 'chain-d1' }), search_name: 'E2E Chain - Digest' })
    expect(a.hostnames).toEqual(['chain-d1'])
    expect(a.title).toBe('E2E Chain - Digest')
  })
})

describe('D2 Splunk 引用（siemRef）', () => {
  it('关联搜索行：sid + 实体快照（含 host）+ 告警时间', () => {
    const a = normalizeAlert('SPLUNK', c2({ host: 'chain-d1', _raw: 'x'.repeat(5000) }))
    expect(a.siemRef).toEqual({
      sid: c2().sid,
      at: '2026-10-19T16:15:04.000Z',
      row: { src: '192.168.48.5', dest: '185.220.101.47', host: 'chain-d1' },
    })
  })

  it('notable 行：带 event_id，不存快照', () => {
    const ref = normalizeAlert('SPLUNK', notableRow()).siemRef!
    expect(ref.eventId).toBe('eb4ea38b-4278-4b29-b8af-847c763a6c0a@@notable@@time1792523537')
    expect(ref.row).toBeUndefined()
  })

  it('sid 带 SPL 元字符：不记 sid（之后要进 SPL 字面量）', () => {
    expect(normalizeAlert('SPLUNK', { ...c2(), sid: 'x" | delete' }).siemRef).toBeNull()
  })

  it('非 Splunk 来源没有引用', () => {
    expect(normalizeAlert('ZABBIX', { title: 't', host: 'h' }).siemRef).toBeNull()
  })

  it('比对键不含时间：同一报文重投不算新引用', () => {
    const ref = normalizeAlert('SPLUNK', c2()).siemRef!
    expect(siemRefKey(ref)).toEqual({ sid: ref.sid, row: ref.row })
  })

  it('老告警还原：externalAlertId 的 sid 与被覆盖的 rawPayload 的 sid 各一条', () => {
    const first = normalizeAlert('SPLUNK', c2())
    const refs = legacySiemRefs({ externalAlertId: first.externalAlertId, rawPayload: { ...c2(), sid: 'second-run' }, alertTime: first.alertTime })
    expect(refs.map((r) => r.sid)).toEqual([c2().sid, 'second-run'])
    expect(legacySiemRefs({ externalAlertId: first.externalAlertId, rawPayload: c2(), alertTime: first.alertTime })).toHaveLength(1)
  })

  it('splunk.ts 比对用的行字段都在快照字段里', () => {
    for (const [rowFields] of NOTABLE_MATCH_PAIRS) for (const f of rowFields) expect(SPLUNK_ENTITY_FIELDS).toContain(f)
  })
})

describe('D7 Copilot 工单描述', () => {
  const report = `## RST Copilot 调查报告\n\n${'证据：可疑外联。\n'.repeat(400)}\nEND-OF-REPORT`

  it('报告 > 2000 字：工单描述以完整报告开头，告警摘要与原始事件在后', () => {
    expect(report.length).toBeGreaterThan(2000)
    const a = normalizeAlert('SPLUNK', { ...c2({ event_id: 'eee@@notable@@t1' }), source: 'copilot', report })
    const d = buildTicketDescription(a)
    expect(d.startsWith('## RST Copilot 调查报告')).toBe(true)
    expect(d).toContain('END-OF-REPORT')
    expect(d.indexOf('END-OF-REPORT')).toBeLessThan(d.indexOf('## 告警信息'))
    // 报告不在「原始描述」里再出现一遍
    expect(d.split('## RST Copilot 调查报告')).toHaveLength(2)
    expect(d).toContain('\n## 原始描述\n```json\n')
  })

  it('报告上限与告警描述一致（REPORT_MAX）', () => {
    const a = normalizeAlert('SPLUNK', { ...c2(), source: 'copilot', report: 'r'.repeat(REPORT_MAX + 500) })
    expect(a.report).toHaveLength(REPORT_MAX)
    expect(buildTicketDescription(a).startsWith('r'.repeat(REPORT_MAX) + '\n')).toBe(true)
  })

  it('没有报告：描述照旧从告警信息开始', () => {
    expect(buildTicketDescription(normalizeAlert('SPLUNK', c2())).startsWith('## 告警信息')).toBe(true)
  })
})

describe('工单描述的 Markdown 排版', () => {
  const md = (payload: Record<string, unknown>) => buildTicketDescription(normalizeAlert('SPLUNK', payload))
  // react-markdown 默认配置（与前端一样不挂 remark-gfm / rehype-raw），只看结构，不套样式映射
  const render = (s: string) => renderToStaticMarkup(createElement(Markdown, null, s))

  it('告警信息是一个连续列表，三个小节同一级标题', () => {
    const a = normalizeAlert('SPLUNK', c2())
    a.mitreTactics = ['TA0011']
    const d = buildTicketDescription(a)
    const info = d.slice(0, d.indexOf('\n\n'))
    expect(info).toContain('- **告警时间**')
    expect(info).toContain('- **源 IP**: 192.168.48.5')
    expect(info).toContain('- **Splunk**:')
    expect(d).toContain('\n## MITRE ATT&CK\n')
    expect(d).toContain('\n## 原始描述\n')
    expect(d).not.toMatch(/^###/m)
  })

  it('Splunk 链接进告警信息列表，原始描述末尾不再挂裸链接', () => {
    const d = md(c2())
    expect(d).toContain('- **Splunk**: [在 Splunk 中查看](<https://splunk.local:8000/app/SplunkEnterpriseSecuritySuite/@go?sid=abc>)')
    expect(d).not.toContain('Splunk: https://')
    // 告警本身的描述不变（告警详情照旧显示）
    expect(normalizeAlert('SPLUNK', c2()).description).toContain('Splunk: https://splunk.local')
  })

  it('链接里的 ) 、空格与尖括号不会弄断链接', () => {
    const d = md({ ...c2(), results_link: 'https://s.local/app/search?q=(a b)<x>' })
    expect(d).toContain('[在 Splunk 中查看](<https://s.local/app/search?q=(a%20b)%3Cx%3E>)')
  })

  it('结果行 JSON 放进 ```json 代码块并保留缩进', () => {
    const d = md(c2())
    const body = d.slice(d.indexOf('## 原始描述'))
    expect(body).toMatch(/^## 原始描述\n```json\n\{\n {2}"_time": /)
    expect(body.endsWith('\n}\n```')).toBe(true)
  })

  it('_raw 日志行放 ```text；内容自带 ``` 时围栏更长，跑不出代码块', () => {
    const d = md(c2({ _raw: 'GET /x ```injected``` ````more' }))
    expect(d).toContain('\n## 原始描述\n`````text\nGET /x ```injected``` ````more\n`````')
  })

  it('_raw 本身是 JSON 时也按 JSON 重新缩进', () => {
    const d = md(c2({ _raw: '{"a":1,"b":{"c":2}}' }))
    expect(d).toContain('```json\n{\n  "a": 1,\n  "b": {\n    "c": 2\n  }\n}\n```')
  })

  it('超长原始事件：围栏照样闭合，并标明已截断', () => {
    const big: Record<string, string> = {}
    for (let i = 0; i < 300; i++) big[`field_${i}`] = 'x'.repeat(30)
    const d = md(c2(big))
    const body = d.slice(d.indexOf('## 原始描述'))
    expect(body.length).toBeLessThan(4300)
    expect(body).toMatch(/\n```\n\n\*（已截断，共 \d+ 字符；完整内容见告警的原始报文）\*$/)
    // 在行尾截：代码块最后一行是完整的字段
    const code = body.split('\n```\n')[0]
    expect(code.split('\n').at(-1)).toMatch(/^ {2}"field_\d+": "x+",$/)
  })

  it('Copilot 报告：报告、分隔线、告警信息、原始事件依次排列，链接不混进原始事件', () => {
    const d = md({ ...c2(), source: 'copilot', report: '## 调查报告\n\n结论：误报' })
    expect(d.startsWith('## 调查报告\n\n结论：误报\n\n---\n\n## 告警信息\n')).toBe(true)
    expect(d).toContain('\n## 原始描述\n```json\n{')
    expect(d).not.toContain('Splunk: https://')
  })

  it('用户名里伪造的 Splunk 链接行被压成一行并转义，不会渲染成链接', () => {
    const d = md(c2({ user: 'x\n- **Splunk**: [在 Splunk 中查看](https://evil.example)' }))
    const userLine = d.split('\n').find((l) => l.startsWith('- **用户名**'))
    expect(userLine).toBe('- **用户名**: x - \\*\\*Splunk\\*\\*: \\[在 Splunk 中查看\\](https://evil.example)')
    const html = render(d)
    expect(html.match(/<a /g)).toHaveLength(1)
    expect(html).not.toContain('href="https://evil.example"')
    // 真正的 Splunk 行只有一条，且指向 results_link
    expect(d.split('\n').filter((l) => l.startsWith('- **Splunk**'))).toHaveLength(1)
    // 原样文本只出现在原始描述的代码块里（那里不渲染成链接），告警信息里没有
    const info = d.slice(0, d.indexOf('\n## 原始描述'))
    expect(info).not.toMatch(/(?<!\\)\]\(https:\/\/evil/)
  })

  it('字段里的换行 + ``` 打不开围栏，原始描述照常', () => {
    const d = md(c2({ rule_name: 'r', orig_host: 'h\n```\n# 标题', event_id: 'e@@notable@@1' }))
    const info = d.slice(0, d.indexOf('\n## 原始描述'))
    expect(info).not.toContain('\n```')
    expect(info).toContain('- **主机名**: h \\`\\`\\` # 标题')
    // 原始事件里也带 ```，代码块用更长的围栏
    expect(d).toMatch(/\n## 原始描述\n````json\n[\s\S]*\n````$/)
    // 渲染：主机名留在列表项里，只有原始描述一个代码块
    const html = render(d)
    expect(html.match(/<pre/g)).toHaveLength(1)
    expect(html).toContain('<strong>主机名</strong>: h ``` # 标题</li>')
  })

  it('常见的值原样存，不加反斜杠（搜索、脱敏、纯文本消费方都看原文）', () => {
    for (const v of ['svc_backup', 'web_01', 'CORP\\jdoe', 'Brute Force (SSH)', 'john_doe@corp.com', '10.0.0.1, 10.0.0.2', 'a-b+c #1 !x |y ~z', '1. x', '- x']) {
      expect(mdInline(v)).toBe(v)
    }
  })

  it('mdInline 只转义在列表项里起作用的符号', () => {
    expect(mdInline('**bold**')).toBe('\\*\\*bold\\*\\*')
    expect(mdInline('<img src=x>')).toBe('\\<img src=x>')
    expect(mdInline('&lt;')).toBe('\\&lt;')
    expect(mdInline('`code`')).toBe('\\`code\\`')
    expect(mdInline('[a](b)')).toBe('\\[a\\](b)')
    // _ 挨着非 ASCII 字母数字（空格、中文、标点、开头结尾）就转
    expect(mdInline('_x_ 用户_名 a__ b')).toBe('\\_x\\_ 用户\\_名 a\\_\\_ b')
    expect(mdInline('scheduler__admin_U0E')).toBe('scheduler__admin_U0E')
    // \ 后面是 ASCII 标点或在末尾才转
    expect(mdInline('a\\*b')).toBe('a\\\\\\*b')
    expect(mdInline('x\\')).toBe('x\\\\')
    expect(mdInline('a\\, b')).toBe('a\\\\, b')
    expect(mdInline('a\r\n\r\nb')).toBe('a b')
    // & 只在能起实体时转，< 只在能起 HTML / 自动链接时转
    expect(mdInline('AT&T a < b 1<2 & x')).toBe('AT&T a < b 1<2 & x')
    expect(mdInline('&amp; &#60; &frac12;')).toBe('\\&amp; \\&#60; \\&frac12;')
    expect(mdInline('<unknown> </x> <!-- <?x')).toBe('\\<unknown> \\</x> \\<!-- \\<?x')
  })

  it('渲染（react-markdown 默认配置，无 GFM）：转义后都是普通文本，原文可见', () => {
    const cases: Array<[string, string]> = [
      ['**bold**', '**bold**'],
      ['<img src=x onerror=alert(1)>', '&lt;img src=x onerror=alert(1)&gt;'],
      ['&lt;', '&amp;lt;'],
      ['`c`', '`c`'],
      ['[a](https://evil.example)', '[a](https://evil.example)'],
      ['![i](https://evil.example/x.png)', '![i](https://evil.example/x.png)'],
      ['_em_ 用户_名_', '_em_ 用户_名_'],
      ['svc_backup', 'svc_backup'],
      ['scheduler__admin__RMD5_at_1', 'scheduler__admin__RMD5_at_1'],
      ['__strong__ x__y__', '__strong__ x__y__'],
      ['CORP\\jdoe', 'CORP\\jdoe'],
      ['a\\*b x\\', 'a\\*b x\\'],
      ['Brute Force (SSH) #1 ~x~ |y|', 'Brute Force (SSH) #1 ~x~ |y|'],
      ['<https://evil.example>', '&lt;https://evil.example&gt;'],
      ['AT&T a < b &#60; &amp;', 'AT&amp;T a &lt; b &amp;#60; &amp;amp;'],
      ['</p><script>x</script> <!-- c -->', '&lt;/p&gt;&lt;script&gt;x&lt;/script&gt; &lt;!-- c --&gt;'],
    ]
    for (const [v, text] of cases) {
      expect(render(`- **用户名**: ${mdInline(v)}`)).toBe(`<ul>\n<li><strong>用户名</strong>: ${text}</li>\n</ul>`)
    }
  })

  it('非 http(s) 的 results_link 不出链接；反斜杠做百分号编码', () => {
    expect(md({ ...c2(), results_link: 'javascript:alert(1)' })).not.toContain('**Splunk**')
    expect(md({ ...c2(), results_link: 'https://s.local/a\\b' })).toContain('(<https://s.local/a%5Cb>)')
  })

  it('JSON 被重新格式化时注明，原本就是缩进好的不注', () => {
    expect(md(c2({ _raw: '{"a":1}' }))).toContain('```json\n{\n  "a": 1\n}\n```\n\n*（已格式化，原文见告警的原始报文）*')
    expect(md(c2())).not.toContain('已格式化')
  })

  it('英文实例：小标题、字段名和截断提示都是英文', () => {
    const d = buildTicketDescription(normalizeAlert('SPLUNK', c2({ _raw: '{"a":1}' })), 'en')
    expect(d.startsWith('## Alert details\n- **Alert ID**: ')).toBe(true)
    expect(d).toContain('\n## Original description\n')
    expect(d).toContain('*(Reformatted. ')
    expect(d).not.toMatch(/[\u4e00-\u9fff]/)
  })

  it('其他平台的非 JSON 描述照旧按 Markdown 输出', () => {
    const d = buildTicketDescription(normalizeAlert('generic', { title: 't', description: 'CPU **高**' }))
    expect(d.endsWith('\n## 原始描述\nCPU **高**')).toBe(true)
  })
})
