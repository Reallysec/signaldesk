# SignalDesk 运维手册：备份、升级、回滚

面向单机 Docker 部署：交付包或一行安装（`install.sh`，安装目录默认 `/opt/signaldesk`，里面是
`docker-compose.yml` + `.env`，即仓库的 `docker-compose.release.yml`）。下面的命令都在安装目录里执行。
安装、首次启动与企业版激活见 `DEPLOY.md`。

## 一、有状态的东西在哪

| 数据 | 位置 | 丢了会怎样 |
|---|---|---|
| 业务库 | 卷 `pg_data` | 全部工单 / 告警 / 配置没了 |
| 每日 pg_dump | 宿主 `./backups` | 没有备份可还原 |
| 附件 | 宿主 `./uploads` | 工单附件 404，工单本身在 |
| 企业版激活状态 | 宿主 `./data/license` | **等于换了一台机器**：在线证要重新激活（占绑机名额），离线证直接失效 |
| 在线更新暂存 | 宿主 `./data/release` | 重新下载即可 |
| Redis | 卷 `redis_data` | 队列里未跑完的通知 / 分诊丢失，业务数据不受影响 |

`.env`（数据库口令、JWT_SECRET、许可证 token）不在任何卷里，单独备份并限制读权限。**JWT_SECRET 换了 = 所有人下线**，备份它。

## 二、备份

### 自动
`pg-backup` 边车每 24 小时 `pg_dump | gzip`，保留 `BACKUP_RETENTION_DAYS`（默认 30）天。
启动后先等 app 就绪（即数据库迁移跑完）再做第一次备份，最多等 30 分钟；app 一直起不来时，这段时间内没有自动备份。
备份先写成 `.sql.gz.part`，校验通过才改名为 `.sql.gz`：被中途停掉只会留下 `.part`（下一轮自动清掉），不要拿它还原。
启动时还会校验近两天的 `.sql.gz`，坏的（1.1.x 的备份命令在升级时被强杀留下的截断文件）改名为 `.sql.gz.broken`，按保留期清理。
它只防误删 / 表损坏，**不防宿主机整体丢失**：把备份目录（或卷）定期同步到宿主之外（对象存储 / NAS），这是客户运维层的事，产品不做。

### 手动（升级前必做）
```bash
docker compose exec -T postgres pg_dump -U signaldesk signaldesk | gzip > signaldesk_$(date +%Y%m%d_%H%M%S).sql.gz
```
附件、激活状态目录与 `.env` 直接 tar：
```bash
sudo tar czf files_$(date +%Y%m%d).tgz uploads data/license .env
```

## 三、还原

```bash
docker compose stop app          # 停应用，库不停
# 清空当前库；还原到全新的空库时跳过这一步
docker compose exec -T postgres psql -U signaldesk -d signaldesk -c 'DROP SCHEMA public CASCADE; CREATE SCHEMA public;'
gunzip -c signaldesk_YYYYMMDD_HHMMSS.sql.gz \
  | docker compose exec -T postgres psql -U signaldesk -d signaldesk -v ON_ERROR_STOP=1
docker compose start app
```
- dump 是 `pg_dump` 纯 SQL，带 `CREATE TABLE`；只能还原到**空库**，所以先清空 schema。
- 还原完 app 起来会跑 `prisma migrate deploy`：dump 来自旧版本时，缺的迁移会自动补上；dump 来自**更新**的版本则起不来（见回滚一节）。
- 附件 / 激活状态目录在安装目录里 `tar xzf` 解回原处即可。

## 四、升级

迁移只有前向（Prisma 没有 down migration）。升级 = 换镜像 + 自动跑迁移。

### A. 在线更新（交付包安装，推荐）
应用内「设置 → 在线更新」把新版本下载 + 验签到 `./data/release/staging/`（各版本都可用，除离线许可证外每天从 GitHub 读一次签名的发版清单；
气隙环境可设 `SIGNALDESK_UPDATE_CHECK=0` 关掉）。暂存后两种装法：

更新前，页面和确认窗口列出当前版本到新版本之间每一版的说明（取自签名清单），「升级前请注意」在最上面。更新后管理员第一次进后台看到一次提示，任意一位点「知道了」后不再显示。同一页的「更新记录」保留在数据库里，显示最近三次。

