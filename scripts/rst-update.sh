#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
# rst-update.sh — SignalDesk 宿主侧 STAGED release 安装器(P2 在线更新)。
#
# 应用内的 release-store(server/lib/rstlic/release-store.ts)已把 release 下载 + 验签 +
# 逐构件 sha256 校验到 $RELEASE_DIR/staging,并写好 $RELEASE_DIR/current.json。本脚本跑在
# **宿主**(非容器,才能驱动 docker/compose):docker load 暂存镜像 → 切 compose tag →
# 健康门禁;失败时若新版本没动过数据库迁移就自动回滚,动过则停在新版本并给出指引(迁移只有前向)。
# 升级前等每日备份跑完并暂停 pg-backup,结束后恢复。
#
# 前置(部署形态要求):
#   生产 compose 的 app 服务必须用镜像 tag 而非 build,例如:
#       app:
#         image: ghcr.io/reallysec/signaldesk:${APP_IMAGE_TAG}
#   本脚本改的就是 .env 里的 $TAG_VAR(默认 APP_IMAGE_TAG)。dev 的 docker-compose.yml
#   用的是 build: . ,须换成上面的镜像形态才能在线更新。
#
# 它绝不自替换:若 staged release 需要更新的安装器(min_updater_version > UPDATER_VERSION),
# 拒绝并给可操作提示,operator 从客户控制台拷贝新版 rst-update.sh。
#
# 用法:
#   rst-update.sh            安装暂存的 release(健康门禁)
#   rst-update.sh --rollback 回滚到上一个已装版本
#   rst-update.sh --prune-old  docker image rm 上一个镜像(手动)
#   rst-update.sh --recover  收尾被中断的安装(updater 重启时自动调用):新版本健康就补记成功,
#                            不健康且没有新迁移就回到切换前的版本并过健康门禁,有新迁移则不回滚并给指引
#   rst-update.sh --verify-install <version> [requested_by]
#                            一键安装(updater 侧车调用,也可手动):先把暂存文件拷到私有目录,
#                            用**当前运行的** app 镜像里的 verify-release 重新验签 + 核对 sha256、
#                            拒绝降级,通过后才 docker load 这份拷贝;阶段写进 $STATE_DIR/install-status.json
#
# 配置(env,含合理默认):
#   RELEASE_DIR   暂存目录                        (默认 ./data/release)
#   COMPOSE_FILE  compose 文件                    (默认 docker-compose.yml;未显式设置且同目录有
#                                                  docker-compose.override.yml 时一并带上,同 compose 默认行为)
#   STATE_DIR     一键安装的私有工作区 + 状态文件  (默认 ./.rst-update,只 root 可读写;app 容器看不到)
#   ENV_FILE      compose .env(存 tag)          (默认 .env)
#   SERVICE       要重启的 compose 服务           (默认 app)
#   HEALTH_URL    健康端点                        (默认 http://127.0.0.1:3000/api/health)
#   IMAGE_REPO    镜像仓库(tag 追加其后)        (默认 ghcr.io/reallysec/signaldesk,与交付包 compose 一致)
#   TAG_VAR       .env 里存镜像 tag 的键          (默认 APP_IMAGE_TAG)
set -euo pipefail

# 本安装器能力版本。安装流程新增步骤(如数据迁移)时 bump。staged release 的
# min_updater_version 高于它则被拒(§8)。
#   2(1.2.0):升级前等每日备份跑完并暂停 pg-backup;新版本已应用数据库迁移时健康失败不再切回旧镜像
#      (迁移只有前向,旧镜像跑在新 schema 上会整站不可用)。1.2.0 的发版清单要求 >= 2。
#   1.2.2 起切换时只重建 app(见 compose_up),仍是 2:不是 release 必须依赖的能力,旧 2 版照样能装。
#   3(1.2.5):--verify-install(updater 侧车一键安装,装前用当前镜像复核);compose 带上 override。
#      发版清单仍只要求 >= 2:手动 rst-update.sh 的老路径不变,v2 脚本照样能装。
UPDATER_VERSION="${UPDATER_VERSION:-3}"

RELEASE_DIR="${RELEASE_DIR:-./data/release}"
# why:compose 只在**没有** -f 时才自动合并 docker-compose.override.yml。1.2.4 及以前固定传
# -f docker-compose.yml,生产 override 里把 app 绑到 127.0.0.1:3000 的设置被丢掉,升级后端口
# 又对外暴露。用户显式设了 COMPOSE_FILE 就完全照他的来。
COMPOSE_FILE_EXPLICIT="${COMPOSE_FILE:+1}"
COMPOSE_FILE="${COMPOSE_FILE:-docker-compose.yml}"
COMPOSE_FILES=(-f "$COMPOSE_FILE")
if [ -z "$COMPOSE_FILE_EXPLICIT" ] && [ -f "$(dirname "$COMPOSE_FILE")/docker-compose.override.yml" ]; then
  COMPOSE_FILES+=(-f "$(dirname "$COMPOSE_FILE")/docker-compose.override.yml")
fi
STATE_DIR="${STATE_DIR:-./.rst-update}"
ENV_FILE="${ENV_FILE:-.env}"
SERVICE="${SERVICE:-app}"
HEALTH_URL="${HEALTH_URL:-http://127.0.0.1:3000/api/health}"
IMAGE_REPO="${IMAGE_REPO:-ghcr.io/reallysec/signaldesk}"
TAG_VAR="${TAG_VAR:-APP_IMAGE_TAG}"
# 健康检查调参(慢宿主可放宽;测试收紧)。
HEALTH_INTERVAL="${HEALTH_INTERVAL:-5}"   # 探测间隔秒
HEALTH_TIMEOUT="${HEALTH_TIMEOUT:-120}"   # 总预算秒
HEALTH_STREAK="${HEALTH_STREAK:-3}"       # 需要连续 200 次数
DB_SERVICE="${DB_SERVICE:-postgres}"      # 查 _prisma_migrations / pg_stat_activity 用的 compose 服务
BACKUP_SERVICE="${BACKUP_SERVICE:-pg-backup}"  # 每日备份服务;升级期间暂停
BACKUP_WAIT="${BACKUP_WAIT:-1800}"        # 等正在进行的备份跑完的上限秒数

