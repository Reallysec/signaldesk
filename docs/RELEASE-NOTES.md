# Release Notes

Customer-facing changes per release. The version is the app image tag
(`APP_IMAGE_TAG`), which is also what the delivery archive is named after.
Each section is English first, then Chinese after a `<!-- zh -->` line; the
release pipeline refuses to publish a tag that has no section here.

Sections, in this order, leaving out the empty ones: Before you upgrade, New,
Improvements, Fixes, Security, Upgrade notes (升级前请注意、新增、改进、修复、安全、升级说明).
The product shows the same text before and after an update.

---

## 1.4.6 — 2027-01-01

Shows update progress and errors in English when the UI is in English, makes the download smaller, and updates two third-party packages with known vulnerabilities.

### Before you upgrade

- There is no database migration. To go back to 1.4.5, set
  `APP_IMAGE_TAG=1.4.5` in `.env` and run `docker compose up -d --no-deps app`.
- **Still on 1.2.x:** online update will not offer this version. Re-run
  `install.sh`; your data and settings are kept.

### Improvements

- The download is about 9% smaller (307 MB instead of 339 MB).

### Fixes

- With the UI in English, install progress, the reason an update failed, the reasons in
  the update history and download check errors are now in English. Before, they were in
  Chinese. The version you update from shows the progress, so the update to 1.4.6 itself
  still shows it in Chinese.

### Security

- Updated `ws` to 8.23.4 and `js-yaml` to 4.3.3, which fix published high-severity
  vulnerabilities. Both came with front-end tooling included in the image; SignalDesk's
  server code does not use them directly.

<!-- zh -->

界面为英文时，更新进度和报错改为显示英文；安装包更小；更新了两个有已知漏洞的第三方组件。

### 升级前请注意

- 本次没有数据库迁移。要退回 1.4.5，把 `.env` 里的 `APP_IMAGE_TAG` 改成 `1.4.5`，
  再执行 `docker compose up -d --no-deps app`。
- **仍在 1.2.x 的实例：**在线更新不会提示这个版本，请重新运行 `install.sh`，数据和配置会保留。

### 改进

- 安装包小了约 9%，从 339 MB 降到 307 MB。

### 修复

- 界面为英文时，安装进度、更新失败的原因、更新记录里的原因，以及下载时的校验错误现在显示英文，以前显示中文。更新进度由升级前的版本显示，所以升级到 1.4.6 的过程中仍是中文。

### 安全

- `ws` 升到 8.23.4，`js-yaml` 升到 4.3.3，修复已公开的高危漏洞。这两个组件由前端工具带入镜像，SignalDesk 的服务端代码没有直接使用。

---

## 1.4.5 — 2026-12-31

Fixes Elasticsearch Watcher alerts that were lost when a rule fired again, or that showed only the first of several hosts.

### Before you upgrade

These points only matter if you receive alerts from Elasticsearch Watcher (`/elk`).

- **Expect more alerts and tickets if one rule covers several hosts.** Hosts sent one at
  a time now get one alert each. Before, they were merged into a single alert.
- **Set up silences that use the rule's fingerprint again.** The fingerprint of a
  single-host alert now includes the host, so a silence on the `watch_id` alone no longer
  matches it. Use the rule name or the new fingerprint.
- **Check your recovery messages.** One without a host resolves the alerts of every host
  under that rule only if all its fields are known to SignalDesk. The list is in the
  alert ingestion guide.
- An Elasticsearch alert that is still active during the upgrade may get one new alert the
  next time it fires. Close the old one by hand if it does not resolve.
- There is no database migration. To go back to 1.4.4, set
  `APP_IMAGE_TAG=1.4.4` in `.env` and run `docker compose up -d --no-deps app`.
- **Still on 1.2.x:** online update will not offer this version. Re-run
  `install.sh`; your data and settings are kept.

### Improvements

- When one message lists several hosts, the ticket shows all of them, up to 50. Hosts that
  appear in later messages are added to the ticket timeline.
- The alert ingestion guide has a Watcher message template tested with Elasticsearch 8.17.
- The download is about 20% smaller (339 MB instead of 426 MB).

### Fixes

- A Watcher rule that fires again after its alert was handled now creates a new alert.
  Before, the sender got a success response but the alert was not saved.
- Hosts are recognised when the Watcher action uses `foreach`.
- When one host recovers, the alerts of other hosts under the same rule stay open.

<!-- zh -->

修复 Elasticsearch Watcher 告警的两个问题：同一规则再次触发时丢告警，命中多台主机时只显示第一台。

### 升级前请注意

以下几点只影响接入了 Elasticsearch Watcher 告警（`/elk`）的实例。

- **同一规则覆盖多台主机时，告警和工单会变多。**逐台发送的主机现在各自生成告警，以前会并成一条。
- **按规则指纹设置的静默需要重设。**单台主机的告警指纹现在包含主机，只填 `watch_id` 的静默不再匹配。请改用规则名或新指纹。
- **请检查恢复报文。**不带主机的恢复报文，只有全部字段都是 SignalDesk 认识的，才会恢复该规则下所有主机的告警。字段清单见告警接入文档。
- 升级时仍活跃的 Elasticsearch 告警，再次触发时可能会新建一条；旧的那条如果没有自动解决，请手动关闭。
- 本次没有数据库迁移。要退回 1.4.4，把 `.env` 里的 `APP_IMAGE_TAG` 改成 `1.4.4`，
  再执行 `docker compose up -d --no-deps app`。
- **仍在 1.2.x 的实例：**在线更新不会提示这个版本，请重新运行 `install.sh`，数据和配置会保留。

### 改进

- 一份报文带多台主机时，工单会列出全部主机，最多 50 台；后续报文里新出现的主机会写进工单时间线。
- 告警接入文档新增 Watcher 报文模板，已在 Elasticsearch 8.17 上实测。
- 安装包小了约 20%，从 426 MB 降到 339 MB。

### 修复

- 告警处置后，同一条 Watcher 规则再次触发会新建告警。以前上报方会收到成功响应，告警却没有入库。
- Watcher 动作使用 `foreach` 时，现在能认出主机。
- 一台主机恢复时，不再把同一规则下其他主机的告警一起关掉。

---

## 1.4.4 — 2026-12-31

Fixes alerts lost on their way in, empty AI results that replaced existing summaries, and
online licenses that never activated.

### Before you upgrade

- **If your online license never activated successfully on this host,** Enterprise
  features stop 3 days after the first start of this version, or sooner if the license
  sets a shorter period. They come back by themselves once activation succeeds. Check
  the license status in Settings after upgrading. Hosts that have activated before and
  offline licenses are not affected.
- **If you receive Wazuh alerts:** alerts are now grouped by rule and host, not by rule
  alone. A Wazuh alert that is still active during the upgrade gets one new alert the
  next time it fires, and the old one is not resolved automatically: close it by hand.
- There is no database migration. To go back to 1.4.3, set
  `APP_IMAGE_TAG=1.4.3` in `.env` and run `docker compose up -d --no-deps app`.
- **Still on 1.2.x:** online update will not offer this version. Re-run
  `install.sh`; your data and settings are kept.

### Improvements

- When online activation fails, the app tries again every hour. Before, it tried again
  only after a restart. Settings shows the reason given by the license server.

### Fixes

- Alerts sent without an ID are no longer dropped when several arrive in the same
  millisecond, for example when many hosts go down at once. Before, the sender got a
  success response but the alert was not saved.
- Native Wazuh alerts keep their rule, level, host and MITRE details, and the same rule
  firing on several hosts no longer ends up as a single alert.
- `WEBHOOK_RATE_LIMIT_PER_MIN` (300 per minute by default) now takes effect. Before, a
  limit of 200 requests per minute per IP address applied first, even if you raised it.
- When the AI model returns no text, ticket analysis, the closing report and the
  handover summary now show an error with the likely cause. Before, ticket analysis and
  the handover summary replaced the existing summary with nothing. This can happen with
  reasoning models when the output token limit is too low.
- An online license that never activated no longer keeps Enterprise features on until
  it expires.

### Security

- After 200 failed API key attempts in a minute from one IP address, requests with an
  invalid key get 429 instead of 401. This covers alert webhooks, SCIM and the open API.
  Valid keys from the same address keep working; a key created less than 5 seconds
  earlier may get 429 once, so retry.

<!-- zh -->

修复告警接入时丢告警、AI 返回空结果时覆盖已有摘要，以及在线许可从未激活却一直可用的问题。

### 升级前请注意

- **如果这台主机的在线许可从未激活成功，**升级后首次启动满 3 天，企业版功能会停用；许可里设了更短的期限时，以许可为准。激活成功后会自动恢复。升级后请在设置页查看许可状态。激活过的主机和离线许可不受影响。
- **接入了 Wazuh 告警的实例：**告警改为按“规则 + 主机”合并，以前只按规则。升级时仍活跃的 Wazuh 告警，再次触发时会新建一条；旧的那条不会自动解决，请手动关闭。
- 本次没有数据库迁移。要退回 1.4.3，把 `.env` 里的 `APP_IMAGE_TAG` 改成 `1.4.3`，
  再执行 `docker compose up -d --no-deps app`。
- **仍在 1.2.x 的实例：**在线更新不会提示这个版本，请重新运行 `install.sh`，数据和配置会保留。

### 改进

- 在线激活失败后，每小时自动重试；以前要重启才会再试。设置页会显示许可服务器给出的原因。

### 修复

- 不带编号的告警在同一毫秒到达时不再丢失，例如大批主机同时失联。以前上报方会收到成功响应，告警却没有入库。
- Wazuh 原生告警的规则、等级、主机和 MITRE 信息不再丢失；多台主机触发同一条规则时，不再并成一条告警。
- `WEBHOOK_RATE_LIMIT_PER_MIN`（默认每分钟 300 条）现在真正生效。以前会先被“每个 IP 每分钟 200 次”的限制拦下，调高也没用。
- AI 模型没有返回正文时，工单分析、收尾报告和交班摘要会报错并提示可能的原因。以前工单分析和交班摘要会用空内容覆盖已有的摘要。使用推理模型且输出 Token 上限太小时，容易出现这种情况。
- 从未激活成功的在线许可，不再能一直使用企业版功能到许可到期。

### 安全

- 同一 IP 每分钟 API Key 认证失败满 200 次后，无效密钥的请求返回 429，不再是 401。告警接入、SCIM 和开放 API 都适用。同一 IP 上的有效密钥不受影响；刚创建不到 5 秒的密钥可能先收到一次 429，重试即可。

---

## 1.4.3 — 2026-12-27

Fixes installation on hosts without internet access, where the app could not start.

### Before you upgrade

- There is no database migration. To go back to 1.4.2, set
  `APP_IMAGE_TAG=1.4.2` in `.env` and run `docker compose up -d --no-deps app`.
- **Still on 1.2.x:** online update will not offer this version. Re-run
  `install.sh`; your data and settings are kept.

### Fixes

