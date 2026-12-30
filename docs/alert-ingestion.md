# 接入你的监控系统

把任何监控/告警系统接进 SignalDesk，让它自动建单、挂 SLA、按排班分派。

适用于 Zabbix、Prometheus、动环平台、BMS/DCIM 网关，以及任何能发 HTTP POST 的系统。

> 契约由 `tests/server/alert-webhook-contract.test.ts` 守着。改本文任何字段定义，
> 必须同步改那个用例 —— 反之亦然。

---

## 1. 三步接入

### 第 1 步：建 Webhook 配置

「接入 → Webhook 接入」，新建一条，拿到 `secret`。

也可以走 API：

```
POST /api/configs/webhooks
```

### 第 2 步：让监控系统 POST 过来

```
POST https://<你的域名>/api/alerts/webhook/<provider>
Authorization: Bearer <secret>
Content-Type: application/json
```

`<provider>` 随便填一个能认出来源的名字（`zabbix` / `bms` / `dcim` / `nms`…）。

**不需要事先在 SignalDesk 里登记这个名字。** 除了内置的 `splunk` / `elk` / `wazuh`
走各自的原生格式解析，其余一律按下面的通用格式处理。
其余来源在告警的来源字段里记为 OTHER，原名记成标签 `source:<provider>`（如 `source:zabbix`），按标签可以筛出某个来源的告警。

### 第 3 步：验证

看管理后台的 Webhook 列表 —— 成功次数会涨，失败会记下最后一次的原因。

---

## 2. 通用格式

只有 `title` 是实际必要的，其余全部可选。**但强烈建议给 `ruleName` + 主机名**，
理由见 §3 去重。

```jsonc
{
  "title":       "机房 A 冷通道温度越限",     // 建议必给，缺失显示为 "Alert"
  "description": "3 号点位 38.2℃，阈值 35℃",
  "severity":    "HIGH",                      // 见 §4，缺失或认不出为 MEDIUM
  "alertId":     "12345",                     // 缺失自动生成 ALT-<时间戳>-<随机串>
  "ruleName":    "冷通道温度 > 35",           // 见 §3
  "hostnames":   ["crac-a-03"],               // 见 §3
  "category":    "暖通",                      // 用于分派规则与自动化条件
  "tags":        ["hvac", "roomA"],
  "alertTime":   "2026-09-07T10:00:00Z",      // ISO 8601，非法值回落当前时间
  "fingerprint": "",                          // 见 §3，通常留空让系统生成
  "sourceIps":   [],
  "destIps":     [],
  "usernames":   []
}
```

### 字段别名

有些系统的模板不方便改字段名，这几个键等价（左右任选其一）：

| 规范名 | 别名 |
|---|---|
| `alertId` | `id` |
| `title` | `name` |
| `description` | `message` |
| `severity` | `priority` |
| `ruleName` | `rule_name` |
| `sourceIps` | `src_ip` |
| `destIps` | `dest_ip` |
| `hostnames` | `host` |
| `usernames` | `user` |
| `alertTime` | `timestamp` |

**数组字段收标量**：`"host": "ups-01"` 和 `"hostnames": ["ups-01"]` 等价。单主机时不必包数组。

---

## 3. 去重：`fingerprint` 决定一切

同租户下，**同 fingerprint 的活跃告警只会有一条**。重复上报只增加 `occurrenceCount`，
不会重复建单。这是告警风暴下唯一的保护。

- **留空**（推荐）：系统按 `ruleName + 主实体` 生成。主实体优先级：主机名 > 源 IP > 用户名 > 目标 IP。
- **自己填**：原样使用。仅在你的系统已有稳定事件 ID 时才这么做。

### 关键：别把动态数值写进标题以外的地方

```jsonc
// 好：标题带数值无所谓，指纹锚定规则名 + 主机
{ "title": "冷通道温度 38.2℃", "rule_name": "冷通道温度 > 35", "host": "crac-a-03" }
{ "title": "冷通道温度 39.7℃", "rule_name": "冷通道温度 > 35", "host": "crac-a-03" }
// ↑ 这两条指纹相同，合并成一条告警 + 一张工单

// 坏：规则名带了数值 → 每次采样指纹都不同 → 去重完全失效
{ "rule_name": "冷通道温度 38.2 超过 35", "host": "crac-a-03" }
```

`ruleName` 与所有主实体字段**全部缺失**时，只能退回对 `title` 做哈希 ——
标题一变指纹就变，去重形同虚设。所以务必给 `ruleName` 和主机名。

### 恢复事件：告警条件解除时自动解决

告警恢复时再 POST 一次**同指纹**的报文（同 `ruleName` + 同主机，或同一个 `fingerprint`），并带上下面任一字段：

| 字段 | 取值 | 适用 |
|---|---|---|
| 顶层 `status` | `resolved` / `recovered` / `ok` | 通用格式（Alertmanager、Grafana 的写法） |
| 顶层 `event_type` | `recovery` / `resolved` | 通用格式（Zabbix media type 可直接写） |
| 结果行 `sd_event_type` | `recovery` / `resolved` | Splunk：在 SPL 里 `\| eval sd_event_type="recovery"`。Splunk **只认这个字段** |

SignalDesk 把同指纹的活跃告警置为已解决，**不新建告警或工单**，返回 `{ recovery: true, recovered: true|false }`
（不回显指纹）。没解决时一律只回 `recovered: false`，原因只记在服务端日志里，不必重试。几条限制：

- 必须带 `fingerprint` 或规则名（`ruleName` / Splunk 的 `search_name`），否则 400。
- 只解决**同一来源、同一接入凭据（API Key）**送进来的告警；换一个 key 发的恢复事件不生效。
  **轮换接入 key 之后，轮换前入库的告警收不到新 key 发来的恢复事件**（fail-safe：宁可不自动恢复，由人工处理），
  轮换时请先处置完旧告警，或接受它们需要手动关闭。
- **安全告警默认不接受恢复事件**（安全告警的判定见下面「安全告警与运维告警」）。租户可在「自动化 → 告警策略」显式开启。
- Splunk 结果行里 ES notable 自带的 `status` / `status_label` 是分析员的处置状态，不当作恢复。

租户开了「全部恢复则自动解决工单」时，只有同时满足以下条件的工单才会自动置为已解决：分类在运维类分类清单里、
名下每条告警都来自运维告警来源清单、没有任何一条是安全告警。

### 安全告警与运维告警：拿不准就按安全

安全告警**不能**被维护窗口 / 静默压制（除非主管勾了「包括安全告警」）、**不接受**恢复事件（除非租户开启）、
**不会**被「全部恢复则自动解决工单」关掉、不受计数阈值约束。判定按顺序（webhook 路径里的来源名不区分大小写，
去掉 `-` `_` 后比较，如 `palo-alto` = `paloalto`）：

1. 带 MITRE 战术 / 技术 → 安全；
2. 带安全标签 → 安全：Splunk ES 特征（ES app、ES 的 sid、`Access|Endpoint|Network|Threat|Identity|Audit - … - Rule` 命名的
   关联搜索、notable 字段、`security_domain`、结果行的 MITRE 字段）、Copilot 推送、Elastic Security 检测规则，
   或接入方自己打的 `security` / `security:*` 标签；
3. 来源在**已知安全来源**里 → 安全（声明 ops 也不行）：fortigate、paloalto、checkpoint、cloudflare、waf、imperva、f5、
   akamai、crowdstrike、sentinelone、defender、carbonblack、suricata、snort、zeek、elastic、kibana、wazuh、qradar、
   sentinel、aws、guardduty、securityhub、qualys、tenable、nessus、rapid7、edr 等；
