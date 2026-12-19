#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
# rst-update.sh 的测试（假 docker / compose / curl，不碰真容器）。
# 重点：新版本已应用数据库迁移时健康失败不能切回旧镜像；升级期间暂停每日备份。
# 运行：bash scripts/test-rst-update.sh
# shellcheck disable=SC2015  # ok() 永远成功，A && ok || bad 在这里就是 if-else
set -uo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
SCRIPT="$HERE/rst-update.sh"
PASS=0; FAIL=0
ok()  { echo "PASS: $1"; PASS=$((PASS+1)); }
bad() { echo "FAIL: $1"; FAIL=$((FAIL+1)); }

T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
BIN="$T/bin"; mkdir -p "$BIN"
# rst-update.sh 用 dd iflag=nofollow,nonblock 拷暂存文件;Git Bash 的 dd 没有 nofollow,只在这里退成 nonblock
# (Linux / alpine 上跑时用真标志,符号链接用例也只在那里真跑)
IFLAGS=nofollow,nonblock
printf x > "$T/probe"; dd if="$T/probe" of=/dev/null iflag=nofollow status=none 2>/dev/null || IFLAGS=nonblock

# 假 compose：状态都在 $ST 下。迁移记录在 $ST/migrations；新版本起来时若 $ST/migrate 存在就追加一条。
cat > "$BIN/compose" <<'EOF'
#!/usr/bin/env bash
ST="$FAKE_STATE"; envf=""
while [ $# -gt 0 ]; do
  case "$1" in
    -f) echo "$2" >> "$ST/files"; shift 2 ;;
    --env-file) envf="$2"; shift 2 ;;
    *) break ;;
  esac
done
tag() { sed -n 's/^APP_IMAGE_TAG=//p' "$envf" | tail -1; }
case "$1" in
  # pg-backup 之后再隔一会儿输出一行：真实 compose 逐行输出，grep -q 提前退出会让这行收到 SIGPIPE
  config) printf 'postgres\napp\n'; [ -f "$ST/no-backup" ] || echo pg-backup; sleep 0.2; echo updater ;;
  stop)   echo "stop $2" >> "$ST/calls"
          # 模拟 crash-loop 的新版本恰好在「最后一次检查」之前跑完迁移(只触发一次)
          if [ "$2" = app ] && [ -f "$ST/migrate-on-stop" ]; then echo 20991231000003_late >> "$ST/migrations"; rm -f "$ST/migrate-on-stop"; fi
          # 模拟停不住 app(docker 卡住、容器在重启循环里)
          if [ "$2" = app ] && [ -f "$ST/stop-fails" ]; then exit 1; fi ;;
  start)  echo "start $2" >> "$ST/calls" ;;
  up)     echo "up $(tag)" >> "$ST/calls"; echo "$*" >> "$ST/upargs"
          if [ "$(tag)" = "$NEW_TAG" ] && [ -f "$ST/migrate" ]; then m="$(cat "$ST/migrate")"; echo "${m:-20991231000001_new}" >> "$ST/migrations"; fi
          # 模拟安装中途被杀(宿主重启、updater OOM):起到 KILL_TAG 时把 rst-update.sh 本身 kill -9
          # 模拟迁移基线文件丢失(被删、盘坏):新版本起来时删掉 pending
          if [ "$(tag)" = "$NEW_TAG" ] && [ -f "$ST/drop-pending" ]; then rm -f .rst-update/migrations-pending.txt; fi
          if [ -n "${KILL_TAG:-}" ] && [ "$(tag)" = "$KILL_TAG" ]; then kill -9 "$PPID"; fi ;;
  exec)   [ -f "$ST/db-down" ] && exit 1
          sql="${!#}"
          case "$sql" in
            *pg_stat_activity*) n="$(cat "$ST/dumps" 2>/dev/null || echo 0)"; echo "$n"
                                [ "$n" -gt 0 ] && [ ! -f "$ST/dump-forever" ] && echo $((n - 1)) > "$ST/dumps"; true ;;
            *to_regclass*) exit 0 ;;
            *_prisma_migrations*) cat "$ST/migrations" ;;
          esac ;;
esac
EOF
# 假 curl：新 tag 的健康取决于 $ST/new-unhealthy，旧 tag 永远健康
cat > "$BIN/curl" <<'EOF'
#!/usr/bin/env bash
t="$(sed -n 's/^APP_IMAGE_TAG=//p' "$FAKE_ENV" | tail -1)"
if [ "$t" = "$NEW_TAG" ] && [ -f "$FAKE_STATE/new-unhealthy" ]; then echo 503; exit 22; fi
if [ "$t" != "$NEW_TAG" ] && [ -f "$FAKE_STATE/old-unhealthy" ]; then echo 503; exit 22; fi
echo 200
EOF
# 假 docker：load 记下加载的文件；run 是 verify-release 复核，$ST/verify-fail 存在则拒绝，
# 否则对挂进来的 /verify/image 算 sha256 原样报回（真 verify-release 也是对拷贝算）
cat > "$BIN/docker" <<'EOF'
#!/usr/bin/env bash
ST="$FAKE_STATE"
case "$1" in
  load) echo "load $3" >> "$ST/docker" ;;
  run)  echo "run $*" >> "$ST/docker"
        src=""; prev=""
        for a in "$@"; do case "$prev:$a" in -v:*:/verify:ro) src="${a%:/verify:ro}" ;; esac; prev="$a"; done
        if [ -f "$ST/verify-fail" ]; then echo '{"ok":false,"error":"manifest 验签失败"}'; exit 1; fi
        if [ -f "$ST/verify-missing" ]; then echo "Error: Cannot find module '/app/dist-server/cli/verify-release.js'"; exit 1; fi
        echo "{\"ok\":true,\"version\":\"${@: -3:1}\",\"image_sha256\":\"$(sha256sum "$src/image" | cut -d' ' -f1)\"}" ;;