- The app now starts on a host with no internet access. The image was missing
  the component that applies database migrations, so the app downloaded it from
  `binaries.prisma.sh` at start-up and stopped when it could not. Versions
  1.3.2 to 1.4.2 are confirmed to be affected. On an air-gapped host, use the
  1.4.3 bundle or later.
- Hosts with internet access no longer download that component when a new app
  container starts, so upgrades do not depend on that site.

<!-- zh -->

修复无法连接互联网的主机上应用启动失败、装不上的问题。

### 升级前请注意

- 本次没有数据库迁移。要退回 1.4.2，把 `.env` 里的 `APP_IMAGE_TAG` 改成 `1.4.2`，
  再执行 `docker compose up -d --no-deps app`。
- **仍在 1.2.x 的实例：**在线更新不会提示这个版本，请重新运行 `install.sh`，数据和配置会保留。

### 修复

- 没有互联网的主机现在可以正常启动。此前镜像里缺少执行数据库迁移的组件，启动时要从
  `binaries.prisma.sh` 下载，下载不到应用就会退出。已确认 1.3.2 至 1.4.2 受影响。
  断网主机请使用 1.4.3 或更新的交付包。
- 能联网的主机，新建应用容器时也不再下载这个组件，升级不再依赖该站点。

---

## 1.4.2 — 2026-12-26

New installations can choose their language and time zone, and the interface now shows times in the time zone the instance is set to.

### Before you upgrade

- **If you set `DEFAULT_TIMEZONE` in `.env`, times in the interface change to that time zone.**
  Until now the interface always showed Asia/Shanghai time, while emails
  already used your setting. Stored times are not changed. If you never set it,
  nothing changes.
- **If you set it to a zone other than Asia/Shanghai, check the time zones saved
  in your rules after upgrading.** SLA rules, recurring tickets, maintenance
  windows, on-call schedules and scheduled reports each run in their own saved
  time zone. Earlier versions prefilled Asia/Shanghai in those forms, and the
  built-in P3 and P4 SLA rules always used it. The upgrade does not change saved
  time zones, so deadlines and run times can be hours off until you correct them.
- There is no database migration. To go back to 1.4.1, set
  `APP_IMAGE_TAG=1.4.1` in `.env` and run `docker compose up -d --no-deps app`.
- **Still on 1.2.x:** online update will not offer this version. Re-run
  `install.sh`; your data and settings are kept.

### New

- `install.sh` accepts `--lang en` or `--lang zh` (or `SIGNALDESK_LANG`) on a
  first install. Built-in role and SLA rule names, ticket history and emails
  use that language. The default is still Chinese, and existing installations
  keep their language.
- `install.sh` accepts `--timezone`, for example `Europe/Berlin` (or
  `SIGNALDESK_TIMEZONE`), on a first install. With `--lang en` it defaults to
  the host's time zone, otherwise to Asia/Shanghai.

### Fixes

- The interface follows `DEFAULT_TIMEZONE`, so due times on screen match those
  in emails.
- On a new installation, the built-in P3 and P4 SLA rules use the instance's
  time zone for working hours. They always used Asia/Shanghai before. Existing
  rules are not changed; if yours are wrong, edit the time zone in the SLA rule.
- The automation rules in the English demo data used a format the engine does
  not recognise, so they matched every ticket. They are now valid rules. Only
  the optional demo data was affected.

<!-- zh -->

全新安装时可以选择语言和时区，界面显示的时间改为跟随实例时区。

### 升级前请注意

- **如果 `.env` 里设了 `DEFAULT_TIMEZONE`，升级后界面时间会改按该时区显示。**
  此前界面固定显示上海时间，而邮件已经按这项设置走。已保存的时间不变。没有设过的实例不受影响。
- **设成上海以外时区的，升级后请检查各处规则里保存的时区。**
  SLA 规则、周期工单、维护窗口、值班表和定时报表都按各自保存的时区运行。旧版本在这些表单里默认填上海时区，
  内置的 P3、P4 SLA 规则也固定用它。升级不会改动已保存的时区，不改正的话，截止时间和执行时间可能相差几小时。
- 本次没有数据库迁移。要退回 1.4.1，把 `.env` 里的 `APP_IMAGE_TAG` 改成 `1.4.1`，
  再执行 `docker compose up -d --no-deps app`。
- **仍在 1.2.x 的实例：**在线更新不会提示这个版本，请重新运行 `install.sh`，数据和配置会保留。

### 新增

- `install.sh` 首次安装时可用 `--lang en` 或 `--lang zh`（或 `SIGNALDESK_LANG`）选择语言，
  内置角色名、SLA 规则名、工单历史和邮件都按它写。默认仍是中文，已有安装的语言不变。
- `install.sh` 首次安装时可用 `--timezone` 指定时区，例如 `Europe/Berlin`（或 `SIGNALDESK_TIMEZONE`）。
  不指定时，`--lang en` 使用主机时区，其余为 Asia/Shanghai。

### 修复

- 界面时间跟随 `DEFAULT_TIMEZONE`，与邮件里的截止时间一致。
- 全新安装时，内置的 P3、P4 SLA 规则按实例时区计算工作时间，此前固定按上海时间。
  已有规则不会改动，时区不对的可以在 SLA 规则里修改。
- 英文演示数据里的自动化规则用了引擎不识别的格式，会对每张工单都命中，现已改为有效规则。
  只影响可选的演示数据。

---

## 1.4.1 — 2026-12-26

Makes Skill Match assignment work: you can now set the skills a rule needs and the skills each member has.

### Before you upgrade

- **If you use Skill Match rules (Enterprise), fill in skills after upgrading.**
  Earlier versions had nowhere to enter them, so those rules assigned by
  workload only. Existing rules keep working that way until you add the
  required skills to the rule and skills to your members.
- Once a rule has required skills, a ticket nobody qualifies for stays
  unassigned. Check for unassigned tickets after you turn this on.
- There is no database migration. To go back to 1.4.0, set
  `APP_IMAGE_TAG=1.4.0` in `.env` and run `docker compose up -d --no-deps app`.
- **Still on 1.2.x:** online update will not offer this version. Re-run
  `install.sh`; your data and settings are kept.

### Fixes

- Skill Match rules have a **Required skills** field, and members have a
  **Skills** field in the invite and edit forms. A ticket goes to a member of
  the target group who has every required skill; if several qualify, the one
  with the fewest open tickets gets it. Skill names are not case-sensitive.
- Creating a Skill Match rule through the API without `skillRequirements` now
  returns 400. Before, the field was silently ignored.
- The demo data's assignment rules now match tickets as described.

<!-- zh -->

技能匹配分派可以正常使用：分派规则能填所需技能，成员能填自己的技能。

### 升级前请注意

- **正在使用「技能匹配」规则的（企业版），升级后请补填技能。** 之前的版本没有地方填写，这类规则实际只按负载分派。已有规则会照旧运行，直到您给规则填上所需技能，并给成员填上技能。
- 规则填了所需技能后，没有人符合的工单会留在未分派。启用后请留意未分派的工单。
- 这一版没有数据库迁移。回退到 1.4.0：`.env` 设 `APP_IMAGE_TAG=1.4.0` 后执行 `docker compose up -d --no-deps app`。
- **仍在使用 1.2.x：** 在线更新里看不到这一版。请重跑 `install.sh` 升级，数据和设置都会保留。

### 修复

- 「技能匹配」规则增加「所需技能」，成员的邀请和编辑表单增加「技能」。工单派给目标处理组里具备全部所需技能的成员；多人符合时，派给在手工单最少的一位。技能名不区分大小写。
- 通过 API 创建「技能匹配」规则时不带 `skillRequirements`，现在返回 400；之前会悄悄忽略这个字段。
- 演示数据里的分派规则现在能按说明匹配工单。

---

## 1.4.0 — 2026-12-25

Shows what changes before and after an update, keeps a record of recent updates, and writes ticket history in English on English instances.

### Before you upgrade

- **Back up the database first.** This version adds a table. If it fails to
  start, the updater does not go back to the previous version by itself.
- Install it from Settings › Online update (**Install now**), or re-run
  `install.sh`. The migration runs on start and takes a few seconds.
- **Still on 1.2.x:** online update will not offer this version. Re-run
  `install.sh`; your data and settings are kept.
- Going back to 1.3.2: set `APP_IMAGE_TAG=1.3.2` in `.env` and run
  `docker compose up -d --no-deps app`. 1.3.2 runs on the updated database, so
  no restore is needed. `rst-update.sh --rollback` refuses this version because
  of the new table.

### New

- Settings › Online update shows the release notes of every version you are
  about to skip, not only the newest one.
- After an update, administrators see once what changed. The same page keeps
  the last three updates, including failed ones.

### Improvements

- `install.sh` lists what changes and asks before it upgrades an existing
  installation. Pass `--yes` to skip the question; without a terminal it
  installs directly, as before.
- `install.sh --bundle <file>` installs from a bundle you have already
  downloaded.

### Fixes

- With `DEFAULT_LOCALE=en`, ticket history and the descriptions of tickets
  created from alerts are written in English. Entries already saved are not
  changed. History entries for Enterprise AI response actions are still in
  Chinese.
- When the model returns an empty answer, automatic AI triage is recorded as
  failed instead of adding an empty note.

<!-- zh -->

更新前后都能看到改了什么，保留最近几次更新的记录；英文实例的工单历史改用英文。

### 升级前请注意

- **请先备份数据库。** 这一版新增一张表，如果启动失败，不会自动退回上一个版本。
- 在「设置 › 在线更新」里点「立即安装」，或重跑 `install.sh`。启动时自动执行数据库迁移，需要几秒。
- **仍在使用 1.2.x：** 在线更新里看不到这一版。请重跑 `install.sh` 升级，数据和设置都会保留。
- 回退到 1.3.2：`.env` 设 `APP_IMAGE_TAG=1.3.2` 后执行 `docker compose up -d --no-deps app`。1.3.2 可以直接用升级后的数据库，不需要还原备份。因为新增了表，`rst-update.sh --rollback` 会拒绝退回。

### 新增

- 「设置 › 在线更新」列出中间跳过的每一版的更新说明，不再只看得到最新一版。
- 更新完成后，管理员会看到一次更新内容。同一页保留最近三次更新的记录，失败的也算。

### 改进

- 用 `install.sh` 升级已有安装时，会先列出更新内容并询问是否继续。加 `--yes` 跳过询问；没有终端时照旧直接安装。
- `install.sh --bundle <文件>` 可以用已下载好的安装包安装。

### 修复

- 设 `DEFAULT_LOCALE=en` 的实例，工单历史和告警建单的描述改用英文。已保存的旧记录不改。企业版 AI 处置动作的历史记录仍是中文。
- 模型返回空内容时，AI 自动分诊记为失败，不再写入空的备注。

---

## 1.3.2 — 2026-12-24

Updates third-party libraries with known vulnerabilities, corrects the fingerprint shown in multi-node deployments, and adds a public demo mode.

### Before you upgrade

- Install it from Settings › Online update (**Install now**), or re-run
  `install.sh`. No database migration.
- **Still on 1.2.x:** online update will not offer this version, because it is
  signed with the new release key. Re-run `install.sh` to upgrade; your data
  and settings are kept.
