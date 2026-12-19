// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect } from 'vitest'

/**
 * Telegram 出站文本口语化（卡片与调查回复）：
 *  - 调查结论笔记 renderInvestigationNote：结论口径按 verdict 生成；≤8 行、无 AI 字样、无内部 ID、无 Markdown 标题、
 *    无置信度；信息不够只一行
 *  - 评论 / 追问笔记 renderCommentNote / renderFollowupNote：对接方的整段文本 → 清洗后的短笔记，单段 HTML 不超限
 *  - 自由文本兜底清洗：不误杀实体名（ai-svc、my-db01、model.exe、I-admin、威胁模型）、不删 IOC、按代码点截断
 *  - 审批依据 rationaleLine、署名 outboundActorName、状态通报的结案说明
 * 纯函数，不碰网络与数据库。
 */

process.env.JWT_SECRET ||= 'test-jwt-secret-at-least-32-chars-long-xxxx'

const {
  renderInvestigationNote,
  renderCommentNote,
  renderFollowupNote,
  cleanAnalystLines,
  cleanAnalystField,
  scrubInternalIds,
  outboundActorName,
  rationaleLine,
  oneLine,
  NOTE_MAX_LINES,
} = await import('../../server/services/soc/telegram/format')
const { TG_TEXT_LIMIT } = await import('../../server/services/soc/telegram/api')

