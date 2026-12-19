// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect } from 'vitest'
import {
  cnIdValid,
  createMasker,
  ibanValid,
  luhnValid,
  MASK_FAILED,
  Masker,
} from '../../server/services/soc/masking'

/**
 * 发给模型前的脱敏。why 守着：模型通常是外部 SaaS，告警原文 / 日志里的卡号、证件号、
 * 凭据一旦原样发出去就收不回来；反过来，IP、主机名、哈希被误遮，调查就做不下去。
 */

// 测试数据：卡号是各卡组织公开的测试号，身份证号按校验位规则构造，不是真人
const VISA = '4111111111111111'
const VISA_SPACED = '4111 1111 1111 1111'
const AMEX = '378282246310005'
const UNIONPAY = '6212345678901232'
const CNID = '11010519491231002X'
const IBAN = 'GB82WEST12345698765432'
const AWS_KEY = 'AKIAIOSFODNN7EXAMPLE'
const AWS_SECRET = 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY'
const JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyMSJ9.abcDEF123_-xyz'

const pii = () => createMasker('pii')

describe('校验函数', () => {
  it('Luhn / 身份证校验位 / IBAN mod 97', () => {
    expect(luhnValid(VISA)).toBe(true)
    expect(luhnValid('4111111111111112')).toBe(false)
    expect(luhnValid(UNIONPAY)).toBe(true)
    expect(cnIdValid(CNID)).toBe(true)
    expect(cnIdValid('110105194912310021')).toBe(false)
    expect(ibanValid(IBAN)).toBe(true)
    expect(ibanValid('GB82WEST12345698765431')).toBe(false)
  })
})