- Going back to 1.3.1: set `APP_IMAGE_TAG=1.3.1` in `.env` and run
  `docker compose up -d --no-deps app`.

### Security

- Updated third-party libraries that had known high-severity vulnerabilities,
  including the ones used for outgoing HTTP requests and for reading HTML
  emails.

### New

- Public demo mode for instances you open to visitors, off by default. With
  `DEMO_MODE=true`, visitors can work on tickets, alerts and approvals, while
  accounts, integrations, system settings, uploads and deletions are locked.
  See `.env.example`. Do not turn it on in production.

### Fixes

- Settings › License now shows the fingerprint of the node you are connected
  to. With several nodes it could show another node's, and an offline license
  issued for it did not activate.

### Licensing

- One Enterprise license now covers every node and environment your
  organization runs, including test and disaster recovery. There is no node
  limit.
- Correction: licenses issued from 2026-12-27 cover one node by default, and
  more nodes are sold separately.

<!-- zh -->

更新了有已知漏洞的第三方库，修正多节点部署时显示的指纹，并新增公开演示模式。

### 升级须知

- 在「设置 › 在线更新」里点「立即安装」，或重跑 `install.sh`。无数据库迁移。
- **仍在使用 1.2.x：** 在线更新里看不到这一版，因为它用新的发版密钥签名。请重跑 `install.sh` 升级，数据和设置都会保留。
- 回退到 1.3.1：`.env` 设 `APP_IMAGE_TAG=1.3.1` 后执行 `docker compose up -d --no-deps app`。

### 安全

- 更新了有已知高危漏洞的第三方库，包括用于对外 HTTP 请求和解析 HTML 邮件的库。

### 新增

- 公开演示模式，用于对访客开放的实例，默认关闭。设 `DEMO_MODE=true` 后，访客可以处理工单、告警和审批，账号、集成、系统设置、上传与删除都不能操作。配置见 `.env.example`。生产环境不要打开。

### 修复

- 「设置 › 许可证」显示的是当前所连节点的指纹。以前部署多个节点时，可能显示成其他节点的指纹，用它申请的离线许可证无法激活。

### 授权

- 一张企业版许可证现在覆盖贵组织的全部节点和环境，包括测试和灾备，不限节点数。
- 更正：自 2026-12-27 起，新签发的许可证默认包含 1 个节点，更多节点另购。

---

## 1.3.1 — 2026-12-22

Security and bug fixes found in a review after 1.3.0. Update soon if you use
inbound mail, SSO or LDAP.

### Before you upgrade

- Install it from Settings › Online update (**Install now**), or re-run
  `install.sh`. No database migration.
- **Coming from 1.2.x:** you can update straight to this version. Read the
  1.3.0 notes below first. This is the last version 1.2.x will be offered;
  later ones are signed with the new key.
- **Inbound mailboxes on the same host:** the IMAP host can no longer be a
  loopback or link-local address such as `127.0.0.1` or `localhost`. If
  yours is, set `OUTBOUND_ALLOW_PRIVATE_SMTP=1` in `.env` before you
  upgrade, or the mailbox stops receiving. Private network addresses such as
  `10.x` and `192.168.x` still work.
- Going back to 1.3.0: set `APP_IMAGE_TAG=1.3.0` in `.env` and run
  `docker compose up -d --no-deps app`.

### Security

- Switching tenants now requires a session that has not been signed out.
  Before, a copied session cookie could be turned into a new 7-day session
  for up to 15 minutes after sign-out.
- Users linked to SSO or LDAP must have signed in within the last 10 minutes
  to set up two-factor authentication. Before, an open session was enough.
- Password guesses in the two-factor setup now count toward the same limit
  as changing the password: 5 per minute.
- Sign-in tokens that are not sessions no longer bypass the per-IP request
  limit.

### Fixes

- HTML emails no longer lose their text when a closing tag contains a space,
  as in `</style >`. Such tickets were created with an empty or cut-off
  description.
- AI and webhook requests send `User-Agent` and `Accept` headers again.
  Some gateways rejected requests without them.
- During an alert storm, pages refresh at most once every 3 seconds, so
  analysts no longer hit the request limit.
- When a reply is saved as an internal comment, the timeline now says that
  the sender failed authentication or that the mail server gave no result.

<!-- zh -->

本版修复 1.3.0 发布后复查发现的安全问题和缺陷。使用邮件建单、SSO 或 LDAP 的请尽快升级。

### 升级须知

- 在「设置 › 在线更新」里点「立即安装」，或重跑 `install.sh`。无数据库迁移。
- **从 1.2.x 升级：** 可以直接升到这一版，升级前请先看下面 1.3.0 的升级须知。这是 1.2.x 能收到的最后一个在线更新，之后的版本改用新的签名密钥。
- **收件邮箱与应用同机：** IMAP 主机不能再填环回或链路本地地址，例如 `127.0.0.1`、`localhost`。如果你是这样填的，请在升级前到 `.env` 设 `OUTBOUND_ALLOW_PRIVATE_SMTP=1`，否则升级后会停止收信。`10.x`、`192.168.x` 等内网地址不受影响。
- 回退到 1.3.0：`.env` 设 `APP_IMAGE_TAG=1.3.0` 后执行 `docker compose up -d --no-deps app`。

### 安全

- 切换租户需要会话未退出。以前退出登录后的 15 分钟内，被复制走的会话 Cookie 还能换到一个 7 天有效的新会话。
- 关联了 SSO 或 LDAP 的用户，需要在 10 分钟内登录过才能设置双因素认证。以前只要有未退出的会话就行。
- 设置双因素认证时输错密码，与修改密码共用每分钟 5 次的限制。
- 登录过程中签发的非会话令牌不能再绕过按 IP 计算的限流。

### 修复

- HTML 邮件的结束标签带空格（如 `</style >`）时，正文不再丢失。以前这类工单的描述是空的或不完整。
- AI 和 Webhook 请求重新带上 `User-Agent` 与 `Accept` 请求头，以前部分网关会拒绝没有这两项的请求。
- 告警集中爆发时，页面最多每 3 秒刷新一次，分析员不再因此触发限流。
- 邮件回复被记为内部评论时，时间线会写明是发件人认证未通过，或邮件服务器没有给出认证结果。

---

## 1.3.0 — 2026-12-20

SignalDesk is now open source. Community Edition is licensed under the
AGPL-3.0 and its source is in this repository. Enterprise Edition stays
commercial and runs on the same image.

### Before you upgrade

- Install it from Settings › Online update (**Install now**), or re-run
  `install.sh`. No database migration.
- **Do not skip this version.** Releases after 1.3.0 are signed with a new
  key that 1.2.x does not know, so 1.2.x will not offer them. If you miss
  1.3.0, upgrade by re-running `install.sh`.
- **Signing in over plain HTTP:** set `API_DOMAIN`, `WEBSITE_DOMAIN` and
  `CORS_ORIGIN` in `.env` to the address you open, for example
  `http://192.0.2.10:3000`, then run `docker compose up -d`. New installs
  get this from `install.sh`. Sessions over HTTP can be intercepted, so the
  app logs a warning at startup. HTTPS deployments need no change.
- **Several app instances:** synchronizing live updates across instances is
  now an Enterprise feature. Enterprise customers who run more than one
  instance need a reissued license: write to info@reallysec.com before you
  upgrade. Without it, users see live updates only from the instance they
  are connected to; nothing else changes.
- **Automatic AI triage (Community Edition):** if an AI model is configured,
  every new ticket is now sent to it automatically, after masking. Before,
  AI ran only on request. To prevent it, disable the configuration under
  Settings › AI Models before you upgrade.
- **The example `JWT_SECRET` is now refused.** If `.env` still has
  `your-jwt-secret-at-least-32-chars` from the source tree's example file,
  the app will not start. Replace it with the output of
  `openssl rand -hex 32`; everyone has to sign in again. `install.sh`
  generates a random value, so installs made with it are not affected.
- **Audit logs in Community Edition** are now kept for 365 days instead of
  30, so the table will grow. `RETENTION_AUDIT_LOG_DAYS=0` keeps them
  indefinitely.
- Going back to 1.2.8: set `APP_IMAGE_TAG=1.2.8` in `.env` and run
  `docker compose up -d --no-deps app`.

### Security

- **Customer portal users could read tickets created by other users in the
  same tenant** by changing a list filter. The list also returned internal
  fields such as the AI summary and the assignment group. Upgrade soon if you
  have given customers portal accounts.
- **A crafted email could block the whole app** for minutes or longer if an
  inbound mailbox is configured.
- Outbound webhooks and AI requests no longer follow redirects, so they
  cannot be redirected to internal addresses. If a configured address
  redirects, enter the final address. Their target address, and that of
  SMTP servers and custom connectors, is checked again at connection time.
- Signing out now invalidates the session's refresh token on the server.
  Before, a copied token kept working for up to 7 days.
- Turning on two-factor authentication asks for your current password.
- Invalid session cookies no longer bypass the per-IP request limit.

### Licensing

- The core is licensed under AGPL-3.0-only (`LICENSE`). Enterprise modules
  are covered by `LICENSE-COMMERCIAL.md`, which replaces the EULA. Existing
  Enterprise customers keep their current terms until their subscription
  ends.
- `EDITIONS.md` lists the features we commit to keeping open source.

### New in Community Edition

- No limit on staff users. It was 5.
- Automatic AI triage when a ticket is created.
- Multi-level escalation (L1 → L2 → L3) and on-call paging beyond the first
  layer.
- Settings › General: require two-factor authentication for everyone, require
  approval to close tickets, and limit tickets to their group.

### Notifications

- In-app notifications are back: a bell in the top bar shows the unread count
  and the list, updated live. They were still being recorded, but the web UI
  has had no place to read them since 1.1.0.
- The per-event choices under Account › Preferences now take effect. Until now
  only the overall email switch did, so **choices your users saved earlier
  start to apply with this version**. On-call pages, approvals, handovers and
  system alerts are always sent.
- The morning digest and the CSAT alert are gone from that page. Neither was
  ever sent.

### Changes

- When an Enterprise license expires, enforced SSO is lifted, so local
  accounts can sign in with their passwords. SSO and LDAP sign-in stop.
- Online updates are verified with a dedicated release key, separate from
  the license key. Issued licenses are not affected.
- Ticket comments are limited to 20,000 characters.
- **Inbound mail:** if you have set the trusted mail server ID, a reply that
  uses the requester's address but fails authentication is saved as an
  internal comment and does not reopen the ticket. Mailboxes without that
  setting work as before.
- Behind a reverse proxy on the same host, set `APP_PORT=127.0.0.1:3000` in
  `.env` so the app port cannot be reached directly.

### Fixes

- If Redis goes down, signing in, reading and creating tickets keep working.
  Background jobs are queued in memory and sent when Redis is back; jobs
  still waiting are lost if the app restarts first. Before, requests hung.
- Copy buttons work on pages opened over plain HTTP.
- Opening several pages in a row, for example from email links, no longer
  makes the next one hang for up to half a minute.