const DOMAIN = 'https://sd.example.com'
const LINK = '<a href="https://sd.example.com/tickets/cmtk16">查看工单 →</a>'
const FOOTER = `TKT-202601-000042${String.fromCharCode(0x3000)}${LINK}`
/** 出站文本里不该出现的字眼（读起来像机器生成）；按独立词判断，不误伤 ai-svc 这类实体名 */
const AI_WORDING = /\[AI\]|(?<![\w.-])AI(?![\w-])|人工智能|助手|大模型|Copilot|assistant|置信度|confidence/i
/** 内部 ID：证据出处与 cuid */
const INTERNAL_ID = /alert:|step:\d|(?<![\w.-])c[a-z0-9]{24}(?![\w.-])/
const MD_HEADING = /^\s*#{1,6}\s|^\s*\*\*[^*]+\*\*\s*[:：]?\s*$/m
const FIRST_PERSON = /我|(?<![\w-])I(?![\w'-])|(?<![\w-])we(?![\w-])/i

/** 去掉模板自己的标签，便于按纯文本断言 */
const plain = (html: string) => html.replace(/<[^>]+>/g, '')

/** 一条典型的模型调查回复（虚构示例） */
const RAW_MODEL_TEXT = `让我开始调查这条告警。
## 现状梳理
以下先基于现有信息做初步判断。我手上没有工具可以直接查询 CloudTrail 的登录类型。
- 203.0.113.45 在 11-06 03:20 UTC 使用 root 账号登录（alert:cexamplealert000000000001）。
- 同时段该 IP 有 IAM 用户 alice 的操作，疑似本人。
**风险判断**：root 日常使用风险高，建议改用 IAM 用户。置信度 85%。
## 处置建议
1. 确认是否 Alice 本人。
2. root 停止日常使用。
以上分析由 SignalDesk 值班助手（AI）生成，仅供参考。`

const base = { ticketNumber: 'TKT-202601-000042', ticketId: 'cmtk16', lang: 'zh' as const, websiteDomain: DOMAIN }

describe('renderInvestigationNote', () => {
  it('真实攻击：结论前缀「判断为真实攻击：」+ 研判，建议 / 待补充各一行，末行工单号 + 链接', () => {
    const text = renderInvestigationNote({
      ...base,
      verdict: 'TRUE_POSITIVE',
      brief: {
        judgement: '同时段该 IP 有 IAM 用户 alice 的操作，疑似本人，待客户确认。',
        advice: ['确认是否 Alice 本人', 'root 停止日常使用，改用 IAM 用户'],
        missing: ['登录类型', '该 IP 历史行为'],
      },
    })
    expect(text.split('\n')).toEqual([
      '判断为真实攻击：同时段该 IP 有 IAM 用户 alice 的操作，疑似本人，待客户确认。',
      '建议：确认是否 Alice 本人；root 停止日常使用，改用 IAM 用户',
      '待补充：登录类型、该 IP 历史行为',
      FOOTER,
    ])
  })

  it('疑似误报 / 无法判定的前缀；不出现置信度与百分比', () => {
    const fp = renderInvestigationNote({ ...base, verdict: 'FALSE_POSITIVE', brief: { judgement: '扫描器 10.0.0.9 的例行探测（置信度 90%）。', advice: [], missing: [] } })
    expect(fp.split('\n')[0]).toBe('疑似误报：扫描器 10.0.0.9 的例行探测。')
    const und = renderInvestigationNote({ ...base, verdict: 'UNDETERMINED', brief: { judgement: '外联目的地址无情报命中。', advice: ['查进程'], missing: ['EDR 进程树'] } })
    expect(und.split('\n')[0]).toBe('无法判定：外联目的地址无情报命中。')
    for (const t of [fp, und]) expect(plain(t)).not.toMatch(/置信|confidence|\d+%/i)
  })

  it('自由文本全被滤掉：真实攻击也至少有「判断为真实攻击」这一句，与工单一致', () => {
    const lines = renderInvestigationNote({
      ...base,
      verdict: 'TRUE_POSITIVE',
      brief: { judgement: '作为 AI 助手，我没有工具。', advice: ['我建议联系客户'], missing: [] },
    }).split('\n')
    expect(lines).toEqual(['判断为真实攻击', FOOTER])
  })

  it('实体名含 ai / my / model / I- / 威胁模型：结论与实体都保留（审查 H1）', () => {
    const text = renderInvestigationNote({
      ...base,
      verdict: 'TRUE_POSITIVE',
      brief: {
        judgement: 'ai-svc 主机上的 model.exe 用 I-admin 账号登录 my-db01 并导出数据。',
        advice: ['隔离 ai-svc', '吊销 I-admin 的密钥', '对照威胁模型排查横向移动'],
        missing: ['my-db01 的审计日志'],
      },
    })
    expect(text.split('\n')).toEqual([
      '判断为真实攻击：ai-svc 主机上的 model.exe 用 I-admin 账号登录 my-db01 并导出数据。',
      '建议：隔离 ai-svc；吊销 I-admin 的密钥；对照威胁模型排查横向移动',
      '待补充：my-db01 的审计日志',
      FOOTER,
    ])
  })

  it('模型字段不合规时代码兜底：去第一人称 / 免责 / AI 字样 / 内部 ID / Markdown', () => {
    const text = renderInvestigationNote({
      ...base,
      verdict: 'TRUE_POSITIVE',
      brief: {
        judgement: '## 研判\n我认为同时段该 IP 有 alice 的操作。疑似本人（alert:cexamplealert000000000001），待确认。',
        advice: ['**确认** 是否 Alice 本人', '作为 AI 助手我建议联系客户', '`root` 停止日常使用'],
        missing: ['登录类型（step:3/cloudtrail_lookup）'],
      },
    })
    const body = plain(text)
    expect(body).not.toMatch(AI_WORDING)
    expect(body).not.toMatch(INTERNAL_ID)
    expect(body).not.toMatch(FIRST_PERSON)
    expect(body).not.toMatch(MD_HEADING)
    expect(body).not.toMatch(/[*`#]/)
    expect(body).toContain('判断为真实攻击：疑似本人，待确认。')
    expect(body).toContain('建议：确认 是否 Alice 本人；root 停止日常使用')
    expect(body).toContain('待补充：登录类型')
  })

  it('本次的工单 / 告警 / 调查 id 精确删掉（不是 cuid 形状的也删）', () => {
    const text = renderInvestigationNote({
      ...base,
      verdict: 'TRUE_POSITIVE',
      internalIds: ['al1', 'inv42', 'cmtk16'],
      brief: { judgement: '告警 alert:al1 与调查 inv42 指向同一主机 sg-api。', advice: [], missing: [] },
    })
    expect(text.split('\n')[0]).toBe('判断为真实攻击：告警与调查指向同一主机 sg-api。')
  })

  it('信息不够（无法判定且研判、建议都没有）：只写一行「无法判定，待补充：…」+ 工单号', () => {
    const lines = renderInvestigationNote({ ...base, verdict: 'UNDETERMINED', brief: { judgement: '', advice: [], missing: ['登录类型'] } }).split('\n')
    expect(lines).toEqual(['无法判定，待补充：登录类型', FOOTER])
    const none = renderInvestigationNote({ ...base, verdict: 'UNDETERMINED', brief: null, fallbackText: '' }).split('\n')
    expect(none).toEqual(['无法判定，待补充：现有材料不足以研判', FOOTER])
  })

  it('模型没按字段给（brief 为 null）：清洗 summary 取前两句当研判，不贴原文', () => {
    const text = renderInvestigationNote({ ...base, verdict: 'TRUE_POSITIVE', brief: null, fallbackText: RAW_MODEL_TEXT })
    const lines = text.split('\n')
    expect(lines.length).toBeLessThanOrEqual(NOTE_MAX_LINES)
    expect(lines[0]).toBe('判断为真实攻击：203.0.113.45 在 11-06 03:20 UTC 使用 root 账号登录。同时段该 IP 有 IAM 用户 alice 的操作，疑似本人。')
    const body = plain(text)
    expect(body).not.toMatch(AI_WORDING)
    expect(body).not.toMatch(INTERNAL_ID)
    expect(body).not.toMatch(FIRST_PERSON)
    expect(body).not.toMatch(/现状梳理|让我|以下先|仅供参考|调查完成|开始调查/)
  })

  it('预算用完：待补充里加一项；没配域名时末行只有工单号', () => {
    const text = renderInvestigationNote({
      ...base,
      verdict: 'TRUE_POSITIVE',
      websiteDomain: undefined,
      brief: { judgement: '支付节点往 Tor 出口打心跳。', advice: [], missing: [] },
      extraMissing: ['部分查证未完成'],
    })
    expect(text.split('\n')).toEqual(['判断为真实攻击：支付节点往 Tor 出口打心跳。', '待补充：部分查证未完成', 'TKT-202601-000042'])
  })

  it('转义后最坏长度：每个字段都塞满要转义的字符，仍是单段 HTML、不超过 4096', () => {
    const worst = '"'.repeat(298) + 'a。'
    const text = renderInvestigationNote({
      ...base,
      verdict: 'TRUE_POSITIVE',
      brief: { judgement: worst, advice: [worst, worst, worst], missing: [worst, worst, worst] },
      extraMissing: [worst],
    })
    expect(text.length).toBeLessThanOrEqual(TG_TEXT_LIMIT)
    expect(text.startsWith('判断为真实攻击')).toBe(true)
    expect(text.endsWith(LINK)).toBe(true)
  })

  it('动态内容 HTML 转义；英文分支同样无 AI 字样与 confidence', () => {
    const evil = renderInvestigationNote({ ...base, verdict: 'TRUE_POSITIVE', brief: { judgement: '<a href="https://evil.example">x</a> & y', advice: [], missing: [] } })
    expect(evil).not.toContain('evil.example">')
    expect(evil).toContain('&lt;a href=&quot;https://evil.example&quot;&gt;x&lt;/a&gt; &amp; y')

    const en = renderInvestigationNote({
      ...base,
      lang: 'en',
      verdict: 'TRUE_POSITIVE',
      brief: {
        judgement: 'As an AI assistant, I cannot query CloudTrail. The IP also ran actions as IAM user alice, likely the owner. Confidence 80%.',
        advice: ['Confirm with Alice'],
        missing: ['login type'],
      },
    })
    expect(en.split('\n')).toEqual([
      'Assessed as a true positive: The IP also ran actions as IAM user alice, likely the owner.',
      'Next steps: Confirm with Alice',
      'Missing: login type',
      'TKT-202601-000042　<a href="https://sd.example.com/tickets/cmtk16">Open ticket →</a>',
    ])
  })
})

describe('评论 / 追问笔记', () => {
  it('追问回答：整段模型输出 → ≤8 行短笔记，无 AI 字样 / 内部 ID / 小标题 / 第一人称 / 置信度', () => {
    const text = renderFollowupNote({ ...base, shortId: 'abcd1234', body: RAW_MODEL_TEXT })
    const lines = text.split('\n')
    expect(lines.length).toBeLessThanOrEqual(NOTE_MAX_LINES)
    expect(lines[0]).toBe('追问回复 #abcd1234')
    expect(lines.at(-1)).toBe(FOOTER)
    const body = plain(text)
    expect(body).not.toMatch(AI_WORDING)
    expect(body).not.toMatch(INTERNAL_ID)
    expect(body).not.toMatch(FIRST_PERSON)
    expect(body).not.toMatch(MD_HEADING)
    expect(body).not.toMatch(/现状梳理|处置建议|让我|以下先|仅供参考|85%/)
    expect(body).toContain('同时段该 IP 有 IAM 用户 alice 的操作，疑似本人。')
    expect(body).toContain('root 日常使用风险高，建议改用 IAM 用户。')
  })

  it('普通评论：同一套规则，抬头转义，超过 8 行截断', () => {
    const body = Array.from({ length: 20 }, (_, i) => `第 ${i + 1} 行：主机 sg-api-${i} 已核查。`).join('\n')
    const lines = renderCommentNote({ ...base, header: '[API] 服务台（API：<sync>） · 内部备注 · TKT-202601-000042', body }).split('\n')
    expect(lines).toHaveLength(NOTE_MAX_LINES)
    expect(lines[0]).toBe('[API] 服务台（API：&lt;sync&gt;） · 内部备注 · TKT-202601-000042')
    expect(lines[6]).toBe('第 6 行：主机 sg-api-5 已核查。')
    expect(lines.at(-1)).toBe(FOOTER)
  })

  it('全被滤掉时给一句「详细内容见工单」，不发空笔记', () => {
    const text = renderFollowupNote({ ...base, shortId: 'x1', body: '## 现状梳理\n我没有工具。' })
    expect(text.split('\n')[1]).toBe('详细内容见工单')
  })

  it('转义撑长后仍单段 HTML 不超过 4096（逐级收紧每行长度）（审查 L3）', () => {
    const body = Array.from({ length: 6 }, () => '"<a&'.repeat(300)).join('\n')
    const text = renderFollowupNote({ ...base, shortId: 'x1', body })
    expect(text.length).toBeLessThanOrEqual(TG_TEXT_LIMIT)
    expect(text.endsWith(LINK)).toBe(true)
    expect(text.split('\n')).toHaveLength(NOTE_MAX_LINES)
  })
})

describe('自由文本兜底清洗', () => {
  it('scrubInternalIds：去掉 alert:<cuid>、step:N/<tool>、cuid；保留 IP、工单号、哈希与「Splunk alert: Brute force」正文（审查 L2）', () => {
    expect(scrubInternalIds('root 登录（alert:cexamplealert000000000001）')).toBe('root 登录')
    expect(scrubInternalIds('见 step:3/cloudtrail_lookup，结论成立')).toBe('见，结论成立')
    // 裸的 c+24 位不按形状删（可能是 IOC），只删带前缀的与已知 id
    expect(scrubInternalIds('工单 cexamplealert000000000001 已关联')).toBe('工单 cexamplealert000000000001 已关联')
    expect(scrubInternalIds('见 ticket:cexamplealert000000000001， 命中 inv:cexamplealert000000000001')).toBe('见，命中')
    expect(scrubInternalIds('Splunk alert: Brute force against root')).toBe('Splunk alert: Brute force against root')
    const keep = '203.0.113.45 TKT-202601-000042 d41d8cd98f00b204e9800998ecf8427e sha256:e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
    expect(scrubInternalIds(keep)).toBe(keep)
  })

  it('IOC 不被当成 cuid 删掉：DGA 域名、dll 文件名、路径、长用户名、邮箱（审查 M1）', () => {
    const iocs = [
      'cxk4q9zr7bnm2wplt8yd5vhgsa.top',
      'C:\\Windows\\Temp\\cxk4q9zr7bnm2wplt8yd5vhgsa.dll',
      '/tmp/cxk4q9zr7bnm2wplt8yd5vhgsa',
      'svc_cxk4q9zr7bnm2wplt8yd5vhgsa',
      'cxk4q9zr7bnm2wplt8yd5vhgsa@corp.example',
      // 长度不是 25 的同类串
      'cxk4q9zr7bnm2wplt8yd5vhgsaq',
      'cxk4q9zr7bnm2wplt8yd',
    ]
    for (const ioc of iocs) expect(scrubInternalIds(`外联 ${ioc} 命中情报`)).toBe(`外联 ${ioc} 命中情报`)
  })

  it('stripMarkdown 只去成对包裹的 __x__，svc__backup、__init__.py 不动（审查 L1）', () => {
    expect(cleanAnalystField('进程 __init__.py 由 svc__backup 拉起。', 200)).toBe('进程 __init__.py 由 svc__backup 拉起。')
    expect(cleanAnalystField('这是 __重点__ 主机。', 200)).toBe('这是 重点 主机。')
  })

  it('cleanAnalystLines：截断行数与每行长度；丢小标题、过程话、免责与 AI 字样的句子', () => {
    const lines = cleanAnalystLines(RAW_MODEL_TEXT, { maxLines: 3, maxLineChars: 20 })
    expect(lines).toHaveLength(3)
    for (const l of lines) {
      expect(Array.from(l).length).toBeLessThanOrEqual(20)
      expect(l).not.toMatch(AI_WORDING)
    }
    expect(cleanAnalystLines('调查完成。\n调查中，请稍候。\nLet me check that.\n', { maxLines: 5, maxLineChars: 100 })).toEqual([])
  })

  it('英文自指只按独立词命中：the model / we / AI 句子丢，model.exe / my-db01 句子留', () => {
    expect(cleanAnalystField('The model cannot see EDR data.', 200)).toBe('')
    expect(cleanAnalystField('We checked the host.', 200)).toBe('')
    expect(cleanAnalystField('Flagged by the AI.', 200)).toBe('')
    expect(cleanAnalystField('model.exe wrote to my-db01.', 200)).toBe('model.exe wrote to my-db01.')
    expect(cleanAnalystField('作为语言模型无法访问日志。', 200)).toBe('')
    expect(cleanAnalystField('按威胁模型属于初始访问。', 200)).toBe('按威胁模型属于初始访问。')
  })

  it('紧挨汉字的 AI / GPT / 模型 也要拦；AI-generated 拦、ai-svc 留；白名单里的「模型」留（第三轮复查 M1）', () => {
    for (const s of [
      '经AI分析，该 IP 为扫描器。',
      '根据AI研判，属于撞库。',
      '经GPT判断该行为可疑。',
      '经模型分析，185.220.101.7 为 Tor 出口。',
      '模型判断为暴力破解。',
      'AI-generated summary: brute force from 203.0.113.45.',
      'AI-powered triage flagged the host.',
    ]) {
      expect(cleanAnalystField(s, 200)).toBe('')
    }
    for (const s of [
      'ai-svc 与 AI-svc 上出现异常进程。',
      '按数据模型字段 src_ip 关联。',
      '安全模型要求 root 不日常使用。',
      '下发了恶意模型文件 payload.pt。',
      '对照威胁模型属于横向移动。',
      'model.exe 由 I-admin 在 my-db01 上执行。',
    ]) {
      expect(cleanAnalystField(s, 200)).toBe(s)
    }
  })

  it("AI's / AI/ML / 小写 ai / AI-native / AI-detected 也拦；AI-SRV01、AI-svc、ai-svc、AI-admin 留（第四轮 L1）", () => {
    for (const s of [
      "AI's assessment: brute force from 203.0.113.45.",
      'AI/ML 检测到 root 异常登录。',
      'ai 分析显示该 IP 为扫描器。',
      '根据ai研判属于撞库。',
      'AI-native triage flagged sg-api.',
      'AI-detected anomaly on sg-api.',
    ]) {
      expect(cleanAnalystField(s, 200)).toBe('')
    }
    for (const s of [
      'AI-SRV01 上出现异常进程。',
      'AI-svc 与 ai-svc 被横向访问。',
      'AI-admin 账号登录了 AI-gw。',
      '/opt/ai/run.sh 被改写。',
      'AI-backup 主机的快照被删除。',
    ]) {
      expect(cleanAnalystField(s, 200)).toBe(s)
    }
  })

  it('「I/O」不是第一人称 I：整句保留；独立的 I 仍丢（终审小修）', () => {
    for (const s of ['磁盘 I/O 异常升高，疑似勒索加密。', 'Host I/O spiked on db01.']) {
      expect(cleanAnalystField(s, 200)).toBe(s)
    }
    expect(cleanAnalystField('I checked the host.', 200)).toBe('')
    expect(cleanAnalystField("I'm not sure.", 200)).toBe('')
  })

  it('「模型」白名单：检测 / 评分 / 识别 / 基线 / 行为 / 机器学习模型与「AI 模型权重」保留（第四轮 L2）', () => {
    for (const s of [
      'UEBA 检测模型触发：账号 root 异常登录。',
      '异常评分模型给出高分。',
      '行为基线模型显示登录时段异常。',
      '攻击者窃取了 AI 模型权重并外传到 185.220.101.7。',
      '机器学习模型服务被未授权访问。',
    ]) {
      expect(cleanAnalystField(s, 200)).toBe(s)
    }
  })

  it('中文实体里的空格原样保留：路径、多个账号、带空格的文件名（第四轮 M1）', () => {
    for (const s of [
      'C:\\Users\\张三\\新建 文件夹\\evil.exe 被执行。',
      '账号 张三 李四 在同一时段登录。',
      '附件 文件名 合同 2024.docx.exe 为伪装。',
    ]) {
      expect(cleanAnalystField(s, 200)).toBe(s)
    }
    // 删 id 留下的空隙才收：中文之间直接接上，英文之间留一个空格
    expect(scrubInternalIds('告警 cmzz00000000000000000001 与调查 关联', ['cmzz00000000000000000001'])).toBe('告警与调查 关联')
    expect(scrubInternalIds('host cmzz00000000000000000001 was hit', ['cmzz00000000000000000001'])).toBe('host was hit')
  })

  it('百分比只在跟着置信度 / confidence 时去掉，其他百分比不动（第三轮复查 L3）', () => {
    expect(cleanAnalystField('CPU 占用 95%，出站流量增长 300%。', 200)).toBe('CPU 占用 95%，出站流量增长 300%。')
    expect(cleanAnalystField('扫描器例行探测（置信度 90%）。', 200)).toBe('扫描器例行探测。')
  })

  it('cleanAnalystField：多行压一行；全句被滤掉返回空串；「本人」不是第一人称', () => {
    expect(cleanAnalystField('第一句。\n第二句。', 100)).toBe('第一句。第二句。')
    expect(cleanAnalystField('First line.\nSecond line.', 100)).toBe('First line. Second line.')
    expect(cleanAnalystField('我手上没有工具可以查。', 100)).toBe('')
    expect(cleanAnalystField('疑似本人操作。', 100)).toBe('疑似本人操作。')
  })

  it('按代码点截断，不劈开 emoji 代理对（审查 M3）', () => {
    const s = '告警' + '\u{1F6A8}'.repeat(10)
    const cut = oneLine(s, 5)
    expect(cut).toBe('告警\u{1F6A8}\u{1F6A8}…')
    expect(cut).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/)
    // 调查结论的 clipCp / parseBrief 同一要求，用例在企业版 tests/ee/soc-investigation.test.ts
  })
})

describe('审批依据、署名', () => {
  it('rationaleLine：清洗后为空写「依据见工单」，不退回原句（审查 M2）', () => {
    expect(rationaleLine('我作为 AI 助手认为应封禁。')).toBe('依据见工单')
    expect(rationaleLine('step:1 显示 185.220.101.7 为 Tor 出口。')).toBe('依据：显示 185.220.101.7 为 Tor 出口。')
  })

  it('outboundActorName：独立词 AI / Copilot、助手、（AI）括注换成服务台，Key 名保留；Kai / Aiden / ai-ops 不动（审查 L5）', () => {
    expect(outboundActorName('SignalDesk 值班助手（AI）（API：splunk-sync）')).toBe('服务台（API：splunk-sync）')
    expect(outboundActorName('Splunk Copilot')).toBe('服务台')
    expect(outboundActorName('Splunk AI（API：sync）')).toBe('服务台（API：sync）')
    for (const name of ['王主管（API：splunk-sync）', 'Splunk Bot（API：Splunk 同步）', 'API：AI-sync', 'Kai Chen', 'Aiden', 'ai-ops', 'Mai']) {
      expect(outboundActorName(name)).toBe(name)
    }
  })
})