STAGING="$RELEASE_DIR/staging"
POINTER="$RELEASE_DIR/current.json"      # release-store 写的暂存指针
# 本脚本以 root 跑(1.2.5 起还会被 updater 自动触发),而 RELEASE_DIR 归 app 容器用户(65532)所有、
# 没有 sticky 位:app 能在里面任意放符号链接、替换文件。所以 root 绝不在 RELEASE_DIR 里创建或打开写
# 任何文件——自己的记录、锁、工作区都在 STATE_DIR(安装目录下 root 700,app 容器挂不到)。
# 1.2.4 及以前这些记录写在 RELEASE_DIR,首次运行时只读拷进来一次(legacy_import)。
INSTALLED="$STATE_DIR/installed.json"    # 上次安装的(含 previous)
FAILED="$STATE_DIR/failed.json"
ROLLBACK_ENV="$STATE_DIR/rollback.env"   # 上一次**成功**安装替换掉的 tag(--prune-old 用)
# 迁移基线:installed.json 的 previous 在跑时数据库里已有的迁移名。只在安装**成功**时提交
# (pending → before),--rollback 回 previous 时拿它比对。why:每次尝试开头都覆盖的话,失败 / 中断过
# 的尝试会把基线换成「当前版本」的迁移列表,--rollback 回再早一版时就看不出当前版本加过的迁移。
MIGRATIONS_BEFORE="$STATE_DIR/migrations-before.txt"
MIGRATIONS_PENDING="$STATE_DIR/migrations-pending.txt"  # 本次尝试开始前的迁移名(失败路径与 --recover 用)
ATTEMPT="$STATE_DIR/attempt.env"         # 进行中 / 未收尾的安装:FROM=<切换前 tag> TO=<目标版本>
LOCK_OWNER="${RST_LOCK_OWNER:-manual}"   # 锁持有者标识;updater 调用时为 updater,重建容器后也认得出
LOCKDIR="$STATE_DIR/lock"                # mkdir = 跨平台原子锁;里面的 owner 记 pid + 主机名
LEGACY_LOCKDIR="$RELEASE_DIR/.lock"      # 1.2.4 及以前的锁:还在就说明旧脚本可能在跑
COPY_TIMEOUT="${COPY_TIMEOUT:-1800}"     # 拷贝单个暂存文件的上限秒数
COPY_IFLAGS="${COPY_IFLAGS:-nofollow,nonblock}"  # dd 输入标志;只有测试在不支持 nofollow 的 dd(Git Bash)上改它
VERIFY_TIMEOUT="${VERIFY_TIMEOUT:-1800}" # verify-release 复核的上限秒数
SPACE_MARGIN_MB="${SPACE_MARGIN_MB:-2048}"  # 拷贝镜像后 STATE_DIR 所在盘至少还要剩的空间

# 允许测试 / 非标准宿主覆盖二进制。
DOCKER="${DOCKER:-docker}"
COMPOSE="${COMPOSE:-$DOCKER compose}"
CURL="${CURL:-curl}"
DF="${DF:-df}"

log() {
  printf '[rst-update] %s\n' "$*" >&2
  # 一键安装时同时记一份,状态文件取最后若干行给管理后台看(只有本脚本自己的日志行,不含任何密钥)
  if [ -n "${RUN_LOG:-}" ]; then printf '%s\n' "$*" >> "$RUN_LOG" || true; fi
}
die() { log "ERROR: $*"; phase "${FAIL_STATE:-failed}" "$*"; exit 1; }

# 退出时清理:锁、私有工作区。lock 与 --verify-install 共用一个 trap。
LOCKED=0; WORK=""
on_exit() {
  if [ -n "$WORK" ]; then rm -rf "$WORK" || true; fi
  if [ "$LOCKED" = 1 ]; then rm -rf "$LOCKDIR" 2>/dev/null || true; fi
}
trap on_exit EXIT

# 原子写 stdin 到 STATE_DIR 里的 <file>。只许写 STATE_DIR:那里只有 root 能进,不存在 app 预置的
# 符号链接,同目录 mktemp + mv 即原子替换,不依赖 GNU mv -T(宿主可能是 BusyBox)。
safe_write() { # safe_write <file>
  local f="$1" tmp
  case "$f" in "$STATE_DIR"/*) ;; *) log "ERROR: 拒绝写 STATE_DIR 之外的文件: $f"; exit 1 ;; esac
  tmp="$(mktemp "$STATE_DIR/.write.XXXXXX")" || { log "ERROR: 无法在 $STATE_DIR 建临时文件"; exit 1; }
  cat > "$tmp"
  chmod 600 "$tmp"
  mv -f "$tmp" "$f"
}

# 从 app 可写的位置拷一个文件到 root 私有位置,返回 0/1(不 die,调用方决定)。
#   - dd iflag=nofollow:最后一级是符号链接就打不开;iflag=nonblock:FIFO 不会把我们卡住;
#   - count 限住最多读多少(设备文件读不完也撑不满盘),timeout 兜底;
#   - 拷完再验:是普通文件、非空、不超上限,给了确切大小就必须一致。
copy_file() { # copy_file <src> <dst> <max_bytes> [exact_bytes]
  local src="$1" dst="$2" max="$3" exact="${4:-}" n
  [ ! -L "$src" ] || return 1
  rm -f "$dst"
  timeout "$COPY_TIMEOUT" dd if="$src" of="$dst" iflag="$COPY_IFLAGS" bs=1M \
    count=$(( max / 1048576 + 1 )) status=none 2>/dev/null || return 1
  [ -f "$dst" ] && [ ! -L "$dst" ] || return 1
  n="$(wc -c < "$dst" | tr -d ' ')"
  [ "$n" -gt 0 ] && [ "$n" -le "$max" ] || return 1
  [ -z "$exact" ] || [ "$n" = "$exact" ] || return 1
}

ensure_state_dir() {
  [ ! -L "$STATE_DIR" ] || die "$STATE_DIR 是符号链接,拒绝使用"
  mkdir -p "$STATE_DIR" && chmod 700 "$STATE_DIR" || die "无法创建 $STATE_DIR"
  local f
  for f in installed.json failed.json rollback.env migrations-before.txt; do legacy_import "$f"; done
}

# 1.2.4 及以前的记录在 RELEASE_DIR:新位置没有时只读拷一次(拒绝链接与非普通文件,失败就当没有)
legacy_import() { # legacy_import <name>
  [ -e "$STATE_DIR/$1" ] && return 0
  [ -f "$RELEASE_DIR/$1" ] && [ ! -L "$RELEASE_DIR/$1" ] || return 0
  # 不用 dd nofollow(BusyBox 宿主没有):先排除链接与非普通文件,再限时限量读;内容照样不可信,
  # 读出来的版本号在用之前另行校验(valid_tag)
  if timeout 60 head -c 1048576 -- "$RELEASE_DIR/$1" > "$STATE_DIR/$1" 2>/dev/null; then
    chmod 600 "$STATE_DIR/$1"
    log "已把旧位置的 $1 迁到 $STATE_DIR"
  else
    rm -f "$STATE_DIR/$1"
  fi
}

# --- 极简 JSON 读取(宿主不依赖 jq)----------------------------------------
json_str() { # json_str <file> <key>
  sed -n "s/.*\"$2\"[[:space:]]*:[[:space:]]*\"\([^\"]*\)\".*/\1/p" "$1" | head -1
}
# 镜像 tag 只许版本号常见字符;空串(首装、回落 compose 默认)合法。它会被写进 .env、拼进镜像名,
# 而旧位置的记录文件 app 改得了,不校验就可能往 .env 里注入别的键。
valid_tag() {
  case "$1" in *[!0-9A-Za-z._-]*) return 1 ;; esac
  [ "${#1}" -le 64 ]
}
json_num() { # json_num <file> <key>
  sed -n "s/.*\"$2\"[[:space:]]*:[[:space:]]*\([0-9][0-9]*\).*/\1/p" "$1" | head -1
}