- Automatic triage no longer overwrites changes a playbook made while triage
  was running.
- Deactivated users, and users of a suspended tenant, can no longer keep using
  an open session.
- SLA deadlines are correct on mornings when daylight saving time starts.
- Closed problems can no longer be edited.
- An alert's ticket number opens that ticket instead of the ticket list, and
  double-clicking no longer creates or closes a ticket twice.
- On phones, the settings pages no longer scroll sideways.

<!-- zh -->

SignalDesk 现已开源。社区版采用 AGPL-3.0 许可，源码就在本仓库。企业版仍为商业许可，与社区版使用同一个镜像。

### 升级须知

- 在「设置 › 在线更新」里点「立即安装」，或重跑 `install.sh`。无数据库迁移。
- **请不要跳过这一版。** 1.3.0 之后的版本改用新的签名密钥，1.2.x 不认识它，也就收不到后续更新提示。错过 1.3.0 的，重跑 `install.sh` 即可升级。
- **用 HTTP 地址登录：** 把 `.env` 里的 `API_DOMAIN`、`WEBSITE_DOMAIN`、`CORS_ORIGIN` 设为实际访问地址，例如 `http://192.0.2.10:3000`，再执行 `docker compose up -d`。新安装由 `install.sh` 自动写好。HTTP 下会话可能被窃听，启动日志会有提示。使用 HTTPS 的部署不用改。
- **多个应用实例：** 跨实例同步实时更新改为企业版功能。运行多个实例的企业版客户需要换发许可证，请在升级前联系 info@reallysec.com。没有换发时，用户只能看到自己所连实例产生的实时更新，其他功能不受影响。
- **社区版自动 AI 分诊：** 如果已配置 AI 模型，升级后每张新工单都会在脱敏后自动发给该模型，以前只在手动请求时才发送。不需要的话，请在升级前到“设置 › AI 模型”停用对应配置。
- **不再接受示例 `JWT_SECRET`。** 如果 `.env` 里还是源码示例文件中的 `your-jwt-secret-at-least-32-chars`，应用将无法启动。请换成 `openssl rand -hex 32` 的输出，更换后所有人需要重新登录。`install.sh` 会生成随机值，用它安装的不受影响。
- **社区版审计日志**的保留期从 30 天改为 365 天，表会变大。设 `RETENTION_AUDIT_LOG_DAYS=0` 可永久保留。
- 回退到 1.2.8：`.env` 设 `APP_IMAGE_TAG=1.2.8` 后执行 `docker compose up -d --no-deps app`。

### 安全

- **门户客户可以读到同租户内其他人创建的工单**，只要修改列表的筛选参数；列表还会返回 AI 摘要、处理组等内部字段。如果你给客户开了门户账号，请尽快升级。
- **配置了收件邮箱时，一封特制邮件可以让整个应用卡死**几分钟甚至更久。
- 出站 Webhook 和 AI 请求不再跟随重定向，避免被引到内网地址。如果配置的地址会跳转，请改填最终地址。出站 Webhook、AI、SMTP 和自定义连接器的目标地址，在建立连接时会再检查一次。
- 退出登录后，服务端会立即作废该会话的刷新令牌。以前被复制走的令牌最长还能用 7 天。
- 启用双因素认证需要先输入当前密码。
- 伪造的会话 Cookie 不能再绕过按 IP 计算的限流。

### 许可

- 核心采用 AGPL-3.0-only（`LICENSE`）。企业模块适用 `LICENSE-COMMERCIAL.md`，它取代原来的 EULA。现有企业版客户在订阅期内仍适用原条款。
- `EDITIONS.zh-CN.md` 列出了我们承诺永久开源的功能。

### 社区版新增

- 内部账号数不再限制，原来最多 5 个。
- 建单时自动 AI 分诊。
- 多级升级（L1 → L2 → L3），以及一线以外的多层值班呼叫。
- 「设置 › 通用」可以要求所有人启用双因素认证、关单需审批、工单按组隔离。

### 通知

- 站内通知可以看了：顶栏新增铃铛，显示未读数和通知列表，实时更新。从 1.1.0 起通知一直在生成，但网页上没有地方查看。
- 「账户 › 偏好设置」里按事件勾选的渠道现在会生效。以前只有邮件总开关起作用，所以**用户以前保存过的勾选会从这一版开始生效**。值班呼叫、审批、交接班和系统告警始终发送。
- 该页去掉了“早间摘要”和“收到满意度评分”，这两项从来没有真正发送过。

### 变更

- 企业版许可证到期后，强制 SSO 自动解除，本地账号可以用密码登录；SSO 与 LDAP 登录停用。
- 在线更新改用独立的发版密钥验签，与许可证密钥分开。已签发的许可证不受影响。
- 工单评论最长 20,000 字符。
- **邮件建单：** 如果填了可信邮件服务器标识，以报单人地址发来但认证未通过的回复只记为内部评论，也不会重开工单。没填的邮箱不受影响。
- 与反向代理同机部署时，可在 `.env` 设 `APP_PORT=127.0.0.1:3000`，避免应用端口被直接访问。

### 修复

- Redis 断开时，登录、查看和新建工单照常可用。后台任务先存在内存里，Redis 恢复后补发；如果应用在恢复前重启，未发出的任务会丢失。以前请求会一直卡住。
- 通过 HTTP 打开的页面上，复制按钮可以正常使用。
- 连续打开多个页面（例如从邮件链接进入）时，后面的页面不再卡住，以前最长会卡半分钟。
- 自动分诊不再覆盖分诊期间剧本所做的修改。
- 已停用的账号，以及已停用租户的用户，不能再继续使用未退出的会话。
- 夏令时开始当天早晨的 SLA 截止时间计算正确。
- 已关闭的问题不能再编辑。
- 点告警上的工单编号会打开对应工单，不再跳到工单列表；连点不会重复建单或关单。
- 手机上设置页不再横向滚动。

---

## 1.2.8 — 2026-12-04

### Before you upgrade

- Install it from Settings › Online update (**Install now**). Only the app
  image changes. The updater, `docker-compose.yml` and `rst-update.sh` stay
  the same, so there is no need to re-run `install.sh`.
- No database migration.
- Going back to 1.2.7: set `APP_IMAGE_TAG=1.2.7` in `.env` and run
  `docker compose up -d --no-deps app`.

### Fixes

- After you switch the interface language from the user menu, the page
  language that screen readers and the browser use now changes too. Before,
  it kept the previous language until you reloaded the page, so a screen
  reader could read English text with a Chinese voice and the browser could
  offer to translate the page.

<!-- zh -->

### 升级须知

- 在「设置 › 在线更新」里点「立即安装」即可。这次只换 app 镜像，updater、`docker-compose.yml` 和 `rst-update.sh` 都不变，不用重跑 `install.sh`。
- 无数据库迁移。
- 回退到 1.2.7：`.env` 设 `APP_IMAGE_TAG=1.2.7` 后执行 `docker compose up -d --no-deps app`。

### 修复

- 在用户菜单里切换界面语言后，读屏软件和浏览器使用的页面语言也会跟着切换。以前要刷新页面才会变，读屏软件可能用中文语音读英文，浏览器也可能提示翻译页面。

---

## 1.2.7 — 2026-12-04

### Before you upgrade

- Install it from Settings › Online update (**Install now**). Only the app
  image changes. The updater, `docker-compose.yml` and `rst-update.sh` stay
  the same, so there is no need to re-run `install.sh`.
- No database migration.
- Going back to 1.2.6: set `APP_IMAGE_TAG=1.2.6` in `.env` and run
  `docker compose up -d --no-deps app`.

### New

- You can apply for an Enterprise trial from inside the product:
  - In the upgrade dialog, the trial row is now a link: **Apply for a trial
    on reallysec.com**. It opens in a new tab. When the dialog opens, the
    focus is on the main button, so pressing Enter does not leave the app.
  - Settings › License shows a trial card in Community Edition and when the
    license has expired.

<!-- zh -->

### 升级须知

- 在「设置 › 在线更新」里点「立即安装」即可。这次只换 app 镜像，updater、`docker-compose.yml` 和 `rst-update.sh` 都不变，不用重跑 `install.sh`。
- 无数据库迁移。
- 回退到 1.2.6：`.env` 设 `APP_IMAGE_TAG=1.2.6` 后执行 `docker compose up -d --no-deps app`。

### 新功能

- 在产品里就能申请企业版试用：
  - 升级弹窗里「试用」那一行现在是链接：「到官网申请试用」，在新标签页打开。弹窗打开时焦点在主按钮上，按回车不会离开系统。
  - 「设置 › 许可证」在社区版和许可证已过期时显示试用卡片。

---

## 1.2.6 — 2026-12-03

### Before you upgrade

- Security update. Upgrade soon, especially if the app is reachable from
  outside your network.
- Install it from Settings › Online update (**Install now**). Only the app
  image changes. The updater, `docker-compose.yml` and `rst-update.sh` stay
  the same, so there is no need to re-run `install.sh`.
- No database migration.
- Going back to 1.2.5: set `APP_IMAGE_TAG=1.2.5` in `.env` and run
  `docker compose up -d --no-deps app`.

### Security

- Updated the web framework Hono to 4.13.23. Earlier versions could, in some
  cases, skip middleware registered for a whole route group. SignalDesk
  applies sign-in, role and API key checks that way.
- Updated `ws` and `effect` (used by the database tooling) to fix one
  denial-of-service issue in each.

### Fixes

- Ticket comments: while a comment is sending, you can keep typing the next
  one. When the first one is saved, the draft you are writing is kept.
  Before, it was cleared.
- After a customer-visible reply is sent, the **Internal comment** switch
  goes back to on, including for a draft you started while the reply was
  sending. If you changed the switch yourself during that time, your choice
  is kept.
- Ctrl+Enter (⌘+Enter on macOS) sends the comment.

<!-- zh -->

### 升级须知

- 本版是安全更新，建议尽快升级，尤其是能从外网访问的部署。
- 在「设置 › 在线更新」里点「立即安装」即可。这次只换 app 镜像，updater、`docker-compose.yml` 和 `rst-update.sh` 都不变，不用重跑 `install.sh`。
- 无数据库迁移。
- 回退到 1.2.5：`.env` 设 `APP_IMAGE_TAG=1.2.5` 后执行 `docker compose up -d --no-deps app`。

### 安全

- Web 框架 Hono 升到 4.13.23。旧版本在某些情况下会跳过挂在整组路由上的中间件，而 SignalDesk 的登录、角色和 API 密钥校验正是这样挂的。
- 升级 `ws`，以及数据库工具链用到的 `effect`，各修复一个拒绝服务问题。

### 修复

- 工单评论：评论发送过程中可以继续写下一条。上一条保存成功后，正在写的草稿会保留，以前会被清空。
- 对客户可见的回复发出后，「内部评论」开关会回到打开状态，发送期间开始写的草稿也一样。如果发送期间你手动改过开关，以你的选择为准。
- 按 Ctrl+Enter（macOS 上是 ⌘+Enter）发送评论。

---

## 1.2.5 — 2026-11-17

