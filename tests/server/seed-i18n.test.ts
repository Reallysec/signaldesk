// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

/**
 * 「每个安装都会落库」的那批种子文案必须跟 DEFAULT_LOCALE 走。
 *
 * why 用静态用例钉：这些是**业务数据**，不是界面字典 —— 一旦以中文落库，
 * 客户改的时候要逐条改库，产品里的语言开关救不了。而且没有运行期症状：
 * 装完一切正常，只是用户管理里躺着「L1 分析师 / 运维管理员」。
 *
 * 范围到 SEED_SAMPLES 提前返回为止（租户 / 管理员 / 示例分析师 / 角色 / SLA 规则）。
 *
 * why 到此为止：之后是 SEED_SAMPLES 才跑的示例工单与告警（seed.ts 加 seed-data/
 * 约 440 处中文安全事件散文）。**已决定不做双语化** —— 那是 demo 内容不是产品代码，
 * 逐条直译只会得到一份译痕明显、场景仍是中国语境的数据集。海外 trial 要的话另开
 * 一份贴合英文语境的独立数据集，不要往这里加第二列文案。
 */

const SEED = readFileSync(resolve(__dirname, '../../prisma/seed.ts'), 'utf8')
const CJK = /[一-鿿]/

/** 提前返回那行是「必装区」和「示例数据区」的分界 */
const SPLIT = "Skipping sample tickets / alerts / comments in production"

describe('种子文案本地化', () => {
  it('必装区的中文字面量都包在 L() 里', () => {
    const cut = SEED.indexOf(SPLIT)
    expect(cut, `没找到分界标记：${SPLIT}`).toBeGreaterThan(0)

    const offenders = SEED.slice(0, cut)
      .split('\n')
      .map((line, i) => ({ line: line.trim(), no: i + 1 }))
      .filter(({ line }) => CJK.test(line))
      // 注释不进库
      .filter(({ line }) => !line.startsWith('//') && !line.startsWith('*') && !line.startsWith('/*'))
      .filter(({ line }) => !line.includes('L('))

    expect(offenders.map((o) => `seed.ts:${o.no} ${o.line}`)).toEqual([])
  })

  it('L() 的判定走 serverLang()，不另起一套语言判定', () => {
    expect(SEED).toMatch(/import \{[^}]*\bserverLang\b[^}]*\} from '\.\.\/server\/lib\/locale'/)
    expect(SEED).toMatch(/serverLang\(\) === 'en'/)
  })

  it('内置 SLA 规则不分级别都写实例时区，不落到库里固定的 Asia/Shanghai', () => {
    const create = SEED.slice(SEED.indexOf('prisma.slaRule.create('), SEED.indexOf('default SLA rules'))
    // businessHours 不能放在 is24x7 的条件里，否则 P3 / P4 会用列默认值
    expect(create).toMatch(/^ {8}businessHours: \{$/m)
    expect(create).toContain('timezone: serverTimezone()')
  })
})
