<p align="center">
  <img src="public/brand/signaldesk-mark.svg" width="96" height="96" alt="SignalDesk">
</p>

<h1 align="center">SignalDesk</h1>

<p align="center">
  <b>把告警变成能结案的工单。</b><br>
  私有化部署的安全运营工单平台，接入 Splunk、Elasticsearch、Wazuh 与通用 webhook 告警：<br>
  SLA 计时、处置剧本、AI 分析与结案报告。核心安全能力从不收费，每一次 AI 调用都有审计。
</p>

<p align="center">
  <a href="https://github.com/reallysec/signaldesk/releases"><img src="https://img.shields.io/github/v/release/reallysec/signaldesk?label=release&color=9A3412" alt="最新版本"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0-9A3412" alt="许可：AGPL-3.0"></a>
  <img src="https://img.shields.io/badge/PostgreSQL-16-D9480F?logo=postgresql&logoColor=white" alt="PostgreSQL 16">
  <img src="https://img.shields.io/badge/deploy-Docker-2496ED?logo=docker&logoColor=white" alt="Docker 部署">
  <a href="https://reallysec.com/docs/signaldesk"><img src="https://img.shields.io/badge/docs-reallysec.com-343741" alt="文档"></a>
</p>

<p align="center">
  <a href="README.md">English</a> · <b>简体中文</b> · <a href="https://reallysec.com/docs/signaldesk">文档</a> · <a href="https://github.com/reallysec/signaldesk/releases">下载</a> · <a href="https://github.com/reallysec/signaldesk/issues">报告问题</a>
</p>

<p align="center">
  <img src=".github/assets/demo.gif" alt="告警进来后自动建单，AI 分诊建议升到 P1，分析员把工单改为处理中" width="92%">
</p>

## 为什么选 SignalDesk

- **告警进来就是工单。** 把 Splunk、Elasticsearch、Wazuh 或任意 webhook 指过来即可。重复告警自动合并，同一实体的相关告警自动关联，告警风暴在淹没队列之前就被抑制。
- **团队信得过的 SLA 时钟。** 按优先级设响应与解决时限，支持工作日历；工单等待他方时暂停计时，违约前先预警。
- **AI 用在该用的地方，由你决定怎么用。** 按需分析与结案报告，可接 11 家内置厂商、任意 OpenAI 兼容端点或本地模型。每一次模型调用都有审计。
- **核心安全能力从不收费。** 双因素认证、密码策略、CSRF 防护、限流与审计日志全部包含在免费的社区版中。

## 快速开始

需要一台 Linux 主机（Docker Engine 24+、Compose v2）；小团队 2 核 CPU、4 GB 内存、40 GB 磁盘足够。

```bash
curl -fsSL https://github.com/reallysec/signaldesk/releases/latest/download/install.sh | sudo bash
```

安装脚本会下载交付包并校验、安装到 `/opt/signaldesk`、在 `.env` 里生成密钥、启动 PostgreSQL、Redis 和应用，最后打印第一个管理员的账号密码。打开 `http://<主机>:3000` 登录即可。以后再跑一遍就是升级，`.env` 和 `data/` 会保留。

<details>
<summary><b>离线主机</b></summary>

在能上网的机器上只下载并校验交付包，不安装：

```bash
curl -fsSL https://github.com/reallysec/signaldesk/releases/latest/download/install.sh | bash -s -- --download-only
```

把 `SignalDesk-<版本>.tar.gz` 拷到目标主机，然后：

```bash
tar xzf SignalDesk-<版本>.tar.gz && cd SignalDesk-<版本>
docker load -i SignalDesk-images-<版本>.tar
cp .env.example .env        # DB_PASSWORD、REDIS_PASSWORD、JWT_SECRET（openssl rand -hex 32）、三个访问地址、SEED_*
mkdir -p data uploads backups && sudo chown -R 65532:65532 data uploads   # 容器以 UID 65532 运行
docker compose up -d
```

</details>

<details>
<summary><b>改用 GHCR 镜像</b></summary>