### Before you upgrade

- **Upgrading from 1.2.4 or earlier is a one-time manual step.** The old
  compose file has no `updater` service, so the upgrade must also replace
  `docker-compose.yml` and `rst-update.sh` and add three lines to `.env`.
  Installing only the app image from Settings › Online update with the old
  `rst-update.sh` works, but **Install now** will not appear.
  - With internet access: re-run `install.sh`. It keeps `.env` and `data/`,
    replaces the compose file and `rst-update.sh`, adds `UPDATER_TOKEN`
    (random, never printed), `SIGNALDESK_DIR` and `UPDATER_IMAGE_TAG`, and
    starts the updater.
  - Offline: follow docs/operations.md, section 4A, "1.2.4 and earlier →
    1.2.5".
- If the install directory is not `/opt/signaldesk`, `SIGNALDESK_DIR` must
  be its real absolute path. The updater mounts the directory at the same
  path.
- No database migration.
- Going back to 1.2.4: set `APP_IMAGE_TAG=1.2.4` in `.env` and run
  `docker compose up -d --no-deps app`. The updater keeps running and does
  not need to change.

### New

- One-click install: when an update is staged, Settings › Online update
  shows **Install now**. After you confirm, the page shows the progress
  (verifying, installing, restarting, done). If the new version fails its
  health check and has not migrated the database, the previous version is
  restored automatically. Each install is recorded in the audit log as
  "Install system update". Only operations admins can install.
- The install is run by a new `updater` container. It is the only container
  with access to the Docker socket. It publishes no port, is reachable only
  from the app over an internal network, requires a shared token, and can
  only install the version that is already staged. Before loading anything,
  it copies the staged files to a root-only directory and checks again:
  the signature, the archive checksum, and the image checksum. It refuses
  downgrades and reinstalls of the same version.

### Changes

- `rst-update.sh` v3:
  - It now keeps `docker-compose.override.yml`. Earlier versions dropped it,
    which could undo local changes such as binding the app port to
    127.0.0.1.
  - Install records and the lock move to `./.rst-update/` (root only). The
    script no longer writes anything in the app-writable `data/release/`.
  - It checks free disk space before copying images, and checks health again
    after a rollback.
  - New `--recover` finishes an install that was interrupted (host or Docker
    restart). The migration baseline used by `--rollback` is only updated
    when an install succeeds.
- The daily backup is reliably paused during an install. In 1.2.4 and earlier
  the check could randomly miss the `pg-backup` service.

<!-- zh -->

### 升级须知

- **从 1.2.4 及以前升级，这一次要手动操作。** 旧的 compose 文件里没有 `updater` 服务，所以这次升级要同时替换 `docker-compose.yml` 和 `rst-update.sh`，并在 `.env` 里加三行。如果只在「设置 › 在线更新」暂存后用旧的 `rst-update.sh` 装，app 能升上去，但不会出现「立即安装」按钮。
  - 有外网：重跑 `install.sh`。它保留 `.env` 和 `data/`，替换 compose 文件和 `rst-update.sh`，补上 `UPDATER_TOKEN`（随机生成，不打印）、`SIGNALDESK_DIR`、`UPDATER_IMAGE_TAG`，并启动 updater。
  - 离线：按 docs/operations.md「四、升级 A」中「1.2.4 及以前 → 1.2.5」的步骤操作。
- 安装目录不是 `/opt/signaldesk` 时，`SIGNALDESK_DIR` 必须填它的真实绝对路径。updater 按同一路径挂载安装目录。
- 无数据库迁移。
- 回退到 1.2.4：`.env` 设 `APP_IMAGE_TAG=1.2.4` 后执行 `docker compose up -d --no-deps app`。updater 照常运行，不用动。

### 新功能

- 一键安装：更新暂存后，「设置 › 在线更新」出现「立即安装」。确认后页面显示进度（验证中、安装中、重启中、已完成）。新版本健康检查不过、且没有执行数据库迁移时，自动回到上一个版本。每次安装记入审计日志，类型为「安装系统更新」。只有运维管理员能安装。
- 安装由新增的 `updater` 容器执行。只有它能访问 Docker socket。它不发布端口，只在内部网络上供 app 调用，需要共享密钥，并且只能安装已经暂存的那个版本。加载镜像前，它先把暂存文件拷到只有 root 能访问的目录，再复核一遍：签名、交付包校验和、镜像校验和。它拒绝降级，也拒绝重装同一版本。

### 行为变化

- `rst-update.sh` 升到 v3：
  - 现在会保留 `docker-compose.override.yml`。此前的版本会丢掉它，本地改动（例如把 app 端口绑在 127.0.0.1）可能因此失效。
  - 安装记录和锁挪到 `./.rst-update/`（只有 root 能访问）。脚本不再在 app 可写的 `data/release/` 里写任何文件。
  - 拷贝镜像前先检查磁盘余量；回滚后再做一次健康检查。
  - 新增 `--recover`，用来收尾被中断的安装（宿主或 Docker 重启）。`--rollback` 用的迁移基线只在安装成功时更新。
- 安装期间每日备份一定会暂停。1.2.4 及以前的检查可能随机漏掉 `pg-backup` 服务。

---

## 1.2.4 — 2026-11-16

### Before you upgrade

- 1.2.x installs update from Settings › Online update. 1.2.4 ships the same
  `rst-update.sh` as 1.2.2 and 1.2.3, so no updater copy is needed. Only the app
  restarts.
- No database migration.
- Going back to 1.2.3: set `APP_IMAGE_TAG=1.2.3` in `.env` and run
  `docker compose up -d --no-deps app`.

### New

- Dashboard time range: Today / 7 days / 30 days / 90 days in the page header
  (default 30 days, kept in the URL). Trend charts, flow numbers and their
  comparison follow the range and compare against the previous period of the
  same length; Today is drawn by hour. Stock numbers such as open tickets stay
  current and are labelled "Current".
- The "Critical alerts" card now counts critical alerts in the selected range,
  with the all-time total on the comparison line.

### Changes

- Alert ticket descriptions have one layout: same-level headings, one field
  list, the Splunk link as a list item (labelled 在 Splunk 中查看, http/https
  only), and the raw event in a code block (JSON is pretty-printed and says
  so; events over 4,000 characters are truncated with a note). Single line breaks in
  descriptions now render as line breaks. Only tickets created after the
  upgrade get the new layout.
- Alert field values are escaped in ticket descriptions, so characters in an
  alert can no longer turn into Markdown links or formatting. Strict
  investigation masking recognises the new layout.
- Notification emails escape ticket titles, descriptions, names and comments,
  so alert content can no longer inject HTML into emails.
- Daily report charts for resolution time and CSAT were shifted by the
  server's UTC offset (8 hours on Beijing time); days now follow the server
  time zone like the dashboard. Past numbers may move between neighbouring
  days.
- The "Powered by RST" mark is removed from the sign-in pages and the sidebar.
  Users who never uploaded an avatar show their initials instead of the RST
  ring. The account card at the bottom of the sidebar is a flat row, and the
  on-shift avatars in the header are hidden when you are the only one on shift.

<!-- zh -->

### 升级须知

- 1.2.x 可在「设置 › 在线更新」升级。1.2.4 的 `rst-update.sh` 与 1.2.2、1.2.3 相同，不用替换。只重启 app。
- 无数据库迁移。
- 回退到 1.2.3：`.env` 设 `APP_IMAGE_TAG=1.2.3` 后执行 `docker compose up -d --no-deps app`。

### 新功能

- 仪表盘时间范围：页头可切「今天 / 近 7 天 / 近 30 天 / 近 90 天」（默认 30 天，记在网址里）。趋势图、流量数字及其对比跟随范围，与上一个等长周期比较；「今天」按小时画。未结工单等存量数字仍显示当前值，标注「当前」。
- 「严重告警」卡片改为统计所选范围内的严重告警数，累计总数放到对比行。

### 行为变化

- 告警工单描述排版统一：同级标题、一个字段列表、Splunk 链接作为列表项（「在 Splunk 中查看」，只认 http/https）、原始事件放代码块（JSON 会格式化并注明；超过 4000 字符截断并注明）。描述里的单个换行按换行显示。只有升级后新建的工单用新排版。
- 告警字段值写入工单描述前做转义，告警里的字符不会再变成 Markdown 链接或格式。strict 脱敏同步识别新排版。
- 通知邮件对工单标题、描述、姓名、评论做 HTML 转义，告警内容无法再向邮件注入 HTML。
- 报表的解决时长和满意度按天统计，原先按服务器时区反向错位（北京时间错 8 小时），现与仪表盘一样按服务器时区分日。历史数字可能在相邻两天之间移动。
- 登录页和侧栏去掉「技术支持 RST」署名。没上传头像的用户显示姓名缩写，不再显示 RST 圆环。侧栏底部账号卡片改为扁平一行；在岗的只有自己时，页头不显示在岗头像组。

---

## 1.2.3 — 2026-11-08

### Before you upgrade

- 1.2.x installs update from Settings › Online update. 1.2.3 ships the same
  `rst-update.sh` as 1.2.2, so no updater copy is needed if you already copied it
  for 1.2.2. Only the app restarts.
- The first start runs one migration: four columns on the Telegram thread table
  (three empty, one with a constant default) and one empty column on tickets. All
  are metadata-only and do not rewrite either table.
- Telegram cards change format. Cards sent before 1.2.3 are not edited
  afterwards. In Notify-only channels, tickets created before 1.2.3 get no further
  messages; in Interactive channels they get a new card on their next change.
- Going back to 1.2.2: 1.2.2 runs on the new database unchanged. Set
  `APP_IMAGE_TAG=1.2.2` in `.env` and run `docker compose up -d --no-deps app`.
  Cards then go back to the 1.2.2 format, and Notify-only channels receive status
  notices again.

### New

- Telegram ticket cards are edited in place: one card per ticket, updated when its
  status changes.
  - Notify-only channels (customer-facing) show severity, rule, ticket number,
    the main entity and the status. Closing a ticket turns the card green with a
    one-line conclusion (the first sentence of the closure note, or a phrase for
    the closure code) and posts a short reply so members are notified; reopening
    does the same. No links, buttons, operator names, AI analysis or internal IDs.
  - Interactive channels (on-call) show the same card plus the assessment,
    advice and open questions, with "View ticket" and "Open Splunk" buttons
    (Splunk only when the alert carries an http(s) `results_link`). Status
    changes post a short reply naming who did it.
- Status API: optional `notify` (default `true`). `"notify": false` changes the
  status without posting to any Telegram group, and records "silent, not posted"
  in the timeline and audit log. Use it for bulk closing.

### Changes

- Telegram text no longer mentions AI, assistants or models, and no longer posts
  progress messages such as "investigation started". Investigation results are a
  short analyst note (at most 8 lines, no first person, no internal IDs, no
  headings); the full analysis stays on the ticket. The investigation prompt
  follows the same style.
- Comments and follow-up answers written through the open API are posted to the
  group as the same short note with a link to the ticket. Closure notes written
  by people are posted as written; machine-written ones are cleaned first.
