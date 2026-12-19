// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 发给模型之前的脱敏（调查初始材料、每次工具返回、口语化改写的输入）。
 *
 * 为什么要做：告警原文、Splunk 的 _raw、CloudTrail 事件里常夹着卡号、手机号、身份证号、
 * 密码和 token；模型通常是外部 SaaS，原样发出去等于把客户的敏感数据交给第三方，
 * 而且模型的输出（报告）也会落库、进 Telegram。
 *
 * 三档（租户设置 aiSoc.masking.mode）：
 *  - off：不脱敏（模型私有部署、或客户明确接受）
 *  - pii（默认）：卡号（Luhn 校验）、CVV、手机号（中国 + 带 + 号的国际号码）、身份证号
 *    （校验位）、IBAN（mod 97）/ 银行账号（有上下文时）、各类凭据（AWS AKIA/ASIA、
 *    40 位 secret、JWT、Bearer/Basic、password=/token=/secret= 键值、私钥块、常见 SaaS key）、
 *    邮箱的用户名部分（保留 @域名：钓鱼 / 外发调查要看域名）
 *  - strict：在 pii 之上再按字段名遮用户名、主机名，邮箱整段遮
 *
 * why IP 两档都不遮、主机名 pii 不遮：调查就是围绕 IP / 主机展开的（关联日志、资产、
 * 处置对象），遮了模型就查不下去。strict 遮主机名是给「主机名本身带人名 / 客户名」的
 * 场景用的；靠下面的「回填」，模型仍能拿占位符去查。
 *
 * 占位符在一次调查内稳定：同一个值总是同一个 `[CARD#1]`，模型能据此关联；不同的值不同号。
 * 模型在工具参数里写的占位符由 unmask 换回原值再执行（查的是客户自己的系统，原值本来就在那里），
 * 工具返回再经同一个 Masker 遮回同样的占位符。映射只在内存里，不落库、不写日志。
 *
 * 失败即遮：任何一步抛错，整段内容换成 MASK_FAILED，绝不把原文发出去。
 */

export const MASKING_MODES = ['off', 'pii', 'strict'] as const
export type MaskingMode = (typeof MASKING_MODES)[number]

/** 脱敏本身出错时替换整段内容的占位文本 */
export const MASK_FAILED = '[REDACTED: masking failed]'

/** 结构化数据最深走到这一层；更深的整段遮掉（失败即遮，同时防止递归爆栈） */
const MAX_DEPTH = 24

type Kind =
  | 'CARD'
  | 'CVV'
  | 'PHONE'
  | 'CNID'
  | 'IBAN'
  | 'BANKACCT'
  | 'EMAIL'
  | 'AWS_KEY'
  | 'SECRET'
  | 'JWT'
  | 'TOKEN'
  | 'PRIVATE_KEY'
  | 'USER'
  | 'HOST'

// ================================================================
// 校验
// ================================================================

export function luhnValid(digits: string): boolean {
  let sum = 0
  let dbl = false
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48
    if (d < 0 || d > 9) return false
    if (dbl) {
      d *= 2
      if (d > 9) d -= 9
    }
    sum += d
    dbl = !dbl
  }
  return digits.length > 0 && sum % 10 === 0
}

/** GB 11643 校验位（ISO 7064 MOD 11-2），外加出生日期的粗校验 */
export function cnIdValid(id: string): boolean {
  if (!/^\d{17}[\dXx]$/.test(id)) return false
  const month = Number(id.slice(10, 12))
  const day = Number(id.slice(12, 14))
  const year = Number(id.slice(6, 10))
  if (year < 1900 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return false
  const weights = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2]
  let sum = 0
  for (let i = 0; i < 17; i++) sum += Number(id[i]) * weights[i]
  return '10X98765432'[sum % 11] === id[17].toUpperCase()
}

export function ibanValid(raw: string): boolean {
  const s = raw.replace(/\s+/g, '').toUpperCase()
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(s)) return false
  const moved = s.slice(4) + s.slice(0, 4)
  let rem = 0
  for (const ch of moved) {
    const v = ch >= 'A' ? String(ch.charCodeAt(0) - 55) : ch
    for (const d of v) rem = (rem * 10 + Number(d)) % 97
  }
  return rem === 1
}