4. 来源在**已知运维来源**里 → 运维：只收纯监控来源 zabbix、cloudwatch、nagios、icinga、uptime*（uptimerobot、uptimekuma …）、
   pingdom、bms、dcim；
5. **其余来源默认按安全**，报文声明 `sd_class="ops"` 才算运维。包括 splunk、elk、other、任何没登记的名字，
   以及会承载安全告警的汇聚 / 转发平台：prometheus、alertmanager、grafana、datadog、newrelic、pagerduty、opsgenie
   （Datadog Cloud SIEM、PagerDuty 转发的 GuardDuty、Alertmanager 承载的 Falco 都会经它们进来）。

所以经 Splunk / ELK / 自定义来源进来的**运维 / 业务告警**（支付成功率下跌、网关 5xx、RDS、对账失败……）必须在报文里声明
`sd_class="ops"`，否则会按安全告警处理（压不了、恢复不了、不自动解决）。Splunk 在 SPL 末尾加一行：

```spl
index=payments sourcetype=gateway status>=500
| stats count by host
| where count > 100
| eval sd_class="ops"
```

ELK Watcher 的合并与恢复：

- 报文只涉及一台主机：按 `watch_id` + 主机合并，每台主机各自成告警。想要这种效果，给 Watcher 的 webhook 动作加 `foreach`。
- 一份报文带多台主机：按 `watch_id` 合并成一条，全部主机列在描述里，后来新增的主机写进工单时间线。
  维护窗口与按主机的静默只比对第一台。
- 恢复报文带主机（`host.name` 等）：只恢复这些主机；规则级的那条要全部主机都恢复才关。
- 恢复报文不带主机：恢复这个 watch 名下的全部活跃告警。报文里只能有 `watch_id`、`status`、`execution_time`、`metadata`、
  `severity`、`sd_class` 这类字段，或查询结果为空的 `ctx`；有不认识的字段时，不会关闭各主机自己的告警。

Watcher webhook 动作的 `body` 建议这样写（在 Elasticsearch 8.17 上实测过；加不加 `foreach` 都用这一份）：

```text
{"watch_id":"{{ctx.watch_id}}","severity":"high","metadata":{"name":"{{ctx.metadata.name}}"},
 "ctx":{"execution_time":"{{ctx.execution_time}}","payload":{{#toJson}}ctx.payload{{/toJson}}}}
```

每台主机各自成告警时，在动作上加 `"foreach": "ctx.payload.hits.hits"`。

建议在 Watcher 报文里带上 `"execution_time": "{{ctx.execution_time}}"`，
SignalDesk 据此区分网络重试和再次触发；不带也不会丢告警，只是告警处置后的重试会另建一条。

ELK Watcher 在 webhook body 顶层（或 `ctx`）带上 `"sd_class": "ops"`；通用格式在报文顶层带 `"sd_class": "ops"`。
Prometheus / Alertmanager 在告警规则里加 label（也认 annotations、`commonLabels`；批量报文 `alerts[]` 要求
`commonLabels` 声明，或每一条 alert 都声明）：

```yaml
- alert: GatewayHigh5xx
  expr: sum(rate(http_requests_total{code=~"5.."}[5m])) > 50
  labels:
    severity: high
    sd_class: ops
```

报文里自带的 `source:*`、`sd_class:*` 标签会被丢弃：来源由 webhook 路径决定，运维声明只认 `sd_class` 字段。
`sd_class` 是多值（数组、逗号分隔）时，**全部**取值都是 `ops` 才算；声明了 ops 但报文同时带安全特征的，
仍按安全告警（安全优先）。升级前入库的这类告警没有这个声明，全部按安全告警处理。

同指纹的告警后续上报时：带来的安全标签、MITRE 并进库里的告警（只增不减），严重度只升不降 ——
窗口里一条 MEDIUM 后来升到 CRITICAL，库里也是 CRITICAL，窗口结束的摘要会报它。

**维护窗口 / 静默的结束摘要**由后台巡检每 5 分钟发一次，只回看最近 8 天内结束的规则：
worker 停机超过 8 天，这期间结束的窗口 / 静默不会再补发摘要（被压制的告警仍可在告警列表按「压制状态」筛出）。
---

## 4. 严重度与工单优先级

`severity` 大小写不敏感，按下表归一，再映射成工单优先级。表里的数字只用于通用格式：Splunk 的数字严重度
1 最低（`1` → INFO，`5` / `6` → CRITICAL），Wazuh 按 `rule.level` 换算（12 以上 → CRITICAL）：

| 你可以填 | 归一为 | 工单优先级 |
|---|---|---|
| `CRITICAL` `FATAL` `EMERGENCY` `1` | CRITICAL | **P1** |
| `HIGH` `ERROR` `MAJOR` `2` | HIGH | **P2** |
| `MEDIUM` `WARNING` `MODERATE` `3` | MEDIUM | **P3** |
| `LOW` `MINOR` `4` | LOW | **P4** |
| `INFO` `INFORMATIONAL` `5` | INFO | **P4** |

认不出来的值一律 MEDIUM → P3。**不会报错**，所以拼错了不会有人告诉你 —— 对着这张表填。

**默认 INFO 只入库、不建单**（最低建单严重度默认 LOW）。**这是升级后的行为变化**：升级前 INFO 告警
（含 Zabbix 映射成 INFO 的 Information / Not classified、Splunk 数字严重度 1）都会建 P4 工单，升级后只入库，
在告警列表里按「压制状态 → 低于建单级别」可以筛出来。要保持旧行为，在「自动化 → 告警策略」把最低建单严重度
改回「信息」，或只对某个来源覆盖。

还可以设「同一指纹 N 分钟内出现 M 次才建单」。计数阈值不压 HIGH 及以上（可配）的告警，也不压安全告警。
维护窗口与静默命中的告警同样只入库不建单，响应里带 `suppressed: true` 与 `suppressReason`；
维护窗口与静默默认不压安全告警，要压需 SOC 主管或平台管理员显式勾选「包括安全告警」。

---

## 5. 签名校验（可选，公网暴露时建议开）

Webhook 配置里打开「验证签名」，之后每个请求要带：

```
X-Webhook-Signature: sha256=<HMAC-SHA256(请求原始 body, secret) 的 hex>
```

（签名头名称可在配置里改；`sha256=` 前缀可带可不带。）

Node.js 示例：

```js
const sig = require('crypto').createHmac('sha256', secret).update(rawBody).digest('hex')
```

比对是常量时间的，不会通过响应时间泄漏 HMAC。

---

## 6. 限流

单个 Webhook 有每分钟上报配额（默认 300，`WEBHOOK_RATE_LIMIT_PER_MIN` 可调）。
超了返 429，这条告警没有入库，上报方要重试。它不受全站每 IP 每分钟 200 次的限制。建单链路每请求要多次读写数据库，这道闸是防止一次告警风暴打穿数据库。

密钥认证失败另按来源 IP 计数：同一 IP 每分钟失败满 200 次后，无效密钥改返 429（不再是 401），
同一 IP 上密钥有效的上报不受影响。

**采集层侧也要收敛**：告警抑制、依赖关系、恢复通知合并，都该在监控系统里做完再发过来。
一台核心交换机挂了带出两百条下游告警，那两百条不该都变成工单。

---

## 7. 接入示例

### Zabbix

用 Media Type（Script 类型）推送。脚本可直接吐通用格式，无需在 SignalDesk 侧适配：