- A card that Telegram rejects because of a button or HTML problem is re-sent
  without buttons or as plain text, so the card is not lost.

<!-- zh -->

### 升级须知

- 1.2.x 可在「设置 › 在线更新」升级。1.2.3 的 `rst-update.sh` 与 1.2.2 相同，升 1.2.2 时已替换过的不用再替换。只重启 app。
- 首次启动跑一个迁移：Telegram 话题表加四列（三个空列、一个常量默认值列），工单表加一个空列，均为纯元数据变更，不重写表。
- Telegram 卡片换格式。1.2.3 之前发出的卡片不回头改；「仅通知」渠道里 1.2.3 之前的工单不再推送，「交互」渠道里这些工单下次变化时补发一张新卡。
- 回退到 1.2.2：1.2.2 可直接跑在新库上。`.env` 设 `APP_IMAGE_TAG=1.2.2` 后执行 `docker compose up -d --no-deps app`。回退后卡片恢复 1.2.2 格式，「仅通知」渠道重新收到状态通报。

### 新功能

- Telegram 工单卡片原地更新：每张工单一张卡，状态变化时编辑这张卡。
  - 「仅通知」渠道（给客户看）：级别、规则、工单号、主实体、状态。闭环时卡片变绿并给出一句结论（结案说明第一句，或结案码对应的短语），另回复一句提醒；重开同理。不带链接、按钮、操作人、AI 研判和内部 ID。
  - 「交互」渠道（值班群）：同样的卡片，加研判、建议、待补充，底部「查看工单」「打开 Splunk」按钮（告警带 http(s) 的 `results_link` 时才有）。状态变化回复一句带操作人的短消息。
- 改状态接口新增可选参数 `notify`（默认 `true`）。`"notify": false` 时不推任何 Telegram 群，时间线和审计注明「静默结案，未推送」，适合批量结案。

### 行为变化

- Telegram 消息不再出现 AI、助手、模型等字样，不再发「开始调查」这类过程消息。调查结果改为值班短笔记（最多 8 行，无第一人称、无内部 ID、无小标题），完整分析留在工单里；调查提示词同步改为值班记录口吻。
- 开放接口写入的评论和追问回答，进群时同样压成短笔记并附工单链接。人写的结案说明原样推送，机器写的先清洗。
- 卡片因按钮或 HTML 问题被 Telegram 拒收时，自动去掉按钮或改纯文本重发，卡片不会丢。

---

## 1.2.2 — 2026-11-03

### Before you upgrade

- 1.2.0 and 1.2.1 installs can update from Settings › Online update; the path we
  rehearsed is 1.2.1 → 1.2.2. 1.1.x installs still have to re-run the installer.
- Copy the new `rst-update.sh` before you run it. It restarts only the app; the
  copy installed with 1.2.x also restarts PostgreSQL and Redis whenever the bundle
  brings newer images of them. In our test, where it did, the downtime was 24
  seconds with the old copy and 3 seconds with the new one.
  After Settings › Online update has downloaded 1.2.2, run this in the install
  directory, then run `bash rst-update.sh` as usual:
  ```bash
  cp "data/release/staging/$(sed -n 's/.*"kind":"updater","sha256":"\([0-9a-f]\{64\}\)".*/\1/p' data/release/current.json)" rst-update.sh
  ```
  On offline hosts, take `rst-update.sh` from the 1.2.2 bundle.
- The first start runs five migrations: four new tables, two empty columns on
  one of them, one empty column on alerts, and two indexes on the Telegram thread table that are built online
  without locking it. In our test the indexes took under half a second for
  200,000 rows.
- Group commands only work for people who have linked their Telegram account
  with `/bind` (get the code under Profile › Account Security).
- To read replies that are posted in a ticket's topic without replying to a bot
  message, the bot must be a group administrator, or its privacy mode must be off
  (BotFather `/setprivacy`). Replies to the ticket card work either way.
- The new comment API needs an API key with the `tickets:comment` scope, which you
  select separately. Existing keys and the old webhook secret do not get it.
- The new status API needs an API key with the `tickets:update` scope. Select it
  explicitly: the full-access scope `*` does not include it, and a key with only
  `*` gets 403. Each key can call it 60 times a minute; beyond that it returns
  429.
- Existing Telegram channels become Interactive channels and behave as before; no
  migration is needed. For a separate alert group, we recommend adding the same
  bot to two groups: set the alert group's channel to "Notify only" and the
  on-call group's channel to "Interactive" under Integrations › Telegram, and
  make the bot an administrator of the on-call group.
- Going back to 1.2.1: `rst-update.sh --rollback` refuses because 1.2.2 has run
  database migrations. 1.2.1 runs on the new database unchanged, so no backup
  restore is needed: set `APP_IMAGE_TAG=1.2.1` in `.env` and run
  `docker compose up -d --no-deps app`. On 1.2.1, replies and commands in the
  group are ignored without an answer, the follow-up, comment and status APIs
  return 404,
  pending AI follow-ups stay pending until you upgrade again, cards go back to
  the old format and the `ai` field of alerts is not stored, and email links use
  the ticket number again.
  1.2.1 ignores the Telegram channel role, so a notify-only channel goes back to
  receiving everything, including the event notifications it is subscribed to,
  and answers `/status`, `/bind`, `/ai_pause`, `/ai_resume` and approval buttons
  in its group. Disable notify-only channels before you switch, and enable them
  again after you upgrade. Do not edit a notify-only channel on 1.2.1: saving it
  there drops the role, and it comes back as an interactive channel. Tickets
  created while the alert channel is disabled get no card in the alert group, so
  their status updates do not reach it after you enable the channel again.

### New

- Telegram group commands. Reply to a ticket card, or to any bot message about the
  ticket, to work on it from the group. A plain reply becomes an internal note;
  `/public` posts a reply to the requester; `/ack` takes the ticket;
  `/resolve` and `/close` take a closure code and a note; `/reopen` takes a
  reason; `/ask` asks the AI a follow-up question. Each action is recorded under
  the linked SignalDesk user and needs the same permissions as on the web.
- AI follow-ups: `/ask` records the question, and your sync program reads it
  with `GET /api/open/followups` (`tickets:sync`), then answers with a comment or
  reports a failure. The answer is posted as a reply to the question.
- Open API for writing comments: `POST /api/open/tickets/:idOrNumber/comments`
  and `POST /api/open/followups/:id/fail`, with the new `tickets:comment` scope.
  Comments can be internal or public and are signed with the API key's name;
  `Idempotency-Key` makes retries safe. Comments written this way are also
  posted under the ticket's card in Telegram. See `docs/alert-ingestion.md` §11.
- Open API for changing ticket status:
  `POST /api/open/tickets/:idOrNumber/status`, with the new `tickets:update`
  scope, so an automated triage program can take a ticket (`IN_PROGRESS`) and
  resolve it (`RESOLVED`, with a human closure code and a note, both required).
  Closing and reopening stay with people. Changes go through the same rules as
  on the web and show the API key's name as the operator; the response carries
  `currentStatus`, and `Idempotency-Key` makes retries safe. Closure codes set
  this way do not count as human verdicts for AI accuracy. See
  `docs/alert-ingestion.md` §13.
- Ticket cards in Telegram use a fixed HTML layout: rule name, severity, ticket
  number, affected object, time, the AI verdict and suggestions when present, and
  a link to the ticket.
- When another alert is merged into an open ticket, the group gets a "triggered
  again" message with the running count, at most one per ticket every 10 minutes.
- Alerts can carry a top-level `ai` object (summary, likely false positive,
  recommended actions and more). It is stored with the alert and shown on the
  card; a malformed field is dropped without rejecting the alert. See
  `docs/alert-ingestion.md` §12.
- Telegram channel roles, for running an alert group next to the on-call group.
  A "Notify only" channel receives only ticket cards, status updates and
  "triggered again" messages. Everything posted in its group (messages, commands,
  button presses) is dropped without a reply or a reaction. An "Interactive"
  channel (the default) receives everything, and the work happens there: AI
  investigations, follow-ups, comments from the open API, command confirmations,
  approvals, on-call pages and SLA escalations go only to interactive channels.
  Notify-only channels get no event notifications and no messages from
  automation rules, even when subscribed; choosing "Notify only" in the channel
  editor turns its event subscriptions off. Updating a channel through the API
  without a `role` keeps its current role. After a role change, messages from the
  group follow the new role right away on a single instance; with several app
  instances, the others follow within a minute.

### Changes

- When a plain reply is saved as a note, the bot adds a ✍ reaction to it instead
  of replying with text.
- The bot limits how much it talks in a group: each person can send 20 messages a
  minute to it; command answers are capped at 5 per person and 15 per group a
  minute (the action itself still happens); hints such as "link your account
  first" go to the same person at most once every 10 minutes.
- Cards no longer end with the "SignalDesk on-call assistant (AI)" signature; AI
  content is marked by the 🤖 AI verdict line.
- Status updates in Telegram say more. The first line reads
  `状态：<from> → <to> · <ticket number>`, without the `[AI]` prefix, followed by
  who took the ticket or who made the change, the closure code by name (for
  example 误报 for `FALSE_POSITIVE`), the first 200 characters of the closure note,
  and the reason for a reopen. A reopen caused by the requester's email reply
  names "客户邮件回信" (customer email reply) instead of the sender.
  `AUTO_RECOVERED` is shown as 告警已恢复 (alert recovered).
- Failed sign-ins and permission checks (401 and 403) are no longer logged as
  errors. Opening the sign-in page no longer adds an error to the log. A 403 on
  the open API or the alert webhooks is logged as a warning with the API key's id,
  so a key that lacks a scope is easy to find.

### Fixes

- "View ticket" links in emails open the ticket. They used the ticket number,
  which the ticket page does not accept.
- Online update restarts only the app, not PostgreSQL and Redis (see Before you
  upgrade for how to get the new `rst-update.sh`).

<!-- zh -->

### 升级须知

- 1.2.0、1.2.1 可在 设置 › 在线更新 中直接更新，已演练路径为 1.2.1 → 1.2.2。1.1.x 仍须重跑安装脚本升级。
- 执行前先换上新的 `rst-update.sh`：新版只重启应用；1.2.x 装的旧版在交付包带了更新的 PostgreSQL、Redis 镜像时，
  会把它们一起重启。演练中正是这种情况，实测停机：旧版 24 秒，新版 3 秒。在 设置 › 在线更新 下载好 1.2.2 之后，在安装目录执行下面这条命令，
  再照常 `bash rst-update.sh`：
  ```bash
  cp "data/release/staging/$(sed -n 's/.*"kind":"updater","sha256":"\([0-9a-f]\{64\}\)".*/\1/p' data/release/current.json)" rst-update.sh
  ```
  离线主机用 1.2.2 交付包里的 `rst-update.sh`。
- 首次启动执行五份迁移：新建四张表，其中一张再加两个空列，告警表加一个空列，Telegram 话题表上在线建两个索引（不锁表）。
  实测 20 万行建索引不到半秒。