describe('pii：要遮的', () => {
  it.each([
    ['Visa 卡号', `card ${VISA} used`, VISA, /\[CARD#1\]/],
    ['带空格的卡号', `卡号${VISA_SPACED}，消费`, VISA_SPACED, /\[CARD#1\]/],
    ['带连字符的卡号', 'pan=4111-1111-1111-1111;', '4111-1111-1111-1111', /\[CARD#1\]/],
    ['Amex 15 位', `amex ${AMEX}`, AMEX, /\[CARD#1\]/],
    ['银联 62 开头', `pay ${UNIONPAY}`, UNIONPAY, /\[CARD#1\]/],
    ['CVV 上下文', 'cvv: 123 exp 12/28', '123', /cvv: \[CVV#1\]/],
    ['中国手机号', '联系人手机13800138000', '13800138000', /\[PHONE#1\]/],
    ['中国手机号 +86 与分隔', 'tel +86 138-0013-8000', '138-0013-8000', /\[PHONE#1\]/],
    ['国际号码（带 +）', 'call +1 (415) 555-2671 now', '555-2671', /\[PHONE#1\]/],
    ['身份证号', `身份证 ${CNID}`, CNID, /\[CNID#1\]/],
    ['IBAN', `iban ${IBAN}`, IBAN, /\[IBAN#1\]/],
    ['银行账号（有上下文）', '银行卡号：6228480402564890018 户名张三', '6228480402564890018', /\[(?:CARD|BANKACCT)#1\]/],
    ['AWS access key id', `key ${AWS_KEY} used`, AWS_KEY, /\[AWS_KEY#1\]/],
    ['AWS secret（40 位）', `secret ${AWS_SECRET}`, AWS_SECRET, /\[SECRET#1\]/],
    ['JWT', `cookie jwt ${JWT}`, JWT, /\[JWT#1\]/],
    ['Bearer', 'Authorization: Bearer abcdef123456xyz', 'abcdef123456xyz', /Bearer \[TOKEN#1\]/],
    ['password= 键值', 'login ok password=Spring2024! from x', 'Spring2024!', /password=\[SECRET#1\]/],
    ['JSON 里的 token', '{"sessionToken":"IQoJb3JpZ2luX2VjEJr","x":1}', 'IQoJb3JpZ2luX2VjEJr', /"sessionToken":"\[SECRET#1\]"/],
    ['secret: 键值', 'client_secret: s3cr3tvalue', 's3cr3tvalue', /\[SECRET#1\]/],
    ['私钥块', '-----BEGIN RSA PRIVATE KEY-----\nMIIEow\n-----END RSA PRIVATE KEY-----', 'MIIEow', /^\[PRIVATE_KEY#1\]$/],
    ['被截断的私钥块', 'x -----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAAS…', 'MIIEvQ', /x \[PRIVATE_KEY#1\]/],
    ['GitHub token', 'ghp_abcdefghijklmnopqrstuvwxyz0123', 'ghp_abcdef', /\[SECRET#1\]/],
    ['邮箱只遮用户名', '发件人 alice.wang@corp.example.com 发出', 'alice.wang', /\[EMAIL#1\]@corp\.example\.com/],
  ])('%s', (_name, text, raw, re) => {
    const out = pii().maskText(text)
    expect(out).not.toContain(raw)
    expect(out).toMatch(re)
  })
})

describe('pii：不能遮的（调查要用）', () => {
  it.each([
    ['IPv4', 'src 10.30.1.5 -> 185.220.101.7:443'],
    ['IPv6', 'from 2001:db8::5 to fe80::1'],
    ['主机名', 'host=sg-api-01.prod.corp.example.com'],
    ['SHA1 哈希', 'sha1 da39a3ee5e6b4b0d3255bfef95601890afd80709'],
    ['SHA256 哈希', 'sha256 e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'],
    ['大写 SHA1', 'DA39A3EE5E6B4B0D3255BFEF95601890AFD80709'],
    ['毫秒时间戳', 'ts=1792511820123 epoch=1792511820'],
    ['AWS 账号 ID', 'account 111122223333 role arn:aws:iam::111122223333:role/x'],
    ['Luhn 不过的 16 位数', 'id 4111111111111112'],
    ['ISO 时间', '2026-10-20T15:57:01Z 2026-10-20 15:57:01'],
    ['工单号与实例 ID', 'TKT-202610-000123 i-0abc1234def567890 sg-0123abcd'],
    ['token_type 不是凭据', 'token_type=bearer max_tokens=5'],
    ['bypass 不是 pass', 'bypass=true compass=north'],
    ['ES notable event_id', '0F3A@@notable@@time1792511820'],
    ['端口与计数', 'port 443 count 37 bytes 15000'],
    ['十二位以内的普通数字', 'pid 123456789012'],
  ])('%s', (_name, text) => {
    expect(pii().maskText(text)).toBe(text)
  })
})

/**
 * 标识符里的数字段不是卡号。回归：EC2 实例 i-f6956928725537c45 里的 6956928725537
 * （13 位、首位 6、过 Luhn）曾被遮成 i-f[CARD#1]c45，模型拿不到实例 ID，隔离动作参数为空。
 * 用固定种子生成大量「中间嵌一段过 Luhn 的数字」的资源 ID / 哈希，结果稳定可复现。
 */
describe('pii：标识符里过 Luhn 的数字段不遮', () => {
  // 固定种子的线性同余，生成可复现的「随机」样例
  function rng(seed: number) {
    let s = seed >>> 0
    return (n: number) => {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0
      return s % n
    }
  }
  const HEX_LETTERS = 'abcdef'
  const HEX = '0123456789abcdef'

  /** 生成 len 位、首位 2~6、过 Luhn 的数字串（最后一位是校验位） */
  function luhnRun(r: (n: number) => number, len: number): string {
    let body = String(2 + r(5))
    while (body.length < len - 1) body += String(r(10))
    for (let c = 0; c <= 9; c++) if (luhnValid(body + c)) return body + c
    throw new Error('unreachable')
  }
  const letters = (r: (n: number) => number, n: number) =>
    Array.from({ length: n }, () => HEX_LETTERS[r(HEX_LETTERS.length)]).join('')
  const hex = (r: (n: number) => number, n: number) => Array.from({ length: n }, () => HEX[r(16)]).join('')

  const r = rng(20261021)
  const ids: string[] = ['i-f6956928725537c45']
  const PREFIXES = ['i', 'sg', 'vpc', 'subnet', 'eni', 'ami', 'vol', 'snap']
  for (let k = 0; k < 64; k++) {
    const prefix = PREFIXES[k % PREFIXES.length]
    // 17 位十六进制：字母 + 13~15 位过 Luhn 的数字 + 字母，数字段两侧都贴着字母
    const runLen = 13 + r(3)
    const lead = 1 + r(17 - runLen - 1)
    ids.push(`${prefix}-${letters(r, lead)}${luhnRun(r, runLen)}${letters(r, 17 - lead - runLen)}`)
  }
  // 全数字的 17 位实例 ID（极少见，但 ID 本身是一个词）
  for (let k = 0; k < 8; k++) ids.push(`i-${luhnRun(r, 17)}`)
  // 旧式 8 位 ID 后面直接是数字段的变体、手机号 / 身份证形状的数字段
  ids.push('i-a13800138000bcd', 'vol-b11010519491231002Xa', 'eni-0a13800138000')
  // 哈希：md5 / sha1 / sha256，数字段夹在十六进制字母之间
  for (let k = 0; k < 16; k++) {
    const total = [32, 40, 64][k % 3]
    const runLen = 13 + r(7)
    const head = 1 + r(total - runLen - 2)
    ids.push(`${letters(r, 1)}${hex(r, head - 1)}${letters(r, 1)}${luhnRun(r, runLen)}${letters(r, 1)}`.padEnd(total, 'e'))
  }
  // UUID 的各段都是纯数字时，连字符连着的也是同一个词
  ids.push('41111111-1111-1111-1111-111111111111')

  it.each(ids.map((id) => [id]))('%s', (id) => {
    for (const text of [
      id,
      `instance ${id} isolated`,
      `{"InstanceId":"${id}","state":"running"}`,
      `arn:aws:ec2:us-east-1:123456789012:instance/${id}`,
    ]) {
      expect(pii().maskText(text)).toBe(text)
      expect(pii().maskValue({ resource: text })).toEqual({ resource: text })
    }
  })

  it('ARN 里的 12 位账号 ID 与资源名不遮', () => {
    for (const arn of [
      'arn:aws:iam::123456789012:role/SocResponder',
      'arn:aws:sts::411111111111:assumed-role/x/i-f6956928725537c45',
      'arn:aws:ec2:ap-southeast-1:654321098765:security-group/sg-0f6956928725537c4',
      'arn:aws:s3:::bucket-6956928725537/key',
    ]) {
      expect(pii().maskText(arn)).toBe(arn)
    }
  })

  it('AWS access key id 仍按凭据遮（设计如此）', () => {
    expect(pii().maskText(`AccessKeyId=${AWS_KEY},`)).toBe('AccessKeyId=[AWS_KEY#1],')
  })
})

describe('pii：真卡号贴着标点 / 中文 / 分隔符仍遮', () => {
  it.each([
    ['card=…,', `card=${VISA},next`, 'card=[CARD#1],next'],
    ['冒号', `pan:${VISA}`, 'pan:[CARD#1]'],
    ['引号', `"${VISA}"`, '"[CARD#1]"'],
    ['括号', `(${AMEX})`, '([CARD#1])'],
    ['中文', `卡号${UNIONPAY}已冻结`, '卡号[CARD#1]已冻结'],
    ['下划线键', `card_no_${VISA}`, 'card_no_[CARD#1]'],
    ['斜杠', `/pay/${VISA}/confirm`, '/pay/[CARD#1]/confirm'],
    ['行首行尾', VISA, '[CARD#1]'],
    ['空格分隔', `x ${VISA_SPACED}.`, 'x [CARD#1].'],
    ['连字符分隔', 'pan=4111-1111-1111-1111;', 'pan=[CARD#1];'],
    ['卡号后接日期', `${VISA} 12/28`, '[CARD#1] 12/28'],
    ['卡号后接短横线再接空格', `${VISA} - ok`, '[CARD#1] - ok'],
  ])('%s', (_name, text, expected) => {
    expect(pii().maskText(text)).toBe(expected)
  })

  it('手机号 / 身份证贴着标点仍遮，贴着字母不遮', () => {
    expect(pii().maskText('tel:13800138000,')).toBe('tel:[PHONE#1],')
    expect(pii().maskText(`id=${CNID};`)).toBe('id=[CNID#1];')
    expect(pii().maskText('ab13800138000')).toBe('ab13800138000')
  })
})

describe('占位符', () => {
  it('同值同号、异值异号；跨调用（同一个 Masker）稳定', () => {
    const m = pii()
    expect(m.maskText(`${VISA} ${AMEX} ${VISA}`)).toBe('[CARD#1] [CARD#2] [CARD#1]')
    expect(m.maskText(`again ${AMEX}`)).toBe('again [CARD#2]')
    expect(m.maskedCount).toBe(2)
  })

  it('再遮一遍不变（占位符不会被当成值）', () => {
    const m = pii()
    const once = m.maskText(`password=hunter2 mail bob@corp.com ${VISA}`)
    expect(m.maskText(once)).toBe(once)
  })

  it('回填：工具参数里的占位符换回原值；邮箱只回填用户名，域名原样', () => {
    const m = pii()
    const masked = m.maskText(`user bob@corp.com key ${AWS_KEY}`)
    expect(masked).toBe('user [EMAIL#1]@corp.com key [AWS_KEY#1]')
    expect(m.unmaskValue({ query: 'index=mail sender="[EMAIL#1]@corp.com"', k: ['[AWS_KEY#1]'] })).toEqual({
      query: 'index=mail sender="bob@corp.com"',
      k: [AWS_KEY],
    })
    // 未知编号原样保留
    expect(m.unmaskText('[CARD#9]')).toBe('[CARD#9]')
  })

  it('另一个 Masker 的占位符回填不了（映射不跨调查）', () => {
    const a = pii()
    a.maskText(VISA)
    expect(pii().unmaskText('[CARD#1]')).toBe('[CARD#1]')
  })
})

describe('结构化数据', () => {
  it('字段名敏感的整值遮（值长得再普通也遮）；ID / IP / 时间保留', () => {
    const m = pii()
    const out = m.maskValue({
      id: 'cmabc123',
      alertTime: new Date('2026-10-20T00:00:00Z'),
      sourceIps: ['10.0.0.1'],
      password: 'Spring2024',
      nested: { api_key: 12345, card_number: '0000', phone: '555-0100', note: `card ${VISA}` },
      credentials: { accessKeyId: AWS_KEY, secretAccessKey: 'short', sessionToken: 'abc' },
    }) as any
    expect(out.id).toBe('cmabc123')
    expect(out.alertTime).toBeInstanceOf(Date)
    expect(out.sourceIps).toEqual(['10.0.0.1'])
    expect(out.password).toBe('[SECRET#1]')
    expect(out.nested.api_key).toMatch(/^\[SECRET#\d\]$/)
    expect(out.nested.card_number).toMatch(/^\[CARD#\d\]$/)
    expect(out.nested.phone).toMatch(/^\[PHONE#\d\]$/)
    expect(out.nested.note).toMatch(/card \[CARD#\d\]/)
    expect(out.credentials.accessKeyId).toMatch(/^\[AWS_KEY#\d\]$/)
    expect(out.credentials.secretAccessKey).toMatch(/^\[SECRET#\d\]$/)
    expect(out.credentials.sessionToken).toMatch(/^\[SECRET#\d\]$/)
    expect(JSON.stringify(out)).not.toMatch(/Spring2024|12345|short|"abc"/)
  })

  it('pii 不遮用户名与主机名字段', () => {
    const out = pii().maskValue({ user: 'alice', usernames: ['bob'], host: 'web-01', hostnames: ['db-01'] })
    expect(out).toEqual({ user: 'alice', usernames: ['bob'], host: 'web-01', hostnames: ['db-01'] })
  })

  it('字段名本身是数据时也遮（timechart by email 的列名）', () => {
    const out = pii().maskValue({ 'alice@corp.com': 3 }) as Record<string, unknown>
    expect(Object.keys(out)).toEqual(['[EMAIL#1]@corp.com'])
  })
})

describe('strict', () => {
  it('再遮用户名、主机名字段与整段邮箱；IP 仍保留', () => {
    const m = createMasker('strict')
    const out = m.maskValue({
      user: 'alice',
      usernames: ['bob', 'alice'],
      src_user: 'carol@corp.com',
      host: 'web-01',
      hostnames: ['db-01'],
      src_ip: '10.0.0.1',
      text: 'login user=dave from 10.0.0.2 mail eve@corp.com',
    }) as any
    expect(out.user).toBe('[USER#1]')
    expect(out.usernames).toEqual(['[USER#2]', '[USER#1]'])
    expect(out.src_user).toMatch(/^\[EMAIL#\d\]$/)
    expect(out.host).toMatch(/^\[HOST#\d\]$/)
    expect(out.hostnames[0]).toMatch(/^\[HOST#\d\]$/)
    expect(out.src_ip).toBe('10.0.0.1')
    expect(out.text).not.toMatch(/dave|eve@|corp\.com/)
    expect(out.text).toContain('10.0.0.2')
    // 回填后工具能用原值去查
    expect(m.unmaskText(out.host)).toBe('web-01')
  })

  it('工单描述 Markdown 列表里的「**用户名**: xxx」也遮', () => {
    const m = createMasker('strict')
    const out = m.maskText('- **用户名**: svc_backup\n- **源 IP**: 10.0.0.1')
    expect(out).toBe('- **用户名**: [USER#1]\n- **源 IP**: 10.0.0.1')
    expect(m.unmaskText(out)).toContain('svc_backup')
    expect(createMasker('pii').maskText('- **用户名**: svc_backup')).toContain('svc_backup')
  })

  it('「**用户名**: alice, bob」逐个遮，各占一个占位符，回填还原', () => {
    const m = createMasker('strict')
    const text = '- **用户名**: alice, bob,carol\n- **主机名**: web-01, db-01'
    const out = m.maskText(text)
    expect(out).toBe('- **用户名**: [USER#1], [USER#2],[USER#3]\n- **主机名**: web-01, db-01')
    expect(m.unmaskText(out)).toBe(text)
  })

  it('名单只在本行内：下一行不被吞掉；同名复用同一占位符', () => {
    const m = createMasker('strict')
    const out = m.maskText('- **用户名**: alice, alice\nbob, carol 登录失败')
    expect(out).toBe('- **用户名**: [USER#1], [USER#1]\nbob, carol 登录失败')
  })

  it('名单里有邮箱：邮箱按 EMAIL 遮，其余用户名照样遮', () => {
    const m = createMasker('strict')
    const out = m.maskText('- **用户名**: carol@corp.com, bob')
    expect(out).toMatch(/^- \*\*用户名\*\*: \[EMAIL#1\], \[USER#1\]$/)
    expect(m.unmaskText(out)).toBe('- **用户名**: carol@corp.com, bob')
  })

  it('普通日志「user=alice, action=login」不当名单：只遮 alice', () => {
    expect(createMasker('strict').maskText('user=alice, action=login')).toBe('user=[USER#1], action=login')
  })

  it('描述里带 Markdown 转义的用户名：回填是真实账号，编号与结构化字段一致', () => {
    const m = createMasker('strict')
    const field = m.maskValue({ usernames: ['_admin'] }) as { usernames: string[] }
    // mdInline('_admin') === '\\_admin'
    const out = m.maskText('- **用户名**: \\_admin, bob')
    expect(out).toBe(`- **用户名**: ${field.usernames[0]}, [USER#2]`)
    expect(m.unmaskText(field.usernames[0])).toBe('_admin')
    // 通用规则（user=…）同样按去转义的值登记
    expect(m.maskText('user=\\_admin')).toBe(`user=${field.usernames[0]}`)
  })

  it('名单项里有空格、超长项都不打断后面的项', () => {
    const m = createMasker('strict')
    const long = 'x'.repeat(200)
    const out = m.maskText(`- **用户名**: John Smith , ${long}, bob\n下一行 alice`)
    expect(out).toBe('- **用户名**: [USER#1] , [USER#2], [USER#3]\n下一行 alice')
    expect(m.unmaskText('[USER#1]')).toBe('John Smith')
    expect(m.unmaskText('[USER#3]')).toBe('bob')
  })

  it('邮箱本地部分带 Markdown 转义也整段遮（a\\*b@corp.com）', () => {
    const m = createMasker('strict')
    const out = m.maskText('- **用户名**: a\\*b@corp.com, bob')
    expect(out).toBe('- **用户名**: [EMAIL#1], [USER#1]')
    expect(m.unmaskText('[EMAIL#1]')).toBe('a*b@corp.com')
    // DOMAIN\user@corp.com 这类（\ 后不是标点）照旧从 user 起遮
    expect(createMasker('pii').maskText('CORP\\jdoe@corp.com')).toBe('CORP\\[EMAIL#1]@corp.com')
  })

  it('pii 模式名单照旧不遮', () => {
    expect(createMasker('pii').maskText('- **用户名**: alice, bob')).toBe('- **用户名**: alice, bob')
  })
})

describe('off', () => {
  it('原样返回', () => {
    const m = createMasker('off')
    expect(m.maskText(`password=x ${VISA}`)).toBe(`password=x ${VISA}`)
    const obj = { password: 'x' }
    expect(m.maskValue(obj)).toBe(obj)
  })
})

describe('失败即遮', () => {
  it('遍历时抛错 → 整段换成占位文本，不返回原文', () => {
    const evil = { get boom() { throw new Error('getter') }, card: VISA }
    expect(pii().maskValue(evil)).toBe(MASK_FAILED)
  })

  it('嵌套过深 → 深处换成占位文本', () => {
    let deep: any = { card: VISA }
    for (let i = 0; i < 40; i++) deep = { d: deep }
    expect(JSON.stringify(pii().maskValue(deep))).not.toContain(VISA)
  })

  it('文本规则抛错 → 占位文本', () => {
    const m = new Masker('pii')
    const notString = { replace: () => { throw new Error('x') } } as unknown as string
    expect(m.maskText(notString)).toBe(MASK_FAILED)
  })
})