esac
exit 0
EOF
# 假 df：可用空间取 $FAKE_DF_KB（KB）
cat > "$BIN/df" <<'EOF'
#!/usr/bin/env bash
printf 'Filesystem 1024-blocks Used Available Capacity Mounted\nfake 1 1 %s 1%% /\n' "$FAKE_DF_KB"
EOF
chmod +x "$BIN"/*

# setup <dir>：一个装着 1.1.2、暂存了 1.2.0 的安装目录
setup() {
  local d="$1"; mkdir -p "$d/data/release/staging" "$d/state"
  local sha; sha="$(printf 'image' | sha256sum | cut -d' ' -f1)"
  printf 'image' > "$d/data/release/staging/$sha"
  printf 'bundle' > "$d/data/release/staging/b$sha"
  printf 'payload.sig\n' > "$d/data/release/staging/manifest.token"
  printf '{"staged_version":"1.2.0","min_updater_version":2,"artifacts":[{"kind":"bundle","sha256":"%s"},{"kind":"image","sha256":"%s","size":5}]}\n' \
    "$(printf 'bundle' | sha256sum | cut -d' ' -f1)" "$sha" > "$d/data/release/current.json"
  mv "$d/data/release/staging/b$sha" "$d/data/release/staging/$(printf 'bundle' | sha256sum | cut -d' ' -f1)"
  printf 'DB_PASSWORD=x\nAPP_IMAGE_TAG=1.1.2\n' > "$d/.env"
  printf '20260915000001_drop_siem\n' > "$d/state/migrations"
  touch "$d/docker-compose.yml"
}
# stage <dir> <version> [bytes]：重新暂存一个版本（镜像内容按版本区分；给了 bytes 就是那么大的镜像）
stage() {
  local d="$1" v="$2" n="${3:-}" s="$1/data/release/staging" img="$T/stage-img" sha size bsha
  rm -rf "$s"; mkdir -p "$s"
  if [ -n "$n" ]; then head -c "$n" /dev/zero > "$img"; else printf 'image-%s' "$v" > "$img"; fi
  sha="$(sha256sum "$img" | cut -d' ' -f1)"; size="$(wc -c < "$img" | tr -d ' ')"
  bsha="$(printf 'bundle' | sha256sum | cut -d' ' -f1)"
  mv "$img" "$s/$sha"; printf 'bundle' > "$s/$bsha"; printf 'payload.sig\n' > "$s/manifest.token"
  printf '{"staged_version":"%s","min_updater_version":2,"artifacts":[{"kind":"bundle","sha256":"%s"},{"kind":"image","sha256":"%s","size":%s}]}\n' \
    "$v" "$bsha" "$sha" "$size" > "$d/data/release/current.json"
}
# run 的可调环境：NT=新版本 tag（默认 1.2.0），KILL_TAG=起到这个 tag 时杀掉安装，DF_BIN / FAKE_DF_KB=假 df
run() { # run <dir> [args...] -> $out / $rc
  local d="$1"; shift
  out="$(cd "$d" && env FAKE_STATE="$d/state" FAKE_ENV="$d/.env" NEW_TAG="${NT:-1.2.0}" KILL_TAG="${KILL_TAG:-}" \
    DF="${DF_BIN:-df}" FAKE_DF_KB="${FAKE_DF_KB:-}" \
    DOCKER="$BIN/docker" COMPOSE="$BIN/compose" CURL="$BIN/curl" \
    COPY_IFLAGS="$IFLAGS" SPACE_MARGIN_MB=0 HEALTH_INTERVAL=0 HEALTH_TIMEOUT=1 HEALTH_STREAK=1 BACKUP_WAIT=2 \
    bash "$SCRIPT" "$@" 2>&1)"; rc=$?
}
tag_of() { sed -n 's/^APP_IMAGE_TAG=//p' "$1/.env"; }

D="$T/healthy"; setup "$D"; touch "$D/state/migrate"
run "$D"
[ "$rc" = 0 ] && [ "$(tag_of "$D")" = 1.2.0 ] && grep -q '"installed_version":"1.2.0"' "$D/.rst-update/installed.json" \
  && grep -qx 'stop pg-backup' "$D/state/calls" && [ "$(tail -1 "$D/state/calls")" = 'start pg-backup' ] \
  && ok "healthy upgrade: backup paused before, resumed after" || bad "healthy upgrade ($out)"

# 只重建 app：每次 compose up 都带 --no-deps 且只点名 app，postgres / redis 不跟着重建（升级、失败回退、--rollback 都一样）
only_app() { [ -s "$1/state/upargs" ] && ! grep -vqx 'up -d --no-deps app' "$1/state/upargs"; }
only_app "$D" && ok "upgrade recreates only the app service (up -d --no-deps app)" || bad "only app ($(cat "$D/state/upargs"))"

D="$T/migrated"; setup "$D"; touch "$D/state/migrate" "$D/state/new-unhealthy"
run "$D"
[ "$rc" != 0 ] && [ "$(tag_of "$D")" = 1.2.0 ] && ! grep -q 'up 1.1.2' "$D/state/calls" \
  && grep -q '"schema_migrated":"yes"' "$D/.rst-update/failed.json" && echo "$out" | grep -q '20991231000001_new' \
  && echo "$out" | grep -q '还原升级前的数据库备份' && ! grep -q 'start pg-backup' "$D/state/calls" \
  && ok "unhealthy after migrating: stays on new image, prints restore-only guidance, backup stays paused" \
  || bad "unhealthy after migrating ($out)"

D="$T/nomigrate"; setup "$D"; touch "$D/state/new-unhealthy"
run "$D"
[ "$rc" != 0 ] && [ "$(tag_of "$D")" = 1.1.2 ] && grep -q 'up 1.1.2' "$D/state/calls" \
  && grep -q '"reverted_to":"1.1.2"' "$D/.rst-update/failed.json" && grep -q 'start pg-backup' "$D/state/calls" \
  && [ "$(grep -c . "$D/state/upargs")" = 2 ] && only_app "$D" \
  && ok "unhealthy without migrations: rolls back to the old tag as before" || bad "unhealthy without migrations ($out)"

D="$T/dbdown-after"; setup "$D"; touch "$D/state/new-unhealthy"
# 升级前库正常、新版本起来后查不到：不知道 schema 变没变，就不回滚
mv "$BIN/compose" "$BIN/compose.real"
printf '#!/usr/bin/env bash\ncase " $* " in *" up "*) touch "$FAKE_STATE/db-down";; esac\nexec "%s" "$@"\n' "$BIN/compose.real" > "$BIN/compose"; chmod +x "$BIN/compose"
run "$D"
mv "$BIN/compose.real" "$BIN/compose"
[ "$rc" != 0 ] && [ "$(tag_of "$D")" = 1.2.0 ] && grep -q '"schema_migrated":"unknown"' "$D/.rst-update/failed.json" \
  && ok "unhealthy and migration state unknown: does not roll back" || bad "migration state unknown ($out)"

D="$T/dbdown-before"; setup "$D"; touch "$D/state/db-down"
run "$D"
[ "$rc" != 0 ] && [ "$(tag_of "$D")" = 1.1.2 ] && [ ! -f "$D/state/calls" ] \
  && ok "database unreachable before upgrading: aborts without touching anything" || bad "db down before ($out)"

D="$T/dump-finishes"; setup "$D"; echo 2 > "$D/state/dumps"
run "$D"
[ "$rc" = 0 ] && echo "$out" | grep -q '每日备份正在进行' && [ "$(head -1 "$D/state/calls")" = 'stop pg-backup' ] \
  && ok "running pg_dump: waits for it, then pauses the backup" || bad "waits for pg_dump ($out)"

D="$T/dump-forever"; setup "$D"; echo 1 > "$D/state/dumps"; touch "$D/state/dump-forever"
run "$D"
[ "$rc" != 0 ] && [ "$(tag_of "$D")" = 1.1.2 ] && [ ! -f "$D/state/calls" ] && echo "$out" | grep -q '未做任何改动' \
  && ok "pg_dump outlasting BACKUP_WAIT: aborts before changing anything" || bad "pg_dump forever ($out)"

D="$T/no-backup-svc"; setup "$D"; touch "$D/state/no-backup"
run "$D"
[ "$rc" = 0 ] && ! grep -q 'pg-backup' "$D/state/calls" \
  && ok "compose without pg-backup: upgrade proceeds" || bad "no backup service ($out)"

D="$T/rollback-refused"; setup "$D"; touch "$D/state/migrate"
run "$D"
run "$D" --rollback
[ "$rc" != 0 ] && [ "$(tag_of "$D")" = 1.2.0 ] && echo "$out" | grep -q '不能只换回旧镜像' \
  && ok "--rollback after migrations: refused, points to restoring the backup" || bad "rollback refused ($out)"

D="$T/rollback-ok"; setup "$D"
run "$D"
run "$D" --rollback
[ "$rc" = 0 ] && [ "$(tag_of "$D")" = 1.1.2 ] && only_app "$D" \
  && ok "--rollback without schema changes: switches back" || bad "rollback ok ($out)"

D="$T/old-updater"; setup "$D"; sed -i 's/"min_updater_version":2/"min_updater_version":9/' "$D/data/release/current.json"
run "$D"
[ "$rc" != 0 ] && [ "$(tag_of "$D")" = 1.1.2 ] && echo "$out" | grep -q 'updater >= 9' \
  && ok "staged release needing a newer updater is refused" || bad "min_updater_version ($out)"

# ── compose override 合并 ───────────────────────────────────────────────────
D="$T/override"; setup "$D"; touch "$D/docker-compose.override.yml"
run "$D"
[ "$rc" = 0 ] && grep -qx 'docker-compose.yml' "$D/state/files" && grep -qx './docker-compose.override.yml' "$D/state/files" \
  && ok "docker-compose.override.yml present: every compose call also gets it" || bad "override merge ($(cat "$D/state/files" 2>/dev/null))"

D="$T/override-explicit"; setup "$D"; touch "$D/docker-compose.override.yml" "$D/custom.yml"
out="$(cd "$D" && env FAKE_STATE="$D/state" FAKE_ENV="$D/.env" NEW_TAG=1.2.0 COMPOSE_FILE=custom.yml \
  DOCKER="$BIN/docker" COMPOSE="$BIN/compose" CURL="$BIN/curl" HEALTH_INTERVAL=0 HEALTH_TIMEOUT=1 HEALTH_STREAK=1 \
  bash "$SCRIPT" 2>&1)"; rc=$?
[ "$rc" = 0 ] && ! grep -q override "$D/state/files" && grep -qx 'custom.yml' "$D/state/files" \
  && ok "explicit COMPOSE_FILE: used as-is, override not added" || bad "explicit COMPOSE_FILE ($out)"

D="$T/no-override"; setup "$D"
run "$D"
[ "$rc" = 0 ] && ! grep -q override "$D/state/files" && ok "no override file: only docker-compose.yml" || bad "no override"

# ── --verify-install（updater 侧车一键安装）──────────────────────────────────
status_of() { cat "$1/.rst-update/install-status.json" 2>/dev/null; }

D="$T/vi-ok"; setup "$D"; touch "$D/state/migrate"
run "$D" --verify-install 1.2.0 'admin@example.com'
st="$(status_of "$D")"
[ "$rc" = 0 ] && [ "$(tag_of "$D")" = 1.2.0 ] \
  && grep -q -- '--network none' "$D/state/docker" && grep -q -- '--read-only' "$D/state/docker" \
  && grep -q -- '--cap-drop ALL' "$D/state/docker" && grep -q 'ghcr.io/reallysec/signaldesk:1.1.2 ' "$D/state/docker" \
  && grep -q 'verify-release.js /verify 1.2.0 3' "$D/state/docker" \
  && grep -q '^load .*/\.rst-update/work\.[^/]*/verify/image$' "$D/state/docker" \
  && [ "$(grep -n '^run' "$D/state/docker" | cut -d: -f1)" -lt "$(grep -n '^load' "$D/state/docker" | cut -d: -f1)" ] \
  && echo "$st" | grep -q '"state":"healthy"' && echo "$st" | grep -q '"version":"1.2.0"' \
  && echo "$st" | grep -q '"from_version":"1.1.2"' && echo "$st" | grep -q '"requested_by":"admin@example.com"' \
  && echo "$st" | grep -q '复核通过' && ! ls -d "$D"/.rst-update/work.* >/dev/null 2>&1 \
  && ok "--verify-install: verifies with the running image (no network, read-only) before loading the private copy; status healthy" \
  || bad "--verify-install ok ($out | $st | $(cat "$D/state/docker" 2>/dev/null))"