lock() {
  [ ! -d "$LEGACY_LOCKDIR" ] || die "旧版 rst-update 的锁 $LEGACY_LOCKDIR 存在(1.2.4 及以前的脚本正在运行?);确认没有安装在跑后删除它再重试"
  if ! mkdir "$LOCKDIR" 2>/dev/null; then
    # 持有者同一台主机且进程已不在 = 上次被杀(updater 重启、宿主断电),锁是陈旧的
    # owner 格式:<pid> <主机名> <持有者标识 manual|updater>
    local owner pid host _tag
    owner="$(head -c 200 "$LOCKDIR/owner" 2>/dev/null || true)"
    read -r pid host _tag <<< "$owner" || true
    if [ -n "$pid" ] && [ "$host" = "$(hostname)" ] && ! kill -0 "$pid" 2>/dev/null; then
      log "清掉陈旧的锁(持有者 pid $pid 已不在)"
      rm -rf "$LOCKDIR"
      mkdir "$LOCKDIR" 2>/dev/null || die "另一个 rst-update 正在运行(锁 $LOCKDIR 被持有);中止"
    else
      die "另一个 rst-update 正在运行(锁 $LOCKDIR,持有者 ${owner:-未知});中止"
    fi
  fi
  LOCKED=1
  printf '%s %s %s\n' "$$" "$(hostname)" "$LOCK_OWNER" > "$LOCKDIR/owner"
}

# --- 数据库:迁移记录与备份 ---------------------------------------------------
dc() { $COMPOSE "${COMPOSE_FILES[@]}" --env-file "$ENV_FILE" "$@"; }

db_query() { # db_query <sql>  → psql -Atq 输出;库连不上时非零
  # shellcheck disable=SC2016  # $POSTGRES_* 在容器里展开
  dc exec -T "$DB_SERVICE" sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Atqc "$1"' sh "$1"
}

# 已开始过的迁移名(含失败的),一行一个;表还不存在时输出空
applied_migrations() {
  db_query "SELECT migration_name FROM _prisma_migrations ORDER BY 1" 2>/dev/null \
    || db_query "SELECT 1 WHERE to_regclass('_prisma_migrations') IS NULL" >/dev/null
}

# new_migrations <升级前的列表文件>:打印升级后新出现的迁移名;查不了库时返回 2
new_migrations() {
  # 基线文件缺失或读不了:grep -f 不存在的文件会报错,|| true 之后得到空 = 被当成「没有新迁移」而回滚,
  # 把旧镜像切到新 schema 上。按「无法确认」返回 2,所有调用方遇 2 都不回滚 / 拒绝。
  [ -r "$1" ] || return 2
  local now; now="$(applied_migrations)" || return 2
  printf '%s\n' "$now" | grep -vxF -f "$1" | grep -v '^$' || true
}

# 不用 grep -q：pipefail 下 grep -q 匹配即退出，compose 逐行输出时后续写入收到 SIGPIPE，
# 整条管道返回非零，被误判成「没有备份服务」（compose 2.24 实测 20 次漏判 4 次）。
has_backup_service() { dc config --services 2>/dev/null | grep -x "$BACKUP_SERVICE" >/dev/null; }

# 升级前等正在进行的备份(pg_dump)跑完,再停掉备份服务:pg_dump 持有全部表的锁,
# 迁移的 ALTER TABLE 会排在它后面,而备份服务启动时、此后每 24 小时都会跑一次。
pause_backup() {
  has_backup_service || return 0
  local deadline=$((SECONDS + BACKUP_WAIT)) n
  while :; do
    n="$(db_query "SELECT count(*) FROM pg_stat_activity WHERE application_name = 'pg_dump'" 2>/dev/null || echo 0)"
    [ "${n:-0}" = 0 ] && break
    [ "$SECONDS" -lt "$deadline" ] || die "每日备份(pg_dump)运行超过 ${BACKUP_WAIT}s 仍未结束;未做任何改动,等备份完成后重跑"
    log "每日备份正在进行,等它完成后再升级 ..."
    sleep "$HEALTH_INTERVAL"
  done
  log "暂停备份服务 $BACKUP_SERVICE(升级结束后恢复)"
  dc stop "$BACKUP_SERVICE" >/dev/null || die "停止 $BACKUP_SERVICE 失败;未做任何改动"
  BACKUP_PAUSED=1
}

resume_backup() {
  [ "${BACKUP_PAUSED:-0}" = 1 ] || return 0
  dc start "$BACKUP_SERVICE" >/dev/null && BACKUP_PAUSED=0 \
    || log "警告:$BACKUP_SERVICE 没能恢复,请手动 docker compose start $BACKUP_SERVICE"
}

# --- .env tag 助手:upsert 单键,重启安全 ----------------------------------
env_get_tag() {
  [ -f "$ENV_FILE" ] || { echo ""; return; }
  sed -n "s/^$TAG_VAR=\(.*\)$/\1/p" "$ENV_FILE" | tail -1
}
# 原子改写:临时文件建在 .env 同目录,同目录 rename。why:updater 容器里 /tmp 与安装目录不在同一
# 文件系统,跨盘 mv 是「拷贝 + 删除」,中途被杀会留下截断的 .env,数据库 / JWT 密钥全丢。
# 保留原文件的权限与属主(.env 一般是 600 root)。
env_set_tag() { # env_set_tag <tag>
  local tmp mode=600 owner=""
  tmp="$(mktemp "$(dirname "$ENV_FILE")/.env.rst.XXXXXX")" || die "无法在 $(dirname "$ENV_FILE") 建临时文件"
  if [ -f "$ENV_FILE" ]; then
    mode="$(stat -c %a "$ENV_FILE" 2>/dev/null || echo 600)"
    owner="$(stat -c %u:%g "$ENV_FILE" 2>/dev/null || true)"
    if grep -q "^$TAG_VAR=" "$ENV_FILE"; then
      sed "s|^$TAG_VAR=.*|$TAG_VAR=$1|" "$ENV_FILE" > "$tmp"
    else
      { cat "$ENV_FILE"; printf '%s=%s\n' "$TAG_VAR" "$1"; } > "$tmp"
    fi
  else
    printf '%s=%s\n' "$TAG_VAR" "$1" > "$tmp"
  fi
  chmod "$mode" "$tmp"
  [ -z "$owner" ] || chown "$owner" "$tmp" 2>/dev/null || true
  mv -f "$tmp" "$ENV_FILE"
}