// ================================================================
// 文本规则（顺序有意义：先长后短、先整块后零散）
// ================================================================

/**
 * 所有规则的边界都用 ASCII 断言而不是 \b：中文紧贴数字时（「卡号4111…」「手机13800138000」）
 * \b 在 JS 里虽然成立，但 \w 不含中文，自己写断言更明确，也不会把 IP / 时间戳的一部分吃掉。
 */
/**
 * 数字类规则（卡号 / 身份证 / 手机号）的边界按「整词」算：字母、数字，以及夹在字母数字之间的
 * 连字符都算同一个词。why：只看数字边界时，标识符里碰巧过 Luhn 的一段数字会被当卡号遮掉
 * （EC2 实例 i-f6956928725537c45 变成 i-f[CARD#1]c45，模型拿不到实例 ID，隔离动作参数为空）。
 * 十六进制哈希、i- / sg- / vol- / snap- 等 AWS 资源 ID、全数字的 UUID 段都是这种形状；
 * 真卡号在正常文本里前后是空格、标点（card=4111…, / :4111…）或中文，不受影响。
 * 代价：紧贴字母再接连字符的卡号（cc-4111…）不遮，这种写法和资源 ID 分不开。
 */
const NOT_TOKEN_BEFORE = '(?<![A-Za-z0-9])(?<![A-Za-z0-9]-)'
const NOT_TOKEN_AFTER = '(?![A-Za-z0-9])(?!-[A-Za-z0-9])'

/**
 * 凭据类键名。带前缀的长形式（dbPassword、sessionToken、client_secret、aws_secret_access_key）
 * 靠 `[A-Za-z0-9_-]*` 前缀吃掉；短形式（pass、pwd）必须独立成词，免得 bypass / compass 误中。
 */
const SECRET_KEY_NAMES =
  '[A-Za-z0-9_-]*(?:password|passwd|passphrase|secret|token|api[_-]?key|apikey|private[_-]?key|secret[_-]?access[_-]?key|access[_-]?key)|pwd|pass|session[_-]?id|sessionid|credentials?|cookie|authorization'

interface Rule {
  kind: Kind
  re: RegExp
  /** 返回 null 表示这处不遮（校验没过）；否则返回要遮的原值与它在匹配里的前后缀 */
  pick?: (m: RegExpExecArray) => { prefix: string; value: string; suffix: string } | null
  /** 只在 strict 生效 */
  strictOnly?: boolean
  /** 值是一串用分隔符拼起来的名单时：按它切开（带捕获组，分隔符原样保留），每一项各占一个占位符 */
  split?: RegExp
  /**
   * 值可能来自工单描述的 Markdown（mdInline 加了反斜杠转义）：按去掉转义的原值登记占位符，回填出来是
   * 真实账号（_admin 而不是 \_admin），编号也与结构化字段里的同一个值一致；文本里被替换的仍是转义后的那段
   */
  unescape?: boolean
}