**① 后台一键安装（1.2.5 起，推荐）**：「已暂存，待安装」旁点「立即安装」→ 确认。页面显示 验证中 → 安装中 → 重启中（约 20 秒，页面暂不可用属正常）→ 已完成，然后刷新页面加载新版本；失败显示「已回滚」或「失败」及原因。执行端是 compose 里的 `updater` 侧车：
- app 带 `.env` 里的 `UPDATER_TOKEN` 调 updater 的 `POST /install`，只能「安装当前已暂存的版本」，不接受镜像名、路径或其他参数；点一下立即执行，不轮询、不定时。管理员操作记审计（类型「安装系统更新」）。
- updater 跑 `rst-update.sh --verify-install <版本>`：先查 `./.rst-update/` 所在盘放得下两份镜像（私有拷贝 + `docker load` 解出的层，Docker 数据目录常与安装目录同盘）且还剩 2 GB（不够就在任何改动前停下），再把暂存的签名清单与镜像拷进 `./.rst-update/`（root 独占，app 容器看不到；不跟随符号链接、不卡 FIFO），然后用**当前运行的** app 镜像里的 `dist-server/cli/verify-release.js` 复核（`docker run --network none --read-only`，只读挂载）：签名 → 交付包 sha256 → 包内镜像 sha256，并拒绝降级/重装。交付包不拷贝，以只读挂载 + 单 fd 读原件。通过才 `docker load` 这份拷贝，之后与手动安装相同。进度写在 `./.rst-update/install-status.json`。
- 安全边界：updater 挂着 `docker.sock`，**被攻破等于宿主 root**，所以它只做这一件事；不发布端口，只在 internal 网络 `updater` 上让 app 访问；app 不挂 sock。app 被攻破最多能让 updater 安装一个签名合法且比当前新的版本。
- updater 不可用（没配 `UPDATER_TOKEN`、容器没起）时页面不显示按钮，保留下面的手动提示。看日志：`docker compose logs updater`。
- updater 自己不在安装中被替换：一键安装只改 `APP_IMAGE_TAG`、只重建 app；updater 镜像用独立的 `UPDATER_IMAGE_TAG`（`install.sh` 写入），只在重跑 `install.sh` 时换新。回滚到 1.2.4 及以前也不影响它。
- updater 重启（宿主 / docker 重启、容器被杀）时：锁若被宿主上手动运行的 rst-update.sh 持有，什么都不动，只在状态里说明；否则清掉本侧车的陈旧锁与私有工作区。上次停在「复核」阶段 → 标「失败」，站点没动过，可重新安装；停在「安装」阶段 → 自动执行 `rst-update.sh --recover` 收尾（见下）。
- 复核没过时：签名或 sha256 不符说明暂存的更新可能被篡改或损坏，**不要**用手动 `rst-update.sh` 安装它（手动路径不复核），在宿主删除 `data/release/current.json` 与 `data/release/staging` 后到后台重新下载。只有当前镜像早于 1.2.5、不含 verify-release 时才提示手动安装。

**② 宿主手动**：在安装目录跑
```bash
cd /opt/signaldesk && sudo bash rst-update.sh          # 回滚：sudo bash rst-update.sh --rollback
sudo bash rst-update.sh --recover                      # 收尾被中断的安装（见下）
```
脚本做的事：`docker load` 暂存镜像 → 改 `.env` 的 `APP_IMAGE_TAG` → `compose up -d --no-deps app`（同目录有 `docker-compose.override.yml` 且没显式设 `COMPOSE_FILE` 时一并带上；1.2.4 及以前会丢掉 override）→ 等健康门禁 → 失败时：新版本没执行过数据库迁移就自动切回上一个 tag；执行过则停在新版本并打印指引（迁移只有前向，回退只能还原备份）。升级前等每日备份跑完并暂停 `pg-backup`，结束后恢复。安装记录（`installed.json`、`failed.json`、`rollback.env`、`migrations-before.txt`）与锁在 `./.rst-update/`（root 700）；1.2.4 及以前写在 `./data/release/`，首次运行时只读迁过来。脚本以 root 运行，绝不在 app 可写的 `./data/release/` 里创建或写文件。手动安装、回滚也会更新后台看到的安装状态。