# 只重建 $SERVICE，不碰 postgres / redis(--no-deps)。
# why:交付包里带着 postgres / redis 镜像(离线主机要用),docker load 会把本机同名 tag 换成包里那份;
# 不加 --no-deps 时 compose 发现依赖的镜像变了,会连数据库和 Redis 一起重建,停机多出约 20 秒
# (1.2.1 演练实测 24 秒里约 20 秒是它),还顺带做了一次没人要求的数据库小版本切换。
# 依赖本来就在跑:升级前刚查过数据库(applied_migrations)。--no-deps 不会替我们拉起停掉的依赖,
# 万一 Redis 没在跑,新版本过不了健康检查,照常走下面的失败路径。
# 以后某个版本真要求依赖服务一起升级(换 PostgreSQL 大版本、改 Redis 配置等),那是栈变更,不能靠换 app 镜像完成:
# 届时引入下面 ponytail 说的 rst-reconcile 步骤,把 UPDATER_VERSION 加一、发版清单的 min_updater_version 跟着要求新值
# (旧脚本看不到这种版本,只能重跑 install.sh),并在发版说明里写明。在那之前,依赖服务只在重跑 install.sh
# 或人工 docker compose up -d 时换成包里的新镜像。
# 不需要提高 UPDATER_VERSION:装同一个版本的结果没变,旧脚本照样能装,只是停机长一些。
compose_up() { $COMPOSE "${COMPOSE_FILES[@]}" --env-file "$ENV_FILE" up -d --no-deps "$SERVICE"; }

health_ok() {
  # HEALTH_STREAK 次连续 200,间隔 HEALTH_INTERVAL,总预算 HEALTH_TIMEOUT 内。
  local deadline=$((SECONDS + HEALTH_TIMEOUT)) streak=0 code
  while [ "$SECONDS" -le "$deadline" ]; do
    code="$($CURL -fsS -o /dev/null -w '%{http_code}' "$HEALTH_URL" 2>/dev/null || echo 000)"
    if [ "$code" = "200" ]; then
      streak=$((streak + 1))
      [ "$streak" -ge "$HEALTH_STREAK" ] && return 0
    else
      streak=0
    fi
    sleep "$HEALTH_INTERVAL"
  done
  return 1
}

now_iso() { date -u +%Y-%m-%dT%H:%M:%SZ; }

write_json() { # write_json <file> <k=v>...  (值为带引号字符串)
  local f="$1"; shift
  { printf '{'; local first=1 kv
    for kv in "$@"; do
      [ "$first" = 1 ] || printf ','
      first=0
      printf '"%s":"%s"' "${kv%%=*}" "${kv#*=}"
    done
    printf '}\n'
  } | safe_write "$f"
}

# ponytail: 略去 compose/env 协调(rst-reconcile.sh)。release 要带栈变更再引入 reconcile。
# 暂存指针里的构件:kind=image 是镜像 tar(本脚本安装它);kind=updater 是新版 rst-update.sh
# (release-store 从交付包里一并取出,先只暂存不使用,留给日后自更新)。

# ---------------------------------------------------------------------------
do_install() {
  ensure_state_dir
  # 手动安装也更新后台看到的安装状态,免得页面还显示上一次一键安装的「失败」
  STATUS_ON=1; REQ_BY="host"; STARTED_AT="$(now_iso)"
  lock
  install_staged
}

# 安装成功:提交 installed.json、rollback.env 与迁移基线,清掉进行中的尝试记录
commit_attempt() { # commit_attempt <version> <prev_tag>
  write_json "$INSTALLED" "installed_version=$1" "previous=$2" "installed_at=$(now_iso)"
  printf '%s=%s\n' "$TAG_VAR" "$2" | safe_write "$ROLLBACK_ENV"
  if [ -f "$MIGRATIONS_PENDING" ]; then mv -f "$MIGRATIONS_PENDING" "$MIGRATIONS_BEFORE"; fi
  rm -f "$ATTEMPT" "$FAILED"
}

# 尝试已收尾(.env 回到了切换前的 tag):丢掉尝试记录,已提交的基线不动
discard_attempt() { rm -f "$ATTEMPT" "$MIGRATIONS_PENDING"; }

# 回滚到 <tag> 并过健康门禁。通过才算回滚成功(调用方据此写 rolled_back,否则写 failed)。
revert_to() { # revert_to <tag>
  env_set_tag "$1"
  compose_up || { log "警告:回滚时 compose up 失败"; return 1; }
  health_ok
}

# 回滚前的最后一次迁移检查:先停掉新版本的 app 再查。
# why:停之前查到「没有新迁移」不算数——宿主重启后 crash-loop 的新版本可能恰好在查询与切回之间跑完
# 迁移,旧镜像随即跑在新 schema 上,整站挂掉。停掉之后它就不会再迁移了,这次结果才可靠。
# 返回 0 = 没有新迁移(app 保持停止,调用方接着切回);1 = 有新迁移;2 = 查不到。1 / 2 时已把 app 拉回来,
# 新迁移列表在 LAST_ADDED。
final_migration_check() {
  LAST_ADDED=""
  if ! dc stop "$SERVICE" >/dev/null 2>&1; then
    # 停不住就说明它可能还在跑、还可能迁移:这时的检查结果不可信,按「无法确认迁移状态」不回滚
    log "停止 $SERVICE 失败,无法可靠确认迁移状态,不回滚"
    dc start "$SERVICE" >/dev/null 2>&1 || true
    return 2
  fi
  local rc=0
  LAST_ADDED="$(new_migrations "$MIGRATIONS_PENDING")" || rc=$?
  if [ "$rc" = 0 ] && [ -z "$LAST_ADDED" ]; then return 0; fi
  dc start "$SERVICE" >/dev/null 2>&1 || log "警告:$SERVICE 没能重新启动,请手动 docker compose up -d $SERVICE"
  if [ "$rc" = 0 ]; then return 1; fi
  return 2
}

# 新版本已应用迁移、不能回滚时的指引(步骤按实际能走通的顺序写)
migrated_guidance() { # migrated_guidance <version> <prev_tag>
  log "不会切回旧镜像:迁移只有前向,旧版本跑不了新的数据库结构。$SERVICE 仍是 $1。"
  log "  1. 看日志:docker compose logs --tail 200 $SERVICE —— 迁移若在等锁会自动重试,等它完成后健康即恢复,"
  log "     恢复后执行 rst-update.sh --recover 把 $1 补记为已安装;"
  log "  2. 向前修复:排除原因(长事务、磁盘、配置)后 docker compose up -d $SERVICE,健康后同样执行 --recover;"
  log "     或在后台下载暂存更新的修复版本后直接安装(一键或手动均可,会从 $1 出发,不必先 --recover);"
  log "  3. 必须回到旧版本时,只能先还原升级前的数据库备份(./backups),再把 .env 的 $TAG_VAR 改回 '${2}',"
  log "     然后删除 .rst-update/attempt.env 与 .rst-update/migrations-pending.txt。"
}

# 无法确认迁移状态时的指引。这时向前修复的门禁不放行(要「确有新迁移」才放),
# 所以不能写「直接装修复版本」,只给实际走得通的两条路。
unknown_guidance() { # unknown_guidance <version> <prev_tag>
  log "无法确认 $1 是否已改动数据库,不会切回旧镜像。$SERVICE 仍是 $1。可以:"
  log "  1. 把 .env 的 $TAG_VAR 改为一个能正常运行的版本(通常是 '${2}';若 $1 已迁移,旧版本可能起不来,"
  log "     这时用更新的修复版本),执行 docker compose up -d $SERVICE,健康后执行 rst-update.sh --recover 收尾;"
  log "  2. 或重跑新版本交付包里的 install.sh 整套重装,它会清掉这条未收尾记录。"
  log "  无论哪条,先看 docker compose logs --tail 200 $SERVICE 与数据库状态;必须回旧版本且已迁移时,先还原 ./backups 里升级前的备份。"
}

