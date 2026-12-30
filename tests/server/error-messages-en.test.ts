// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { join, sep } from 'node:path'
import { pathToFileURL } from 'node:url'

import { ERROR_EN, ERROR_PATTERNS, toEnglish } from '../../server/lib/messages'
import { HAS_SERVER_EE } from '../helpers/ee'

// 付费模块的文案登记在 server/ee/messages.ts，导入即并进上面两张表（社区版没有 ee/）。
const EE_MESSAGES = join(import.meta.dirname, '..', '..', 'server', 'ee', 'messages.ts')
if (HAS_SERVER_EE) await import(pathToFileURL(EE_MESSAGES).href)

/**
 * 静态守卫：每一条面向客户的中文错误文案都必须有英文版。
 *
 * 起因：界面字典 src/locales 的 zh/en 是 1343 : 1343 完全对等的，但后端有 180 多处
 * 中文 HTTPException 文案（`工单不存在`、`权限不足`…），它们经 errorHandler 原样
 * 进响应体、被前端 toast 出来。结果就是英文客户拿到一个「英文外壳 + 中文报错」
 * 的产品 —— 一操作失败就露馅。
 *
 * 翻译表以中文原文为键（见 server/lib/messages.ts 里的取舍），代价是文案一改键就
 * 失配、而且**不会有任何运行期症状**：翻不到就回落显示中文，跟没做一样。所以只能
 * 靠这条用例钉住：新增或改动抛错点，必须同时补一条英文。
 */

const SERVER_ROOT = join(import.meta.dirname, '..', '..', 'server')
const CATALOG = join('lib', 'messages.ts')

const CJK = /[一-鿿]/

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const p = join(dir, entry.name)
    if (entry.isDirectory()) return walk(p)
    return entry.name.endsWith('.ts') ? [p] : []
  })
}

/**
 * `new HTTPException(404, { message: '…' })` 里的文案字面量。
 *
 * 字符类不能写成 `[^`'"]` —— 文案里嵌另一种引号是常事
 * （`请先在"运营 > AI 模型"中配置`），那样整条匹配不上、被静默跳过，守卫就漏了。
 * 只在**同种**引号处收尾。
 */
const THROW_SITE = /HTTPException\(\s*\d+\s*,\s*\{\s*message:\s*(`|'|")((?:\\.|(?!\1)[^\\])*)\1/g

interface Site {
  file: string
  text: string
  /** 模板串（含 ${}）—— 只能靠 PATTERNS 匹配，比对时把插值位换成占位内容 */
  interpolated: boolean
}

function collectSites(): Site[] {
  const out: Site[] = []
  for (const file of walk(SERVER_ROOT)) {
    if (file.endsWith(sep + CATALOG)) continue
    const src = readFileSync(file, 'utf8')
    for (const m of src.matchAll(THROW_SITE)) {
      const text = m[2]
      if (!CJK.test(text)) continue // 已经是英文的不管
      out.push({ file, text, interpolated: m[1] === '`' })
    }
  }
  return out
}

/**
 * 把源码里的模板串还原成运行时可能长的样子：`${x}` → 一个占位值。
 * 用 '1' 而不是字母：有的模式限定了数字（`仍有 (\d+) 条派工规则`），字母占位会漏判。
 * 这样才能拿去跑 PATTERNS —— 正则匹配的是运行时插完值的字符串。
 */
function materialize(text: string): string {
  return text.replace(/\$\{[^}]*\}/g, '1')
}

const sites = collectSites()