```javascript
// Zabbix → SignalDesk
var params = JSON.parse(value)

// Zabbix 的严重度必须显式映射，不能透传：
//   Zabbix 是 0 未分类 → 5 灾难（数字越大越严重）
//   §4 的数字列是 syslog 风格（1 最严重），方向相反 —— 直接传数字会把灾难映成 P4。
//   而 {EVENT.SEVERITY} 返回的是名字（"Disaster" 等），也不在 §4 的表里。
var SEVERITY = {
  'Disaster':       'CRITICAL',
  'High':           'HIGH',
  'Average':        'MEDIUM',
  'Warning':        'MEDIUM',
  'Information':    'INFO',
  'Not classified': 'INFO',
}

var req = new HttpRequest()
req.addHeader('Content-Type: application/json')
req.addHeader('Authorization: Bearer ' + params.token)

var payload = {
  alertId:     params.eventId,
  title:       params.eventName,
  description: params.eventOpdata || params.eventName,
  severity:    SEVERITY[params.eventSeverity] || 'MEDIUM',
  rule_name:   params.triggerName,     // 触发器名，不含当前测量值
  host:        params.hostName,
  category:    params.hostGroup,
  tags:        params.eventTags ? params.eventTags.split(',') : [],
  timestamp:   params.eventTime,
}

var resp = req.post(params.url + '/api/alerts/webhook/zabbix', JSON.stringify(payload))
// 任何 2xx 都算成功：201 = 新告警（新建工单，或归并进已有工单，响应带 correlated: true），
// 200 = 重复告警已去重（响应带 deduplicated: true）。只认 200 会把每条新告警判成失败并重试
var status = req.getStatus()
if (status < 200 || status >= 300) throw 'SignalDesk 返回 ' + status + ': ' + resp
return resp
```

**返回码**：`201` = 新告警已入库（新建了工单，或按关联规则归并进已有工单，响应里
`correlated: true`）；`200` = 与活跃告警指纹相同，按重复去重（`deduplicated: true`，只累加
次数）。两者都是成功。脚本要按 2xx 判断，别写死 `200`，否则 Zabbix 会把每条新告警标成发送
失败并反复重试。

两个坑，都会静默出错：

- **`rule_name` 用触发器名，不是事件名。** 事件名常带当前测量值（"温度 38.2℃"），
  每次采样都不同，去重直接失效（见 §3）。
- **严重度必须显式映射，不能透传数字。** 方向相反，透传会把最严重的告警变成 P4，
  而且不报错 —— 没人会发现，直到某次真事故躺在 P4 队列里没人看。

同类映射对任何厂商都要做一遍：**先确认对方的数值方向，别假设和 §4 一致。**

### Prometheus / Alertmanager

Alertmanager 的 webhook payload 格式固定，且一个 POST 带 `alerts[]` 数组，
不能直接送进来。中间放一个拆包脚本，逐条转成通用格式再 POST。

拆包脚本属于部署侧适配，不在本产品内 —— 每套 Alertmanager 的 label 命名都不一样，
做进产品就成了对某一家的特化。

### Splunk / Splunk ES

用随仓库提供的告警动作插件 `integrations/splunk/signaldesk_alert`，**不要用 Splunk 自带的
Webhook 动作**：它只能填 URL、带不了 `Authorization` 头，SignalDesk 会一律回 401。

装好插件后，在它的设置页填 SignalDesk 地址和 API Key（Key 加密存进 Splunk 凭据库）。之后
在任意告警或 ES 关联规则的动作里选「Send to SignalDesk」即可；ES 里它也出现在 notable
的 Adaptive Response 列表中。安装与权限细节见插件目录的 README。

- 告警设为「每条结果触发」：每条结果发一次。设为「触发一次」：整批结果逐条发出，
  上限 `max_results`（默认 100），防止一次搜索打满 §6 的限流。
- 去重按「规则名 + 主实体」（主机 > 源 IP > 用户 > 目标 IP），同一条规则命中不同主机会各自建单。
- 严重度优先取 ES 的 `urgency`，没有再取 `severity`。
- 分类优先取结果行的 `security_domain`（notable 行带）；关联搜索的结果行不带域，插件 1.1.0 起从关联搜索
  配置 `action.notable.param.security_domain` 读出，放在报文顶层 `security_domain` 一并发来。旧版插件或非 ES
  搜索没有这个字段，分类照旧。插件报文（带 `result`）时顶层这个字段只用于分类，不参与安全 / 运维判定。
- **升级到插件 1.1.0 的影响**：ES 关联搜索产生的告警与工单，分类从 `SPLUNK`（分类为空时回落的来源名）变为
  安全域（`network` / `access` / `endpoint` / `threat` 等），新建工单沿用新分类。升级前请复核按分类配置的规则：
  SLA 规则的分类匹配、按分类自动分派、自动化规则里以分类为条件的规则。原来匹配 `SPLUNK` 的规则对这些
  工单不再生效，需要改成匹配对应的安全域，或补上新的分类。
- 风险类 notable 只带 `risk_object`：`user` 类型进用户名，`system` 类型的 IP 进源 IP、其余进主机。
- `results_link` 附在告警描述末尾，可从工单点回 Splunk。
- 结果行本身是 ES notable 时（Incident Review 里对 notable 执行 Adaptive Response、
  `` `notable` | sendalert signaldesk ``、Copilot 推送；判据是行里有 notable 的 `event_id`
  或 `orig_host` / `orig_sid` / `rule_id`）：行里的 `host` 是 ES 搜索头本身，不用；主机取
  `orig_host`（没有时取 `dest` / `src` 里的主机名）。标题优先 `rule_title`，规则名优先
  `rule_name`，都没有才用 `search_name`（手工 notable 的 `search_name` 是「Manual Finding Event - Rule」这类通用名）。
  关联搜索告警动作发来的规则结果行不受影响，照旧用 `host` 与 `search_name`。
- 同一条规则对同一实体的重复触发去重进同一条告警，但每次触发的 `sid`（结果行是 notable 时还有
  `event_id`）都记在告警上（最多 200 条，超出只留最近的）：开了 ES 回写时，每一次触发生成的
  notable 都会被认领、随工单状态回写，而不只是第一次的。
- RST Splunk AI Copilot 推送的工单（报文带 `source: "copilot"` 与 `report`）：调查报告放在告警描述
  与工单描述的最前面（完整保留，上限 20,000 字），原始事件附后，并打 `via:copilot` 标签。

### 通用（curl 自测）

```bash
curl -X POST https://<域名>/api/alerts/webhook/test \
  -H "Authorization: Bearer <secret>" \
  -H "Content-Type: application/json" \
  -d '{"title":"接入测试","severity":"LOW","rule_name":"conn-test","host":"probe-01"}'
```

返回 `{"success":true,"data":{"alertId":"...","ticketId":"...","ticketNumber":"..."}}` 即接通（合并进已有工单时同样带 `ticketNumber`）。
重复执行会看到 `"deduplicated":true` —— 那说明去重也正常。

---

## 8. 排查

| 现象 | 原因 |
|---|---|
| 401 缺少签名头 | 开了签名校验但没发 `X-Webhook-Signature` |
| 401 签名验证失败 | HMAC 算的是**原始 body 字节**，不是重新序列化后的 JSON |
| 429 | 触发限流，见 §6 |
| 建了告警没建工单 | 归并进了已有活跃工单，查该告警的 `ticketId`；`ticketId` 为空时看响应里的 `suppressReason`：`MAINTENANCE` 维护窗口、`SILENCE` 静默、`SEVERITY_THRESHOLD` 低于最低建单严重度、`COUNT_THRESHOLD` 未达到计数阈值 |
| 每次上报都新建一条告警 | 指纹不稳定，见 §3 —— 十有八九是 `ruleName` 带了动态数值 |
| 工单优先级全是 P3 | `severity` 的值不在 §4 的表里，被兜底成 MEDIUM |
| 标题全是 "Alert" | 没给 `title`，也没给 `name` |