# 有未收尾的尝试时还能不能开始新的安装。能:.env 正是那次的目标版本,且它确实应用了新迁移
# (回不去了,只能向前修复)——这时把它当成从该版本出发的新尝试。其余情况都要先 --recover。
attempt_allows_forward_fix() {
  [ -f "$ATTEMPT" ] || return 0
  local a_to added rc=0
  a_to="$(sed -n 's/^TO=//p' "$ATTEMPT" | head -1)"
  if [ -n "$a_to" ] && valid_tag "$a_to" && [ "$(env_get_tag)" = "$a_to" ]; then
    added="$(new_migrations "$MIGRATIONS_PENDING")" || rc=$?
    if [ "$rc" = 0 ] && [ -n "$added" ]; then
      log "上一次安装的 $a_to 已应用迁移、没有收尾;本次从 $a_to 出发向前修复(覆盖那条尝试记录)"
      return 0
    fi
  fi
  return 1
}

# 安装 $POINTER 指向的暂存 release。IMAGE_FILE 非空时加载它(--verify-install 复核过的私有拷贝),
# 否则加载 staging/<sha256>(手动老路径)。
install_staged() {
  [ -f "$POINTER" ] || die "无暂存 release($POINTER 缺失);应用需先下载一个"
  attempt_allows_forward_fix || die "上一次安装没有收尾($ATTEMPT 存在,可能被中断);先执行 rst-update.sh --recover"

  local version min_up
  version="$(json_str "$POINTER" staged_version)"
  [ -n "$version" ] || die "暂存指针无 staged_version"
  valid_tag "$version" || die "暂存指针里的版本号不合法"
  [ -n "$REQ_VERSION" ] || REQ_VERSION="$version"
  min_up="$(json_num "$POINTER" min_updater_version)"; min_up="${min_up:-0}"
  if [ "$min_up" -gt "$UPDATER_VERSION" ]; then
    die "staged release $version 需要 updater >= $min_up(本机 $UPDATER_VERSION)。\
从客户控制台下载更新的 rst-update.sh 后重跑。"
  fi

  # 定位暂存的镜像构件。指针按 kind 列构件;安装 kind=image 的那个。其文件是 staging/<sha256>。
  local image_sha
  image_sha="$(sed -n 's/.*"kind"[[:space:]]*:[[:space:]]*"image"[^}]*"sha256"[[:space:]]*:[[:space:]]*"\([0-9a-f]\{64\}\)".*/\1/p' "$POINTER" | head -1)"
  [ -n "$image_sha" ] || die "暂存 manifest 无 'image' 构件"
  local image_file="${IMAGE_FILE:-$STAGING/$image_sha}"
  [ -f "$image_file" ] || die "暂存镜像构件不在磁盘: $image_file"
  phase installing "安装 $version"

  # docker load — 此处失败保持 current/compose 原封不动(§10)。
  log "加载 release $version 镜像 ..."
  $DOCKER load -i "$image_file" >/dev/null || die "docker load 失败;当前安装原封不动"

  # 被替换的 tag。空 => 首装(回落到 compose 默认)。
  local prev_tag; prev_tag="$(env_get_tag)"
  FROM_VERSION="$prev_tag"

  # 本次尝试开始前的迁移记录:健康失败时据此判断新版本有没有动过 schema。查不了库就不升级,
  # 否则失败时无从判断能不能切回旧镜像。它先记为 pending,成功才提交成 --rollback 用的基线。
  local before
  before="$(applied_migrations)" || die "连不上数据库($DB_SERVICE),无法记录迁移状态;未做任何改动"
  printf '%s\n' "$before" | safe_write "$MIGRATIONS_PENDING"
  # 尝试记录先于任何改动落盘:中途被杀(宿主重启、updater OOM)时 --recover 据此收尾
  printf 'FROM=%s\nTO=%s\n' "$prev_tag" "$version" | safe_write "$ATTEMPT"
  pause_backup

  log "切换 $SERVICE 到 $version 并重启 ..."
  env_set_tag "$version"
  compose_up || { resume_backup; die "compose up 失败;执行 rst-update.sh --recover 收尾(没有新迁移会回到 '${prev_tag}')"; }

  if health_ok; then
    log "健康检查通过;release $version 已上线"
    commit_attempt "$version" "$prev_tag"
    resume_backup
    log "旧镜像保留(绝不自动清);用 --prune-old 回收磁盘"
    phase healthy "release $version 已上线"
    return 0
  fi

  # 新版本已经应用了数据库迁移:迁移只有前向,旧镜像跑在新 schema 上必然出错(1.2.0 删列、
  # 审计表只追加),切回去等于整站不可用。停在新版本,让它把迁移跑完或由人处理。
  # 尝试记录保留:之后 --rollback 会拒绝,--recover 会给同样的指引,新的修复版本可以直接装。
  local added rc=0
  final_migration_check || rc=$?
  added="$LAST_ADDED"
  [ "$rc" != 1 ] || rc=0
  if [ "$rc" != 0 ] || [ -n "$added" ]; then
    write_json "$FAILED" \
      "attempted_version=$version" "reverted_to=" "schema_migrated=$([ "$rc" = 0 ] && echo yes || echo unknown)" \
      "failed_at=$(now_iso)"
    if [ "$rc" = 0 ]; then
      log "健康检查失败,但 $version 已应用数据库迁移:"
      printf '%s\n' "$added" | sed 's/^/[rst-update]     /' >&2
    else
      log "健康检查失败,且无法确认数据库迁移状态(停不住 $SERVICE、数据库未就绪,或迁移基线文件缺失)"
    fi
    if [ "$rc" = 0 ]; then migrated_guidance "$version" "$prev_tag"; else unknown_guidance "$version" "$prev_tag"; fi
    [ "${BACKUP_PAUSED:-0}" = 1 ] && log "  备份服务已暂停,恢复正常后执行 docker compose start $BACKUP_SERVICE"
    die "release $version 未过健康检查(见 $FAILED);未回滚"
  fi

  # 健康失败且 schema 未变 → 还原 tag,重启旧镜像并过健康门禁,保留新镜像 + 日志供诊断,非零退出(§10)。
  log "健康检查失败;回滚到 '${prev_tag:-<compose 默认>}'"
  if revert_to "$prev_tag"; then
    discard_attempt
    resume_backup
    write_json "$FAILED" "attempted_version=$version" "reverted_to=$prev_tag" "failed_at=$(now_iso)"
    FAIL_STATE=rolled_back
    die "release $version 未过健康检查,已回滚到 '${prev_tag}' 并确认健康(见 $FAILED)"
  fi
  discard_attempt
  resume_backup
  write_json "$FAILED" "attempted_version=$version" "reverted_to=$prev_tag" "revert_healthy=no" "failed_at=$(now_iso)"
  die "release $version 未过健康检查;已切回 '${prev_tag}',但它也没通过健康检查,需人工介入:docker compose logs --tail 200 $SERVICE"
}