**迁移基线与回滚**：每次安装尝试先记下尝试前的迁移列表与 `attempt.env`（切换前版本 / 目标版本），**只有安装成功**才把它提交为 `--rollback` 用的基线并更新 `installed.json`。失败、自动回滚、被中断的尝试都不会改动已提交的基线，所以 `--rollback` 回到 `installed.json` 的 previous 时，比对的就是 previous 在跑时的迁移；当前版本加过迁移就拒绝（只能还原备份）。`--rollback` 只回退一版，回退后再执行会被拒绝。

**安装被中断**（宿主 / docker 重启、updater 被杀，`.rst-update/attempt.env` 还在）：此时 `--rollback` 会拒绝（它会退两版且基线不对），改用 `sudo bash rst-update.sh --recover`（updater 重启时会自动执行）：新版本健康 → 补记为安装成功；不健康且没有新迁移 → 先停掉新版本的 app 再做最后一次迁移检查（防止 crash-loop 中的新版本恰好在这时跑完迁移），确认没有才回到切换前的版本并过健康门禁，状态「已回滚」；不健康且有新迁移 → 不回滚，把 app 拉回来，按指引处理。它也会重新启动被暂停的 `pg-backup`。单纯 `docker compose up -d app` 没用：`.env` 已指向新版本。安装失败后的自动回滚同样先停 app 再查。

**新版本已迁移、不健康时的步骤**（`attempt.env` 会保留）：① 看 `docker compose logs app`，迁移在等锁就等它跑完；② 排除原因后 `docker compose up -d app`，健康后执行 `--recover` 把它补记为已安装；或者直接在后台下载暂存修复版本并安装（一键或手动均可），会从当前版本出发，不必先 `--recover`；③ 只能回旧版本时先还原备份、改回 `.env` 的 `APP_IMAGE_TAG`，再删掉 `.rst-update/attempt.env` 与 `migrations-pending.txt`。

**重跑 `install.sh`** 属于整套重装：它清掉 `.rst-update` 里未收尾的尝试、迁移基线与上一版记录，把本次版本记为已安装（此后不提供回退到更早版本）。若记录残留而 `.env` 已是第三个版本，`--recover` 会在当前版本健康时以它为准、丢弃那条记录；当前版本不健康则保留记录并说明何时可以手动删除。
也可以直接重跑 `install.sh`（见 README 快速开始），它保留 `.env` 与 `data/`。

**1.2.4 及以前 → 1.2.5（一次性，启用一键安装）**：旧版本的 compose 里没有 updater，这一次要手动升级并换新 compose 文件。
- 有外网：重跑 `install.sh`（`curl -fsSL https://github.com/reallysec/signaldesk/releases/latest/download/install.sh | sudo bash`）。它替换 `docker-compose.yml` 与 `rst-update.sh`、在 `.env` 里补 `UPDATER_TOKEN`（随机生成，不打印）、`SIGNALDESK_DIR` 与 `UPDATER_IMAGE_TAG`，再 `docker compose up -d` 把 updater 一起起来。
- 离线 / 手动：
  ```bash
  cd /opt/signaldesk
  tar xzf SignalDesk-1.2.5.tar.gz --strip-components=1     # 覆盖 docker-compose.yml、rst-update.sh（不含 .env 与 data/）
  docker load -i SignalDesk-images-1.2.5.tar && rm SignalDesk-images-1.2.5.tar   # 含 app 与 updater 镜像
  grep -q '^UPDATER_TOKEN=' .env || echo "UPDATER_TOKEN=$(openssl rand -hex 32)" >> .env
  grep -q '^SIGNALDESK_DIR=' .env || echo "SIGNALDESK_DIR=$(pwd -P)" >> .env
  grep -q '^UPDATER_IMAGE_TAG=' .env || echo "UPDATER_IMAGE_TAG=1.2.5" >> .env
  sed -i 's/^APP_IMAGE_TAG=.*/APP_IMAGE_TAG=1.2.5/' .env
  docker compose up -d
  ```
  在设置页刷新后「立即安装」出现即启用成功（下一次有新版本暂存时）。安装目录不是 `/opt/signaldesk` 时 `SIGNALDESK_DIR` 必须是真实绝对路径：updater 按同一路径挂载，compose 里的 `./data` 等相对路径才指向同一处。