---

## 9. 邮件建单的双向往来

除了 Webhook，客户也可以直接发邮件报单：在「接入 → 邮件建单」配一个 IMAP 收件箱，系统定时拉未读邮件建单，
主题里带 `[TKT-YYYYMM-NNNNNN]` 的回信追加到原工单（`server/services/inbound-mail.ts`）。

### 服务台的回复会发回给发件人

发件人不是本租户用户（外部客户、供应商）时，工单没有「报单人」账号，此前服务台在系统里写的对外回复
对方收不到。现在服务台成员在这类工单上发**对外评论**时，系统会给建单那封信的发件地址回一封邮件
（`server/services/mail-reply.ts`）：

| 项 | 规则 |
|---|---|
| 收件人 | 只发给建单那封信的原始发件地址。不抄送，不发给后续回信的其他人 |
| 主题 | `Re: [工单号] 工单标题`。用工单标题而不是原邮件主题：来信主题由对方决定，分析员改掉标题即可不再复述。工单号固定在最前，标题过长时只截标题 |
| 线程头 | `In-Reply-To` / `References` 指向原发件人的来信和之前发出的回复，客户端能串成一个会话 |
| 发件人 | 显示名统一「服务台」，不带分析员姓名和个人签名 |
| 发信渠道 | 复用「邮件服务」里已启用的 SMTP 渠道。优先选发件地址与回信 Reply-To 相同的那个，否则用最早建的 |
| Reply-To | 收件箱上配置的「回信 Reply-To 地址」；没配时，IMAP 用户名是邮箱地址就用用户名。两者都没有时**不发信**（客户的回复回不到收件箱），收件箱设置保存时也会拦下 |
| 正文 | 评论原文（超过 2 万字截断）+ 署名 + 「回复时请保留工单号」提示 |

不会发信的情况：内部评论；门户报单人或匹配到本租户用户的发件人建的单（他们已经有评论通知）；
收件箱关掉了「服务台对外评论邮件回复发件人」；收件箱推不出 Reply-To；告警、API 建的单。

**开关默认值**：升级前已有的收件箱默认关闭，管理员确认发信渠道与 Reply-To 后再打开；升级后新建的默认开启。

评论框切到对外时会提示「将通过邮件发送给 <地址>」；推不出 Reply-To 时改为提示「不会发送邮件，请先在收件箱设置
Reply-To」。发送结果写进工单时间线：「已邮件回复」或「邮件回复发送失败」，对应的评论上也会标出来。

**发件人认证提示**：伪造发件人建的单，回信会发到被冒用的真实地址，所以提示旁会标出发件人认证结论。

- 建单时把这封信的全部 `Authentication-Results` 头存下来（最多 5 条）。这个头谁都能写，发件方可以自己塞一条
  「dmarc=pass」，所以只认 authserv-id 等于收件箱「可信认证服务器标识」的那条。这个标识是本方收件服务器写进头里的
  第一个词，通常是它的主机名，例如 `mx.example.com`，可以在任意一封收到的信的原始头里看到。
- 收件箱没填这个标识时，一律显示「无法验证发件人」，不会显示通过。
- 有 DMARC 结果时只认 `dmarc=pass`。没有时，要求 `dkim=pass` 且 `header.d` 与发件人域名对齐，或 `spf=pass` 且
  `smtp.mailfrom` 的域名与发件人域名对齐（相同或互为子域）。不对齐的 pass 只说明某个域签过名，攻击者用自己的域签名、
  发件人写成受害者的域照样能拿到。
- 未通过、或可信服务器没写结论时，提示「发件人未通过可信收件服务器的邮件认证，可能是伪造」。新建的工单只提示不拦截；
  回信则不再算报单人发言：存为内部评论、不重开工单，时间线注明认证未通过或没有认证结果，由分析员判断。

### 投递与失败

- 异步投递（BullMQ 队列 `mail-reply`），评论接口不等 SMTP，发信失败不影响评论保存。
- SMTP 瞬时错误重试 3 次（30s / 60s / 120s 退避），全部失败后记「发送失败」。
  没有可用发信渠道、来源收件箱已删除、推不出 Reply-To、超出速率上限，这几类直接记失败，不重试。
- 速率上限：单张工单每小时 20 封，单租户每小时 300 封，只在每封的首次尝试计数（重试不占配额）。用环境变量
  `MAIL_REPLY_MAX_PER_TICKET_HOUR` / `MAIL_REPLY_MAX_PER_TENANT_HOUR` 调整。
- 同一条评论只发一次。回信的 Message-ID 按评论生成，重试时不变。

### 让客户的回复能落回原工单

客户直接点「回复」时，信会发到 Reply-To（没有 Reply-To 时发到发件地址）。这个地址收到的信必须能进
建单收件箱，否则对方的回复就丢在一个没人轮询的信箱里。最简单的配法：

1. 「邮件服务」渠道的发件地址就用收件箱地址（例如 `support@corp.com`）；或
2. 发件地址用 `noreply@`，在收件箱上把「回信 Reply-To 地址」填成收件箱地址。

对方回复时主题保留了工单号，就按 §9 开头的规则追加到原工单：发件地址与建单那封信相同的才算报单人回信
（对外评论，可重开已结案的单）；冒用工单号的第三方来信存为内部评论，也不会触发回信。

### 自动回复不当成客户回信

带 `Auto-Submitted`（非 no）、`X-Auto-Response-Suppress`、`Precedence: bulk/auto_reply/list`、`List-Id` 的信，
以及退信（空 Return-Path、mailer-daemon / postmaster），一律不处理。此外，带 `X-Autoreply` / `X-Autorespond` /
`X-Auto-Reply` 头，或主题以 Automatic reply、Auto-Reply、Out of Office、自动回复、自动答复、Undeliverable、
Delivery Status Notification 等开头（大小写不敏感，允许在 Re: / 回复: 之后）的信：主题带工单号的存为内部评论
（分析员能看到对方在休假或地址失效），不重开工单、不算客户发言；不带工单号的不建单。

### 排查

| 现象 | 原因 |
|---|---|
| 时间线「发送失败：没有可用的邮件发信渠道」 | 「邮件服务」里没有启用的 SMTP 渠道，或渠道缺主机 / 发件地址 |
| 时间线「发送失败：超出…上限」 | 触发速率上限，见上文 |
| 客户说收到了，回复却建了新单 | 对方客户端把主题里的 `[工单号]` 删了 |
| 客户回复没进系统 | Reply-To / 发件地址收到的信没进建单收件箱 |
| 评论框没有「将通过邮件发送给」提示 | 这张单不是外部发件人邮件建的，或收件箱关掉了回信（升级前已有的收件箱默认关闭） |
| 时间线「发送失败：收件箱没有回信地址」 | 收件箱没配 Reply-To，用户名也不是邮箱地址 |

---

## 10. 让 SIEM 回拉工单变化

SIEM 在内网、平台连不进去时（比如 Splunk ES 部署在客户 VPC 里），由 SIEM 定时来拉「上次之后有变化的工单」：
工单解决 / 关闭了就关掉对应 notable、按结案码写处置，对外处理记录同步成 notable 备注。

