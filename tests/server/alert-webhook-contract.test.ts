// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect, vi } from 'vitest'
import { buildTicketDescription, normalizeAlert } from '../../server/services/alert-normalize'

/**
 * 通用格式告警上报的**对外契约**。
 *
 * why 用例守着：`POST /api/alerts/webhook/:provider` 对未知 provider 走 normalizeAlert
 * 的 default 分支，这是所有非 SIEM 采集层（Zabbix media type、动环网关转发、客户自研
 * 脚本）唯一的接入方式。契约破了没有运行期症状 —— webhook 照样返 200，只是标题变成
 * "Alert"、严重度全落 MEDIUM、指纹变了导致去重失效，看板上一堆无法归并的垃圾告警。
 * 等有人发现，中间丢的告警已经补不回来了。
 *
 * 改这里的任何一条 = 破坏已部署客户的采集层，必须同步改 docs/alert-ingestion.md
 * 并通知解决方案侧。
 */

describe('通用格式告警契约', () => {
  // 未知 provider 必须落 default 分支 —— 采集层不会去改 SignalDesk 的枚举
  const P = 'ZABBIX'

  describe('字段映射', () => {
    it('规范名与别名都收，别名是为了让采集层少写转换', () => {
      const full = normalizeAlert(P, {
        alertId: 'A-1',
        externalAlertId: 'EXT-1',
        title: '机房 A 温度越限',
        description: '冷通道 3 号点位 38.2℃',
        severity: 'HIGH',
        fingerprint: 'fp-custom',
        sourceIps: ['10.0.0.1'],
        destIps: ['10.0.0.2'],
        usernames: ['ops'],
        hostnames: ['crac-a-03'],
        ruleName: '冷通道温度 > 35',
        tags: ['hvac', 'roomA'],
        category: '暖通',
        alertTime: '2026-09-07T10:00:00Z',
      })

      expect(full).toMatchObject({
        provider: P,
        alertId: 'A-1',
        externalAlertId: 'EXT-1',
        title: '机房 A 温度越限',
        description: '冷通道 3 号点位 38.2℃',
        severity: 'HIGH',
        fingerprint: 'fp-custom',
        sourceIps: ['10.0.0.1'],
        destIps: ['10.0.0.2'],
        usernames: ['ops'],
        hostnames: ['crac-a-03'],
        ruleName: '冷通道温度 > 35',
        // 未登记的 provider 额外记一个 source:<原名> 标签（库里 sourcePlatform 只能是 OTHER）
        tags: ['hvac', 'roomA', 'source:zabbix'],
        category: '暖通',
      })
      expect(full.alertTime.toISOString()).toBe('2026-09-07T10:00:00.000Z')

      // 别名走另一组键，落到同样的字段
      const alias = normalizeAlert(P, {
        id: 'A-1',
        name: '机房 A 温度越限',
        message: '冷通道 3 号点位 38.2℃',
        priority: 'HIGH',
        src_ip: '10.0.0.1',
        dest_ip: '10.0.0.2',
        user: 'ops',
        host: 'crac-a-03',
        rule_name: '冷通道温度 > 35',
        timestamp: '2026-09-07T10:00:00Z',
      })
      expect(alias).toMatchObject({
        alertId: 'A-1',
        title: '机房 A 温度越限',
        description: '冷通道 3 号点位 38.2℃',
        severity: 'HIGH',
        sourceIps: ['10.0.0.1'],
        destIps: ['10.0.0.2'],
        usernames: ['ops'],
        hostnames: ['crac-a-03'],
        ruleName: '冷通道温度 > 35',
      })
    })

    it('标量与数组都收 —— 采集层单主机时不必包一层数组', () => {
      expect(normalizeAlert(P, { host: 'ups-01' }).hostnames).toEqual(['ups-01'])
      expect(normalizeAlert(P, { hostnames: ['ups-01', 'ups-02'] }).hostnames).toEqual([
        'ups-01',
        'ups-02',
      ])
      // 空值不产生 [''] —— 否则 deriveCorrelation 会把空串当主实体
      expect(normalizeAlert(P, { host: '' }).hostnames).toEqual([])
    })
  })

  describe('严重度', () => {
    // 采集层按这张表填，改了会让所有客户的工单优先级整体漂
    it.each([
      ['CRITICAL', 'CRITICAL'],
      ['FATAL', 'CRITICAL'],
      ['EMERGENCY', 'CRITICAL'],
      ['HIGH', 'HIGH'],
      ['ERROR', 'HIGH'],
      ['MAJOR', 'HIGH'],
      ['WARNING', 'MEDIUM'],
      ['MODERATE', 'MEDIUM'],
      ['LOW', 'LOW'],
      ['MINOR', 'LOW'],
      ['INFO', 'INFO'],
      ['INFORMATIONAL', 'INFO'],
      // 数字是 syslog 风格：1 最严重、5 最轻。
      // 注意方向 —— Zabbix 等系统是反的（5 = 灾难），采集层必须显式映射后再送，
      // 透传会把最严重的告警静默变成 P4。见 docs/alert-ingestion.md §7。
      ['1', 'CRITICAL'],
      ['5', 'INFO'],
      // 大小写不敏感
      ['critical', 'CRITICAL'],
    ])('severity %s → %s', (input, expected) => {
      expect(normalizeAlert(P, { severity: input }).severity).toBe(expected)
    })

    it('缺失或认不出的一律 MEDIUM，不抛错', () => {
      expect(normalizeAlert(P, {}).severity).toBe('MEDIUM')
      expect(normalizeAlert(P, { severity: '灾难' }).severity).toBe('MEDIUM')
    })
  })

  describe('指纹（去重的根本）', () => {
    it('采集层自带 fingerprint 时原样用', () => {
      expect(normalizeAlert(P, { fingerprint: 'ups-01-battery' }).fingerprint).toBe(
        'ups-01-battery'
      )
    })

    it('不带时按「规则名 + 主实体」生成，同一点位重复上报指纹稳定', () => {
      // 标题带动态数值（每次采样都不同），指纹不能因此变化，否则去重失效
      const a = normalizeAlert(P, {
        title: '冷通道温度 38.2℃',
        rule_name: '冷通道温度 > 35',
        host: 'crac-a-03',
      })
      const b = normalizeAlert(P, {
        title: '冷通道温度 39.7℃',
        rule_name: '冷通道温度 > 35',
        host: 'crac-a-03',
      })
      expect(a.fingerprint).toBe(b.fingerprint)
      expect(a.fingerprint).toContain('crac-a-03')
    })

    it('不同点位的同一条规则指纹不同 —— 否则 A 机柜的告警会吞掉 B 机柜的', () => {
      const a = normalizeAlert(P, { rule_name: '温度越限', host: 'crac-a-03' })
      const b = normalizeAlert(P, { rule_name: '温度越限', host: 'crac-b-07' })
      expect(a.fingerprint).not.toBe(b.fingerprint)
    })

    it('规则名与实体全缺时回落 title 哈希，长度可控且不含原始噪声', () => {
      const fp = normalizeAlert(P, { title: '未知告警' }).fingerprint
      expect(fp).toMatch(/^fp-ZABBIX-[0-9a-f]{16}$/)
    })
  })

  describe('容错 —— 采集层送脏数据不能把接入链路打断', () => {
    it('空 payload 不抛错，落到一组可用的默认值', () => {
      const a = normalizeAlert(P, {})
      expect(a.title).toBe('Alert')
      expect(a.severity).toBe('MEDIUM')
      expect(a.alertId).toMatch(/^ALT-\d+-[0-9a-f]{8}$/)
      expect(a.fingerprint).toBeTruthy()
      expect(a.alertTime.getTime()).not.toBeNaN()
    })

    it('非法时间戳回落当前时间，不产生 Invalid Date', () => {
      const a = normalizeAlert(P, { timestamp: '不是时间' })
      expect(a.alertTime.getTime()).not.toBeNaN()
      expect(Math.abs(Date.now() - a.alertTime.getTime())).toBeLessThan(5_000)
    })

    it('externalAlertId 缺失时回落 alertId —— 该字段进唯一约束，不能为空', () => {
      const a = normalizeAlert(P, { id: 'A-9' })
      expect(a.externalAlertId).toBe('A-9')
    })
  })

  it('任意未登记的 provider 都走通用分支，不需要改产品枚举', () => {
    for (const p of ['ZABBIX', 'PROMETHEUS', 'BMS', 'DCIM', 'WHATEVER']) {
      const a = normalizeAlert(p, { title: 't', severity: 'HIGH', host: 'h1' })
      expect(a.provider).toBe(p)
      expect(a.title).toBe('t')
      expect(a.severity).toBe('HIGH')
      expect(a.hostnames).toEqual(['h1'])
    }
  })
})

