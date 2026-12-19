# SPDX-License-Identifier: AGPL-3.0-only
# SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
"""
Splunk 自定义告警动作：把搜索结果发到 SignalDesk 的 POST /api/alerts/webhook/splunk。

why 不用 Splunk 自带的 Webhook 动作：它只能填 URL、发不了请求头，而 SignalDesk 的接入
凭据只认 Authorization 头（URL 里带 Key 会进代理日志与 Referer，已刻意下线）。

报文与 Splunk 自带 Webhook 同形 { sid, search_name, app, owner, results_link, result }，
SignalDesk 的 SPLUNK 解析分支两种来源都认。ES 关联搜索触发时额外带顶层 security_domain
（取自关联搜索配置，见 es_security_domain），旧版 SignalDesk 会忽略它。只用标准库，不带任何第三方依赖。
"""
import csv
import gzip
import json
import ssl
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

APP = "signaldesk_alert"
# 凭据库里的位置：realm=signaldesk, username=api_key
CRED_REALM = "signaldesk"
CRED_USER = "api_key"
INGEST_PATH = "/api/alerts/webhook/splunk"
# 500 多是确定性错误（重试也一样），只重试限流与网关类的瞬时失败
RETRY_STATUS = {429, 502, 503, 504}

# csv 模块默认单字段上限 128KB，_raw 很长的事件会直接抛错
csv.field_size_limit(sys.maxsize)


def log(level, msg):
    # Splunk 把告警脚本的 stderr 记进 splunkd.log（component=sendmodalert）
    print("%s %s" % (level, msg), file=sys.stderr, flush=True)


def splunk_get(payload, path, query=None):
    q = {"output_mode": "json"}
    q.update(query or {})
    url = payload["server_uri"] + path + "?" + urllib.parse.urlencode(q)
    req = urllib.request.Request(url, headers={"Authorization": "Splunk " + payload["session_key"]})
    # 本机 splunkd 的管理口默认是自签证书
    ctx = ssl._create_unverified_context()
    with urllib.request.urlopen(req, context=ctx, timeout=15) as resp:
        return json.loads(resp.read().decode("utf-8"))


def read_api_key(payload):
    name = urllib.parse.quote("%s:%s:" % (CRED_REALM, CRED_USER), safe="")
    try:
        data = splunk_get(payload, "/servicesNS/nobody/%s/storage/passwords/%s" % (APP, name))
    except urllib.error.HTTPError as e:
        if e.code in (403, 404):
            # 403：告警所属用户缺 list_storage_passwords 权限；404：还没在设置页填 Key
            raise ActionError(
                "cannot read the SignalDesk API key (HTTP %d). Fill it in on the app setup page, "
                "and make sure the alert owner has the list_storage_passwords capability." % e.code
            )
        raise
    return data["entry"][0]["content"]["clear_password"]


def read_saved_search(payload):
    """触发本次动作的已保存搜索的配置；不是已保存的搜索（| sendalert、ES 对 notable 手动执行响应动作）时为 None。"""
    name = payload.get("search_name") or ""
    if not name:
        return None
    quoted = urllib.parse.quote(name, safe="")
    # 先按触发它的 app 查：不同 app 里可能有同名搜索，-/- 下 entry[0] 未必是触发的那条；
    # 查不到（app 为空、权限、共享范围）再回退全局查找
    namespaces = []
    app = payload.get("app") or ""
    if app:
        namespaces.append(urllib.parse.quote(app, safe=""))
    namespaces.append("-")
    for ns in namespaces:
        try:
            data = splunk_get(payload, "/servicesNS/-/%s/saved/searches/%s" % (ns, quoted))
            return data["entry"][0]["content"]
        except Exception:
            # 读不到配置只影响「是否批量」与分类，不能拦住告警发送
            continue
    return None


def is_digest(saved):
    """告警是否「触发一次」（digest）。是：发全部结果行；否：Splunk 每行各调一次，只发 result。"""
    if saved is None:
        # 不是已保存的搜索：按批处理
        return True
    return str(saved.get("alert.digest_mode", "1")) in ("1", "true", "True")


def es_security_domain(saved):
    """ES 关联搜索在 notable 动作参数里配的安全域（access / network / endpoint ...）。

    why 从保存的搜索读：关联搜索的结果行是规则自己的输出，不带 security_domain，
    域只写在关联搜索配置 action.notable.param.security_domain 上；不带过去的话 SignalDesk
    拿不到分类。非 ES 搜索没有这个参数，返回空串、报文里就不出现这个字段。
    """
    value = (saved or {}).get("action.notable.param.security_domain")
    return value.strip() if isinstance(value, str) else ""