/** 去掉 Markdown 反斜杠转义（\ 后接 ASCII 标点） */
function mdUnescape(s: string): string {
  return s.replace(/\\([!-/:-@[-`{-~])/g, '$1')
}

const RULES: Rule[] = [
  // 私钥块：被截断（工具返回截到 400 字）时没有 END，遮到段尾
  {
    kind: 'PRIVATE_KEY',
    re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----|$)/g,
  },
  { kind: 'JWT', re: /(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]*/g },
  // Authorization 头：保留方案名，遮凭据
  {
    kind: 'TOKEN',
    // 凭据是一整段、只能以 = 填充结尾：`token_type=bearer max_tokens=5` 里的 max_tokens 不是凭据
    re: /\b(Bearer|Basic|Token|Digest)(\s+)([A-Za-z0-9+/._~-]{8,}=*)(?![A-Za-z0-9+/._~=-])/gi,
    pick: (m) => ({ prefix: m[1] + m[2], value: m[3], suffix: '' }),
  },
  // key=value / "key": "value" / key: value 形式的凭据
  {
    kind: 'SECRET',
    re: new RegExp(
      `((?:^|[^A-Za-z0-9])["']?(?:${SECRET_KEY_NAMES})["']?\\s*[:=]\\s*["']?)([^\\s"'&,;}\\]<>]{1,512})`,
      'gi'
    ),
    // 值是 Bearer / Basic：凭据在后面，已由 TOKEN 规则遮过
    pick: (m) =>
      m[2].startsWith('[') || /^(?:bearer|basic|token|digest)$/i.test(m[2]) ? null : { prefix: m[1], value: m[2], suffix: '' },
  },
  { kind: 'AWS_KEY', re: /(?<![A-Z0-9])(?:AKIA|ASIA|AGPA|AIDA|AROA|ANPA|ANVA|AIPA)[A-Z0-9]{16}(?![A-Z0-9])/g },
  {
    kind: 'SECRET',
    re: /(?<![A-Za-z0-9_-])(?:sk-(?:proj-|ant-)?[A-Za-z0-9_-]{20,}|sk_(?:live|test)_[A-Za-z0-9]{10,}|pk_(?:live|test)_[A-Za-z0-9]{10,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|glpat-[A-Za-z0-9_-]{20,}|AIza[0-9A-Za-z_-]{30,}|xox[abprs]-[A-Za-z0-9-]{10,})/g,
  },
  // 40 位、大小写字母与数字混排的 base64 串：AWS secret access key 的形状。
  // 只含十六进制的（SHA1 文件哈希，调查要用的 IOC）不会同时有大小写，不受影响
  {
    kind: 'SECRET',
    re: /(?<![A-Za-z0-9/+=])[A-Za-z0-9/+]{40}(?![A-Za-z0-9/+=])/g,
    pick: (m) =>
      /[a-z]/.test(m[0]) && /[A-Z]/.test(m[0]) && /[0-9]/.test(m[0]) && !/^[0-9a-fA-F]+$/.test(m[0])
        ? { prefix: '', value: m[0], suffix: '' }
        : null,
  },
  // CVV：只在有上下文时遮（三四位数字本身太常见）
  {
    kind: 'CVV',
    re: /((?:cvv2?|cvc2?|cid|card[_ -]?verification|security[_ -]?code|安全码|校验码)["']?\s*[:=：]?\s*["']?)(\d{3,4})(?![A-Za-z0-9])/gi,
    pick: (m) => ({ prefix: m[1], value: m[2], suffix: '' }),
  },
  { kind: 'IBAN', re: /(?<![A-Za-z0-9])[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,4})?(?![A-Za-z0-9])/g, pick: (m) => (ibanValid(m[0]) ? { prefix: '', value: m[0], suffix: '' } : null) },
  // 卡号：13~19 位，允许单个空格 / 连字符分隔；首位 2~6（发卡行号段），过 Luhn。
  // 首位限制排除了 1 开头的毫秒时间戳（13 位、也有一成概率碰巧过 Luhn）
  {
    kind: 'CARD',
    re: new RegExp(`${NOT_TOKEN_BEFORE}[2-6](?:[ -]?[0-9]){12,18}${NOT_TOKEN_AFTER}`, 'g'),
    pick: (m) => {
      const isCard = (s: string) => {
        const digits = s.replace(/[ -]/g, '')
        if (digits.length < 13 || digits.length > 19 || !luhnValid(digits)) return false
        // 分隔符必须统一（4111 1111 1111 1111 / 4111-1111-…），混用多半是别的东西拼在一起
        return !(/ /.test(s) && /-/.test(s))
      }
      if (isCard(m[0])) return { prefix: '', value: m[0], suffix: '' }
      // 正则是贪婪的：「4111111111111111 12/28」会把后面的 12 也吞进来、整段过不了 Luhn。
      // 从右往左在分隔符处截断再试，卡号本身仍能遮到；截掉的部分原样留在后面
      for (let i = m[0].length - 1; i > 0; i--) {
        if (m[0][i] !== ' ' && m[0][i] !== '-') continue
        const head = m[0].slice(0, i)
        if (isCard(head)) return { prefix: '', value: head, suffix: m[0].slice(i) }
      }
      return null
    },
  },
  {
    kind: 'CNID',
    re: new RegExp(`${NOT_TOKEN_BEFORE}\\d{17}[0-9Xx]${NOT_TOKEN_AFTER}`, 'g'),
    pick: (m) => (cnIdValid(m[0]) ? { prefix: '', value: m[0], suffix: '' } : null),
  },
  // 银行账号：有上下文才遮（AWS 账号 ID 也是 12 位数字，调查要用，不能按长度一刀切）
  {
    kind: 'BANKACCT',
    re: /((?:银行账号|银行卡号?|卡号|开户账号|bank[_ -]?account(?:[_ -]?(?:no|number))?|account[_ -]?(?:no|number)|acct[_ -]?(?:no|num(?:ber)?))["']?\s*[:=：]?\s*["']?)(\d[\d -]{6,32}\d)(?![A-Za-z0-9])/gi,
    pick: (m) => ({ prefix: m[1], value: m[2], suffix: '' }),
  },
  // 手机号：中国大陆 11 位（可带 +86 / 86 与 3-4-4 分隔）；国际号码必须带 + 号，否则和普通数字分不开
  {
    kind: 'PHONE',
    re: new RegExp(`${NOT_TOKEN_BEFORE}(?:\\+?86[ -]?)?1[3-9]\\d(?:[ -]?\\d{4}){2}${NOT_TOKEN_AFTER}`, 'g'),
  },
  {
    kind: 'PHONE',
    re: /(?<![0-9A-Za-z+])\+(?:[1-9]\d{0,2})(?:[ -]?\(?\d{1,4}\)?){2,5}(?![A-Za-z0-9])(?!-[A-Za-z0-9])/g,
    pick: (m) => {
      const n = m[0].replace(/\D/g, '').length
      return n >= 8 && n <= 15 ? { prefix: '', value: m[0], suffix: '' } : null
    },
  },
  // 邮箱：pii 只遮用户名部分，strict 整段（见 maskEmail）
  // 本地部分也认 Markdown 转义（工单描述里 mdInline 写成 a\*b@corp.com）：否则只遮到 b@corp.com，a\* 漏出去。
  // 第二个后行断言挡住从转义序列中间起头
  {
    kind: 'EMAIL',
    re: /(?<![A-Za-z0-9._%+-])(?<!\\[!-/:-@[-`{-~])(?:[A-Za-z0-9._%+-]|\\[!-/:-@[-`{-~]){1,64}@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,24}(?![A-Za-z0-9-])/g,
    unescape: true,
  },
  // strict：告警建的工单描述里的「- **用户名**: alice, bob」—— 多个用户名用逗号拼在一行，逐个遮。
  // 只认加粗标签这一种写法：普通日志里「user=alice, action=login」逗号后面是别的字段，不能当名单吞掉。
  // 名单只在本行内延续，逗号是唯一分隔符：一项里可以有空格（John Smith）与其他符号，不限长度，
  // 首尾空白不算进值。放在下面的通用规则前面，遮过的值通用规则不会再碰
  {
    kind: 'USER',
    strictOnly: true,
    re: /((?:^|[^A-Za-z0-9_])\*\*(?:用户名?|user(?:name)?s?)\*\*[ \t]*[:：][ \t]*)([^\s,](?:[^\r\n,]*[^\s,])?(?:[ \t]*,[ \t]*[^\s,](?:[^\r\n,]*[^\s,])?)*)/gi,
    pick: (m) => ({ prefix: m[1], value: m[2], suffix: '' }),
    split: /([ \t]*,[ \t]*)/,
    unescape: true,
  },
  // strict：文本里的 user=xxx / 用户名: xxx（结构化字段走 FIELD_RULES）。
  // 标签两边允许 **：告警建的工单描述写的是 Markdown 列表「- **用户名**: xxx」
  {
    kind: 'USER',
    strictOnly: true,
    re: /((?:^|[^A-Za-z0-9_])(?:\*\*)?["']?(?:user(?:name)?|src_user|dest_user|account_name|login|TargetUserName|SubjectUserName|用户名?)["']?(?:\*\*)?\s*[:=：]\s*["']?)([^\s"',;}\]<>[]{1,128})/gi,
    pick: (m) => ({ prefix: m[1], value: m[2], suffix: '' }),
    unescape: true,
  },
]

/** 占位符本身（再次脱敏时不能被当成值再遮一遍） */
const PLACEHOLDER_RE = /\[(?:CARD|CVV|PHONE|CNID|IBAN|BANKACCT|EMAIL|AWS_KEY|SECRET|JWT|TOKEN|PRIVATE_KEY|USER|HOST)#\d+\]/g

// ================================================================
// 字段名规则（结构化数据：字段名敏感时，值不论长什么样都遮）
// ================================================================

const B = '(?:^|[._-])'
const FIELD_RULES: Array<{ re: RegExp; kind: Kind; strictOnly?: boolean }> = [
  { re: new RegExp(`(?:^|[._-])(?:${SECRET_KEY_NAMES}|auth)$`, 'i'), kind: 'SECRET' },
  { re: new RegExp(`${B}(?:credit[_-]?card|card[_-]?(?:no|num|number)|cardnumber|ccn|pan)$`, 'i'), kind: 'CARD' },
  { re: new RegExp(`${B}(?:cvv2?|cvc2?)$`, 'i'), kind: 'CVV' },
  { re: new RegExp(`${B}(?:iban|bank[_-]?account(?:[_-]?(?:no|number))?)$`, 'i'), kind: 'BANKACCT' },
  { re: /(?:^|[._-])(?:id[_-]?card|id[_-]?number|national[_-]?id|ssn|passport(?:[_-]?no)?|身份证号?|护照号?)$/i, kind: 'CNID' },
  { re: new RegExp(`${B}(?:phone|mobile|tel|telephone|cellphone|phone[_-]?number|手机号?|电话)$`, 'i'), kind: 'PHONE' },
  {
    re: /(?:^|[._-])(?:[a-z]*user(?:[_-]?name)?s?|usernames|login|account[_-]?name|sam[_-]?account[_-]?name|principal(?:[_-]?name)?|actor|owner|用户名?)$/i,
    kind: 'USER',
    strictOnly: true,
  },
  {
    re: /(?:^|[._-])(?:host|hostname|hostnames|host[_-]?name|computer[_-]?name|dvc|dest[_-]?host|src[_-]?host|orig[_-]?host|nt[_-]?host|主机名?)$/i,
    kind: 'HOST',
    strictOnly: true,
  },
]

/** 不能遮的字段：我们自己生成的 ID、时间、计数。遮了模型就引用不了证据 */
const KEEP_FIELDS = /^(?:id|ticketId|ticketNumber|alertId|_time|alertTime|createdAt|updatedAt|severity|priority|status|count|occurrenceCount)$/

// ================================================================
// Masker
// ================================================================

export class Masker {
  /** kind + 原值 → 占位符 */
  private forward = new Map<string, string>()
  /** 占位符 → 回填用的原值 */
  private reverse = new Map<string, string>()
  private counters = new Map<Kind, number>()

  constructor(public readonly mode: MaskingMode) {}

  get enabled(): boolean {
    return this.mode !== 'off'
  }

  private placeholder(kind: Kind, value: string, restore = value): string {
    const key = `${kind}\u0000${value}`
    const hit = this.forward.get(key)
    if (hit) return hit
    const n = (this.counters.get(kind) ?? 0) + 1
    this.counters.set(kind, n)
    const ph = `[${kind}#${n}]`
    this.forward.set(key, ph)
    this.reverse.set(ph, restore)
    return ph
  }

  private maskEmail(addr: string): string {
    if (this.mode === 'strict') return this.placeholder('EMAIL', addr.toLowerCase(), addr)
    const at = addr.lastIndexOf('@')
    // 占位符只代表用户名部分；回填时换回用户名，后面的 @域名 原样还在
    return this.placeholder('EMAIL', addr.toLowerCase(), addr.slice(0, at)) + addr.slice(at)
  }

  /** 不做 try/catch 的内部实现 */
  private maskTextUnsafe(text: string): string {
    // 先把已有的占位符挖出来，免得被后面的规则（如 USER）当值再遮
    const kept: string[] = []
    let out = text.replace(PLACEHOLDER_RE, (ph) => {
      kept.push(ph)
      return `\u0002${kept.length - 1}\u0003`
    })
    for (const rule of RULES) {
      if (rule.strictOnly && this.mode !== 'strict') continue
      out = out.replace(rule.re, (...args) => {
        const m = args.slice(0, -2) as unknown as RegExpExecArray
        const whole = String(args[0])
        // 已被前面的规则遮过的片段（含占位符标记）不再处理
        // 名单规则例外：名单里某一项（如邮箱）已被遮过，其余项照样逐个遮，遮过的那项在下面跳过
        if (whole.includes('\u0002') && !rule.split) return whole
        const picked = rule.pick ? rule.pick(m) : { prefix: '', value: whole, suffix: '' }
        if (!picked || (picked.value.includes('\u0002') && !rule.split)) return whole
        const raw = (v: string) => (rule.unescape ? mdUnescape(v) : v)
        const masked =
          rule.kind === 'EMAIL'
            ? this.maskEmail(raw(picked.value))
            : rule.split
              ? picked.value
                  .split(rule.split)
                  .map((part, i) =>
                    i % 2 === 1 || !part || part.includes('\u0002') ? part : this.placeholder(rule.kind, raw(part))
                  )
                  .join('')
              : this.placeholder(rule.kind, raw(picked.value))
        return picked.prefix + this.protect(masked, kept) + picked.suffix
      })
    }
    // 控制字符是故意的：\u0002 / \u0003 不会出现在日志文本里，用作占位符的临时标记
    // eslint-disable-next-line no-control-regex
    return out.replace(/\u0002(\d+)\u0003/g, (_, i) => kept[Number(i)])
  }

  /** 新生成的占位符同样挖出来保护，后面的规则看不到它 */
  private protect(masked: string, kept: string[]): string {
    return masked.replace(PLACEHOLDER_RE, (ph) => {
      kept.push(ph)
      return `\u0002${kept.length - 1}\u0003`
    })
  }

  /** 遮一段自由文本。失败即遮 */
  maskText(text: string): string {
    if (!this.enabled || !text) return text
    try {
      return this.maskTextUnsafe(text)
    } catch {
      return MASK_FAILED
    }
  }

  private fieldKind(field: string): Kind | null {
    if (!field || KEEP_FIELDS.test(field)) return null
    for (const r of FIELD_RULES) {
      if (r.strictOnly && this.mode !== 'strict') continue
      if (r.re.test(field)) return r.kind
    }
    return null
  }

  private maskScalar(field: string, v: string): string {
    const kind = this.fieldKind(field)
    if (kind && v !== '' && !/^\[[A-Z_]+#\d+\]$/.test(v)) {
      if (kind === 'USER' && v.includes('@')) return this.maskEmail(v)
      return this.placeholder(kind, v)
    }
    return this.maskTextUnsafe(v)
  }

  private walk(v: unknown, field: string, depth: number): unknown {
    if (depth > MAX_DEPTH) return MASK_FAILED
    if (typeof v === 'string') return this.maskScalar(field, v)
    if (typeof v === 'number' || typeof v === 'bigint') {
      const s = String(v)
      const masked = this.maskScalar(field, s)
      return masked === s ? v : masked
    }
    if (v === null || typeof v !== 'object') return v
    if (v instanceof Date) return v
    if (Array.isArray(v)) return v.map((x) => this.walk(x, field, depth + 1))
    const out: Record<string, unknown> = {}
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      // 字段名本身也可能是数据（timechart by user 会把用户名变成列名）
      out[this.maskTextUnsafe(k)] = this.walk(x, k, depth + 1)
    }
    return out
  }

  /** 深度遮结构化数据（字段名敏感的整值遮，其余按文本规则）。失败即遮 */
  maskValue<T>(v: T): T | string {
    if (!this.enabled) return v
    try {
      return this.walk(v, '', 0) as T
    } catch {
      return MASK_FAILED
    }
  }

  /** 把模型写回来的占位符换回原值（工具参数、改写结果）。未知占位符原样保留 */
  unmaskText(text: string): string {
    if (!this.reverse.size || !text) return text
    return text.replace(PLACEHOLDER_RE, (ph) => this.reverse.get(ph) ?? ph)
  }

  unmaskValue(v: unknown): unknown {
    if (!this.reverse.size) return v
    if (typeof v === 'string') return this.unmaskText(v)
    if (Array.isArray(v)) return v.map((x) => this.unmaskValue(x))
    if (v && typeof v === 'object') {
      const out: Record<string, unknown> = {}
      for (const [k, x] of Object.entries(v as Record<string, unknown>)) out[k] = this.unmaskValue(x)
      return out
    }
    return v
  }

  /** 本次调查里遮了多少个不同的值（写进报告，供审计） */
  get maskedCount(): number {
    return this.reverse.size
  }
}

export function createMasker(mode: MaskingMode | undefined): Masker {
  return new Masker(mode ?? 'pii')
}