D="$T/vi-badsig"; setup "$D"; touch "$D/state/verify-fail"
run "$D" --verify-install 1.2.0
st="$(status_of "$D")"
[ "$rc" != 0 ] && [ "$(tag_of "$D")" = 1.1.2 ] && ! grep -q '^load' "$D/state/docker" && [ ! -f "$D/state/calls" ] \
  && echo "$st" | grep -q '"state":"failed"' && echo "$st" | grep -q '复核未通过' \
  && ok "--verify-install: verification failure refuses before docker load, nothing changed" || bad "vi bad signature ($out | $st)"

D="$T/vi-mismatch"; setup "$D"
run "$D" --verify-install 1.3.0
st="$(status_of "$D")"
[ "$rc" != 0 ] && [ "$(tag_of "$D")" = 1.1.2 ] && [ ! -f "$D/state/docker" ] \
  && echo "$st" | grep -q '"state":"failed"' && echo "$st" | grep -q '不是请求安装的 1.3.0' \
  && ok "--verify-install: requested version != staged version is refused" || bad "vi version mismatch ($out | $st)"

D="$T/vi-badver"; setup "$D"
run "$D" --verify-install '1.2.0;touch /tmp/x'
[ "$rc" != 0 ] && [ ! -f "$D/state/docker" ] && echo "$(status_of "$D")" | grep -q '版本号不合法' \
  && ok "--verify-install: malformed version is refused" || bad "vi malformed version ($out)"