def read_results(path, limit):
    rows = []
    with gzip.open(path, "rt", encoding="utf-8", newline="") as f:
        for row in csv.DictReader(f):
            rows.append(clean_row(row))
            if len(rows) >= limit:
                break
    return rows


def clean_row(row):
    out = {}
    for k, v in row.items():
        # __mv_ 是多值字段的编码副本；其余 _ 开头的是 Splunk 内部字段，只留 _time / _raw
        if k is None or k.startswith("__mv_") or (k.startswith("_") and k not in ("_time", "_raw")):
            continue
        if v is None or v == "":
            continue
        # 结果文件里多值字段以换行拼接；拆回数组，SignalDesk 按数组收 src / dest / user
        out[k] = v.split("\n") if "\n" in v and k != "_raw" else v
    return out


def post(url, key, body, verify_tls, timeout):
    data = json.dumps(body).encode("utf-8")
    ctx = None if verify_tls else ssl._create_unverified_context()
    delay = 2
    for attempt in range(1, 4):
        req = urllib.request.Request(
            url,
            data=data,
            method="POST",
            headers={
                "Authorization": "Bearer " + key,
                "Content-Type": "application/json",
                "User-Agent": "signaldesk-splunk-alert/1.1.0",
            },
        )
        try:
            with urllib.request.urlopen(req, context=ctx, timeout=timeout) as resp:
                return json.loads(resp.read().decode("utf-8") or "{}")
        except urllib.error.HTTPError as e:
            detail = e.read().decode("utf-8", "replace")[:300]
            # 4xx（除 429）是配置问题，重试没有意义
            if e.code not in RETRY_STATUS or attempt == 3:
                raise ActionError("SignalDesk returned HTTP %d: %s" % (e.code, detail))
            log("WARN", "HTTP %d, retry %d in %ds" % (e.code, attempt, delay))
        except urllib.error.URLError as e:
            if attempt == 3:
                raise ActionError("cannot reach SignalDesk at %s: %s" % (url, e.reason))
            log("WARN", "%s, retry %d in %ds" % (e.reason, attempt, delay))
        time.sleep(delay)
        delay *= 2


class ActionError(Exception):
    """可预期的失败：只打一行原因，不打堆栈。"""


def main():
    if len(sys.argv) < 2 or sys.argv[1] != "--execute":
        print("FATAL unsupported execution mode (expected --execute)", file=sys.stderr)
        return 1

    payload = json.loads(sys.stdin.read())
    cfg = payload.get("configuration", {})
    base_url = (cfg.get("base_url") or "").strip().rstrip("/")
    if not base_url:
        log("ERROR", "SignalDesk URL is not set. Fill it in on the app setup page.")
        return 3
    url = base_url + INGEST_PATH
    verify_tls = str(cfg.get("verify_tls", "1")) not in ("0", "false", "False")
    timeout = int(cfg.get("timeout") or 15)
    limit = max(1, int(cfg.get("max_results") or 100))

    try:
        key = read_api_key(payload)
        saved = read_saved_search(payload)
        if is_digest(saved) and payload.get("results_file"):
            rows = read_results(payload["results_file"], limit)
        else:
            rows = [clean_row(payload.get("result") or {})]

        envelope = {k: payload.get(k) for k in ("sid", "search_name", "app", "owner", "results_link")}
        # 放在报文顶层、与 result 并列：结果行自己带 security_domain（notable 行）时 SignalDesk 以行为准
        domain = es_security_domain(saved)
        if domain:
            envelope["security_domain"] = domain
        sent = deduped = failed = 0
        for row in rows:
            # 一行失败不拖累其余行：401/网络不通这类每行都会失败，但会各自记一条原因
            try:
                res = post(url, key, dict(envelope, result=row), verify_tls, timeout)
            except ActionError as e:
                failed += 1
                log("ERROR", str(e))
                continue
            sent += 1
            if (res.get("data") or {}).get("deduplicated"):
                deduped += 1
        log("INFO", "sent %d result(s) to SignalDesk (%d merged into existing alerts, %d failed), sid=%s"
            % (sent, deduped, failed, payload.get("sid")))
        return 2 if failed else 0
    except ActionError as e:
        log("ERROR", str(e))
        return 2


if __name__ == "__main__":
    sys.exit(main())