同一个镜像也发布在 `ghcr.io/reallysec/signaldesk:<版本>`。从本仓库取 [`docker-compose.release.yml`](docker-compose.release.yml)（另存为 `docker-compose.yml`；仓库根目录那份是开发环境用的）和 [`deploy/bundle/.env.example`](deploy/bundle/.env.example)（另存为 `.env` 并填好），然后执行：

```bash
mkdir -p data uploads backups && sudo chown -R 65532:65532 data uploads
docker compose pull && docker compose up -d
```

</details>

HTTPS、反向代理、升级、备份与全部 `.env` 项：[文档](https://reallysec.com/docs/signaldesk)。

## 功能

以下能力全部包含在免费的社区版中，账号数、工单数和告警数都不设上限。

- **工单全生命周期**：7 种状态的流转、批量操作、评论、时间线、工单关联、附件（本地磁盘或 S3 / MinIO）、模板、CSV 导出。
- **告警接入**：Splunk、Elasticsearch、Wazuh 与通用 webhook，支持去重、实体关联与风暴抑制。
- **SLA 与分派**：SLA 规则、违约检测与预警、工作日历，手动、轮询与最低负载分派，多级升级（L1 → L2 → L3），值班排班与多层呼叫。
- **AI**：建单自动分诊、按需分析与 AI 起草的结案报告，可接 11 家内置厂商或任意 OpenAI 兼容端点，每次调用都有审计。
- **协作**：通知推送到 Teams、飞书、钉钉、企业微信、Slack、邮件与 webhook，站内实时推送，知识库，处置剧本。
- **权限与审计**：6 个内置角色、团队与用户组、TOTP 双因素认证、仪表盘、资产台账（CMDB）、API 密钥、审计日志。

<table>
  <tr>
    <td><img src=".github/assets/alerts.zh.png" alt="告警工作台"></td>
    <td><img src=".github/assets/dashboard.zh.png" alt="仪表盘"></td>
  </tr>
</table>

## 企业版

企业版加上自动化与规模化这一层：**技能匹配与客户归属分派**、支持 7 种触发器的**自动化规则引擎**、**AI 调查**与需审批的 **AI 分级处置**、**AI 护栏设置与调用配额**、**存档与定时报表**，以及 **SSO**（SAML、OIDC、OAuth2、LDAP）、**SCIM** 用户同步、面向 MSSP 的**多租户**和**多实例高可用**。官方镜像两个版本通用：升级只需在 设置 › 许可证 导入许可证，无需重装，数据原地保留（也可设环境变量 `RSTLIC_LICENSE_TOKEN` 后重启）。

<table>
  <tr>
    <td><img src=".github/assets/automation-rules.zh.png" alt="自动化规则"></td>
    <td><img src=".github/assets/automation-assignment.zh.png" alt="分派规则：技能匹配、最低负载、客户归属、轮询"></td>
  </tr>
</table>

<details>
<summary><b>版本对比</b></summary>

| | 社区版 | 企业版 |
|---|:---:|:---:|
| [功能](#功能)一节的全部内容 | ✅ | ✅ |
| 内部账号（服务门户客户账号免费） | 不限 | 不限 |
| **技能匹配与客户归属分派**，按负载打分 | — | ✅ |
| **自动化规则引擎**（7 种触发器） | — | ✅ |
| AI 输出长度上限与敏感词打码（经 API 配置） | ✅ | ✅ |
| **AI 护栏设置页**与**租户级每日 AI 配额** | — | ✅ |
| **AI 调查**（只读查询 AWS / Splunk）与 **AI 分级处置**（人工审批、自动回滚） | — | ✅ |
| **存档与定时报表**（CSV / JSON，邮件订阅） | — | ✅ |
| 产品内更新通道 | ✅ | ✅ |
| SSO：SAML、OIDC、OAuth2、LDAP 同步 | — | ✅ |
| SCIM 用户同步 | — | ✅ |
| 多租户 / MSSP：客户租户、租户切换、跨租户视图 | — | ✅ |
| 多实例高可用：跨实例实时推送 | — | ✅ |
| 支持 | 社区，可另购[技术支持](EDITIONS.zh-CN.md#技术支持) | 优先支持，以订单约定为准 |

分派打分与规则求值以加密模块交付，解密钥匙由许可服务器按主机签发。可[申请 14 天试用](https://reallysec.com/trial)，试用期内企业版全部功能可用。

</details>

## 架构与数据边界

<p align="center">
  <img src=".github/assets/arch.zh.svg" alt="架构：分析员浏览器与告警源进入 SignalDesk，数据存 PostgreSQL、Redis 与 uploads 卷；可选出站到 AI 厂商、通知渠道、S3 / MinIO 与许可服务器" width="92%">
</p>

- 入站：分析员浏览器与告警 webhook，共用一个端口（3000，或反向代理后的 443）。
- 出站，全部可选：你配置的 AI 厂商、你的通知渠道，企业版许可心跳用到的 `license.reallysec.com`（离线许可证不需要），以及 GitHub：除离线许可证外，各版本每天从 GitHub 下载一次签名的发版清单检查更新，不向 Reallysec 发送任何数据（`SIGNALDESK_UPDATE_CHECK=0` 可关闭）。
- 工单、告警与审计记录留在你的 PostgreSQL 里；附件存本地磁盘或你自己的 S3 / MinIO。
- 每一次登录、工单变更、AI 调用和设置变更都是一条审计事件。

## 支持的版本

| 组件 | 支持 |
|---|---|
| 告警源 | Splunk、Elasticsearch、Wazuh，以及任何能发 webhook 的系统 |
| AI 厂商 | 内置 11 家（OpenAI、Anthropic、豆包、通义千问、DeepSeek、智谱、Moonshot 等），任意 OpenAI 兼容 API，自建模型 |
| 数据库 | PostgreSQL 16、Redis 7（compose 文件里都已包含） |
| 主机 | Linux，Docker Engine 24+ 与 Docker Compose v2 |

## 社区

- **问题与缺陷**：提 [issue](https://github.com/reallysec/signaldesk/issues)。什么问题去哪里问，见 [SUPPORT](https://github.com/reallysec/signaldesk/blob/main/SUPPORT.md)。
- **安全漏洞**：不要提公开 issue，请按[安全策略](https://github.com/reallysec/signaldesk/security/policy)报告。
- **功能需求**：欢迎以 issue 提出。
- **新版本与安全通知**：在本仓库点 Watch › Custom，勾选 Releases 和 Security alerts。
- **Pull request**：欢迎，见 [CONTRIBUTING.md](CONTRIBUTING.md)。首次贡献需签署[《贡献者许可协议》](CLA.md)。

## 许可

SignalDesk 采用开放核心（open core）模式：

- **社区版**：依据 [GNU Affero 通用公共许可证第 3 版](LICENSE)（AGPL-3.0-only）开源，免费，无需许可证，账号数不限，可用于商业用途。以单实例运行；多实例高可用是企业版功能。已开源的功能不会移到企业版，见[开源承诺](EDITIONS.zh-CN.md#开源承诺)。
- **企业版**：在社区版之上提供 [EDITIONS.zh-CN.md](EDITIONS.zh-CN.md) 所列的商业功能，适用[《商业许可协议》](LICENSE-COMMERCIAL.md)；商业许可同时允许您在自己的内部业务运营中使用核心，不承担 AGPL 义务（除多租户许可证允许的托管服务外，不得以 SaaS 形式向第三方提供，不得再分发）。在线激活或使用离线许可证。[申请试用](https://reallysec.com/trial)，或在 [console.reallysec.com](https://console.reallysec.com) 管理许可证。

「SignalDesk」「RST」「Reallysec」「斯普朗克」及产品标志是斯普朗克的商标，不在上述任何许可的授权范围内，见 [TRADEMARKS.md](TRADEMARKS.md)。版权与第三方声明见 [NOTICE](NOTICE)、[THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)。

© 安徽斯普朗克信息技术有限公司（Anhui Reallysec Information Technology Ltd.）