调用方的 API Key **必须勾选 `tickets:sync` 作用域**（在「API Key」页签发或编辑时单独勾选）。
`tickets:read` 只能按 id 查单张工单，调这个接口会返回 403；旧的 Webhook 接入凭据同样不能调。
建议给 SIEM 单独签一把只有 `tickets:sync` 的 Key。

```bash
curl "https://<域名>/api/open/tickets?updated_since=2026-10-29T00:00:00Z&limit=100&include=notes" \
  -H "Authorization: Bearer <api-key>"
```

| 参数 | 说明 |
|---|---|
| `updated_since` | ISO 8601 时间（带 `Z` 或时区偏移），返回 `updatedAt >=` 它的工单。不传 = 从头拉 |
| `cursor` | 上一页返回的 `nextCursor`，原样传回。和 `updated_since` 同时给时以 `cursor` 为准 |
| `limit` | 每页最多张数，默认 100，最大 200 |
| `include=notes` | 每张单带上最近 50 条**对外**处理记录（按时间正序）。内部备注永远不会返回 |

返回按 `(updatedAt, id)` 升序：

```json
{
  "success": true,
  "data": {
    "tickets": [
      {
        "id": "cm…", "ticketNumber": "TKT-202610-000123", "updatedAt": "2026-10-29T03:12:00.412Z",
        "deleted": false,
        "title": "…", "status": "RESOLVED", "priority": "P2",
        "closureCode": "FALSE_POSITIVE", "resolvedAt": "2026-10-29T03:12:00.000Z",
        "createdAt": "…",
        "alerts": [
          {
            "id": "cm…", "sourcePlatform": "SPLUNK",
            "externalAlertId": "scheduler__…_at_1792511820_218-0123456789ab",
            "sid": "scheduler__…_at_1792511820_218",
            "sids": ["scheduler__…_at_1792511820_218", "scheduler__…_at_1792511880_219"],
            "eventIds": ["…@@notable@@…"],
            "refsTruncated": false
          }
        ],
        "alertCount": 1,
        "alertsTruncated": false,
        "notes": [{ "id": "cm…", "createdAt": "…", "authorName": "服务台", "content": "已封禁来源 IP", "contentTruncated": false }],
        "notesTruncated": false
      },
      { "id": "cm…", "ticketNumber": "TKT-202610-000124", "updatedAt": "…", "deleted": true, "title": null, "…": null }
    ],
    "nextCursor": "MTc5…",
    "hasMore": true
  }
}
```

- `alerts` 是挂在这张单上的告警（关联归并进来的也在），取**最近有活动**（最近一次触发）的 200 条，按建立时间正序给出。
  `alertCount` 是总数，`alertsTruncated: true` 表示有长期没再触发的告警没列出来。
- `eventIds` 是这条告警历次触发对应的 notable `event_id`（同一条规则重复触发去重进同一条告警，每次的 notable
  都记着）；`sids` 是历次触发的搜索 sid（去重），没有 `event_id` 的 notable（关联搜索结果行）要靠它在 ES 里找；
  `sid` 是第一次触发的那个。`sids` 与 `eventIds` 各只给最近 50 个，超出时该告警 `refsTruncated: true`。
  不是 Splunk 来的告警这几项都为空。
  **注意**：同一条告警在两次轮询之间触发超过 50 次时，中间那些触发的 `eventId` 这个接口拿不到。
  轮询间隔要明显短于「一条规则触发 50 次」所需的时间（例如每分钟触发一次的规则，间隔不要超过半小时左右）。
- 结案只给 `closureCode`（人工结案必填，系统自动关闭为 `AUTO_*`）和 `resolvedAt`。结案说明是内部记录，
  这个接口和单张查询 `GET /api/open/tickets/:id` 都不返回。工单重开后 `closureCode` 清空。
- `notes[].authorName` 与客户门户同一口径：服务台成员一律显示「服务台」（按租户的门户语言，英文为 `Service desk`），
  不暴露分析员姓名；报单人自己写的显示原名；自动化等系统写入为 `null`。每张单最多 50 条（最近的），
  更早的还有时 `notesTruncated: true`。单条记录的 `content` 最多 4000 字符，超出部分截掉并标 `contentTruncated: true`。
- **已删除的工单**以 `deleted: true` 返回，只保证 `id`、`ticketNumber`、`updatedAt`，其余字段为 `null`、
  `alerts` 为空。删除时告警已与工单解除关联，查不出它挂过哪些 notable：请用本地记录的「工单号 → event_id」
  映射去关闭。
- 这些变化都会刷新 `updatedAt`，下一轮能拉到：状态 / 字段变更、新增对外处理记录、新告警归并进来、
  已有告警又触发了新的 notable、工单被删除。内部备注不刷新。
- 为控制响应大小，一页累计的告警条数（带 `include=notes` 时再加上处理记录条数）超过 2000 时会提前结束，
  所以一页的张数可能少于 `limit`（至少一张）。
  是否还有下一页只看 `hasMore`，不要用「张数 < limit」判断。

**怎么轮询**：`hasMore` 为 `true` 时带上 `cursor` 接着拉，直到 `false`（此时 `nextCursor` 为 `null`）。
下一轮**不要**从上次的游标续，而是用 `updated_since = 本轮见到的最大 updatedAt − 2 分钟`。
原因：并发写入时，晚提交的事务可能写下一个比你已经翻过去的时间还早的 `updatedAt`，只按游标续会把它跳过。
重叠窗口会让少数工单重复出现，所以客户端要按工单 `id` 幂等处理（关 notable、写备注前先看是否已经做过，
备注可按 note `id` 去重）。轮询间隔 2–5 分钟即可。

`updatedAt` 取的是写入那台应用实例的时钟。多实例部署时各实例主机要做 NTP 时钟同步：时钟差超过上面的
2 分钟重叠窗口，慢的那台写下的变化可能被跳过。

## 11. AI 追问与评论写回

值班人员在 Telegram 群里对工单卡片发 `/ask <问题>`，平台只记一条
**追问**，不自己调 AI。客户侧的同步程序（只能出站访问平台）按下面的流程处理：

1. `GET /api/open/followups?status=PENDING` 拉到待处理的追问；
2. 调查完，`POST /api/open/tickets/:idOrNumber/comments` 带上 `followupId` 把结论写成评论，追问随之变为 `DONE`，
   结论会以回复的方式出现在群里发问的那条消息下；
3. 查不了就 `POST /api/open/followups/:id/fail`，追问变为 `FAILED`，群里回一句「追问未完成：<原因>」。

写评论接口也可以单独用（不带 `followupId`），比如把 SIEM 侧的处置记录同步成工单备注。

### 作用域

| 接口 | 作用域 |
|---|---|
| `GET /api/open/followups` | `tickets:sync` |
| `POST /api/open/tickets/:idOrNumber/comments` | `tickets:comment` |
| `POST /api/open/followups/:id/fail` | `tickets:comment` |

`tickets:comment` 要在「API Key」页签发或编辑时单独勾选，不是默认值。旧的 Webhook 接入凭据（`WebhookConfig.secret`）
没有这两项作用域，调用返回 403。同步程序建议用一把同时勾选 `tickets:sync` 与 `tickets:comment` 的 Key。

认证同其它开放接口：`Authorization: Bearer <api-key>` 或 `X-API-Key: <api-key>`。

### 拉取追问：`GET /api/open/followups`

```bash
curl "https://<域名>/api/open/followups?status=PENDING&updated_since=2026-11-04T00:00:00Z&limit=100" \
  -H "Authorization: Bearer <api-key>"
```