- 群命令只对已用 `/bind` 绑定 SignalDesk 账号的人生效（绑定码在 个人设置 › 账户安全 生成）。
- 在工单话题里直接发、没有回复 bot 消息的文字，要 bot 是群管理员或关掉隐私模式（BotFather `/setprivacy`）才收得到。
  回复工单卡片不受影响。
- 新的写评论接口要求 API Key 单独勾选 `tickets:comment` 作用域。已有的 Key 和旧的 Webhook 接入凭据都没有这一项。
- 新的改状态接口要求 API Key 显式勾选 `tickets:update`：全量作用域 `*` 不包含它，只有 `*` 的 Key 调用返回 403。
  这个接口按 Key 限流，每把 Key 每分钟最多 60 次，超出返回 429。
- 已有的 Telegram 渠道都按「交互」处理，行为不变，不需要迁移。要另设告警群时，推荐同一个 bot 拉进两个群：
  在 接入 › Telegram 把告警群的渠道设为「仅通知」、值班群的渠道设为「交互」，并把 bot 设为值班群的管理员。
- 回到 1.2.1：1.2.2 执行过数据库迁移，`rst-update.sh --rollback` 会拒绝。1.2.1 在新库上照常能跑，不必还原备份：
  把 `.env` 的 `APP_IMAGE_TAG` 改成 `1.2.1` 后执行 `docker compose up -d --no-deps app`。回到 1.2.1 后：
  群里的回复和命令不再处理、也不回应；追问、写评论与改状态接口返回 404；未处理的 AI 追问保持待处理，重新升级后可以继续写回；
  卡片回到旧格式，告警的 `ai` 字段不再保存；邮件链接又按工单号生成。
  1.2.1 不认渠道角色，「仅通知」渠道会变回全量收发：订阅了的事件通知照常收，群里的 `/status`、`/bind`、`/ai_pause`、
  `/ai_resume` 和审批按钮也会响应。所以切换前先停用「仅通知」渠道，升回 1.2.2 后再启用。在 1.2.1 上不要编辑「仅通知」渠道：
  在那里保存会丢掉角色，升级回来就成了交互渠道。停用告警渠道期间新建的工单，告警群里没有卡片，重新启用后这些工单的状态通报也到不了告警群。

### 新功能

- Telegram 群命令：回复工单卡片，或回复 bot 在这张单下发的任何一条消息，就能在群里处理工单。直接回复记为内部备注；
  `/public` 对外回复报单人；`/ack` 认领；`/resolve`、`/close` 带结案码和说明；`/reopen` 带原因；`/ask` 发起 AI 追问。
  每个操作都记在绑定的 SignalDesk 用户名下，权限与网页端相同。
- AI 追问：`/ask` 只记下问题，客户侧的同步程序用 `GET /api/open/followups`（`tickets:sync`）拉取，查完写回评论或报失败，
  结论以回复的方式发到发问的那条消息下。
- 开放写评论接口：`POST /api/open/tickets/:idOrNumber/comments` 与 `POST /api/open/followups/:id/fail`，新作用域
  `tickets:comment`。评论可选内部或对外，署名带 API Key 的名字；带 `Idempotency-Key` 重试不会重复写入。
  这样写入的评论也会推到 Telegram 里这张单的卡片下。见 `docs/alert-ingestion.md` 第 11 节。
- 开放改工单状态接口：`POST /api/open/tickets/:idOrNumber/status`，新作用域 `tickets:update`，给客户侧的自动分诊程序用：
  受理转「处理中」（`IN_PROGRESS`），处置完转「已解决」（`RESOLVED`，人工结案码和说明必填）。关闭、重开仍由人来做。
  走的是与网页端同一套流转规则，操作人记为 API Key 的名字；返回带 `currentStatus`，带 `Idempotency-Key` 重试不会重复执行。
  这样给的结案码不计入 AI 的人工判定。见 `docs/alert-ingestion.md` 第 13 节。
- Telegram 工单卡片改为固定的 HTML 格式：规则名、级别、工单号、对象、时间，有 AI 结论和建议时一并显示，末尾是工单链接。
- 又有告警并入未结案工单时，群里发一条「同一对象又触发」并带累计次数，同一张单 10 分钟内最多一条。
- 告警报文可以在顶层带 `ai` 对象（结论、是否疑似误报、建议动作等），随告警保存并显示在卡片上；某个字段不合格只丢掉这一项，
  不会拒收告警。见 `docs/alert-ingestion.md` 第 12 节。
- Telegram 渠道角色，用于在值班群之外再设一个告警群。「仅通知」渠道只收三类消息：工单卡片、状态通报、「同一对象又触发」；
  群里的消息、命令、按钮一律丢弃，不回提示，也不打表情。「交互」渠道（默认）收全部消息，处理过程都在这里：
  AI 调查、追问、开放接口写评论的推送、命令确认、审批、值班呼叫、SLA 升级只发交互渠道。仅通知渠道订阅了事件也不收事件通知，
  也不收自动化规则的「发通知」；在渠道编辑里选了「仅通知」，事件订阅随即禁用。通过接口修改渠道时不传 `role`，沿用原来的角色。
  改了角色以后，群里发来的消息单实例下立即按新角色处理；多实例部署时其他实例最多一分钟。

### 行为变化

- 普通回复记成备注后，bot 改为给原消息打一个 ✍ 表情，不再回文字。
- bot 控制在群里的发言量：每人每分钟最多给它发 20 条；命令回复每人每分钟最多 5 条、每个群最多 15 条（超出的不回，操作照常生效）；
  「请先绑定」之类的提示，同一个人 10 分钟内最多一次。
- 卡片末尾不再有「— SignalDesk 值班助手（AI）」签名，AI 产出的内容由「🤖 AI 结论」一行标明。
- Telegram 状态通报更详细：首行是「状态：A → B · 工单号」，去掉了 `[AI]` 前缀；下面写接手人或操作人、结案码中文名
  （如 `FALSE_POSITIVE` 写「误报」）、结案说明前 200 字、重开原因。报单人邮件回信触发的重开，操作人写「客户邮件回信」，
  不写发件人。`AUTO_RECOVERED` 显示为「告警已恢复」。
- 401、403（未登录、无权限、缺作用域）不再按错误记日志，打开登录页不会再多一条错误日志。开放接口与告警入口的 403
  记为警告并带上 API Key 的 id，方便找到缺作用域的那把 Key。

### 修复

- 邮件里的「查看工单」链接能正常打开工单。之前链接用的是工单号，工单页不认。
- 在线更新只重启应用，不再连带重启 PostgreSQL 和 Redis（新 `rst-update.sh` 的换法见升级须知）。

---

## 1.2.1 — 2026-11-03

### Before you upgrade

- 1.2.0 installs can update from Settings › Online update. 1.1.x installs still
  have to re-run the installer.
- The first start builds a new index on the ticket table online, without locking
  it, and adds one column. On large ticket tables the index takes longer to
  build; in our test it took about 3 seconds for 3 million tickets.
- Expect about 25 seconds of downtime. This includes restarting PostgreSQL and
  Redis, which happens when the bundle brings newer images of them.
- Going back to 1.2.0: `rst-update.sh --rollback` refuses because 1.2.1 has run
  database migrations. These migrations only add an index and an empty column,
  and 1.2.0 runs on them unchanged. To go back without restoring a backup, set
  `APP_IMAGE_TAG=1.2.0` in `.env` and run `docker compose up -d app`. Before you
  do, clear the topic ID on every Telegram channel that uses a fixed topic.
  Otherwise all event notifications to that channel fail on 1.2.0 with
  "Telegram 渠道 chatId 无效" (invalid chat ID), and its ticket notices go to the
  group's General topic. `GET /api/open/tickets` does not exist in 1.2.0, so
  SIEM pulls stop until you upgrade again.

### New

- Open API `GET /api/open/tickets` lets a SIEM pull ticket changes since its last
  poll, for example to close Splunk ES notables when their tickets are resolved.
  It needs an API key with the new `tickets:sync` scope, which you select
  separately. Keys with only `tickets:read` get 403, and so does the old webhook
  secret. Tickets carry their closure code but not the closure note. Public
  comments by service desk staff are signed "Service desk". See
  `docs/alert-ingestion.md` §10 for polling.
- `GET /api/open/tickets/:id` also returns `closureCode` and `resolvedAt`.
- Telegram channels can post into one existing topic of the group: set the topic
  ID on the channel. Every ticket gets one message in that topic, and its updates
  reply to it. On-call messages from the channel go to the same topic.

### Changes

- A public reply now updates the ticket's last-updated time: replies from the
  service portal, the requester's email replies, and public comments added by
  automation. So does a new Splunk notable that is merged into an open ticket.
  Lists sorted by last update and the ticket board (most recently updated first)
  reorder accordingly. Internal notes do not change it.

### Security

- Updated several dependencies to fix published security advisories.

<!-- zh -->

### 升级须知

- 1.2.0 可在 设置 › 在线更新 中直接更新。1.1.x 仍须重跑安装脚本升级。
- 首次启动会在线为工单表建一个新索引（不锁表），并加一列。工单表很大时建索引会多花一些时间，
  实测 300 万张工单约 3 秒。
- 预计停机约 25 秒，其中包括 PostgreSQL 与 Redis 的重启（交付包带了它们更新的镜像时会重启）。
- 回到 1.2.0：1.2.1 执行过数据库迁移，`rst-update.sh --rollback` 会拒绝。这两份迁移只加了一个索引和一个空列，
  1.2.0 照常能跑，不必还原备份：把 `.env` 的 `APP_IMAGE_TAG` 改成 `1.2.0` 后执行 `docker compose up -d app`。
  回退前先把所有「指定话题」的 Telegram 渠道的话题 ID 清空，否则在 1.2.0 上这些渠道的事件通知会全部失败，
  提示「Telegram 渠道 chatId 无效」，工单通报也会发到群的 General。1.2.0 没有 `GET /api/open/tickets`，
  回退期间 SIEM 回拉会中断，重新升级后恢复。

### 新功能

- 开放 API `GET /api/open/tickets`：SIEM 按上次轮询之后的变化回拉工单，例如工单解决后关闭对应的 Splunk ES notable。
  调用的 API Key 须单独勾选新作用域 `tickets:sync`；只有 `tickets:read` 的 Key 返回 403，旧的 Webhook 接入凭据同样不能用。
  返回结案码，不返回结案说明；服务台成员的对外评论统一署名「服务台」。轮询方法见 `docs/alert-ingestion.md` 第 10 节。
- `GET /api/open/tickets/:id` 新增返回 `closureCode` 与 `resolvedAt`。
- Telegram 渠道可指定群里一个已有话题：在渠道上填话题 ID，每张工单在该话题里发一条消息，后续进展回复在它下面。
  该渠道的值班消息也发进这个话题。

### 行为变化

- 工单收到对外回复时会刷新更新时间：服务门户的回复、报单人的邮件回信、自动化写入的对外评论。
  新的 Splunk notable 并入未结案工单时也会刷新。按更新时间排序的列表与工单看板（最近更新的在前）会随之变化。内部备注不刷新。

### 安全