D="$T/vi-rollback"; setup "$D"; touch "$D/state/new-unhealthy"
run "$D" --verify-install 1.2.0
st="$(status_of "$D")"
[ "$rc" != 0 ] && [ "$(tag_of "$D")" = 1.1.2 ] && echo "$st" | grep -q '"state":"rolled_back"' \
  && ok "--verify-install: unhealthy without migrations rolls back, status rolled_back" || bad "vi rollback ($out | $st)"

D="$T/vi-migrated"; setup "$D"; touch "$D/state/migrate" "$D/state/new-unhealthy"
run "$D" --verify-install 1.2.0
[ "$rc" != 0 ] && [ "$(tag_of "$D")" = 1.2.0 ] && echo "$(status_of "$D")" | grep -q '"state":"failed"' \
  && ok "--verify-install: unhealthy after migrating stays on new version, status failed" || bad "vi migrated ($out)"

# ── 锁 ─────────────────────────────────────────────────────────────────────
D="$T/vi-legacy-lock"; setup "$D"; mkdir "$D/data/release/.lock"
run "$D" --verify-install 1.2.0
[ "$rc" != 0 ] && [ "$(tag_of "$D")" = 1.1.2 ] && [ -d "$D/data/release/.lock" ] && echo "$(status_of "$D")" | grep -q '正在运行' \
  && ok "1.2.4-era lock in RELEASE_DIR still present → refused, left alone" || bad "legacy lock ($out)"

D="$T/vi-live-lock"; setup "$D"; mkdir -p "$D/.rst-update/lock"; echo "$$ $(hostname)" > "$D/.rst-update/lock/owner"
run "$D" --verify-install 1.2.0
[ "$rc" != 0 ] && [ "$(tag_of "$D")" = 1.1.2 ] && [ -d "$D/.rst-update/lock" ] && echo "$(status_of "$D")" | grep -q '正在运行' \
  && ok "lock held by a live process → refused, lock left alone" || bad "live lock ($out)"

D="$T/vi-stale-lock"; setup "$D"; mkdir -p "$D/.rst-update/lock"; echo "999999 $(hostname)" > "$D/.rst-update/lock/owner"
run "$D" --verify-install 1.2.0
[ "$rc" = 0 ] && [ "$(tag_of "$D")" = 1.2.0 ] && echo "$out" | grep -q '陈旧的锁' && [ ! -d "$D/.rst-update/lock" ] \
  && ok "stale lock (same host, pid gone) is cleared and the install proceeds" || bad "stale lock ($out)"

# ── 磁盘余量 / 大小核对 ─────────────────────────────────────────────────────
D="$T/vi-nospace"; setup "$D"
out="$(cd "$D" && env FAKE_STATE="$D/state" FAKE_ENV="$D/.env" NEW_TAG=1.2.0 DOCKER="$BIN/docker" COMPOSE="$BIN/compose" \
  CURL="$BIN/curl" COPY_IFLAGS="$IFLAGS" SPACE_MARGIN_MB=999999999 bash "$SCRIPT" --verify-install 1.2.0 2>&1)"; rc=$?
[ "$rc" != 0 ] && [ "$(tag_of "$D")" = 1.1.2 ] && [ ! -f "$D/state/docker" ] && [ ! -f "$D/state/calls" ] \
  && echo "$(status_of "$D")" | grep -q '磁盘余量不足' \
  && ok "--verify-install: not enough disk for the image copy + margin → refused before copying anything" || bad "no space ($out)"

D="$T/vi-size"; setup "$D"; sed -i 's/"size":5/"size":4/' "$D/data/release/current.json"
run "$D" --verify-install 1.2.0
[ "$rc" != 0 ] && [ ! -f "$D/state/docker" ] && echo "$(status_of "$D")" | grep -q '大小不符' \
  && ok "--verify-install: staged image size differs from the pointer → refused" || bad "size mismatch ($out)"

# ── 旧位置记录只读迁移一次 ──────────────────────────────────────────────────
D="$T/legacy-records"; setup "$D"
printf '{"installed_version":"1.1.2","previous":"1.1.1","installed_at":"x"}\n' > "$D/data/release/installed.json"
printf '20260915000001_drop_siem\n' > "$D/data/release/migrations-before.txt"
run "$D" --rollback
[ "$rc" = 0 ] && [ "$(tag_of "$D")" = 1.1.1 ] && grep -q '"installed_version":"1.1.1"' "$D/.rst-update/installed.json" \
  && grep -q '1.1.2' "$D/data/release/installed.json" \
  && ok "records from the 1.2.4-era location are imported read-only once, never written back" || bad "legacy import ($out)"

D="$T/legacy-inject"; setup "$D"
printf '{"installed_version":"1.1.2","previous":"1.1.1|JWT_SECRET=x","installed_at":"x"}\n' > "$D/data/release/installed.json"
run "$D" --rollback
[ "$rc" != 0 ] && [ "$(tag_of "$D")" = 1.1.2 ] && ! grep -q 'JWT_SECRET' "$D/.env" && echo "$out" | grep -q '不是合法版本号' \
  && ok "app-planted legacy installed.json with a crafted tag is refused, .env untouched" || bad "legacy inject ($out)"