| 参数 | 说明 |
|---|---|
| `updated_since` | ISO 8601 时间（带 `Z` 或时区偏移），返回 `updatedAt >=` 它的追问。不传 = 从头拉 |
| `cursor` | 上一页返回的 `nextCursor`，原样传回。和 `updated_since` 同时给时以 `cursor` 为准 |
| `limit` | 每页条数，默认 100，最大 200 |
| `status` | 可选，`PENDING` / `DONE` / `FAILED` |

```json
{
  "success": true,
  "data": {
    "followups": [
      {
        "id": "cmhk3…",
        "ticketId": "cmhk2…",
        "ticketNumber": "TKT-202611-000123",
        "question": "这台主机过去 24 小时还连过哪些 IP？",
        "requesterName": "张三",
        "status": "PENDING",
        "commentId": null,
        "failReason": null,
        "createdAt": "2026-11-04T03:12:00.412Z",
        "updatedAt": "2026-11-04T03:12:00.412Z"
      }
    ],
    "hasMore": false,
    "nextCursor": null
  }
}
```

- 按 `(updatedAt, id)` 升序。翻页与轮询方式和 §10 的工单拉取一样：`hasMore` 为 `true` 时带 `cursor` 接着拉；
  下一轮用 `updated_since = 本轮见到的最大 updatedAt − 2 分钟`，按追问 `id` 幂等处理。
- 追问写回（DONE）或报失败（FAILED）时 `updatedAt` 刷新。`commentId` 是写回的那条评论，`failReason` 是报失败的原因。
- 所在工单已删除的追问不返回。
- 同一个人在同一张单上最多同时有 3 条 `PENDING`，`question` 最多 2000 字符。

### 写评论：`POST /api/open/tickets/:idOrNumber/comments`

`:idOrNumber` 可以是工单 `id`，也可以是工单号（如 `TKT-202611-000123`）。

```bash
curl -X POST "https://<域名>/api/open/tickets/TKT-202611-000123/comments" \
  -H "Authorization: Bearer <api-key>" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: followup-cmhk3…-v1" \
  -d '{"body":"近 24 小时该主机只连过 10.30.0.5 与 10.30.0.8，均为内网 DNS。","followupId":"cmhk3…","authorName":"Splunk AI"}'
```

请求头：

| 头 | 说明 |
|---|---|
| `Idempotency-Key` | 可选，1–200 个可见 ASCII 字符（`0x21`–`0x7E`，不含空格）。同一把 API Key 用同一个值重复提交，返回第一次的结果 |

请求体：

| 字段 | 类型 | 说明 |
|---|---|---|
| `body` | string，必填 | 1–20000 字符，不能只有空白。纯文本，原样保存；推送到 Telegram 时只发清洗后的前几行 |
| `visibility` | `"internal"` \| `"public"` | 默认 `internal`（内部备注）。`public` 是对外记录，报单人在客户门户里能看到，也会出现在 §10 的 `notes` 里 |
| `authorName` | string，可选 | ≤64 字符，换行会压成空格 |
| `sourceRef` | string，可选 | ≤200 字符，外部系统里的引用（如 notable `event_id`）。没有 `Idempotency-Key` 时按它去重 |
| `followupId` | string，可选 | 要写回的追问 id |

成功返回 **201**：

```json
{ "success": true, "data": { "commentId": "cmhk4…", "followupId": "cmhk3…", "duplicate": false } }
```

`followupId` 只在请求带了它时返回。`duplicate: true` 表示这是重复提交，返回的是第一次写入的结果，没有再写一条。

- **幂等**：带 `Idempotency-Key` 时，同一把 API Key + 同一个 `Idempotency-Key` 只写一次；没有 `Idempotency-Key`
  但有 `sourceRef` 时，同一把 API Key + 同一个 `sourceRef` 只写一次。两者都没有则每次都写。
  重复提交以第一次为准，即使这次的 `body` 不同。同一个键用在另一张工单上返回 409。
  网络超时后重试请带同一个 `Idempotency-Key`。**幂等窗口是 30 天**：30 天前的幂等记录会被清理，之后再用同一个键提交会当作新请求写入。建议写回追问时用 `followup-<追问 id>` 之类与追问一一对应的值。
- **署名**：评论没有关联任何用户（`authorId` 为空），署名为「`<authorName>`（API：`<Key 名>`）」，没给 `authorName` 时为
  「API：`<Key 名>`」。Key 名是管理员签发时起的名字，界面上能看出这是哪把 Key 写的。§10 的 `notes[].authorName` 对这类评论返回 `null`。
- **追问写回**：`followupId` 必须属于这张工单，且状态为 `PENDING`。评论与「追问标为 `DONE`、记下 `commentId`」在同一个事务里完成，
  不会出现评论写了、追问还是 `PENDING` 的情况。已经 `DONE` 的追问：同一个幂等请求重放返回 `duplicate: true`，其它请求返回 409。
- **推送到 Telegram**：写进来的评论（内部、对外都推）会发到这张工单在群里的卡片下，第一行标明来源，例如
  `[API] Splunk AI（API：Splunk 同步） · 内部备注 · TKT-202611-000123`；写回追问时第一行为
  `[AI] 追问回复 #<追问 id 末 8 位> · <工单号>`，并回复到发起 `/ask` 的那条消息。正文只发清洗后的前几行（至多 6 行，去掉内部 id 和模型口吻的句子），
  末尾附工单链接，全文在工单评论里看。工单的群话题已随结案关闭时不推送，评论照常写入。推送失败不影响接口结果。
- 已关闭的工单可以写评论；不存在或已删除的工单返回 404。
- 对外评论会刷新工单的 `updatedAt`（§10 下一轮能拉到），内部备注不刷新。
- 这个接口写的对外评论**不会**发邮件或站内通知给报单人，也不计入首次响应。

### 追问报失败：`POST /api/open/followups/:id/fail`

```bash
curl -X POST "https://<域名>/api/open/followups/cmhk3…/fail" \
  -H "Authorization: Bearer <api-key>" \
  -H "Content-Type: application/json" \
  -d '{"reason":"Splunk 查询超时"}'
```

| 字段 | 类型 | 说明 |
|---|---|---|
| `reason` | string，必填 | 1–500 字符，不能只有空白。清洗后显示在群里 |

成功返回 **200**：

```json
{ "success": true, "data": { "followupId": "cmhk3…", "status": "FAILED", "duplicate": false } }
```

追问变为 `FAILED`、记下 `failReason`，群里回复发问的那条消息「追问未完成：<原因>」。已经是 `FAILED` 的再调一次返回
`duplicate: true`，不改原因、不再发群消息；已经 `DONE` 的返回 409。`FAILED` 的追问不能再写回。

### 错误

错误统一为：

```json
{ "success": false, "error": { "code": "FOLLOWUP_NOT_PENDING", "message": "追问已处理过，不能再写回" } }
```

| HTTP | `error.code` | 何时 |
|---|---|---|
| 400 | `VALIDATION_ERROR` | 请求体 / 查询参数不合法：缺 `body`、超长、只有空白、`visibility` 不是两个值之一、`Idempotency-Key` 不合格式、`limit` 超过 200、`cursor` 解不开、`status` 不对、`updated_since` 不是 ISO 时间 |
| 401 | `HTTP_401` | 没带 Key、Key 无效 / 已吊销 / 已过期、来源 IP 不在白名单 |
| 403 | `HTTP_403` | Key 缺少所需作用域（`message` 写明缺哪个），或用的是旧 Webhook 接入凭据 |
| 404 | `TICKET_NOT_FOUND` | 工单不存在、已删除，或不属于这把 Key 的租户 |
| 404 | `FOLLOWUP_NOT_FOUND` | 追问不存在、不属于这张工单或这把 Key 的租户；所在工单已删除 |
| 409 | `FOLLOWUP_NOT_PENDING` | 追问已经 `DONE` / `FAILED`，且这次不是同一个幂等请求的重放；或报失败时追问已 `DONE` |
| 409 | `IDEMPOTENCY_KEY_REUSED` | 同一个 `Idempotency-Key`（或 `sourceRef`）已用于另一张工单 |