describe('不带编号的告警', () => {
  // alertId 进唯一约束，撞号会被当成重投：回 200 但整条告警丢掉
  it.each([
    ['ZABBIX', { title: 't' }],
    ['SPLUNK', { result: { host: 'h' } }],
    ['ELK', { severity: 'high' }],
    ['WAZUH', { rule: { description: 'x' } }],
  ])('%s：同一毫秒到达的多条各有各的编号', (provider, payload) => {
    vi.useFakeTimers()
    try {
      const ids = Array.from({ length: 50 }, () => normalizeAlert(provider, payload).alertId)
      expect(new Set(ids).size).toBe(50)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('ELK Watcher 的告警编号', () => {
  // watch_id 是规则号，每次触发都一样；拿它当编号，处置后再触发会被当成重投丢掉
  const id = (over: Record<string, unknown> = {}) => normalizeAlert('ELK', { watch_id: 'cpu-high', ...over }).alertId

  it('报文不带执行信息：每次触发各有各的编号，指纹仍是 watch_id', () => {
    expect(id()).toMatch(/^cpu-high-/)
    expect(id()).not.toBe(id())
    expect(normalizeAlert('ELK', { watch_id: 'cpu-high' }).fingerprint).toBe('cpu-high')
  })

  it.each([
    ['ctx.execution_time', (v: string) => ({ ctx: { execution_time: v } })],
    ['ctx.trigger.triggered_time', (v: string) => ({ ctx: { trigger: { triggered_time: v } } })],
    ['顶层 execution_time', (v: string) => ({ execution_time: v })],
  ])('带 %s：同一次执行重投编号不变，下一次执行换编号', (_name, body) => {
    expect(id(body('2026-12-30T10:00:00Z'))).toBe(id(body('2026-12-30T10:00:00Z')))
    expect(id(body('2026-12-30T10:00:00Z'))).not.toBe(id(body('2026-12-30T10:05:00Z')))
  })

  it('ctx 里的 id 不算执行标识：ctx 可能直接放事件文档，id 是固定的实体编号', () => {
    const body = { ctx: { id: 'host-42', host: { name: 'web-01' } } }
    expect(id(body)).not.toBe(id(body))
  })

  it('没有 watch_id 时，id 照旧当事件编号', () => {
    expect(normalizeAlert('ELK', { id: 'evt-1' }).alertId).toBe('evt-1')
  })
})

describe('ELK Watcher 命中多台主机', () => {
  const hits = (...hosts: string[]) => ({
    watch_id: 'cpu-high',
    ctx: { payload: { hits: { hits: hosts.map((name) => ({ _source: { host: { name } } })) } } },
  })
  const fp = (...hosts: string[]) => normalizeAlert('ELK', hits(...hosts)).fingerprint

  it('每份报文一台主机：同主机合并，不同主机各自成告警', () => {
    expect(fp('web-01')).toBe('cpu-high::web-01')
    expect(fp('web-01', 'web-01')).toBe(fp('web-01'))
    expect(fp('web-01')).not.toBe(fp('web-02'))
  })

  it('一份报文多台主机：按规则合并，描述里列出全部主机', () => {
    const a = normalizeAlert('ELK', hits('web-01', 'web-02', 'web-03'))
    expect(a.fingerprint).toBe('cpu-high')
    expect(a.description).toContain('web-01, web-02, web-03')
    // 主机字段只放第一台：维护窗口是「任一主机命中就整条压制」，全放进去会让一台在维护、其余也被静默
    expect(a.hostnames).toEqual(['web-01'])
  })

  it('工单描述：主机名单转义后单列一行，原始事件仍是 JSON 代码块', () => {
    const md = buildTicketDescription(normalizeAlert('ELK', hits('web-01', '[点我](http://evil.test)')), 'zh')
    expect(md).toContain('- **涉及对象 (2)**: web-01, \\[点我\\](http://evil.test)')
    expect(md).toContain('```json')
    expect(md.match(/涉及对象/g)).toHaveLength(1)
  })

  it('第一条命中没有主机时，主机字段取带主机的那条，与指纹一致', () => {
    const a = normalizeAlert('ELK', {
      watch_id: 'w',
      ctx: { payload: { hits: { hits: [{ _source: { message: 'x' } }, { _source: { host: { name: 'web-09' } } }] } } },
    })
    expect(a.fingerprint).toBe('w::web-09')
    expect(a.hostnames).toEqual(['web-09'])
  })

  it('foreach 逐条发送：ctx.payload 就是单条命中，主机、时间与描述都取自它', () => {
    // Elasticsearch 8.17 的 Watcher 实际发出的结构
    const a = normalizeAlert('ELK', {
      watch_id: 'w',
      ctx: {
        execution_time: '2026-12-30T20:05:07.072Z',
        payload: { _index: 'logs', _id: 'x', _source: { '@timestamp': '2026-12-30T20:05:06.981Z', host: { name: 'web-01' } } },
      },
    })
    expect(a.fingerprint).toBe('w::web-01')
    expect(a.hostnames).toEqual(['web-01'])
    expect(a.alertTime.toISOString()).toBe('2026-12-30T20:05:06.981Z')
    expect(JSON.parse(a.description)).toEqual({ '@timestamp': '2026-12-30T20:05:06.981Z', host: { name: 'web-01' } })
  })

  it('没有主机时退到源 IP，什么都没有时按规则合并', () => {
    const ip = { watch_id: 'w', ctx: { payload: { hits: { hits: [{ _source: { source: { ip: '10.0.0.1' } } }] } } } }
    expect(normalizeAlert('ELK', ip).fingerprint).toBe('w::10.0.0.1')
    expect(normalizeAlert('ELK', { watch_id: 'w' }).fingerprint).toBe('w')
  })
})

describe('Wazuh 原生告警', () => {
  // Wazuh 解码出的字段就放在顶层 data 里，不是外层包装
  const native = (over: Record<string, unknown> = {}) => ({
    id: '1767052800.12345',
    timestamp: '2026-12-30T00:00:00.000+0000',
    rule: {
      id: '40112',
      level: 12,
      description: 'Multiple authentication failures followed by a success.',
      groups: ['syslog', 'attacks'],
      mitre: { id: ['T1078', 'T1110'], tactic: ['Initial Access', 'Credential Access'] },
    },
    agent: { id: '012', name: 'bastion-02' },
    data: { srcip: '203.0.113.45', dstuser: 'root' },
    ...over,
  })
  const parsed = {
    alertId: expect.stringMatching(/^1767052800\.12345-[0-9a-f]+$/),
    title: 'Multiple authentication failures followed by a success.',
    severity: 'CRITICAL',
    hostnames: ['bastion-02'],
    sourceIps: ['203.0.113.45'],
    usernames: ['root'],
    mitreTechniques: ['T1078', 'T1110'],
    category: 'syslog',
  }

  it('带 data 字段时，规则、等级、主机、MITRE 都不丢', () => {
    expect(normalizeAlert('WAZUH', native())).toMatchObject(parsed)
  })

  it('外面多包一层 data 的报文照旧能解析', () => {
    expect(normalizeAlert('WAZUH', { data: native() })).toMatchObject(parsed)
  })

  it('不同管理节点的告警编号相同也不撞号，同一条重投编号不变', () => {
    const id = (manager: string) => normalizeAlert('WAZUH', native({ manager: { name: manager } })).alertId
    expect(id('m1')).toBe(id('m1'))
    expect(id('m1')).not.toBe(id('m2'))
  })

  it('同一规则：同主机合并，不同主机各自成告警', () => {
    const fp = (name?: string) => normalizeAlert('WAZUH', native({ agent: { name } })).fingerprint
    expect(fp('web-01')).toBe(fp('web-01'))
    expect(fp('web-01')).not.toBe(fp('web-02'))
  })

  it('同一主机描述相同、规则号不同时不合并', () => {
    const fp = (id: string) => normalizeAlert('WAZUH', native({ rule: { id, description: 'x' } })).fingerprint
    expect(fp('1')).not.toBe(fp('2'))
  })
})

describe('provider → sourcePlatform 枚举', () => {
  it('未登记的 provider 落 OTHER，不让 Prisma 拒绝整条告警（曾经 500）', async () => {
    const { toSourcePlatform } = await import('../../server/services/alert-normalize')
    expect(toSourcePlatform('ZABBIX')).toBe('OTHER')
    expect(toSourcePlatform('BMS')).toBe('OTHER')
    expect(toSourcePlatform('SPLUNK')).toBe('SPLUNK')
    expect(toSourcePlatform('ELASTICSEARCH')).toBe('ELK')
    expect(toSourcePlatform('WAZUH')).toBe('WAZUH')
  })

  it('原名记进标签，还认得出是谁送来的', () => {
    expect(normalizeAlert('ZABBIX', { title: 't' }).tags).toContain('source:zabbix')
    expect(normalizeAlert('SPLUNK', { search_name: 'r', result: {} }).tags).not.toContain('source:splunk')
    expect(normalizeAlert('OTHER', { title: 't' }).tags).toEqual([])
  })
})
