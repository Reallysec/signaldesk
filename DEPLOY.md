# SignalDesk 部署手册

面向用交付包或官方镜像部署的用户。从源码开发见 `docs/development.md`；生产部署用的 compose 文件即仓库的
`docker-compose.release.yml`（一行安装时写到安装目录的 `docker-compose.yml`）。备份、升级、回滚的细节在 `docs/operations.md`。

## 目录

- [环境要求](#环境要求)
- [方式一：一行安装（推荐）](#方式一一行安装推荐)
- [方式二：手动部署（交付包或 GHCR 镜像）](#方式二手动部署交付包或-ghcr-镜像)
- [部署后验证](#部署后验证)
- [初始管理员](#初始管理员)
- [企业版激活](#企业版激活)
- [反向代理配置（Nginx）](#反向代理配置nginx)
- [SSL/HTTPS 配置](#sslhttps-配置)
- [日常运维](#日常运维)
- [故障排查](#故障排查)

---

## 环境要求

| 组件 | 最低版本 | 说明 |
|------|----------|------|
| Linux | — | x86_64；Ubuntu 22.04+ / Debian 12+ / RHEL 9+ 均可 |
| Docker Engine | 24.x | `curl -fsSL https://get.docker.com | sh` |
| Docker Compose | v2.x | docker compose 插件 |

PostgreSQL 16 与 Redis 7 都在交付包里，不用单独安装。

**硬件建议（最小）**：2 核 CPU、4 GB 内存、40 GB 磁盘（镜像与数据库约占 3 GB，其余给附件与备份）。

---

## 方式一：一行安装（推荐）

```bash
curl -fsSL https://github.com/reallysec/signaldesk/releases/latest/download/install.sh | sudo bash
```

脚本做的事：下载交付包 `SignalDesk-<版本>.tar.gz` 并校验 sha256 → 解压到 `/opt/signaldesk` →
`docker load` 三个镜像（应用、PostgreSQL、Redis）→ 首次安装生成 `.env`（随机 `DB_PASSWORD` /
`REDIS_PASSWORD` / `JWT_SECRET`，管理员账号密码）→ `docker compose up -d` → 等健康检查通过 →
打印访问地址与管理员账号密码（**只打印一次**，请记下）。

常用参数：

| 参数 | 作用 |
|---|---|
| `--version 1.1.0` | 装指定版本（默认最新） |
| `--dir /srv/signaldesk` | 安装目录（默认 `/opt/signaldesk`） |
| `--mirror github` / `--mirror cn` | 下载源；等价环境变量 `SIGNALDESK_MIRROR`。`cn` 国内镜像暂未开放 |
| `--download-only` | 只下载校验到当前目录，不安装（离线主机用，见方式二） |
| `--bundle SignalDesk-1.4.0.tar.gz` | 不下载，装本机上的交付包（断网主机用，同目录要有它的 `.sha256`） |
| `--yes` | 升级时不询问，直接装 |
| `--lang en` | 实例语言 `zh` / `en`（默认 `zh`），只在首次安装时生效，写入 `.env` 的 `DEFAULT_LOCALE`；等价环境变量 `SIGNALDESK_LANG`。内置角色名和 SLA 规则名首次启动时按它写入，之后不随设置变化 |
| `--timezone Europe/Berlin` | 实例时区，只在首次安装时生效，写入 `.env` 的 `DEFAULT_TIMEZONE`；等价环境变量 `SIGNALDESK_TIMEZONE`。不指定时，`--lang en` 用主机时区，否则为 `Asia/Shanghai` |
| 环境变量 `SIGNALDESK_ADMIN_EMAIL` | 首个管理员邮箱（默认 `admin@example.com`） |
| 环境变量 `SIGNALDESK_URL` | 浏览器访问的地址，首次安装时写入 `.env`（默认 `http://<本机首个 IP>:3000`） |

安装目录结构：

```
/opt/signaldesk/
├── docker-compose.yml     # 交付包里的编排文件，升级时整体替换
├── .env                   # 密钥与配置，权限 600；升级时保留
├── rst-update.sh          # 在线更新的安装器（宿主手动跑；updater 侧车里也有同版本一份）
├── .rst-update/           # 一键安装的私有工作区与进度（root 独占，可删）
├── data/                  # 许可证激活状态（data/license）、在线更新暂存（data/release）；必须备份
├── uploads/               # 附件（STORAGE_DRIVER=local 时）；必须备份
├── backups/               # pg-backup 服务每日 pg_dump，保留 BACKUP_RETENTION_DAYS 天（默认 30）
├── LICENSE                # 开源核心的许可（AGPL-3.0）
├── LICENSE-COMMERCIAL.md  # 企业版商业许可
├── NOTICE                 # 版权与许可说明
└── THIRD-PARTY-NOTICES.md
```

**再跑一遍脚本就是升级**：`.env` 和 `data/` 原样保留，镜像换成新版本，启动时自动跑数据库迁移。

### 修改配置

编辑 `/opt/signaldesk/.env` 后 `docker compose up -d` 生效。常改的几项：

```env
# 从浏览器访问的地址。反向代理 / 换域名时三个都要改。
# http:// 地址可以直接登录（Cookie 不带 Secure，密码和会话明文传输）；改成 https:// 后只能用 HTTPS 登录
API_DOMAIN=https://sd.example.com
WEBSITE_DOMAIN=https://sd.example.com
CORS_ORIGIN=https://sd.example.com

# 前面有一层 nginx 时设为 1，否则限流把所有人算成同一个 IP
TRUSTED_PROXY_HOPS=1

# 宿主端口（默认 3000）。前面有反向代理时写成 127.0.0.1:3000，只让本机的代理连得到：
# 端口还对外开着的话，别人可以绕过代理直连，自己写 X-Forwarded-For 冒充任意来源 IP
APP_PORT=127.0.0.1:3000

# 附件存储：多实例部署必须用 s3，否则附件会丢
# STORAGE_DRIVER=s3  S3_BUCKET=  S3_ENDPOINT=  S3_ACCESS_KEY_ID=  S3_SECRET_ACCESS_KEY=

# 气隙环境：关闭每日一次的版本检查（从 GitHub 下载发版清单，不向我们发送数据）
# SIGNALDESK_UPDATE_CHECK=0

# 审计日志保留天数，默认 365；0 = 永久保留（租户在设置里配置的保留期优先）
# RETENTION_AUDIT_LOG_DAYS=365
```

AI 模型、SMTP、SIEM 接入不走环境变量：登录后在「设置」里配置，加密落库。全部可选项见 `.env.example` 的注释。

---

## 方式二：手动部署（交付包或 GHCR 镜像）

### A. 离线主机：交付包

在能上网的机器上只下载并校验，不安装：

```bash
curl -fsSL https://github.com/reallysec/signaldesk/releases/latest/download/install.sh | bash -s -- --download-only
```

把 `SignalDesk-<版本>.tar.gz`、`.sha256` 和 `install.sh` 拷到目标主机，`sudo bash install.sh --bundle SignalDesk-<版本>.tar.gz` 会完成
下面的全部步骤（要求 Linux、root 与已装好的 Docker）。要自己控制每一步时手动装：

```bash
sha256sum -c SignalDesk-<版本>.tar.gz.sha256
tar xzf SignalDesk-<版本>.tar.gz && cd SignalDesk-<版本>
docker load -i SignalDesk-images-<版本>.tar && rm SignalDesk-images-<版本>.tar
cp .env.example .env
```

编辑 `.env`：填 `DB_PASSWORD`、`REDIS_PASSWORD`、`JWT_SECRET`（`openssl rand -hex 32`，至少 32 位），
访问地址三项（`API_DOMAIN` / `WEBSITE_DOMAIN` / `CORS_ORIGIN`）填浏览器里用的地址，留着 `localhost` 从其他机器登录不上。
首次启动再设 `SEED_ON_BOOT=1` 与 `SEED_ADMIN_EMAIL` / `SEED_ADMIN_PASSWORD` 建第一个管理员。然后：

```bash
mkdir -p data uploads backups && chown -R 65532:65532 data uploads   # 容器以 UID 65532 运行
docker compose up -d
docker compose logs -f app        # 出现 "SignalDesk API server running" 即启动成功
```

管理员建好后把 `SEED_ON_BOOT` 改回 0（或删掉三行 `SEED_*`），否则每次启动都会跑一遍种子。

### B. 有外网：GHCR 镜像

同一个镜像发布在 `ghcr.io/reallysec/signaldesk:<版本>`。从公开仓库
<https://github.com/reallysec/signaldesk> 取 `docker-compose.release.yml`（另存为 `docker-compose.yml`；仓库根目录那份是开发环境用的）
与 `deploy/bundle/.env.example`（另存为 `.env`），按 A 填好并建好目录，然后：

```bash
docker compose pull
docker compose up -d
```

`docker-compose.yml` 里的镜像 tag 默认就是该版本；在线更新由 `rst-update.sh` 改写 `.env` 的 `APP_IMAGE_TAG`。

### 管理命令

```bash
docker compose ps                 # 服务状态
docker compose logs -f app        # 应用日志
docker compose restart app        # 重启应用
docker compose down               # 停止（数据保留在 data/、uploads/ 与数据卷里）
docker compose down -v            # 停止并删除数据卷（危险！丢数据库与 Redis）
```

---

## 部署后验证

### 健康检查

```bash
# 就绪状态：检查数据库与 Redis，都正常才返回 200，否则 503
curl http://localhost:3000/api/health/ready
# 期望返回：
# {"status":"ready","checks":{"database":{"status":"healthy"},"redis":{"status":"healthy"}}}

# 存活状态：进程在运行就返回 200，只附带数据库状态，不检查 Redis
curl http://localhost:3000/api/health
```

### 接入 Prometheus

`GET /api/metrics` 输出 Prometheus exposition 格式，**默认关闭**。

在 `.env` 里设 `METRICS_TOKEN`（任意足够长的随机串）后启用：

```bash
curl -H "Authorization: Bearer $METRICS_TOKEN" http://localhost:3000/api/metrics
```

不设或令牌不对一律返回 **404**（而不是 403）—— 指标里有工单量、告警量、租户数，
自托管实例常直接挂公网，403 等于告诉扫描器这里有个端点。

抓取配置：

```yaml
scrape_configs:
  - job_name: signaldesk
    scrape_interval: 30s
    metrics_path: /api/metrics
    authorization:
      credentials: <METRICS_TOKEN>
    static_configs:
      - targets: ['signaldesk:3000']
```

暴露的指标：

| 指标 | 类型 | 说明 |
|---|---|---|
| `signaldesk_up` | gauge | 恒为 1；抓不到即实例不可达 |
| `signaldesk_uptime_seconds` | gauge | 进程运行时长 |
| `signaldesk_process_resident_memory_bytes` | gauge | 常驻内存 |
| `signaldesk_process_heap_used_bytes` | gauge | 已用堆内存 |
| `signaldesk_dependency_up{dependency}` | gauge | database / redis 是否可达 |
| `signaldesk_queue_jobs{queue,state}` | gauge | 队列任务数（waiting/active/delayed/failed） |
| `signaldesk_tickets{status}` | gauge | 工单数（不含已删除） |
| `signaldesk_tickets_open{priority}` | gauge | 未结工单数 |
| `signaldesk_alerts{status}` | gauge | 告警数 |
| `signaldesk_sla_breaches_total` | counter | SLA 违约累计 |
| `signaldesk_tenants` | gauge | 租户数 |

**最该先接告警的是 `signaldesk_queue_jobs{state="waiting"}` 持续增长** ——
它比任何业务指标都更早暴露 worker 挂了；此时工单看起来一切正常，
只是 SLA 不再挂载、通知不再发出。

指标结果有 10 秒缓存，抓取间隔配得再短也不会把库打穿。
指标**不带租户维度** —— 标签值会进时间序列名并被监控系统无限期保留；
按租户看数据请用产品内的报表。

### 功能验证

```bash
# 1. 访问前端页面（TanStack Start 服务端渲染，不是静态文件；未登录会跳到 /sign-in）
curl -sL -o /dev/null -w '%{http_code}
' http://localhost:3000/

# 2. 测试登录（用安装时打印的管理员账号）
curl -s -X POST http://localhost:3000/api/auth/signin \
  -H "Content-Type: application/json" \
  -d '{"email":"<管理员邮箱>","password":"<管理员密码>"}'

# 3. API 文档
# 浏览器访问 http://localhost:3000/api/docs
```

---

## 初始管理员

生产部署不带任何演示数据。第一个管理员（角色 `OPS_ADMIN`）由启动期种子创建：

- **一行安装**：`install.sh` 自动生成随机密码并在结束时打印一次；邮箱默认 `admin@example.com`，
  可用环境变量 `SIGNALDESK_ADMIN_EMAIL` 指定。健康检查通过后脚本会把 `.env` 里的 `SEED_ON_BOOT` 改回 0。
- **手动部署**：`.env` 里设 `SEED_ON_BOOT=1`、`SEED_ADMIN_EMAIL`、`SEED_ADMIN_PASSWORD`（至少 10 位，不够长会拒绝启动）启动一次，之后改回 `SEED_ON_BOOT=0`。

同时建好的还有默认租户、5 个内部角色（另有服务门户客户角色）和 P1–P4 四级 SLA 规则。

> **重要**：首次登录后请立即修改管理员密码，并在右上角用户菜单 → 账户安全开启两步验证。要求所有人开启时，打开「设置 → 通用 → 强制双因素认证」。

---

## 企业版激活

不做这一节，部署起来的就是**社区版** —— 核心功能齐全，账号数不限，商业特征关闭。
这是设计如此，不是故障。官方镜像两个版本通用，差别只在有没有许可证。各版本能力见
[EDITIONS.md](./EDITIONS.md)。许可证也可以不改 `.env`，以 `OPS_ADMIN` 登录后在 **设置 → 许可证** 页面贴入。

### 1. 在线激活（有外网）

在 `.env` 里填入我们交付的许可证 token：

```env
RSTLIC_LICENSE_TOKEN=<交付给你的 token>
# 可选，默认即此值
RSTLIC_SERVER_URL=https://license.reallysec.com
```

重启应用（在安装目录）：

```bash
docker compose up -d app
```

首次启动会向许可证服务器 **activate**，把许可证绑定到本机指纹，随后按周期发送
HMAC 心跳。吊销在下一次心跳内生效。

### 2. 离线 / 气隙激活

气隙环境用离线 token，产品不联网：

```env
RSTLIC_LICENSE_TOKEN=<离线 token>
RSTLIC_MODE=offline
# 离线环境必须开启受信时间校验
RSTLIC_TIME_POLICY=enforce
```

申请离线 token 时需要提供本机的**绑机指纹**。启动一次（不填 token 也可以），
以 `OPS_ADMIN` 登录后在 **设置 → 许可证** 页面读取。

多实例部署时每个节点的指纹不同，各需一份离线 token。绕过负载均衡、直接打开每个节点自己的地址，
逐台读取。不要查数据库里的 `License` 表：各节点共用那一行，后启动的会覆盖先启动的。

### 3. 激活状态目录必须持久化

激活后的状态（`install_secret`、`session_secret`、keyring）落在 `RSTLIC_DATA_DIR`
（容器内 `/app/data/license`，交付包的 compose 把它 bind mount 到安装目录 `./data/license`）。
容器指纹由这里的 `install_secret` 承载：**删了 `data/` 等于换机**，已绑定的激活作废。

- **不持久化的后果**：每次重启都当作一次全新激活，反复占用绑机名额。
- **权限**：该目录含 `session_secret`（心跳 HMAC 密钥），按 `0700` 管理，不要放进备份的公开路径。

`install.sh` 升级与 `rst-update.sh` 在线更新都不会动 `data/`；自己写的部署脚本也不要清它。

### 4. 验证

以 `OPS_ADMIN` 登录 → **设置 → 许可证**，确认：

| 字段 | 期望 |
|---|---|
| 状态 | `ACTIVE` |
| 版本 | `ENTERPRISE` |
| 到期时间 | 与合同一致 |
| 上次校验 | 近期时间（在线模式） |
| 已开通特征 | 与所购版本一致 |

状态含义：

| 状态 | 含义 | 处理 |
|---|---|---|
| `COMMUNITY` | 未配置 token | 正常，社区版 |
| `ACTIVE` | 正常 | — |
| `GRACE` | 心跳失败，或首次激活还没成功（连不上、节点已满），但在宽限期内 | 查网络/许可证服务器可达性 |
| `EXPIRED` | 已过期 | 续期 |
| `REVOKED` | 已吊销 | 联系我们 |
| `INVALID` | 验签失败 / 指纹不匹配 | token 贴错，或换过机器需重新激活 |

### 5. 换机

主机指纹变了（换机、大改硬件、重建虚机）会变成 `INVALID`。需要重新激活：
带上**旧的许可证 ID 和新的指纹**联系我们换发。产品内不支持自助解绑。

### 6. 到期

**设置 → 许可证** 在到期前 30 天开始把日期标红。到期后付费能力关闭，其余照常运行：
技能匹配 / 客户归属分派规则被跳过，工单按轮询 / 最小负载规则分派（都不中则留在手动队列）；AI 调查停用，
自动分诊与手动 AI 分析照常；SSO 与 LDAP 登录停用、强制 SSO 解除，本地账号可用密码登录。
存档报表和客户租户要续期后才能打开。不丢工单、不删数据。

---

## 反向代理配置（Nginx）

生产环境建议使用 Nginx 做反向代理。

### 安装 Nginx

```bash
sudo apt install -y nginx
```

### 配置文件 `/etc/nginx/sites-available/signaldesk`

```nginx
server {
    listen 80;
    server_name signaldesk.yourcompany.com;

    # 强制跳转 HTTPS
    return 301 https://$host$request_uri;
}

server {
    listen 443 ssl http2;
    server_name signaldesk.yourcompany.com;

    # SSL 证书
    ssl_certificate     /etc/ssl/certs/signaldesk.crt;
    ssl_certificate_key /etc/ssl/private/signaldesk.key;
    ssl_protocols       TLSv1.2 TLSv1.3;

    # 请求体大小（附件上传）
    client_max_body_size 25m;

    # SSE 需要关闭缓冲
    proxy_buffering off;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;

        # SSE 支持
        proxy_set_header Connection '';
        proxy_cache off;
        proxy_read_timeout 86400s;
    }
}
```

### 启用站点

先按下一节准备好证书：配置里引用的证书文件不存在时 `nginx -t` 会报错。

```bash
sudo ln -s /etc/nginx/sites-available/signaldesk /etc/nginx/sites-enabled/
sudo nginx -t
sudo systemctl reload nginx
```

---

## SSL/HTTPS 配置

### 方式 A：Let's Encrypt（免费，推荐）

```bash
sudo apt install -y certbot python3-certbot-nginx
# 先签发证书（80 端口要能从公网访问），再启用上面的站点
sudo certbot certonly --nginx -d signaldesk.yourcompany.com
# 把配置里的两行证书路径改成：
#   ssl_certificate     /etc/letsencrypt/live/signaldesk.yourcompany.com/fullchain.pem;
#   ssl_certificate_key /etc/letsencrypt/live/signaldesk.yourcompany.com/privkey.pem;
# 证书自动续期，用 sudo certbot renew --dry-run 验证
```

### 方式 B：自签名证书（内网使用）

```bash
openssl req -x509 -nodes -days 365 -newkey rsa:2048 \
  -keyout /etc/ssl/private/signaldesk.key \
  -out /etc/ssl/certs/signaldesk.crt \
  -subj "/CN=signaldesk.yourcompany.com" \
  -addext "subjectAltName=DNS:signaldesk.yourcompany.com"
```

### 启用 HTTPS 之后

把 `.env` 的 `API_DOMAIN`、`WEBSITE_DOMAIN`、`CORS_ORIGIN` 改成 `https://` 地址，`TRUSTED_PROXY_HOPS` 设为 1，
`APP_PORT` 改成 `127.0.0.1:3000`（代理在同一台机器时），执行 `docker compose up -d`。之后登录 Cookie 带 `Secure`，只能通过 HTTPS 登录。

---

## 日常运维

详细的备份、恢复、升级、回滚流程见 `docs/operations.md`，这里只列最常用的。

### 数据库备份

交付包里的 `pg-backup` 服务每日 `pg_dump` 到安装目录 `./backups/`，保留 `BACKUP_RETENTION_DAYS` 天（默认 30）。
服务启动后先等 app 就绪再做第一次备份（最多等 30 分钟，app 起不来时这段时间没有自动备份）。只有 `.sql.gz` 是完整备份；`.part` 是没写完的，`.broken` 是启动校验时发现不完整的，都不能用来还原。
升级前手动做一份：

```bash
docker compose exec -T postgres pg_dump -U signaldesk signaldesk | gzip > backups/signaldesk_$(date +%Y%m%d_%H%M%S).sql.gz
```

`data/`（许可证状态、更新暂存）与 `uploads/`（附件）直接按目录备份；`.env` 单独保管。

### 数据库恢复

```bash
docker compose stop app
# 清空当前库（不可恢复，先确认备份可用）。不清空会与现有表冲突
docker compose exec -T postgres psql -U signaldesk -d signaldesk -c 'DROP SCHEMA public CASCADE; CREATE SCHEMA public;'
gunzip -c backups/<文件>.sql.gz | docker compose exec -T postgres psql -U signaldesk -d signaldesk -v ON_ERROR_STOP=1
docker compose start app
```

### 日志

```bash
docker compose logs -f app              # 实时
docker compose logs --since 1h app      # 最近一小时
```

日志是 JSON 行，由 Docker 的日志驱动轮转（默认 json-file，可在 daemon.json 配 `max-size`）。

### 更新升级

三种方式任选，都会在启动时自动跑数据库迁移（只有前向，升级前先备份）：

1. **产品内在线更新**：以 `OPS_ADMIN` 进 **设置 → 在线更新**，「检查更新」→「下载并暂存」（验签 manifest 与
   sha256）。1.2.5 起直接点「立即安装」：由 compose 里的 `updater` 侧车先用当前版本复核签名再安装，系统重启约 20 秒，
   失败自动回滚（原理、安全边界与从 1.2.4 升上来的一次性步骤见 docs/operations.md「四、升级 A」）。
   没有 updater（未配 `UPDATER_TOKEN`）时，在宿主安装目录执行：
   ```bash
   bash rst-update.sh              # docker load → 切换 APP_IMAGE_TAG → 重启 → 健康门禁；失败且未动过数据库时自动回滚，已执行迁移则停在新版本（只能还原备份回退）
   bash rst-update.sh --rollback   # 手动回滚到上一个版本
   bash rst-update.sh --recover    # 安装被中断（宿主重启等）后收尾：健康则补记，不健康且无新迁移则回到原版本
   ```
   **1.2.x 在线更新最多只能到 1.3.1**：之后的版本换了签名密钥，1.2.x 不认识，须重跑安装脚本（方式 2）。
   升级前会等每日备份跑完并暂停 `pg-backup`，结束后恢复。1.1.x 的 `rst-update.sh` 没有这些保护，升级到 1.2.0 须重跑安装脚本（方式 2）。
   从 1.2.2 起 `rst-update.sh` 只重启 app，不碰 PostgreSQL 与 Redis；交付包里更新的 postgres / redis 镜像要等重跑安装脚本
   或手动执行 `docker compose up -d` 才会生效。
   除离线许可证外，各版本每天从 GitHub 下载一次签名的发版清单检查新版本（不向 Reallysec 发送任何数据）；气隙环境设
   `SIGNALDESK_UPDATE_CHECK=0` 关闭，改用下面两种方式。
2. **重跑安装脚本**：`curl -fsSL https://github.com/reallysec/signaldesk/releases/latest/download/install.sh | sudo bash`，保留 `.env` 与 `data/`。
   动手前会列出跳过的每一版更新说明并询问（`--yes` 跳过；没有终端时直接装）。没装完不会自动回滚，后台「更新记录」里记为失败。
3. **离线主机**：把新版交付包、`.sha256` 和 `install.sh` 拷过去，`sudo bash install.sh --bundle SignalDesk-<版本>.tar.gz`，过程同上。
   也可以手动装：解压到安装目录（覆盖 `docker-compose.yml`、`rst-update.sh`），
   `docker load` 新镜像，`.env` 里 `APP_IMAGE_TAG` 改成新版本，`docker compose up -d`。

---

## 故障排查

### 应用无法启动

```bash
# 检查端口占用
lsof -i :3000

# 检查 compose 能否读到 .env 里的必填项（不打印值）
docker compose config -q

# 检查数据库与 Redis：两者都应为 healthy
docker compose ps postgres redis

# 应用日志
docker compose logs --tail=100 app
```

### 数据库迁移失败

```bash
# 镜像里没有 shell 和 npx，用 Node 直接调 Prisma CLI
PRISMA="docker compose run --rm --no-deps --entrypoint /nodejs/bin/node app /app/node_modules/prisma/build/index.js"

# 查看迁移状态
$PRISMA migrate status

# 处理失败的迁移（先备份；只在确认该迁移已回滚或已完整执行时使用）
$PRISMA migrate resolve --rolled-back <migration_name>
$PRISMA migrate resolve --applied <migration_name>
```

### 性能问题

```bash
# 检查健康状态和响应延迟
curl -w "时间: %{time_total}s\n" http://localhost:3000/api/health/ready

# 检查数据库连接数
docker compose exec -T postgres psql -U signaldesk signaldesk -c "SELECT count(*) FROM pg_stat_activity WHERE datname='signaldesk';"

# 检查各容器的 CPU 与内存
docker stats --no-stream
```

### 常见错误

| 错误 | 原因 | 解决 |
|------|------|------|
| `CRITICAL: JWT_SECRET …` 后退出 | 未设置、不足 32 位，或用了公开的示例值 | `openssl rand -hex 32` 生成后填入 `.env` |
| 密码正确却退回登录页 | `WEBSITE_DOMAIN` 是 `https://` 地址或默认的 `localhost`，却在用 `http://` 访问，浏览器丢弃了 Cookie | 三个访问地址改成浏览器里用的地址，`docker compose up -d` |
| `ECONNREFUSED :5432` | PostgreSQL 容器未就绪 | `docker compose ps`，`docker compose up -d postgres` |
| `ECONNREFUSED :6379` | Redis 容器未就绪 | `docker compose up -d redis` |
| `P3009: migrate found failed migrations` | 迁移执行失败 | 先从备份恢复再升级；处理方法见 `docs/operations.md` |
| `CSRF 验证失败` | 请求缺少 Content-Type | 确保请求头包含 `Content-Type: application/json` |
| 商业功能返回 `402` | 许可证未包含该特征，或根本没配许可证 | 设置 → 许可证 看状态；社区版属正常 |
| 许可证状态 `INVALID` | 验签失败，或主机指纹变了（换机/重建虚机） | 见[换机](#5-换机) |
| 许可证状态 `GRACE` | 心跳发不出去 | 查外网与 `RSTLIC_SERVER_URL` 可达性；超出宽限期会掉到 `EXPIRED` |
| 重启后每次都重新激活 | `RSTLIC_DATA_DIR` 没持久化 | 确认 `./data` 已挂载且归 UID 65532 所有，见[激活状态目录](#3-激活状态目录必须持久化) |
| 邮件渠道或收件邮箱保存 / 测试报「SMTP 主机不能是环回或链路本地地址」「IMAP 主机不能是环回或链路本地地址」 | 主机是环回或链路本地地址（如宿主机 127.0.0.1 上的本地邮件服务），默认拦截；10/8、172.16/12、192.168/16 的内网邮件服务器本来就放行 | 环境变量 `OUTBOUND_ALLOW_PRIVATE_SMTP=1` 后执行 `docker compose up -d app`（`restart` 不会重读 `.env`） |