## 12. 附带 AI 结论（`ai` 字段）

如果你那边在推告警之前已经用 AI 研判过，可以在报文**顶层**带一个 `ai` 对象。所有告警入口都认
（`POST /api/alerts/webhook/:provider`，含 `splunk`、通用格式等）。平台不解析 Markdown 报告，只认下面这些结构化字段。
Telegram 工单卡片上的「AI 结论 / 疑似误报 / 建议」几行就取自这里。

```json
{
  "search_name": "Brute Force Access Behavior Detected",
  "result": { "src": "10.30.1.5", "user": "alice", "urgency": "high" },
  "ai": {
    "summary": "同一来源 10 分钟内 300 次失败登录后成功，像是撞库得手。",
    "is_likely_false_positive": false,
    "recommended_actions": ["禁用账号 alice 并强制改密", "封禁来源 10.30.1.5", "排查该账号近 24 小时的操作"],
    "affected_assets": ["pay-api-01", "alice"],
    "severity": "HIGH",
    "confidence": 0.86,
    "analysis_id": "an-20261104-0012"
  }
}
```

| 字段 | 类型 | 说明 |
|---|---|---|
| `summary` | string | AI 结论，一两句话。超过 1000 字符截断 |
| `is_likely_false_positive` | boolean | 是否疑似误报。卡片上显示为「疑似误报：是 / 否」 |
| `recommended_actions` | string[] | 建议动作，按优先级排。最多保留 10 条，每条最多 300 字符；卡片上显示前 3 条 |
| `affected_assets` | string[] | 受影响资产（主机名、IP、账号等）。最多保留 20 个，每个最多 200 字符 |
| `severity` | string | AI 判定的严重度：`CRITICAL` / `HIGH` / `MEDIUM` / `LOW` / `INFO`（大小写不限）。只做记录，不改变告警本身的严重度 |
| `confidence` | number 或 string | 置信度。数字：0–1 的小数或 0–100 的百分数都可以，原样保存；文字：`HIGH` / `MEDIUM` / `LOW`（大小写不限，保存为大写）。只做记录，卡片上不显示 |
| `analysis_id` | string | 你那边这次分析的 id，便于对账。最多 200 字符 |

- **每个字段都可选**，`ai` 本身也可选。AI 失败或低级别告警不带就行，卡片上对应的行不显示。
- **宽松校验**：某个字段类型不对（比如 `summary` 传了数字、`is_likely_false_positive` 传了 `"yes"`、`severity` 不是上面五个值、
  `confidence` 是超出 0–100 的数字或 HIGH / MEDIUM / LOW 以外的字符串）只丢掉这一个字段，其余照收；数组里不是字符串或为空的元素逐个丢掉。整个 `ai` 不是对象时忽略。
  **不会因为 `ai` 有问题而拒收告警或不建单**，返回码和不带 `ai` 时一样。
- 同一条告警再次触发（按指纹去重计数）时，带了 `ai` 就换成最近一次的；没带不清掉上一次的。
- 报文原文照常保存在告警的原始报文里；平台另存一份按上面规则规整过的版本，卡片用的是规整后的。

## 13. 改工单状态：`POST /api/open/tickets/:idOrNumber/status`

给客户侧的自动分诊程序用：分诊完把工单转「处理中」，处置完转「已解决」并写下结案码与说明。只开放这两种目标状态：

- **关闭（`CLOSED`）、重新打开（`REOPENED`）仍由真人在 Telegram 值班群里用 `/close`、`/reopen` 完成**，接口不提供；
- 不能删单、不能改负责人 / 负责组、不能改优先级。

### 作用域与风险

要求作用域 `tickets:update`。它要在「API Key」页签发或编辑时单独勾选，不是默认值；旧的 Webhook 接入凭据
（`WebhookConfig.secret`）没有这一项，调用返回 403。**全量作用域 `*` 不包含 `tickets:update`**：只勾了 `*` 的 Key
调用返回 403，要再显式勾上 `tickets:update`（`*` 的其他作用域不受影响）。

**限流**：每把 Key 每分钟最多 60 次（不论成败都计数），超出返回 429 `RATE_LIMIT`，响应头
`X-RateLimit-Limit` / `X-RateLimit-Remaining` / `X-RateLimit-Reset`（窗口重置的 Unix 秒）可用来退避。

一把带 `tickets:update` 的 Key 能受理、结案**本租户的全部工单**，结案还会连带处置工单名下的告警、发结案通知。建议：

- 单独签一把只勾 `tickets:update`（需要时再加 `tickets:comment`）的 Key，只给自动分诊程序用；
- **配上 IP 白名单**，只放行分诊程序所在主机的出口 IP；
- 设有效期，定期轮换。

认证同其它开放接口：`Authorization: Bearer <api-key>` 或 `X-API-Key: <api-key>`。

### 请求

`:idOrNumber` 可以是工单 `id`，也可以是工单号（如 `TKT-202611-000123`）。

```bash
# 受理：转处理中
curl -X POST "https://<域名>/api/open/tickets/TKT-202611-000123/status" \
  -H "Authorization: Bearer <api-key>" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: 3f6c1e52-8a4b-4f0e-9d2a-6b1c7e8f9a01" \
  -d '{"status":"IN_PROGRESS","operatorName":"Splunk 分诊","sourceRef":"notable-7f3a"}'

# 结案：转已解决，结案码与说明必填
curl -X POST "https://<域名>/api/open/tickets/TKT-202611-000123/status" \
  -H "Authorization: Bearer <api-key>" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: 9b2d4a17-5c3e-4e8f-a1b6-0c7d2e9f4a35" \
  -d '{"status":"RESOLVED","closureCode":"FALSE_POSITIVE","closureNote":"内部漏洞扫描器触发，已加入白名单。","operatorName":"Splunk 分诊","sourceRef":"notable-7f3a"}'
```

`Idempotency-Key` 请**每次逻辑操作生成一个新的 UUID**（「受理这张单」「结案这张单」各一个），把它和这次操作一起记下来，
重试时原样带上；不要用工单号拼一个固定值 —— 工单被重开后再结案是一次新的操作，用旧键会被当成重放。

请求头：

| 头 | 说明 |
|---|---|
| `Idempotency-Key` | 可选，1–200 个可见 ASCII 字符（`0x21`–`0x7E`，不含空格），规则同 §11 写评论。同一把 API Key 用同一个值重复提交，返回第一次的结果 |

请求体：