# ── .env 改写保留权限 ───────────────────────────────────────────────────────
D="$T/env-mode"; setup "$D"; chmod 600 "$D/.env"
run "$D"
mode="$(stat -c %a "$D/.env")"
[ "$rc" = 0 ] && [ "$(tag_of "$D")" = 1.2.0 ] && grep -q '^DB_PASSWORD=x$' "$D/.env" && ! ls "$D"/.env.rst.* >/dev/null 2>&1 \
  && { [ "$(uname -o 2>/dev/null)" = Msys ] || [ "$mode" = 600 ]; } \
  && ok ".env is rewritten in place via a same-directory temp file, keeps its other keys and mode" || bad ".env rewrite ($mode $out)"

# ── 迁移基线只在安装成功时提交(评审 H)──────────────────────────────────────
# 复现:1.1.2 → 1.2.0(带迁移,成功)→ 一键装 1.3.0 失败并自动回滚 → --rollback 回 1.1.2。
# 旧实现在 1.3.0 那次尝试开头把基线覆盖成「1.2.0 时的迁移」,回 1.1.2 时就看不出 1.2.0 加过的迁移。
D="$T/h-after-rollback"; setup "$D"; touch "$D/state/migrate"
run "$D"
rm "$D/state/migrate"; stage "$D" 1.3.0; touch "$D/state/new-unhealthy"
NT=1.3.0 run "$D" --verify-install 1.3.0
st1="$(status_of "$D")"
NT=1.3.0 run "$D" --rollback
[ "$(tag_of "$D")" = 1.2.0 ] && echo "$st1" | grep -q '"state":"rolled_back"' && [ "$rc" != 0 ] \
  && echo "$out" | grep -q '20991231000001_new' && echo "$out" | grep -q '不能只换回旧镜像' \
  && [ ! -f "$D/.rst-update/attempt.env" ] && grep -q '^APP_IMAGE_TAG=1.1.2$' "$D/.rst-update/rollback.env" \
  && ok "failed+rolled-back attempt does not overwrite the committed migration baseline; --rollback still sees 1.2.0's migration" \
  || bad "baseline after failed attempt ($st1 | $out)"

# 复现:同样的起点,一键装 1.3.0 在健康检查阶段被杀(宿主 / updater 重启)
D="$T/h-interrupted"; setup "$D"; touch "$D/state/migrate"
run "$D"
rm "$D/state/migrate"; stage "$D" 1.3.0; touch "$D/state/new-unhealthy"
KILL_TAG=1.3.0 NT=1.3.0 run "$D" --verify-install 1.3.0
killed_tag="$(tag_of "$D")"
NT=1.3.0 run "$D" --rollback
[ "$killed_tag" = 1.3.0 ] && [ -f "$D/.rst-update/attempt.env" ] && [ "$rc" != 0 ] && [ "$(tag_of "$D")" = 1.3.0 ] \
  && echo "$out" | grep -q -- '--recover' \
  && ok "interrupted attempt: --rollback refuses (would jump two versions with the wrong baseline) and points to --recover" \
  || bad "rollback after interrupt ($killed_tag | $out)"

NT=1.3.0 run "$D" --recover
st="$(status_of "$D")"
[ "$rc" != 0 ] && [ "$(tag_of "$D")" = 1.2.0 ] && echo "$st" | grep -q '"state":"rolled_back"' \
  && echo "$st" | grep -q '"version":"1.3.0"' && echo "$st" | grep -q '"from_version":"1.2.0"' \
  && [ ! -f "$D/.rst-update/attempt.env" ] && [ ! -d "$D/.rst-update/lock" ] && grep -qx 'start pg-backup' "$D/state/calls" \
  && grep -q '"installed_version":"1.2.0"' "$D/.rst-update/installed.json" \
  && ok "--recover: new version unhealthy, no new migrations → back to 1.2.0 through the health gate, stale lock cleared, backup restarted" \
  || bad "recover rollback ($st | $out)"

NT=1.3.0 run "$D" --rollback
[ "$rc" != 0 ] && [ "$(tag_of "$D")" = 1.2.0 ] && echo "$out" | grep -q '不能只换回旧镜像' \
  && ok "after --recover, --rollback still protects 1.2.0's migration against going back to 1.1.2" || bad "rollback after recover ($out)"

D="$T/recover-healthy"; setup "$D"
run "$D"
stage "$D" 1.3.0
KILL_TAG=1.3.0 NT=1.3.0 run "$D" --verify-install 1.3.0
NT=1.3.0 run "$D" --recover
[ "$rc" = 0 ] && [ "$(tag_of "$D")" = 1.3.0 ] && echo "$(status_of "$D")" | grep -q '"state":"healthy"' \
  && grep -q '"installed_version":"1.3.0","previous":"1.2.0"' "$D/.rst-update/installed.json" && [ ! -f "$D/.rst-update/attempt.env" ] \
  && ok "--recover: interrupted but the new version is healthy → recorded as installed" || bad "recover healthy ($out)"

D="$T/recover-migrated"; setup "$D"
run "$D"
stage "$D" 1.3.0; echo 20991231000002_v13 > "$D/state/migrate"; touch "$D/state/new-unhealthy"
KILL_TAG=1.3.0 NT=1.3.0 run "$D" --verify-install 1.3.0
NT=1.3.0 run "$D" --recover
[ "$rc" != 0 ] && [ "$(tag_of "$D")" = 1.3.0 ] && echo "$(status_of "$D")" | grep -q '"state":"failed"' \
  && echo "$(status_of "$D")" | grep -q '20991231000002_v13' && echo "$out" | grep -q '还原升级前的数据库备份' \
  && ok "--recover: unhealthy and migrated → does not roll back, gives forward-fix / restore guidance" || bad "recover migrated ($out)"

D="$T/recover-nothing"; setup "$D"
run "$D" --recover
[ "$rc" != 0 ] && [ "$(tag_of "$D")" = 1.1.2 ] && echo "$(status_of "$D")" | grep -q '站点没有改动' \
  && ok "--recover with no unfinished attempt: says nothing was changed" || bad "recover nothing ($out)"

D="$T/rollback-twice"; setup "$D"
run "$D"; run "$D" --rollback; run "$D" --rollback
[ "$rc" != 0 ] && [ "$(tag_of "$D")" = 1.1.2 ] && echo "$out" | grep -q '无可回滚' \
  && ok "--rollback twice: second one refuses instead of switching to an empty tag" || bad "rollback twice ($out)"

