#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
# install.sh 下载源与校验的测试（--download-only；不用 docker、不联网）。
# 国内镜像与 GitHub 都用本地 file:// 目录假装；真 GitHub 用一个死代理弄成不可达，
# 这样自动换源的路径不碰互联网也能跑到。
# 运行：bash scripts/test-install.sh
# shellcheck disable=SC2015  # ok() 永远成功，A && ok || bad 在这里就是 if-else
set -uo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
SCRIPT="$HERE/install.sh"
PASS=0; FAIL=0
ok()  { echo "PASS: $1"; PASS=$((PASS+1)); }
bad() { echo "FAIL: $1"; FAIL=$((FAIL+1)); }

T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
url() { local r; r="$(cd "$1" && (pwd -W 2>/dev/null || pwd))"; echo "file:///${r#/}"; }  # Git Bash 的 curl 要 D:/...

# mk <dir> <version> [sha: ok (默认) | bad]
mk() {
  local d="$1" v="$2" a="SignalDesk-$2.tar.gz"
  mkdir -p "$d"; echo "bundle $v" > "$d/$a"
  (cd "$d" && sha256sum "$a" > "$a.sha256")
  [ "${3:-ok}" = bad ] && echo "tampered" >> "$d/$a"
  return 0
}

# 假 COS：signaldesk/<version>/<file> + latest/VERSION
C="$T/cos/signaldesk"
mk "$C/1.0.0" 1.0.0; mk "$C/1.0.1" 1.0.1; mk "$C/2.0.0" 2.0.0 bad
mkdir -p "$C/latest"; echo 1.0.1 > "$C/latest/VERSION"
COS="$(url "$T/cos")"
# 假 GitHub：releases/download/v<version>/<file>（file:// 没有 /latest 重定向，所以 GitHub 侧只测钉版本）
G="$T/gh/download"
mk "$G/v1.0.0" 1.0.0; mk "$G/v1.0.2" 1.0.2
GH=(env SIGNALDESK_GITHUB_BASE="$(url "$T/gh")")
DEAD=(env https_proxy=http://127.0.0.1:9 HTTPS_PROXY=http://127.0.0.1:9)

run() {  # workdir, args... -> $out / $rc
  local w="$1"; shift; mkdir -p "$w"
  out="$(cd "$w" && "$@" 2>&1)"; rc=$?
}
none_in() { ! ls "$1"/*.tar.gz >/dev/null 2>&1; }

run "$T/w1" env SIGNALDESK_COS_BASE="$COS" bash "$SCRIPT" --mirror cn --download-only
[ "$rc" = 0 ] && [ -f "$T/w1/SignalDesk-1.0.1.tar.gz" ] && echo "$out" | grep -q 'sha256 OK' \
  && ok "--mirror cn reads latest/VERSION from the mirror, sha256 verified" || bad "--mirror cn ($out)"

run "$T/w2" env SIGNALDESK_COS_BASE="$COS" SIGNALDESK_MIRROR=cn bash "$SCRIPT" --version v1.0.0 --download-only
[ "$rc" = 0 ] && [ -f "$T/w2/SignalDesk-1.0.0.tar.gz" ] \
  && ok "SIGNALDESK_MIRROR=cn + --version picks that version" || bad "--version via mirror ($out)"

run "$T/w3" "${DEAD[@]}" SIGNALDESK_COS_BASE="$COS" bash "$SCRIPT" --download-only
[ "$rc" = 0 ] && [ -f "$T/w3/SignalDesk-1.0.1.tar.gz" ] && echo "$out" | grep -q 'download from github failed' \
  && ok "GitHub unreachable -> falls back to the mirror" || bad "fallback ($out)"

run "$T/w4" "${DEAD[@]}" SIGNALDESK_COS_BASE="$COS" bash "$SCRIPT" --mirror github --download-only
[ "$rc" != 0 ] && none_in "$T/w4" \
  && ok "--mirror github never uses the mirror" || bad "--mirror github ($out)"

run "$T/w5" "${DEAD[@]}" env -u SIGNALDESK_COS_BASE bash "$SCRIPT" --download-only
[ "$rc" != 0 ] && echo "$out" | grep -q '国内镜像尚未配置' \
  && ok "placeholder mirror is skipped with a message" || bad "placeholder ($out)"

run "$T/w6" bash "$SCRIPT" --mirror nope --download-only
[ "$rc" != 0 ] && echo "$out" | grep -q 'must be github or cn' \
  && ok "rejects an unknown --mirror" || bad "bad --mirror ($out)"

run "$T/l1" bash "$SCRIPT" --lang fr --download-only
[ "$rc" != 0 ] && echo "$out" | grep -q 'must be zh or en' \
  && ok "rejects an unknown --lang" || bad "bad --lang ($out)"

run "$T/l2" bash "$SCRIPT" --timezone 'Mars/Base; rm' --download-only
[ "$rc" != 0 ] && echo "$out" | grep -q 'unknown --timezone' \
  && ok "rejects a malformed --timezone" || bad "bad --timezone ($out)"

# 首次安装写 .env：--lang en 落成 DEFAULT_LOCALE=en；不指定就不写；已有 .env 时不改语言（只取写 .env 的那一段来跑）
env_of() { ( set -e; cd "$1"; SITE_LANG="$2"; SITE_TZ="${3:-}"; DIR="$1"; host_timezone() { printf Europe/Berlin; }; say() { echo "$*"; }
  eval "$(sed -n '/^rand() {/,/^if grep -q .^APP_IMAGE_TAG/p' "$SCRIPT" | sed '$d')" ) 2>&1; }
for d in en none tz; do mkdir -p "$T/env-$d"; cp "$HERE/../deploy/bundle/.env.example" "$T/env-$d/"; done
env_of "$T/env-en" en >/dev/null; env_of "$T/env-none" "" >/dev/null; env_of "$T/env-tz" en America/New_York >/dev/null
[ "$(grep -c '^DEFAULT_LOCALE=en$' "$T/env-en/.env")" = 1 ] && ! grep -q '^DEFAULT_LOCALE=' "$T/env-none/.env" \
  && grep -q '^SEED_ON_BOOT=1$' "$T/env-none/.env" \
  && ok "--lang en is written to a new .env, and nothing is written without it" || bad "--lang in .env"
tz_in() { sed -n 's/^DEFAULT_TIMEZONE=//p' "$T/env-$1/.env"; }
[ "$(tz_in en)" = Europe/Berlin ] && [ -z "$(tz_in none)" ] && [ "$(tz_in tz)" = America/New_York ] \
  && ok "--lang en takes the host time zone, --timezone wins, nothing is written without them" || bad "timezone ($(tz_in en)|$(tz_in none)|$(tz_in tz))"
keep="$(env_of "$T/env-en" zh)"
grep -q '^DEFAULT_LOCALE=en$' "$T/env-en/.env" && echo "$keep" | grep -q 'first install' \
  && ok "--lang on an existing install is ignored with a message" || bad "--lang on upgrade ($keep)"

run "$T/w7" bash "$SCRIPT" --version 1.x --download-only
[ "$rc" != 0 ] && echo "$out" | grep -q 'bad --version' \
  && ok "rejects a malformed --version" || bad "bad --version ($out)"

run "$T/g1" "${GH[@]}" bash "$SCRIPT" --mirror github --version 1.0.2 --download-only
[ "$rc" = 0 ] && [ -f "$T/g1/SignalDesk-1.0.2.tar.gz" ] && [ -f "$T/g1/SignalDesk-1.0.2.tar.gz.sha256" ] \
  && ok "GitHub: pinned version downloads with its .sha256" || bad "github pinned ($out)"

run "$T/g2" "${GH[@]}" SIGNALDESK_COS_BASE="$COS" bash "$SCRIPT" --version 1.0.1 --download-only
[ "$rc" = 0 ] && [ -f "$T/g2/SignalDesk-1.0.1.tar.gz" ] && echo "$out" | grep -q 'download from github failed' \
  && ok "version missing on GitHub -> taken from the mirror" || bad "github miss -> cn ($out)"

run "$T/s1" env SIGNALDESK_COS_BASE="$COS" bash "$SCRIPT" --mirror cn --version 2.0.0 --download-only
[ "$rc" != 0 ] && none_in "$T/s1" && echo "$out" | grep -q 'failed its sha256 check' \
  && ok "archive not matching its .sha256 is refused and deleted" || bad "sha mismatch ($out)"

# 本地交付包：校验不过、缺 .sha256、文件名不对都在动手前停下（Linux 与 root 检查在它前面，这里只取这一段来跑）
bundle_check() { ( set -e; STEM=SignalDesk; BUNDLE="$1"; say() { echo "$*"; }; fail() { echo "ERROR: $*"; exit 1; }
  eval "$(sed -n '/^if \[ -n "\$BUNDLE" \]; then$/,/^fi$/p' "$SCRIPT")"; echo "version=$VERSION" ) 2>&1 || true; }
mkdir -p "$T/b"; cp "$C/1.0.1/"* "$C/2.0.0/"* "$T/b/"; cp "$T/b/SignalDesk-1.0.1.tar.gz" "$T/b/SignalDesk-1.0.9.tar.gz"; cp "$T/b/SignalDesk-1.0.1.tar.gz" "$T/b/other.tar.gz"
bundle_check "$T/b/SignalDesk-1.0.1.tar.gz" | grep -q '^version=1.0.1$' \
  && ok "--bundle: verified, version taken from the file name" || bad "--bundle good"
bundle_check "$T/b/SignalDesk-2.0.0.tar.gz" | grep -q 'failed its sha256' && bundle_check "$T/b/SignalDesk-1.0.9.tar.gz" | grep -q 'missing ' \
  && bundle_check "$T/b/other.tar.gz" | grep -q 'must be named' \
  && ok "--bundle: bad checksum, missing .sha256 and wrong name are refused" || bad "--bundle refusals"

# 升级前列出的说明：只取 (from, to] 的英文部分，「Before you upgrade」与其余分开
eval "$(sed -n '/^release_notes()/,/^}/p' "$SCRIPT")"
cat > "$T/notes.md" <<'MD'
## 1.10.0 — 2027-01-03
Ten.
### Before you upgrade
- back up ten
### Fixes
- fix ten
<!-- zh -->
### 升级前请注意
- 中文
---
## 1.9.0 — 2027-01-02
### New
- new nine
---
## 1.8.0 — 2027-01-01
### Before you upgrade
- old eight
MD
att="$(release_notes "$T/notes.md" 1.8.0 1.10.0 attention)"; rest="$(release_notes "$T/notes.md" 1.8.0 1.10.0 rest)"
[ "$att" = "$(printf '[1.10.0]\n  - back up ten')" ] \
  && ok "upgrade notes: attention part of the skipped versions only" || bad "attention ($att)"
[ "$rest" = "$(printf '[1.10.0]\n  Ten.\n  ### Fixes\n  - fix ten\n[1.9.0]\n  ### New\n  - new nine')" ] \
  && ok "upgrade notes: every skipped version listed, newest first" || bad "rest ($rest)"

# 升级起点：平时取 .env；上次装同一版失败过（.env 已是新版本号）就取失败记录里的起点；重装同一版不算升级
prev_of() { ( VERSION="$1"; DIR="$2"; eval "$(sed -n '/^is_version()/,/^if ! is_version/p' "$SCRIPT")"; echo "[$PREV_VERSION]" ); }
D="$T/up"; mkdir -p "$D/.rst-update"
echo 'APP_IMAGE_TAG=1.3.2' > "$D/.env"; a="$(prev_of 1.4.0 "$D")"
echo 'APP_IMAGE_TAG=1.4.0' > "$D/.env"; b="$(prev_of 1.4.0 "$D")"
st() { printf '{"state":"%s","version":"1.4.0","from_version":"1.3.2","requested_by":"installer","started_at":"x"}\n' "$1" > "$D/.rst-update/install-status.json"; }
st failed; c="$(prev_of 1.4.0 "$D")"; st healthy; d="$(prev_of 1.4.0 "$D")"
[ "$a$b$c$d" = "[1.3.2][][1.3.2][]" ] \
  && ok "upgrade start version: .env, or the failed attempt when retrying the same version" || bad "start version ($a$b$c$d)"

echo "---"; echo "PASS=$PASS FAIL=$FAIL"
[ "$FAIL" = 0 ]