# --- 收尾被中断的安装(--recover)-----------------------------------------------
# 安装中途被杀(宿主 / docker 重启、updater OOM)时 .env 可能已指向新版本而新版本起不来,整站不可用。
# updater 重启时自动调用,也可在宿主手动执行。依据 attempt.env(FROM / TO)与本次尝试前的迁移基线:
#   - 新版本健康 → 补记为安装成功;
#   - 不健康且没有新迁移 → 回到 FROM 并过健康门禁;
#   - 不健康且有新迁移(或查不到)→ 不回滚,给出指引。
do_recover() {
  ensure_state_dir
  STATUS_ON=1; REQ_BY="recover"; STARTED_AT="$(now_iso)"
  WORK="$(mktemp -d "$STATE_DIR/work.XXXXXX")"; chmod 700 "$WORK"; RUN_LOG="$WORK/run.log"
  lock
  # 中断时备份服务可能还停着(暂停在安装开始时),先恢复
  if has_backup_service; then dc start "$BACKUP_SERVICE" >/dev/null 2>&1 || log "警告:$BACKUP_SERVICE 没能启动"; fi
  [ -f "$ATTEMPT" ] || die "没有未收尾的安装记录:上次安装在切换版本之前就停了,站点没有改动,可以重新安装"
  local from to cur
  from="$(sed -n 's/^FROM=//p' "$ATTEMPT" | head -1)"; to="$(sed -n 's/^TO=//p' "$ATTEMPT" | head -1)"
  valid_tag "$from" && valid_tag "$to" && [ -n "$to" ] || die "$ATTEMPT 内容不合法"
  REQ_VERSION="$to"; FROM_VERSION="$from"
  cur="$(env_get_tag)"
  if [ "$cur" = "$from" ]; then
    discard_attempt
    die "安装 $to 在切换版本之前被中断,站点仍是 '${from}',没有改动;可以重新安装"
  fi
  if [ "$cur" != "$to" ]; then
    # 既不是 FROM 也不是 TO:有人已经用别的办法换了版本(典型是重跑新包的 install.sh 修好站点)。
    # 当前版本健康就以它为准:丢弃这条尝试记录,把它记为已安装;没有它在跑时的迁移基线,所以不提供
    # --rollback(清掉基线与 rollback.env),免得拿错的基线退回去。
    log ".env 的 $TAG_VAR 是 '${cur}',既不是这次尝试切换前的 '${from}' 也不是目标 $to;检查 '${cur}' 是否健康 ..."
    if health_ok; then
      discard_attempt
      write_json "$INSTALLED" "installed_version=$cur" "previous=" "installed_at=$(now_iso)"
      rm -f "$MIGRATIONS_BEFORE" "$ROLLBACK_ENV" "$FAILED"
      REQ_VERSION="$cur"
      phase healthy "当前运行 '${cur}' 健康,以当前版本为准,已丢弃未收尾的 $to 安装记录(此后不提供回退到更早版本)"
      log "以当前版本 '${cur}' 为准,已丢弃未收尾的尝试记录"
      return 0
    fi
    die ".env 的 $TAG_VAR 是 '${cur}',既不是切换前的 '${from}' 也不是目标 $to,而且 '${cur}' 没通过健康检查。\
先让站点恢复健康(docker compose logs app 排查,或重跑 install.sh);确认当前版本正常、没有安装在运行后再执行 --recover,\
或直接删除 .rst-update/attempt.env 与 .rst-update/migrations-pending.txt"
  fi

  log "检查 $to 是否健康 ..."
  if health_ok; then
    commit_attempt "$to" "$from"
    phase healthy "安装 $to 被中断,但新版本已确认健康,补记为安装成功"
    log "$to 健康,已补记为安装成功"
    return 0
  fi
  local added rc=0
  final_migration_check || rc=$?
  added="$LAST_ADDED"
  [ "$rc" != 1 ] || rc=0
  if [ "$rc" != 0 ]; then
    unknown_guidance "$to" "$from"
    die "$to 不健康,且无法确认数据库迁移状态(停不住 $SERVICE、数据库没在运行,或迁移基线文件缺失),不自动回滚;按上面的指引处理"
  fi
  if [ -n "$added" ]; then
    log "$to 已应用数据库迁移:"
    printf '%s\n' "$added" | sed 's/^/[rst-update]     /' >&2
    migrated_guidance "$to" "$from"
    die "$to 不健康且已应用数据库迁移 $(printf '%s' "$added" | tr '\n' ' '),不能回滚;按上面的指引处理"
  fi
  log "$to 不健康且没有新迁移,回滚到 '${from:-<compose 默认>}' ..."
  if revert_to "$from"; then
    discard_attempt
    write_json "$FAILED" "attempted_version=$to" "reverted_to=$from" "failed_at=$(now_iso)"
    FAIL_STATE=rolled_back
    die "安装 $to 被中断且新版本不健康,已回滚到 '${from}' 并确认健康"
  fi
  discard_attempt
  die "安装 $to 被中断且新版本不健康;已切回 '${from}',但它也没通过健康检查,需人工介入:docker compose logs --tail 200 $SERVICE"
}

# --- 一键安装(--verify-install)------------------------------------------------
# 由 updater 侧车调用:管理员在后台点「立即安装」→ app 带共享密钥调 updater → updater 跑本函数。
# updater 握着 docker.sock(= 宿主 root),所以这里不信 app 写过的任何东西:
#   1. 版本号只接受数字点分;请求人只留安全字符,仅用于显示。
#   2. 暂存指针、签名原文、镜像先拷进 $STATE_DIR 下 root 独占的私有目录(拷前查磁盘余量,拷时不跟随
#      链接、不卡 FIFO),之后只用拷贝(app 对 staging 有写权限,验完再读原件就可能被换掉)。
#   3. 用**当前运行的** app 镜像(.env 里的 tag,宿主文件,app 改不了)里的 verify-release 复核:
#      --network none、只读根、只读挂载、丢弃全部 capability。交付包不拷,以只读挂载 + 单 fd
#      读原件(包的 sha256 与包内镜像 sha256 出自同一串字节)。不通过就不 load。
#   4. 复核通过后照老路径安装,只是 docker load 的是那份拷贝。
STATUS_ON=0; FAIL_STATE=failed; FROM_VERSION=""; REQ_VERSION=""; REQ_BY=""; STARTED_AT=""
STATUS_FILE="$STATE_DIR/install-status.json"
STATUS_LOG_LINES="${STATUS_LOG_LINES:-20}"

json_esc() { # 转义成 JSON 字符串内容;去掉控制字符
  printf '%s' "$1" | tr -d '\000-\037' | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g'
}