# ── 回滚也要过健康门禁(评审 L4)──────────────────────────────────────────────
D="$T/revert-unhealthy"; setup "$D"; touch "$D/state/new-unhealthy" "$D/state/old-unhealthy"
run "$D" --verify-install 1.2.0
st="$(status_of "$D")"
[ "$rc" != 0 ] && [ "$(tag_of "$D")" = 1.1.2 ] && echo "$st" | grep -q '"state":"failed"' && echo "$st" | grep -q '也没通过健康检查' \
  && grep -q '"revert_healthy":"no"' "$D/.rst-update/failed.json" \
  && ok "rollback that is itself unhealthy → status failed with guidance, not rolled_back" || bad "revert unhealthy ($st)"

# ── 手动路径也更新后台状态(评审 L5)──────────────────────────────────────────
D="$T/manual-status"; setup "$D"
printf '{"state":"failed","version":"1.2.0","message":"old one-click failure"}\n' > "$D/state/x"; mkdir -p "$D/.rst-update"
cp "$D/state/x" "$D/.rst-update/install-status.json"
run "$D"
st="$(status_of "$D")"
[ "$rc" = 0 ] && echo "$st" | grep -q '"state":"healthy"' && echo "$st" | grep -q '"requested_by":"host"' \
  && ok "manual install success overwrites the stale one-click failure in install-status.json" || bad "manual status ($st)"
D="$T/manual-status-fail"; setup "$D"; touch "$D/state/new-unhealthy"
run "$D"
[ "$rc" != 0 ] && echo "$(status_of "$D")" | grep -q '"state":"rolled_back"' \
  && ok "manual install failure is reflected in install-status.json too" || bad "manual status fail ($out)"

# ── 复核失败的提示(评审 M2)──────────────────────────────────────────────────
D="$T/vi-tampered"; setup "$D"; touch "$D/state/verify-fail"
run "$D" --verify-install 1.2.0
st="$(status_of "$D")"
[ "$rc" != 0 ] && echo "$st" | grep -q '可能被篡改' && echo "$st" | grep -q '不要用 rst-update.sh 手动安装' \
  && ! echo "$st" | grep -q '请在宿主手动执行' \
  && ok "signature/sha failure: says it may be tampered, do NOT install manually, delete staging and re-download" || bad "tamper msg ($st)"
D="$T/vi-missing"; setup "$D"; touch "$D/state/verify-missing"
run "$D" --verify-install 1.2.0
st="$(status_of "$D")"
[ "$rc" != 0 ] && echo "$st" | grep -q '不含 verify-release' && echo "$st" | grep -q '手动执行 rst-update.sh' \
  && ok "running image without verify-release: only then suggests the manual path" || bad "missing msg ($st)"

# ── 磁盘余量按两份镜像算(评审 R3)────────────────────────────────────────────
D="$T/space-2x"; setup "$D"; stage "$D" 1.2.0 1048576
DF_BIN="$BIN/df" FAKE_DF_KB=1500 run "$D" --verify-install 1.2.0
r1="$rc"; s1="$(status_of "$D")"
DF_BIN="$BIN/df" FAKE_DF_KB=2100 run "$D" --verify-install 1.2.0
[ "$r1" != 0 ] && echo "$s1" | grep -q '磁盘余量不足' && [ "$rc" = 0 ] && [ "$(tag_of "$D")" = 1.2.0 ] \
  && ok "disk check counts the image twice (copy + docker load): 1.5 MB free refused, 2.1 MB free accepted for a 1 MB image" \
  || bad "space 2x ($s1 | $out)"

# ── 回滚前先停 app 再做最后一次迁移检查(第三轮 M1)─────────────────────────────
D="$T/late-migration"; setup "$D"; touch "$D/state/new-unhealthy" "$D/state/migrate-on-stop"
run "$D" --verify-install 1.2.0
st="$(status_of "$D")"
[ "$rc" != 0 ] && [ "$(tag_of "$D")" = 1.2.0 ] && ! grep -q 'up 1.1.2' "$D/state/calls" \
  && grep -qx 'stop app' "$D/state/calls" && grep -qx 'start app' "$D/state/calls" \
  && echo "$st" | grep -q '"state":"failed"' && echo "$out" | grep -q '20991231000003_late' \
  && ok "install: migration that lands between the health failure and the switch-back is caught (stop app, re-check, start it again, no rollback)" \
  || bad "late migration install ($st | $out)"

D="$T/late-migration-recover"; setup "$D"
run "$D"; stage "$D" 1.3.0; touch "$D/state/new-unhealthy"
KILL_TAG=1.3.0 NT=1.3.0 run "$D" --verify-install 1.3.0
touch "$D/state/migrate-on-stop"
NT=1.3.0 run "$D" --recover
[ "$rc" != 0 ] && [ "$(tag_of "$D")" = 1.3.0 ] && grep -qx 'start app' "$D/state/calls" && [ -f "$D/.rst-update/attempt.env" ] \
  && echo "$(status_of "$D")" | grep -q '20991231000003_late' \
  && ok "--recover: same race (crash-looping new app migrates at the last moment) → not rolled back" || bad "late migration recover ($out)"

D="$T/stop-fails"; setup "$D"; touch "$D/state/new-unhealthy" "$D/state/stop-fails"
run "$D" --verify-install 1.2.0
st="$(status_of "$D")"
[ "$rc" != 0 ] && [ "$(tag_of "$D")" = 1.2.0 ] && ! grep -q 'up 1.1.2' "$D/state/calls" \
  && echo "$st" | grep -q '"state":"failed"' && echo "$st" | grep -q '无法确认数据库迁移状态' \
  && grep -q '"schema_migrated":"unknown"' "$D/.rst-update/failed.json" \
  && ok "install: app cannot be stopped before the final check → the check is not trusted, no rollback, failed" \
  || bad "stop fails install ($st | $out)"

D="$T/stop-fails-recover"; setup "$D"
run "$D"; stage "$D" 1.3.0; touch "$D/state/new-unhealthy"
KILL_TAG=1.3.0 NT=1.3.0 run "$D" --verify-install 1.3.0
touch "$D/state/stop-fails"
NT=1.3.0 run "$D" --recover
[ "$rc" != 0 ] && [ "$(tag_of "$D")" = 1.3.0 ] && [ -f "$D/.rst-update/attempt.env" ] \
  && echo "$(status_of "$D")" | grep -q '无法确认数据库迁移状态' \
  && ok "--recover: app cannot be stopped → no rollback, record kept" || bad "stop fails recover ($out)"

