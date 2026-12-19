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

echo "---"; echo "PASS=$PASS FAIL=$FAIL"
[ "$FAIL" = 0 ]