| 字段 | 类型 | 说明 |
|---|---|---|
| `status` | `"IN_PROGRESS"` \| `"RESOLVED"`，必填 | 目标状态。其它值（`CLOSED`、`REOPENED`、`TRIAGE`、`PENDING`、`NEW`、小写写法）一律 400 |
| `closureCode` | string | 转 `RESOLVED` 时**必填**，只收人工结案码：`TRUE_POSITIVE`（真实事件）、`BENIGN_TRUE_POSITIVE`（真实但无害 / 已授权）、`FALSE_POSITIVE`（误报）、`DUPLICATE`（重复）、`OPS_RESOLVED`（运维故障已恢复）、`NO_ACTION_NEEDED`（无需处理）。系统码 `AUTO_RECOVERED`、`AUTO_CLOSED` 返回 400。转 `IN_PROGRESS` 时不能带，带了 400 |
| `closureNote` | string | 转 `RESOLVED` 时**必填**，1–2000 字符，不能只有空白。转 `IN_PROGRESS` 时不能带，带了 400 |
| `operatorName` | string，可选 | ≤64 字符，操作人显示名，换行会压成空格，控制字符与零宽、方向控制等格式字符会被去掉 |
| `sourceRef` | string，可选 | ≤200 字符，外部系统里的引用（如 notable `event_id`），记进时间线与审计。没有 `Idempotency-Key` 时按它去重 |
| `notify` | boolean，可选，默认 `true` | 是否推 Telegram 群。`false` = **静默流转**：客户群与值班群都不推（事件通知里订阅了结案事件的 Telegram 渠道也不推），只写审计与工单时间线，并在两处注明「静默结案，未推送」。邮件结案通知、满意度评价等照常 |

**批量结案不刷屏**：一次性结掉几十上百张历史单时请带 `"notify": false`，否则每张单都会在客户群里把卡片改成「已闭环」并回复一句、
在值班群里改卡片并回复一句状态消息：

```bash
curl -X POST "https://<域名>/api/open/tickets/TKT-202611-000123/status" \
  -H "Authorization: Bearer <api-key>" \
  -H "Content-Type: application/json" \
  -d '{"status":"RESOLVED","closureCode":"NO_ACTION_NEEDED","closureNote":"历史告警批量清理。","notify":false}'
```

静默结案之后：值班人员再把单子从「已解决」关成「已关闭」，客户群也**不会**补发闭环（避免把批量清理的结案说明推迟推出去）；
单子被重开时客户群不会收到「重新处理中」（它从没收到过闭环）；重开后再次结案（不带 `notify: false`）照常推闭环。

客户群收到的闭环结论取结案说明第一句（≤60 字）：开放接口、系统写的说明会先精简（去掉模型谈论自己的句子和内部 ID），
分析员在网页或群里写的原样取第一句（仍去掉内部 ID）；判断依据是说明本身的来源，沿用旧说明时沿用旧来源。
1.2.3 之前结案、没有来源记录的工单一律按机器写的清洗。

### 能从哪些状态转

接口走的是和网页端、群命令同一套状态机：

| 目标状态 | 允许的当前状态 |
|---|---|
| `IN_PROGRESS` | `NEW`、`TRIAGE`、`PENDING`、`REOPENED` |
| `RESOLVED` | `IN_PROGRESS`、`PENDING` |

`NEW` 的工单要结案，先转 `IN_PROGRESS` 再转 `RESOLVED`（两次调用）。`RESOLVED` / `CLOSED` 的工单转不回 `IN_PROGRESS`，
要先由值班人员在群里 `/reopen`。

### 响应

成功返回 **200**：

```json
{
  "success": true,
  "data": {
    "ticketId": "cmhk2…",
    "ticketNumber": "TKT-202611-000123",
    "status": "RESOLVED",
    "closureCode": "FALSE_POSITIVE",
    "currentStatus": "RESOLVED",
    "duplicate": false
  }
}
```

| 字段 | 说明 |
|---|---|
| `status` / `closureCode` | 这次请求的结果；重放时是**第一次请求**的结果。`closureCode` 在转 `IN_PROGRESS` 时为 `null` |
| `currentStatus` | 工单**此刻**的状态。非重放时与 `status` 相同 |
| `duplicate` | `true` 表示这是重复提交，状态没有再改一次 |

**`duplicate: true` 返回的是第一次的结果，不是工单现在的状态，请以 `currentStatus` 为准。** 比如第一次结案成功后
工单又被值班人员重开，再用同一个键重放，会得到 `status: "RESOLVED"`、`currentStatus: "REOPENED"`。

### 行为说明

- **和人工改状态一样**：时间线、审计日志、SLA 里程碑、自动化规则、Telegram 状态通报都照常发生（带 `"notify": false` 时不推群，见上）。转 `RESOLVED` 时还会：
  把工单名下仍活跃的告警标为已解决（之后同指纹再触发会建新单）、发结案通知、按租户设置发满意度评价。
  工单的 `updatedAt` 刷新，§10 的增量拉取下一轮能拉到。
- **操作人**：时间线与审计记为「`<operatorName>`（API：`<Key 名>`）」（Telegram 群里统一署名「服务台」，不出 Key 名），没给 `operatorName` 时为
  「API：`<Key 名>`」。Key 名是管理员签发时起的，调用方改不了。网页时间线上这条记录带「来自开放接口」标记。
- **幂等**：带 `Idempotency-Key` 时，同一把 API Key + 同一个 `Idempotency-Key` 只生效一次；没有 `Idempotency-Key`
  但有 `sourceRef` 时，同一把 API Key + 同一个 `sourceRef` + 同一个目标状态只生效一次（所以同一条 notable 先转处理中、
  再转已解决可以用同一个 `sourceRef`）。两者都没有则每次都执行。重复提交以第一次为准，即使这次的 `closureCode` 不同。
  幂等键和 §11 写评论的互不影响。**幂等窗口是 30 天**。
- **请始终带 `Idempotency-Key`**：网络超时、或收到 5xx 时不知道成没成，带同一个键重试即可：已经成功的会拿到
  `duplicate: true`，没成功的会照常执行。不带的话，第一次其实已经成功，重试会收到 409 `ALREADY_IN_STATUS`。
  4xx（400 / 403 / 404 / 409）是确定的结果，原样重试不会变；429 等窗口重置后再试。
- **不进 AI 准确率统计**：这个接口给的结案码不作为平台 AI 调查的「人工判定」，不计入 AI 一致率；
  工单上的结案码本身照常保存和显示。
- **不静默成功**：工单已经是目标状态（且不是重放）、被别人抢先改了、状态机不允许，都返回 409，并带具体的 `code`。

### 错误

格式同 §11：`{ "success": false, "error": { "code": "...", "message": "..." } }`。

| HTTP | `error.code` | 何时 |
|---|---|---|
| 400 | `VALIDATION_ERROR` | `status` 不是 `IN_PROGRESS` / `RESOLVED`；转 `RESOLVED` 缺 `closureCode` 或 `closureNote`；`closureCode` 是系统码或不认识；`closureNote` 只有空白或超过 2000；转 `IN_PROGRESS` 时带了 `closureCode` / `closureNote`；`operatorName`、`sourceRef` 超长；`Idempotency-Key` 不合格式 |
| 401 | `HTTP_401` | 没带 Key、Key 无效 / 已吊销 / 已过期、来源 IP 不在白名单 |
| 403 | `HTTP_403` | Key 缺少 `tickets:update` 作用域（只有 `*` 也算缺），或用的是旧 Webhook 接入凭据 |
| 404 | `TICKET_NOT_FOUND` | 工单不存在、已删除，或不属于这把 Key 的租户 |
| 409 | `INVALID_TRANSITION` | 状态机不允许从当前状态转到目标状态（见上表） |
| 409 | `CONFLICT` | 处理期间工单状态被别人（网页、群命令、其它程序）先改了。重新查询工单状态后再决定是否重试 |
| 409 | `ALREADY_IN_STATUS` | 工单已经是目标状态，且这次不是同一个幂等请求的重放 |
| 409 | `IDEMPOTENCY_KEY_REUSED` | 同一个 `Idempotency-Key` 已用于另一张工单或另一个目标状态；或同一个 `sourceRef` 已用于另一张工单 |
| 429 | `RATE_LIMIT` | 这把 Key 一分钟内超过 60 次 |