# 第四轮 N1:迁移基线文件缺失 = 无法确认,不能当成「没有新迁移」去回滚
D="$T/pending-missing"; setup "$D"; touch "$D/state/new-unhealthy" "$D/state/drop-pending"
run "$D" --verify-install 1.2.0
st="$(status_of "$D")"
[ "$rc" != 0 ] && [ "$(tag_of "$D")" = 1.2.0 ] && ! grep -q 'up 1.1.2' "$D/state/calls" \
  && echo "$st" | grep -q '"state":"failed"' && grep -q '"schema_migrated":"unknown"' "$D/.rst-update/failed.json" \
  && ok "migration baseline missing at health failure → treated as unknown, no rollback" || bad "pending missing ($st | $out)"

D="$T/pending-missing-recover"; setup "$D"
run "$D"; stage "$D" 1.3.0; touch "$D/state/new-unhealthy"
KILL_TAG=1.3.0 NT=1.3.0 run "$D" --verify-install 1.3.0
rm -f "$D/.rst-update/migrations-pending.txt"
NT=1.3.0 run "$D" --recover
[ "$rc" != 0 ] && [ "$(tag_of "$D")" = 1.3.0 ] && echo "$(status_of "$D")" | grep -q '无法确认数据库迁移状态' \
  && ok "--recover with the baseline missing → no rollback" || bad "pending missing recover ($out)"

# 第四轮 N1:install.sh 遇在线更新的锁就停下(执行 install.sh 里那一段)
lockcheck="$(sed -n '/^if \[ -d "\$DIR\/.rst-update\/lock" \]/,/^fi$/p' "$HERE/install.sh")"
D="$T/install-lock"; mkdir -p "$D/.rst-update/lock"
lout="$( (DIR="$D"; fail() { echo "FAIL-CALLED: $*"; exit 1; }; eval "$lockcheck"; echo passed) 2>&1 )"
D2="$T/install-nolock"; mkdir -p "$D2"
lout2="$( (DIR="$D2"; fail() { echo "FAIL-CALLED: $*"; exit 1; }; eval "$lockcheck"; echo passed) 2>&1 )"
[ -n "$lockcheck" ] && echo "$lout" | grep -q 'FAIL-CALLED: an online update is running' && ! echo "$lout" | grep -q passed \
  && [ "$lout2" = passed ] \
  && ok "install.sh stops before touching anything while an online-update lock exists" || bad "install lock ($lout | $lout2)"

# ── attempt.env 残留不会永久堵死安装(第三轮 M2)───────────────────────────────
# 迁移后失败保留了尝试记录,运维重跑新包 install.sh 修好了站点(APP_IMAGE_TAG 变成第三个版本)
D="$T/stale-attempt"; setup "$D"
run "$D"; stage "$D" 1.3.0; echo 20991231000002_v13 > "$D/state/migrate"; touch "$D/state/new-unhealthy"
NT=1.3.0 run "$D" --verify-install 1.3.0
had_attempt=no; [ -f "$D/.rst-update/attempt.env" ] && had_attempt=yes
sed -i 's/^APP_IMAGE_TAG=.*/APP_IMAGE_TAG=1.4.0/' "$D/.env"
NT=1.3.0 run "$D" --recover
st="$(status_of "$D")"
[ "$had_attempt" = yes ] && [ "$rc" = 0 ] && [ ! -f "$D/.rst-update/attempt.env" ] && echo "$st" | grep -q '"state":"healthy"' \
  && echo "$st" | grep -q '以当前版本为准' && grep -q '"installed_version":"1.4.0","previous":""' "$D/.rst-update/installed.json" \
  && [ ! -f "$D/.rst-update/migrations-before.txt" ] \
  && ok "--recover: .env is a third version and it is healthy → that version wins, stale attempt dropped, no rollback offered" \
  || bad "stale attempt healthy ($had_attempt | $st | $out)"
rm -f "$D/state/migrate" "$D/state/new-unhealthy"; stage "$D" 1.5.0
NT=1.5.0 run "$D"
[ "$rc" = 0 ] && [ "$(tag_of "$D")" = 1.5.0 ] && grep -q '"installed_version":"1.5.0","previous":"1.4.0"' "$D/.rst-update/installed.json" \
  && ok "…and the next install goes through normally" || bad "install after stale attempt ($out)"

D="$T/stale-attempt-unhealthy"; setup "$D"
run "$D"; stage "$D" 1.3.0; echo 20991231000002_v13 > "$D/state/migrate"; touch "$D/state/new-unhealthy"
NT=1.3.0 run "$D" --verify-install 1.3.0
sed -i 's/^APP_IMAGE_TAG=.*/APP_IMAGE_TAG=1.4.0/' "$D/.env"; touch "$D/state/old-unhealthy"
NT=1.3.0 run "$D" --recover
[ "$rc" != 0 ] && [ -f "$D/.rst-update/attempt.env" ] && echo "$out" | grep -q 'attempt.env' && echo "$out" | grep -q '确认当前版本正常' \
  && ok "--recover: third version but unhealthy → keeps the record and says when attempt.env may be deleted" || bad "stale attempt unhealthy ($out)"

# install.sh 整套重装时清掉在线更新的残留记录(第三轮 M2):直接执行 install.sh 里的那一段
D="$T/reinstall-reset"; setup "$D"
run "$D"; stage "$D" 1.3.0; echo 20991231000002_v13 > "$D/state/migrate"; touch "$D/state/new-unhealthy"
NT=1.3.0 run "$D" --verify-install 1.3.0
snippet="$(sed -n '/^# 整套重装后/,/> \.rst-update\/installed\.json$/p' "$HERE/install.sh")"
(cd "$D" && VERSION=1.4.0 && eval "$snippet")
sed -i 's/^APP_IMAGE_TAG=.*/APP_IMAGE_TAG=1.4.0/' "$D/.env"
rm -f "$D/state/migrate" "$D/state/new-unhealthy"; stage "$D" 1.5.0
NT=1.5.0 run "$D"
[ -n "$snippet" ] && [ "$rc" = 0 ] && [ "$(tag_of "$D")" = 1.5.0 ] \
  && grep -q '"installed_version":"1.5.0","previous":"1.4.0"' "$D/.rst-update/installed.json" \
  && ok "install.sh reinstall clears the stale attempt/baseline, records its version, next online install works" \
  || bad "reinstall reset ($out)"