phase() { # phase <state> [message] —— 只在 --verify-install 时写状态文件
  [ "$STATUS_ON" = 1 ] || return 0
  local state="$1" msg="${2:-}" logs="" line first=1
  if [ -n "${RUN_LOG:-}" ] && [ -f "$RUN_LOG" ]; then
    while IFS= read -r line; do
      [ "$first" = 1 ] || logs="$logs,"
      first=0
      logs="$logs\"$(json_esc "$line")\""
    done < <(tail -n "$STATUS_LOG_LINES" "$RUN_LOG")
  fi
  printf '{"state":"%s","version":"%s","from_version":"%s","requested_by":"%s","started_at":"%s","updated_at":"%s","updater_version":%s,"message":"%s","log":[%s]}\n' \
    "$state" "$(json_esc "$REQ_VERSION")" "$(json_esc "$FROM_VERSION")" "$(json_esc "$REQ_BY")" \
    "$STARTED_AT" "$(now_iso)" "$UPDATER_VERSION" "$(json_esc "$msg")" "$logs" \
    | safe_write "$STATUS_FILE" || true
}

# 拷暂存文件到私有工作区,拷完的才是后面用的那份;拷不了(链接 / FIFO / 设备 / 大小不对)就拒绝
copy_regular() { # copy_regular <src> <dst> <max_bytes> [exact_bytes]
  copy_file "$@" || die "暂存文件缺失、不是普通文件或大小不符: $1"
}

# 拷贝前确认 STATE_DIR 所在盘放得下,且拷完还剩 SPACE_MARGIN_MB:安装目录常与 PostgreSQL 数据同盘,
# 拷满了数据库写不进去就是整站宕机。不够就在任何改动之前停下。
# 按两份镜像算:一份是这里的拷贝,另一份是 docker load 解进 Docker 数据目录的层——那个目录在容器里
# 看不到,常与安装目录同盘,宁可多留。
check_space() { # check_space <image_bytes>
  local avail_kb need_kb
  avail_kb="$($DF -Pk "$STATE_DIR" 2>/dev/null | awk 'NR==2 {print $4}')"
  need_kb=$(( 2 * ($1 / 1024) + SPACE_MARGIN_MB * 1024 ))
  case "$avail_kb" in ''|*[!0-9]*) die "查不到 $STATE_DIR 所在盘的剩余空间,未做任何改动" ;; esac
  [ "$avail_kb" -ge "$need_kb" ] \
    || die "磁盘余量不足:镜像拷贝与 docker load 约需 $(( 2 * $1 / 1048576 )) MB,另需保留 ${SPACE_MARGIN_MB} MB,$STATE_DIR 所在盘只剩 $(( avail_kb / 1024 )) MB;未做任何改动"
}

# 暂存区的绝对路径,且整条路径上没有符号链接。data/ 归 app 用户所有,app 能把 data/release 或
# staging 换成指向别处的链接;只信「按字面拼出的路径 == 解析后的真实路径」。
staging_abs() {
  local lex real
  case "$STAGING" in
    /*) lex="$STAGING" ;;
    *)  lex="$(pwd -P)/${STAGING#./}" ;;
  esac
  real="$(cd "$STAGING" 2>/dev/null && pwd -P)" || return 1
  [ "$real" = "$lex" ] || return 1
  printf '%s' "$lex"
}

do_verify_install() {
  REQ_VERSION="${1:-}"
  REQ_BY="$(printf '%s' "${2:-}" | tr -cd 'A-Za-z0-9@._+-' | cut -c1-128)"
  STARTED_AT="$(now_iso)"
  ensure_state_dir
  WORK="$(mktemp -d "$STATE_DIR/work.XXXXXX")"
  chmod 700 "$WORK"
  RUN_LOG="$WORK/run.log"
  STATUS_ON=1
  printf '%s' "$REQ_VERSION" | grep -Eq '^[0-9]+(\.[0-9]+){1,3}$' || die "版本号不合法: '$REQ_VERSION'"
  dd if=/dev/null of=/dev/null iflag="$COPY_IFLAGS" status=none 2>/dev/null \
    || die "本机 dd 不支持 iflag=$COPY_IFLAGS(BusyBox?);一键复核需要 GNU coreutils 的 dd,请改用无参数的 rst-update.sh 手动安装"
  phase verifying "复核暂存的 release $REQ_VERSION"
  lock

  local verify="$WORK/verify"
  mkdir "$verify"

  local abs_staging
  abs_staging="$(staging_abs)" || die "暂存目录 $STAGING 不存在,或路径上有符号链接;拒绝"

  # 指针快照:之后的一切判断都读这份,不再读 app 可写的原件
  copy_regular "$POINTER" "$WORK/current.json" 1048576
  POINTER="$WORK/current.json"
  local staged image_sha image_size bundle_sha
  staged="$(json_str "$POINTER" staged_version)"
  [ "$staged" = "$REQ_VERSION" ] || die "暂存的版本是 '${staged:-无}',不是请求安装的 $REQ_VERSION;请刷新页面后重试"
  image_sha="$(sed -n 's/.*"kind"[[:space:]]*:[[:space:]]*"image"[^}]*"sha256"[[:space:]]*:[[:space:]]*"\([0-9a-f]\{64\}\)".*/\1/p' "$POINTER" | head -1)"
  image_size="$(sed -n 's/.*"kind"[[:space:]]*:[[:space:]]*"image"[^}]*"size"[[:space:]]*:[[:space:]]*\([0-9][0-9]*\).*/\1/p' "$POINTER" | head -1)"
  bundle_sha="$(sed -n 's/.*"kind"[[:space:]]*:[[:space:]]*"bundle"[^}]*"sha256"[[:space:]]*:[[:space:]]*"\([0-9a-f]\{64\}\)".*/\1/p' "$POINTER" | head -1)"
  [ -n "$image_sha" ] || die "暂存指针里没有 image 构件"
  # 指针没写大小就取文件当前大小;两者都只用来限住拷多少,拷完后由签名链核对内容
  [ -n "$image_size" ] || image_size="$(stat -c %s "$abs_staging/$image_sha" 2>/dev/null || echo 0)"
  [ "$image_size" -gt 0 ] 2>/dev/null || die "暂存镜像缺失或大小未知"

  # 只拷签名原文与镜像(镜像要 docker load,必须是 app 改不了的那份)。交付包不拷:verify-release
  # 以只读挂载 + 单 fd 一遍读完原件,同一串字节既算包的 sha256 又算包内镜像的 sha256。
  check_space "$image_size"
  copy_regular "$abs_staging/manifest.token" "$verify/manifest.token" 65536
  copy_regular "$abs_staging/$image_sha" "$verify/image" "$image_size" "$image_size"
  # 校验容器以镜像默认的 nonroot(65532)跑,拷贝要让它读得到;上层 $WORK 仍是 700,宿主其他用户进不来
  chmod 755 "$verify"; chmod 644 "$verify"/*

  local cur_tag; cur_tag="$(env_get_tag)"
  [ -n "$cur_tag" ] || die ".env 里没有 $TAG_VAR,无法确定当前运行的可信镜像"
  log "用当前镜像 $IMAGE_REPO:$cur_tag 复核签名与 sha256 ..."
  local endorsed out rc=0 abs_verify vname="rst-verify-$$"
  endorsed="$(sed -n 's/^RSTLIC_ENDORSED_KEYS=//p' "$ENV_FILE" 2>/dev/null | tail -1)"
  abs_verify="$(cd "$verify" && pwd -P)"
  out="$(RSTLIC_ENDORSED_KEYS="$endorsed" timeout "$VERIFY_TIMEOUT" $DOCKER run --rm --name "$vname" \
    --network none --read-only --cap-drop ALL --security-opt no-new-privileges --pids-limit 64 \
    -e RSTLIC_ENDORSED_KEYS -v "$abs_verify:/verify:ro" -v "$abs_staging:/staging:ro" \
    --entrypoint /nodejs/bin/node "$IMAGE_REPO:$cur_tag" \
    /app/dist-server/cli/verify-release.js /verify "$REQ_VERSION" "$UPDATER_VERSION" \
    "/staging/${bundle_sha:-none}" 2>&1)" || rc=$?
  # 超时被杀的是 docker 客户端,容器可能还在:按名字清掉
  [ "$rc" != 124 ] || $DOCKER rm -f "$vname" >/dev/null 2>&1 || true
  log "verify-release: $(printf '%s' "$out" | tail -1 | cut -c1-400)"
  if [ "$rc" != 0 ] || ! printf '%s' "$out" | grep '"ok":true' >/dev/null; then
    verify_failed "$out" "$cur_tag"
  fi
  # verify-release 报的镜像哈希必须就是我们要 load 的这份拷贝
  local got; got="$(sha256sum "$verify/image" | cut -d' ' -f1)"
  printf '%s' "$out" | grep "\"image_sha256\":\"$got\"" >/dev/null || verify_failed '{"ok":false,"error":"复核结果与待加载镜像不一致"}' "$cur_tag"
  log "复核通过:$REQ_VERSION 镜像 $got"

  IMAGE_FILE="$verify/image" install_staged
}

# 复核没过时给出**不会把人引向不复核路径**的提示。手动无参 rst-update.sh 直接加载暂存原件、不复核,
# 只有当前镜像确实没有 verify-release(1.2.4 及以前)时才提它。
verify_failed() { # verify_failed <verify-release 输出> <当前 tag>
  local out="$1" cur="$2"
  if printf '%s' "$out" | grep '"ok":false' >/dev/null; then
    die "复核未通过:$(printf '%s' "$out" | sed -n 's/.*"error":"\([^"]*\)".*/\1/p' | tail -1)。暂存的更新可能被篡改或损坏:\
不要用 rst-update.sh 手动安装它。在宿主删除 data/release/current.json 与 data/release/staging 后,到后台重新下载"
  fi
  if printf '%s' "$out" | grep -Eq 'Cannot find module|MODULE_NOT_FOUND|verify-release\.js.*(ENOENT|no such file)'; then
    die "当前镜像 $cur 不含 verify-release(1.2.5 之前的版本),无法一键复核;这一次请在宿主手动执行 rst-update.sh 安装"
  fi
  die "复核没能运行($(printf '%s' "$out" | tail -1 | cut -c1-200));不要手动安装,先看 docker compose logs updater"
}