- 更新了几个依赖，修复已公开的安全公告。

---

## 1.2.0 — 2026-10-23

### Before you upgrade

- The runtime moves to Node.js 24 LTS. The image already contains it; installs
  that run from source need Node.js 22.12 or later, and Node.js 24 is recommended.
- Upgrade 1.1.x installs by re-running the installer. Settings › Online update
  in 1.1.x does not offer 1.2.0, because the 1.1.x updater cannot safely undo a
  version that changes the database.
- Upgrading from 1.1.x runs database migrations on first start. Back up the
  database first and wait for the backup to finish, and do not upgrade while the
  daily automatic backup is running (the newest file in `backups/` shows when it
  runs). If a backup is still running, the upgrade waits for it to finish, and
  the downtime grows by that long.
- To go back to 1.1.x, restore that backup. Switching back to the 1.1.x image
  alone does not work once 1.2.0 has started.
- Expect 30–60 seconds of downtime. Afterwards existing audit log entries are
  added to the new hash chain in the background, at about 13 minutes per million
  entries; SignalDesk stays usable meanwhile.
- New optional setting `TELEGRAM_API_BASE` (see `.env.example`): the Telegram Bot
  API address, for hosts that cannot reach `api.telegram.org` directly. The bot
  token passes through it, so only point it at an HTTPS service you control.
- Email replies are off for existing inbound mailboxes. Check each mailbox's
  sending channel and Reply-To address, then turn replies on. New mailboxes have
  replies on.
- INFO alerts no longer open tickets by default (they used to open P4 tickets).
  To keep the old behavior, set the minimum severity back to Info in
  Automation › Alert policies.
- Alerts from Splunk, ELK and unregistered sources are treated as security alerts,
  which are never suppressed or auto-resolved. Mark operational alerts with
  `sd_class="ops"`.
- Resolving or closing a ticket requires a closure code, also over the API
  (`closureCode`). Automated closures record one by themselves.
- Comments are internal by default, also over the API when `isInternal` is left
  out. Turn off "Internal" to reply to the customer.
- New SLA rules default to 24x7. Existing rules keep their calendars.

### New

- On-call: schedules, cover shifts, paging with acknowledgement and MTTA, shift
  handovers and a "current on-call" card. Enterprise Edition adds multi-layer
  paging and "current on-call" as an escalation target.
- Escalation policies (Enterprise Edition): escalate step by step on elapsed time
  or SLA progress; every escalation leaves the ticket with an owner, and each step
  shows on the ticket timeline.
- Email replies: public comments on tickets created from email are sent to the
  original sender with the ticket title as the subject. Replies from the sender
  return to the ticket; auto-replies and bounces become internal notes and do not
  reopen it. You are warned when the sender may be spoofed.
- Attack chains: tickets split from an attack chain link to the earlier tickets
  automatically. Reassignments show who the ticket moved from and to.
- Alert policies: maintenance windows, silence rules, ticket thresholds, and
  recovery events that resolve the matching alerts.
- AI SOC assistant (Enterprise Edition): AI investigation with read-only AWS and
  Splunk tools; response actions with a policy engine, human approval on the web
  or in Telegram, a kill switch and automatic rollback; data masking before
  anything is sent to the model (off, PII or strict).
- Telegram notices: one topic per ticket, with account binding.
- Splunk: the `signaldesk_alert` alert action add-on, status sync back to Splunk ES
  notables, macros, an index allowlist, and access through an internal network or
  VPN. Ticket details show the SIEM sync status.
- Closure codes, agreement between AI and analyst verdicts, investigation spot
  checks and SOC metrics in Reports.
- Tamper-evident audit log: hash chain, append-only storage, chain verification,
  CSV and JSONL export, and a retention setting where reductions take effect after
  30 days. Sensitive views and exports, sign-ins and role changes are now audited.

### Fixes and hardening

- Mentions, watchers, dashboards, live updates and related tickets only show
  tickets the viewer is allowed to see.
- The service portal and notifications to requesters are signed "Service Desk",
  and public replies from the service desk count as the first response.
- Changing a ticket's priority re-matches its SLA rule; 24x7 timing, close
  deadlines and overnight shifts are calculated correctly.
- CSV exports neutralize formula injection. Requests containing NUL characters
  return 400 instead of 500, and such alerts are still stored.

<!-- zh -->

### 升级须知

- 运行时升级到 Node.js 24 LTS。镜像已内置；从源码运行的部署需要 Node.js 22.12 及以上，推荐 24。
- 1.1.x 请重跑安装脚本升级。1.1.x 的 设置 › 在线更新 不会提示 1.2.0：1.1.x 的更新程序无法安全撤回会改动数据库的版本。
- 从 1.1.x 升级时，首次启动会执行数据库迁移。请先备份数据库并等备份完成，且不要在每日自动备份进行时升级
  （`backups/` 里最新文件的时间就是备份时段）。若升级时备份仍在进行，会等它结束再继续，停机时间相应延长。
- 要回到 1.1.x，只能还原这份备份。1.2.0 启动过之后，单纯换回 1.1.x 镜像无法运行。
- 预计停机 30–60 秒。之后已有的审计日志在后台写入新的哈希链，约每百万条 13 分钟，期间可正常使用。
- 新增可选配置 `TELEGRAM_API_BASE`（见 `.env.example`）：Telegram Bot API 地址，主机直连不了
  `api.telegram.org` 时使用。Bot Token 会经过该地址，只能指向自己控制的 HTTPS 服务。
- 已有的邮件收件箱默认关闭回信。请逐个核对发信渠道与 Reply-To 地址后再开启。新建的收件箱默认开启。
- INFO 级告警默认不再建单（之前会建 P4 工单）。如需保持旧行为，在 自动化 › 告警策略 中把最低建单严重度改回「信息」。
- 来自 Splunk、ELK 和未登记来源的告警按安全告警处理，不会被压制或自动解决。运维告警请带上 `sd_class="ops"`。
- 解决或关闭工单必须填写结案码，通过 API 操作也一样（`closureCode`）。自动化关单会自动记录结案码。
- 评论默认为内部评论，通过 API 不传 `isInternal` 时也是内部。关掉「内部评论」才会回复客户。
- 新建的 SLA 规则默认 7x24。已有规则的日历不变。

### 新功能

- 值班：排班表、临时替班、带确认与 MTTA 的值班呼叫、交接班，以及「当前值班」卡片。企业版另有多层呼叫，
  并可把「当前值班人」作为升级目标。
- 升级策略（企业版）：按时长或 SLA 进度逐级升级；每次升级后工单都有负责人，每一级都记入工单时间线。
- 邮件回信：由邮件创建的工单，对外评论会以工单标题为主题发回原发件人。发件人的回复回到工单；
  自动回复与退信记为内部评论，不会重开工单。发件人可能被伪造时给出提示。
- 攻击链：从攻击链拆出的工单自动关联前序工单。转派记录写明从谁转给谁。
- 告警策略：维护窗口、静默规则、建单阈值，以及按恢复事件自动解决对应告警。
- AI 值班助手（企业版）：带只读 AWS、Splunk 工具的 AI 调查；处置动作支持策略引擎、网页或 Telegram 人工审批、
  熔断与自动回滚；发送给模型前脱敏（关闭、PII、严格）。
- Telegram 通报：每张工单一个话题，支持账号绑定。
- Splunk：告警动作插件 `signaldesk_alert`、工单状态回写 Splunk ES notable、宏、索引白名单，
  以及经内网或 VPN 访问。工单详情显示 SIEM 回写状态。
- 结案码、AI 与分析员判定一致率、调查抽检，以及报表中的 SOC 运营指标。
- 防篡改审计日志：哈希链、只追加存储、链完整性校验、CSV 与 JSONL 导出；保留期调小时 30 天后生效。
  敏感查看与导出、登录、角色变更均记入审计。

### 修复与加固

- @提及、关注人、看板、实时推送与关联工单只展示查看人有权限看到的工单。
- 服务门户与发给报单人的通知统一署名「服务台」；服务台的公开回复计入首次响应。
- 修改优先级后重新匹配 SLA 规则；7x24 计时、关闭时限与跨午夜排班计算更正。
- CSV 导出防公式注入。请求含 NUL 字符时返回 400 而不是 500，此类告警仍会入库。

---

## 1.1.2 — 2026-10-04

- Smaller image: a build-time UI tool no longer ships in it (about 70 MB less),
  which also removes a dependency with an unfixed advisory from the image.
- The container image now names the public repository as its source on GHCR.
- First version that 1.1.1 installs can update to from Settings › Online update.

<!-- zh -->

- 镜像更小：一个仅在构建时使用的界面工具不再打进镜像（约减少 70 MB），
  同时带走了一个尚无修复版本的有安全公告的依赖。
- GHCR 上的容器镜像来源仓库改为公开仓库。
- 1.1.1 实例可以在 设置 › 在线更新 中直接更新到本版本。

---

## 1.1.1 — 2026-10-02

- Online update now reads the signed release manifest from this repository's
  GitHub Releases, verifies it with the key built into the image, and sends
  nothing to Reallysec. 1.1.0 asked a release feed that is no longer served, so
  1.1.0 installs never show an update: upgrade them once by re-running the
  installer, and later versions arrive through Settings › Online update.
- Every edition except offline-licensed installs checks once a day;
  `SIGNALDESK_UPDATE_CHECK=0` still turns it off.
- End User License Agreement 1.1.

<!-- zh -->

- 在线更新改为读取本仓库 GitHub Releases 中的签名发版清单，用镜像内置的公钥验签，
  不向 Reallysec 发送任何数据。1.1.0 查询的发版源已停用，因此 1.1.0 实例不会提示更新：
  请重跑一次安装脚本升级到 1.1.1，之后的版本可在 设置 › 在线更新 中获取。
- 除离线许可证外，各版本每天检查一次；`SIGNALDESK_UPDATE_CHECK=0` 仍可关闭。
- 最终用户许可协议更新至 1.1 版。

---

## 1.1.0 — 2026-10-02

First public release.

- Two editions: Community Edition is free with no license and up to 5 internal
  accounts; Enterprise Edition unlocks every paid feature with unlimited accounts.
- Service portal customer accounts never count toward seats.
- Paid features are visible in every edition: locked pages show a preview, and
  any paid action opens an upgrade dialog instead of failing silently.
- Online update for every edition, including Community Edition, from
  Settings › Online update; set `SIGNALDESK_UPDATE_CHECK=0` to turn off the daily
  check on isolated networks.
- One-line install from a single offline bundle.

<!-- zh -->

首个公开版本。

- 两档版本：社区版免费、无需许可，最多 5 个内部账号；企业版解锁全部付费功能，账号不限。
- 服务门户的客户账号不占席位。
- 付费功能各版本都看得到：未解锁的页面显示预览，点付费操作会弹出升级说明，不再静默失败。
- 所有版本都能在线更新（包括社区版），入口在 设置 › 在线更新；隔离网络可设
  `SIGNALDESK_UPDATE_CHECK=0` 关闭每日检查。
- 一行命令安装，单个离线包。