# ── 「向前修复」不被自己的门禁挡住(第三轮 M3)─────────────────────────────────
D="$T/forward-fix"; setup "$D"
run "$D"; stage "$D" 1.3.0; echo 20991231000002_v13 > "$D/state/migrate"; touch "$D/state/new-unhealthy"
NT=1.3.0 run "$D" --verify-install 1.3.0
guidance="$out"
rm -f "$D/state/migrate" "$D/state/new-unhealthy"; stage "$D" 1.3.1
NT=1.3.1 run "$D" --verify-install 1.3.1
[ "$rc" = 0 ] && [ "$(tag_of "$D")" = 1.3.1 ] && [ ! -f "$D/.rst-update/attempt.env" ] \
  && grep -q '"installed_version":"1.3.1","previous":"1.3.0"' "$D/.rst-update/installed.json" \
  && echo "$out" | grep -q '向前修复' && echo "$guidance" | grep -q '不必先 --recover' \
  && ok "migrated + unhealthy 1.3.0: installing the fix 1.3.1 is allowed straight away and becomes 1.3.0 → 1.3.1" \
  || bad "forward fix ($out)"
NT=1.3.1 run "$D" --rollback
[ "$rc" = 0 ] && [ "$(tag_of "$D")" = 1.3.0 ] \
  && ok "…and its baseline is 1.3.0's migrations, so rolling 1.3.1 back to 1.3.0 is allowed" || bad "rollback after forward fix ($out)"

D="$T/no-forward-fix"; setup "$D"
run "$D"; stage "$D" 1.3.0; touch "$D/state/new-unhealthy"
KILL_TAG=1.3.0 NT=1.3.0 run "$D" --verify-install 1.3.0
rm -f "$D/state/new-unhealthy"; stage "$D" 1.3.1
NT=1.3.1 run "$D" --verify-install 1.3.1
[ "$rc" != 0 ] && [ "$(tag_of "$D")" = 1.3.0 ] && echo "$(status_of "$D")" | grep -q -- '--recover' \
  && ok "unfinished attempt WITHOUT new migrations still requires --recover first (it can go back)" || bad "no forward fix ($out)"

# ── 符号链接:root 绝不在 app 可写的 RELEASE_DIR 里写东西 ─────────────────────
# Git Bash 的 ln -s 默认是拷贝:只有在 Linux(或开了原生链接)上才能真跑;在 Linux 上造不出链接算失败。
D="$T/symlink"; setup "$D"
echo secret > "$T/victim"
ln -s "$T/victim" "$D/probe-link" 2>/dev/null
if [ -L "$D/probe-link" ]; then
  rm "$D/probe-link"
  R="$D/data/release"
  for n in installed.json failed.json rollback.env migrations-before.txt install-status.json \
           .installed.json.AAAAAA .failed.json.AAAAAA .rollback.env.AAAAAA .migrations-before.txt.AAAAAA; do
    ln -s "$T/victim" "$R/$n"
  done
  before_ls="$(ls -A "$R" | sort)"
  touch "$D/state/new-unhealthy"            # 健康失败、未迁移 → 回滚路径,所有记录文件都会写
  run "$D"
  [ "$rc" != 0 ] && [ "$(cat "$T/victim")" = secret ] && [ "$(ls -A "$R" | sort)" = "$before_ls" ] \
    && grep -q '"reverted_to":"1.1.2"' "$D/.rst-update/failed.json" && [ ! -f "$D/.rst-update/rollback.env" ] \
    && ok "manual path: planted links (incl. .xxx.* temp names) in RELEASE_DIR are never written through or replaced" \
    || bad "symlink manual ($(cat "$T/victim") | $out)"

  rm "$D/state/new-unhealthy"; touch "$D/state/migrate"
  run "$D" --verify-install 1.2.0
  [ "$rc" = 0 ] && [ "$(cat "$T/victim")" = secret ] && [ "$(ls -A "$R" | sort)" = "$before_ls" ] \
    && ok "--verify-install: same planted links, still nothing written into RELEASE_DIR" || bad "symlink verify ($(cat "$T/victim") | $out)"

  D="$T/symlink-staged"; setup "$D"
  img="$(printf 'image' | sha256sum | cut -d' ' -f1)"
  rm "$D/data/release/staging/$img"; ln -s "$T/victim" "$D/data/release/staging/$img"
  run "$D" --verify-install 1.2.0
  [ "$rc" != 0 ] && [ ! -f "$D/state/docker" ] && echo "$(status_of "$D")" | grep -q '不是普通文件' \
    && ok "--verify-install: symlinked staging artifact is refused (dd nofollow)" || bad "staged symlink ($out)"

  # 评审 R4:data/release 或 staging 被换成指向别处的链接(同内容也不行):按字面路径核对,拒绝
  for which in release staging; do
    D="$T/symlink-dir-$which"; setup "$D"
    if [ "$which" = release ]; then
      mv "$D/data/release" "$D/data/release-real"; ln -s "$D/data/release-real" "$D/data/release"
    else
      mv "$D/data/release/staging" "$D/data/staging-real"; ln -s "$D/data/staging-real" "$D/data/release/staging"
    fi
    run "$D" --verify-install 1.2.0
    [ "$rc" != 0 ] && ! grep -q '^run' "$D/state/docker" 2>/dev/null && echo "$(status_of "$D")" | grep -q '路径上有符号链接' \
      && ok "--verify-install: $which directory replaced by a symlink → refused before verifying" || bad "symlinked $which dir ($out)"
  done

  if command -v mkfifo >/dev/null; then
    D="$T/fifo-staged"; setup "$D"
    rm "$D/data/release/staging/manifest.token"; mkfifo "$D/data/release/staging/manifest.token"
    run "$D" --verify-install 1.2.0
    [ "$rc" != 0 ] && [ ! -f "$D/state/docker" ] && echo "$(status_of "$D")" | grep -q '不是普通文件' \
      && ok "--verify-install: FIFO in staging does not hang, refused" || bad "fifo ($out)"
  fi
elif [ "$(uname -s)" = Linux ]; then
  bad "symlink cases must run on Linux but ln -s did not create a link"
else
  echo "SKIP: symlinks not supported here (ln -s copies) — run in a Linux container"
fi

echo "---"
echo "PASS=$PASS FAIL=$FAIL"
[ "$FAIL" = 0 ]