describe('后端错误文案', () => {
  it('抓到了抛错点（否则下面的断言会假通过）', () => {
    expect(sites.length).toBeGreaterThan(100)
  })

  it('每一条都有英文版', () => {
    const missing = sites
      .filter((s) => {
        const runtime = materialize(s.text)
        return toEnglish(runtime) === runtime
      })
      // 同一条文案在多处抛出时只报一次
      .filter((s, i, arr) => arr.findIndex((o) => o.text === s.text) === i)
      .map((s) => `${s.file.slice(s.file.indexOf('server'))}: ${s.text}`)

    expect(missing).toEqual([])
  })

  it('翻出来的结果里不带中文', () => {
    const stillChinese = Object.entries(ERROR_EN)
      .filter(([, en]) => CJK.test(en))
      .map(([zh]) => zh)
    expect(stillChinese).toEqual([])
  })

  it('表里没有已经用不上的条目', () => {
    const used = new Set(sites.map((s) => materialize(s.text)))
    // errorHandler 自己拼的文案不在路由里，单独放行；NUL 那条经常量 NUL_BYTE_MESSAGE 抛出（lib/nul-bytes.ts）
    const OWN = ['请求参数验证失败', '服务器内部错误', '请求包含非法的空字符（NUL）', '请求或数据包含非法的空字符（NUL）']
    // 服务层直接返回（不抛 HTTPException）的文案，由路由转抛后走同一出口：
    // services/ticket-lifecycle.ts 的 changeTicketStatus 返回 reason，路由 throw HTTPException(409, { message: result.reason })
    // services/sla.ts 的 validateSlaBusinessHours 返回错误文案，routes/configs.ts 转抛 HTTPException(400)
    const FROM_SERVICES = [
      '工单状态已被其他人变更，请刷新后重试',
      'SLA 工作时间的时区无效',
      'SLA 工作时间格式应为 HH:MM',
      'SLA 工作时间的开始必须早于结束，夜间也需计时请选择 7x24',
      'SLA 工作日至少选择一天',
      'SLA 节假日格式应为 YYYY-MM-DD',
      // services/closure.ts 的 decideClosure 经 changeTicketStatus 返回，routes/tickets.ts 转抛 400
      '关闭工单必须选择结案码',
      '系统结案码不能人工选择',
      // services/escalation-policy.ts 的 validateEscalationSteps，同样由 routes/configs.ts 转抛
      '升级级别的 ID 不能重复',
      '按 SLA 百分比触发的升级级别必须选择 SLA 节点和百分比',
      '按时长触发的升级级别必须填写分钟数',
      '改派到用户组的升级级别必须选择目标组',
      '每个升级级别至少要配置一个动作',
      // services/oncall/rotation.ts 的 validateLayers，由 routes/oncall.ts 转抛 400
      '值班层的 ID 不能重复',
      '值班层的呼叫顺序不能重复',
      '按周轮换的值班层必须选择交接日',
      '自定义轮换的值班层必须填写每班时长',
      '同一值班层的参与者不能重复',
      // services/ai.ts 的 AiEmptyAnswerError，由 routes/tickets.ts、routes/oncall.ts 转抛 502
      '模型没有返回内容，可能是输出 Token 上限太小（推理模型需要更大的上限）',
    ]
    // 不是 HTTP 错误、但也收在这张表里的面向客户文案：Telegram 群消息的提示（services/soc/telegram/commands.ts）
    const CHAT_MESSAGES = ['追问请用 IP 或告警里已有的对象指代，避免写新的账号名 / 主机名（这些不会脱敏）。']
    const orphans = Object.keys(ERROR_EN).filter(
      (zh) => !used.has(zh) && !OWN.includes(zh) && !FROM_SERVICES.includes(zh) && !CHAT_MESSAGES.includes(zh)
    )
    expect(orphans).toEqual([])
  })

  it('模式表里的每条都还有人用', () => {
    const runtimeTexts = sites.map((s) => materialize(s.text))
    const unusedPatterns = ERROR_PATTERNS.filter(
      ({ re }) => !runtimeTexts.some((t) => re.test(t))
    ).map(({ re }) => re.source)
    // lib/outbound-url.ts 抛的是 `${field}: ${err}`，err 来自函数返回值，扫描器看不到，
    // 这几条按 err 的中文原文放行
    const FROM_OUTBOUND = unusedPatterns.filter((src) => src.includes('出站') || src.includes('(SMTP|IMAP) 主机') || src.includes('地址格式不合法'))
    expect(unusedPatterns.filter((p) => !FROM_OUTBOUND.includes(p))).toEqual([])
  })
})

describe('toEnglish', () => {
  it('逐字命中', () => {
    expect(toEnglish('工单不存在')).toBe('Ticket not found')
  })

  it('带插值的按模式翻，变量原样保留', () => {
    expect(toEnglish('不允许从 NEW 转换到 CLOSED')).toBe(
      'Transition from NEW to CLOSED is not allowed'
    )
    expect(toEnglish('仍有 3 条派工规则指向该组，请先改派工规则再删除')).toBe(
      '3 assignment rule(s) still target this group — update them before deleting it'
    )
  })

  it('翻不出来就原样返回 —— 显示中文也好过显示空串', () => {
    expect(toEnglish('这条根本没进表')).toBe('这条根本没进表')
  })

  it('已经是英文的原样返回', () => {
    expect(toEnglish('Ticket not found')).toBe('Ticket not found')
  })
})