do_rollback() {
  ensure_state_dir
  STATUS_ON=1; REQ_BY="host"; STARTED_AT="$(now_iso)"
  lock
  # 有未收尾的安装:.env 可能已指向半装好的新版本,installed.json 的 previous 却是再早一版,
  # 迁移基线也对不上。先让 --recover 收尾(它知道切换前是哪一版、这次加了哪些迁移)
  [ ! -f "$ATTEMPT" ] || die "上一次安装没有收尾($ATTEMPT 存在,可能被中断);先执行 rst-update.sh --recover,不要直接 --rollback"
  [ -f "$INSTALLED" ] || die "无可回滚($INSTALLED 缺失)"
  local prev cur; prev="$(json_str "$INSTALLED" previous)"; cur="$(json_str "$INSTALLED" installed_version)"
  valid_tag "$prev" || die "installed.json 里的 previous 不是合法版本号: '$prev'"
  [ -n "$prev" ] || die "installed.json 没有记录上一个版本(首装或已回滚过一次),无可回滚"
  REQ_VERSION="$prev"; FROM_VERSION="$cur"
  # 上次成功安装后数据库多出了迁移,旧镜像就跑不了了:只能还原备份,不能只换镜像
  if [ -f "$MIGRATIONS_BEFORE" ]; then
    local added rc=0
    added="$(new_migrations "$MIGRATIONS_BEFORE")" || rc=$?
    [ "$rc" = 0 ] || die "查不到数据库迁移状态,不回滚(数据库是否在运行?)"
    if [ -n "$added" ]; then
      log "当前版本应用过以下数据库迁移,'${prev}' 跑不了新的数据库结构:"
      printf '%s\n' "$added" | sed 's/^/[rst-update]     /' >&2
      die "不能只换回旧镜像;须先还原升级前的数据库备份(./backups),再把 .env 的 $TAG_VAR 改回 '${prev}'"
    fi
  else
    log "警告:没有升级前的迁移基线(1.2.4 及以前的安装记录),无法确认 '${prev}' 能否跑在当前数据库上"
  fi
  log "回滚到 previous='${prev}' ..."
  if revert_to "$prev"; then
    # 回到 previous 后不再有「上一版」:基线与 rollback.env 一并清掉,再 --rollback 会被拒绝
    write_json "$INSTALLED" "installed_version=$prev" "previous=" "installed_at=$(now_iso)"
    rm -f "$MIGRATIONS_BEFORE" "$ROLLBACK_ENV"
    log "已回滚到 '${prev}'"
    phase rolled_back "已在宿主手动回滚到 $prev"
    return 0
  fi
  die "回滚到 '${prev}' 未过健康检查;需人工介入"
}

do_prune_old() {
  ensure_state_dir
  [ -f "$ROLLBACK_ENV" ] || die "无 rollback.env;无记录可清"
  local old; old="$(sed -n "s/^$TAG_VAR=\(.*\)$/\1/p" "$ROLLBACK_ENV")"
  [ -n "$old" ] || die "rollback.env 无上一个 tag(曾是首装)"
  valid_tag "$old" || die "rollback.env 里的 tag 不合法: '$old'"
  [ "$old" != "$(env_get_tag)" ] || die "rollback.env 记的 $old 就是当前运行版本,不删"
  log "删除旧镜像 $IMAGE_REPO:$old ..."
  $DOCKER image rm "$IMAGE_REPO:$old" || die "docker image rm 失败"
  log "已清 $IMAGE_REPO:$old"
}

case "${1:-install}" in
  install|"")   do_install ;;
  --rollback)   do_rollback ;;
  --prune-old)  do_prune_old ;;
  --verify-install) do_verify_install "${2:-}" "${3:-}" ;;
  --recover)    do_recover ;;
  -h|--help)    sed -n '2,40p' "$0" ;;
  *)            die "未知参数: $1(试 --help)" ;;
esac