### B. 手动换镜像（有外网，直接拉 GHCR 镜像）
```bash
# 1. 备份（第二节）
# 2. 改 .env 的 APP_IMAGE_TAG 为新版本，拉镜像并起：entrypoint 自动 migrate deploy
docker compose pull app && docker compose up -d --no-deps app
# 3. 验
curl -fsS http://localhost:3000/api/health/ready
docker compose logs --since 2m app | grep -i "migrat\|error"
```
自己从源码构建镜像的部署同理：`git checkout <新 tag>` 后重新构建，再按上面的步骤起 app。
升级期间 `stop_grace_period: 20s` 给在跑的 BullMQ job 收尾，别 `kill -9`。

### 升级前检查
- **企业版许可证**：token 与 `data/license` 不随版本变，升级后仍然有效。若升级后设置 → 许可证显示「绑定到别的主机」，联系我们重新签发（离线证）或释放旧绑定后重新激活（在线证）。
- **多实例**：附件走本地卷时只能单实例；要横向扩展先切 `STORAGE_DRIVER=s3`。

## 五、回滚

### 应用回滚（数据库结构没变）
- 在线更新：`bash rst-update.sh --rollback`（切回 `.rst-update/installed.json` 里的 previous tag）。
- 手动：把 `.env` 的 `APP_IMAGE_TAG` 改回旧版本后 `docker compose up -d --no-deps app`；源码构建的部署 `git checkout <旧 tag>` 重新构建。
- 新版本跑过的迁移**留在库里**：只要迁移是加列 / 加表（本仓一贯如此，见 `prisma/migrations/`），旧代码不会碰新列，照常工作。

### 数据库回滚（新版本迁移改坏了数据，或旧代码起不来）
只能**还原升级前的 dump**（第三节），升级后写入的数据随之丢失。这就是升级前必须手动备份的原因。

### 许可证回滚
不需要。`data/license` 不随版本变；回滚后如果出现「未授权」，先看时间是不是被改过（`RSTLIC_TIME_POLICY`）。

## 六、日常检查清单

- `GET /api/health/ready` 200（compose healthcheck 也在看）
- `docker compose logs app | grep '\[License\]'`：ACTIVE；离线证看到期日（设置 → 许可证有剩余天数）
- `./backups` 里今天有新文件
- 磁盘：`uploads` 与 `pg_data` 占用
- `/api/metrics`（设 `METRICS_TOKEN` 后可用）接 Prometheus

## 七、常见问题

| 现象 | 原因 | 处理 |
|---|---|---|
| 起不来，日志 `JWT_SECRET is a known insecure default` | 生产必须换掉示例密钥 | 改 `.env`，32 位以上 |
| 升级后所有人被登出 | JWT_SECRET 变了 | 预期；密钥不该随升级变 |
| 许可证「绑定到别的主机」 | `data/license` 丢了，或换了宿主 / 迁了容器 | 找回目录；找不回就重签 / 重新激活 |
| 通知邮件不发 | SMTP 渠道口令是 secret-box 密文，换了 `JWT_SECRET`/密钥后解不开 | 在 接入 → 邮件通知 重填口令 |
| 邮件建单卡在同一封 | 老版本的缺陷，新版本已修复 | 升级 |
| 邮件渠道或收件邮箱保存 / 测试报「SMTP 主机不能是环回或链路本地地址」「IMAP 主机不能是环回或链路本地地址」 | 主机是环回或链路本地地址（如宿主机 127.0.0.1 上的本地邮件服务），默认拦截；10/8、172.16/12、192.168/16 的内网邮件服务器本来就放行 | `.env` 设 `OUTBOUND_ALLOW_PRIVATE_SMTP=1` 后执行 `docker compose up -d app`（`restart` 不会重读 `.env`） |
| `prisma migrate deploy` 报 P3009 | 上次迁移中途失败留了半条记录 | 先备份，再执行 `docker compose run --rm --no-deps --entrypoint /nodejs/bin/node app /app/node_modules/prisma/build/index.js migrate resolve --rolled-back <name>`，然后 `docker compose up -d app` |
