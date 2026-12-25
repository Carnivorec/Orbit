"""百度贴吧一键批量签到插件（客户端协议：c/s/login 取有效 tbs + getforumlist 全量列表 + msign 批量签 + 2 并发单签与严格回执校验）。"""

from __future__ import annotations

import hashlib
import threading
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from typing import Any

import httpx

from orbit_sdk import TaskContext, TaskResult

META = {
    "id": "tieba",
    "name": "百度贴吧一键签到",
    "version": "1.4.0",
    "description": "纯 HTTP 走贴吧客户端协议：验登录取有效 tbs，拉全量有效关注吧，批量签 + 并发单签兜底与严格回执核验。",
    "needs_browser": False,
    "default_engine": "http",
    "default_cron": "45 6 * * *",
    "interactive_auth": ["cookie"],
    "extra_deps": [],
    "config_schema": [
        {"key": "cookie", "label": "完整百度贴吧 Cookie（含 BDUSS）", "type": "secret", "required": True},
    ],
}

CLIENT_TYPE = "2"
CLIENT_VERSION = "12.52.1.0"
APP_HEADERS = {"User-Agent": f"bdtb for Android {CLIENT_VERSION}"}

URL_LOGIN = "https://c.tieba.baidu.com/c/s/login"
URL_GETFORUMLIST = "https://c.tieba.baidu.com/c/f/forum/getforumlist"
URL_FORUM_LIKE = "https://c.tieba.baidu.com/c/f/forum/like"
URL_MSIGN = "https://c.tieba.baidu.com/c/c/forum/msign"
URL_SIGN = "https://c.tieba.baidu.com/c/c/forum/sign"

ALREADY_CODES = {"160002", "1101", "1102"}
AUTH_EXPIRED_CODES = {"1", "110000"}
RATE_LIMIT_CODES = {"340011", "340008", "110001", "220034"}
TBS_INVALID_CODES = {"320022"}

MAX_WORKERS = 2
TIME_BUDGET_SEC = 195.0


def _extract_bduss(raw_cookie: str) -> str:
    raw = raw_cookie.strip()
    if raw.lower().startswith("cookie:"):
        raw = raw[7:].strip()
    for part in raw.split(";"):
        if "=" in part:
            k, v = part.split("=", 1)
            if k.strip() == "BDUSS":
                return v.strip()
    return ""


def _sign_md5(data: dict[str, str]) -> str:
    raw = "".join(f"{k}={data[k]}" for k in sorted(data.keys())) + "tiebaclient!!!"
    return hashlib.md5(raw.encode("utf-8")).hexdigest().upper()


def _extract_error(resp: dict[str, Any]) -> tuple[str, str]:
    """同时提取外层 error_code 与嵌套 error.errno，避免百度外层返回 0 掩盖真实失败。"""
    top_ec = str(resp.get("error_code") or "").strip()
    err_obj = resp.get("error") if isinstance(resp.get("error"), dict) else {}
    sub_ec = str(err_obj.get("errno") or err_obj.get("err_no") or "").strip()

    if top_ec not in ("", "0"):
        code = top_ec
    elif sub_ec not in ("", "0"):
        code = sub_ec
    else:
        code = "0"

    msg = str(
        resp.get("error_msg")
        or err_obj.get("usermsg")
        or err_obj.get("errmsg")
        or ""
    ).strip()
    return code, msg


def _parse_single_sign_response(resp: dict[str, Any]) -> tuple[str, str, str]:
    """解析 c/c/forum/sign 返回，返回 (status, code, msg)。

    status 取值：signed / already / auth_expired / tbs_invalid / rate_limit / failed
    """
    code, msg = _extract_error(resp)
    if code in ALREADY_CODES:
        return "already", code, msg
    if code in AUTH_EXPIRED_CODES:
        return "auth_expired", code, msg
    if code in TBS_INVALID_CODES:
        return "tbs_invalid", code, msg
    if code in RATE_LIMIT_CODES:
        return "rate_limit", code, msg
    if code == "0":
        ui = resp.get("user_info")
        if isinstance(ui, dict) and str(ui.get("is_sign_in") or "") == "1":
            return "signed", "0", ""
        return "failed", "0", msg or "返回 error_code=0 但缺少有效签到回执(user_info.is_sign_in!=1)"
    return "failed", code, msg or f"error_code={code}"


def _parse_msign_response(resp: dict[str, Any]) -> tuple[set[str], str, str]:
    """解析 c/c/forum/msign 返回，返回 (成功签到的 forum_id 集合, 错误码, 错误说明)。"""
    code, msg = _extract_error(resp)
    signed_ids: set[str] = set()
    info = resp.get("info")
    if isinstance(info, list):
        for item in info:
            if not isinstance(item, dict):
                continue
            fid = str(item.get("forum_id") or "").strip()
            if not fid:
                continue
            item_err = item.get("error") if isinstance(item.get("error"), dict) else {}
            item_errno = str(item_err.get("err_no") or item_err.get("errno") or "0").strip()
            if str(item.get("signed") or "") == "1" and item_errno in ("", "0"):
                signed_ids.add(fid)
    return signed_ids, code, msg


def _client_post(client: httpx.Client, url: str, params: dict[str, str]) -> dict[str, Any]:
    payload = {
        "_client_type": CLIENT_TYPE,
        "_client_version": CLIENT_VERSION,
        **params,
    }
    payload["sign"] = _sign_md5(payload)
    resp = client.post(url, data=payload, headers=APP_HEADERS)
    resp.raise_for_status()
    data = resp.json()
    return data if isinstance(data, dict) else {}


def _client_login(client: httpx.Client, bduss: str) -> tuple[str, str, str]:
    """走客户端 c/s/login 验活 BDUSS 并拿登录态 tbs 与 uid。返回 (uid, tbs, err_msg)。"""
    data = _client_post(client, URL_LOGIN, {"bdusstoken": bduss})
    code, msg = _extract_error(data)
    if code != "0":
        return "", "", f"{code}: {msg}" if msg else f"error_code={code}"
    user = data.get("user") if isinstance(data.get("user"), dict) else {}
    anti = data.get("anti") if isinstance(data.get("anti"), dict) else {}
    uid = str(user.get("id") or "").strip()
    tbs = str(anti.get("tbs") or "").strip()
    if not uid or not tbs:
        return "", "", "登录接口未返回有效 uid 或 tbs"
    return uid, tbs, ""


def _fetch_forums(client: httpx.Client, bduss: str, uid: str) -> tuple[list[dict[str, Any]], int, str]:
    """拉取全部有效关注吧（getforumlist 为主 + forum/like 分页补齐）。返回 (forums, forbidden_count, err)。"""
    forums_by_id: dict[str, dict[str, Any]] = {}
    order: list[str] = []

    # 1. getforumlist：一次拿到有效吧及今日 is_sign_in 状态
    g_data = _client_post(
        client,
        URL_GETFORUMLIST,
        {"BDUSS": bduss, "friend_uid": uid, "is_guest": "0"},
    )
    g_code, g_msg = _extract_error(g_data)
    if g_code in AUTH_EXPIRED_CODES:
        return [], 0, f"auth_expired:{g_code}:{g_msg}"
    if g_code == "0":
        for item in g_data.get("forum_info") or []:
            if not isinstance(item, dict):
                continue
            fid = str(item.get("forum_id") or "").strip()
            name = str(item.get("forum_name") or "").strip()
            if not fid or not name or fid in forums_by_id:
                continue
            try:
                level = int(item.get("user_level") or 0)
            except (TypeError, ValueError):
                level = 0
            forums_by_id[fid] = {
                "id": fid,
                "name": name,
                "signed": str(item.get("is_sign_in") or "") == "1",
                "level": level,
            }
            order.append(fid)

    # 2. forum/like 分页补齐（防止超多吧时 getforumlist 截断，同时统计封禁吧数量）
    forbidden_ids: set[str] = set()
    for page_no in range(1, 31):
        l_data = _client_post(
            client,
            URL_FORUM_LIKE,
            {"BDUSS": bduss, "page_no": str(page_no), "page_size": "200"},
        )
        l_code, l_msg = _extract_error(l_data)
        if l_code in AUTH_EXPIRED_CODES and not forums_by_id:
            return [], 0, f"auth_expired:{l_code}:{l_msg}"
        if l_code != "0":
            break
        fl = l_data.get("forum_list")
        items: list[dict[str, Any]] = []
        if isinstance(fl, dict):
            for key in ("non-gconforum", "gconforum"):
                val = fl.get(key)
                if isinstance(val, list):
                    items.extend(x for x in val if isinstance(x, dict))
                elif isinstance(val, dict):
                    items.append(val)
        for item in items:
            fid = str(item.get("id") or "").strip()
            name = str(item.get("name") or "").strip()
            if not fid or not name:
                continue
            if str(item.get("is_forbidden") or "0") == "1":
                forbidden_ids.add(fid)
                continue
            if fid not in forums_by_id:
                try:
                    level = int(item.get("level_id") or 0)
                except (TypeError, ValueError):
                    level = 0
                forums_by_id[fid] = {
                    "id": fid,
                    "name": name,
                    "signed": False,
                    "level": level,
                }
                order.append(fid)
        if str(l_data.get("has_more") or "0") != "1" or not items:
            break

    return [forums_by_id[fid] for fid in order], len(forbidden_ids), ""


def _sign_one_forum(client: httpx.Client, bduss: str, tbs: str, forum: dict[str, Any]) -> tuple[str, str, str]:
    try:
        data = _client_post(
            client,
            URL_SIGN,
            {
                "BDUSS": bduss,
                "fid": forum["id"],
                "kw": forum["name"],
                "tbs": tbs,
            },
        )
        return _parse_single_sign_response(data)
    except Exception as exc:
        return "network_error", type(exc).__name__, str(exc)[:120]


def run(ctx: TaskContext) -> TaskResult:
    t0 = time.monotonic()
    bduss = _extract_bduss(ctx.secrets.get("cookie", ""))
    if not bduss:
        return TaskResult.need_action("缺少包含 BDUSS 的百度贴吧 Cookie", action="cookie", cooldown=True)

    # 1. 客户端登录验证并获取有效 tbs
    try:
        uid, tbs, login_err = _client_login(ctx.http, bduss)
    except Exception as exc:
        return TaskResult.failed(f"贴吧登录校验请求失败：{type(exc).__name__}: {exc}")

    if not uid or not tbs:
        ctx.log.warn(f"贴吧客户端登录校验失败：{login_err}")
        return TaskResult.need_action(
            f"百度贴吧 Cookie(BDUSS) 已失效，请重新导入（{login_err}）",
            action="cookie",
            cooldown=True,
        )

    # 2. 拉取全部有效关注吧
    try:
        forums, forbidden_cnt, list_err = _fetch_forums(ctx.http, bduss, uid)
    except Exception as exc:
        return TaskResult.failed(f"拉取关注贴吧列表失败：{type(exc).__name__}: {exc}")

    if list_err.startswith("auth_expired:"):
        return TaskResult.need_action("百度贴吧 Cookie(BDUSS) 已失效，请重新导入", action="cookie", cooldown=True)

    total = len(forums)
    if total == 0:
        return TaskResult.ok("贴吧签到完成：未发现可签到的关注贴吧", slot_tag="纯 HTTP")

    already = sum(1 for f in forums if f["signed"])
    pending = [f for f in forums if not f["signed"]]
    ctx.log.info(
        f"共发现 {total} 个有效贴吧（已签 {already}，待签 {len(pending)}"
        + (f"，忽略封禁吧 {forbidden_cnt}" if forbidden_cnt else "")
        + "）"
    )

    if not pending:
        return TaskResult.ok(
            f"贴吧签到完成：新签 0、已签 {already}、失败 0（共 {total} 个有效吧）",
            slot_tag="纯 HTTP",
        )

    signed = 0
    failed_items: list[tuple[str, str, str]] = []

    # 3. 优先尝试一次客户端 msign 批量签到（可瞬间签完最多 50 个高等级吧）
    if len(pending) >= 5:
        msign_candidates = sorted(pending, key=lambda x: x.get("level", 0), reverse=True)[:50]
        try:
            msign_resp = _client_post(
                ctx.http,
                URL_MSIGN,
                {
                    "BDUSS": bduss,
                    "forum_ids": ",".join(f["id"] for f in msign_candidates),
                    "tbs": tbs,
                    "user_id": uid,
                },
            )
            msign_ok_ids, m_code, m_msg = _parse_msign_response(msign_resp)
            if m_code in AUTH_EXPIRED_CODES:
                return TaskResult.need_action("百度贴吧 Cookie(BDUSS) 已失效，请重新导入", action="cookie", cooldown=True)
            if msign_ok_ids:
                pending_ids = {f["id"] for f in pending}
                matched = msign_ok_ids & pending_ids
                signed += len(matched)
                pending = [f for f in pending if f["id"] not in matched]
                ctx.log.info(f"批量一键签成功 {len(matched)} 个吧，剩余 {len(pending)} 个转单吧签到")
            else:
                ctx.log.info(f"批量一键签未签入新吧（{m_code}: {m_msg or '已达今日一键签上限'}），转单吧签到")
        except Exception as exc:
            ctx.log.warn(f"批量一键签请求异常（{type(exc).__name__}），转单吧签到")

    # 4. 剩余贴吧走 2 并发单吧签到（按线程隔离 httpx.Client，兼顾速度与代理设置）
    retry_queue: list[dict[str, Any]] = []
    need_tbs_refresh = False
    auth_expired = False

    if pending:
        thread_local = threading.local()
        worker_clients: list[httpx.Client] = []
        clients_lock = threading.Lock()
        stop_event = threading.Event()

        def _get_worker_client() -> httpx.Client:
            cli = getattr(thread_local, "client", None)
            if cli is None:
                cli = httpx.Client(
                    proxy=ctx.proxy_url,
                    timeout=httpx.Timeout(20.0, connect=10.0),
                    follow_redirects=True,
                )
                thread_local.client = cli
                with clients_lock:
                    worker_clients.append(cli)
            return cli

        def _worker(forum: dict[str, Any]) -> tuple[dict[str, Any], str, str, str]:
            if stop_event.is_set() or (time.monotonic() - t0) >= TIME_BUDGET_SEC:
                return forum, "budget_exceeded", "", "超出单次时间预算"
            cli = _get_worker_client()
            st, code, msg = _sign_one_forum(cli, bduss, tbs, forum)
            if st == "auth_expired":
                stop_event.set()
            time.sleep(0.08)
            return forum, st, code, msg

        try:
            with ThreadPoolExecutor(max_workers=MAX_WORKERS) as pool:
                futures = [pool.submit(_worker, f) for f in pending]
                done_cnt = 0
                for fut in as_completed(futures):
                    forum, st, code, msg = fut.result()
                    done_cnt += 1
                    if st == "signed":
                        signed += 1
                    elif st == "already":
                        already += 1
                    elif st == "auth_expired":
                        auth_expired = True
                    elif st == "tbs_invalid":
                        need_tbs_refresh = True
                        retry_queue.append(forum)
                    elif st in ("rate_limit", "network_error"):
                        retry_queue.append(forum)
                    else:
                        failed_items.append((forum["name"], code, msg))

                    if done_cnt % 50 == 0:
                        ctx.log.info(
                            f"单吧签到进度 {done_cnt}/{len(pending)}：已新签 {signed}、已签 {already}、待重试 {len(retry_queue)}、失败 {len(failed_items)}"
                        )
        finally:
            for cli in worker_clients:
                try:
                    cli.close()
                except Exception:
                    pass

    if auth_expired:
        return TaskResult.need_action("百度贴吧 Cookie(BDUSS) 在签到过程中失效，请重新导入", action="cookie", cooldown=True)

    # 5. 对触发限流 / TBS 失效 / 网络抖动的贴吧做串行退避重试（最多 2 轮）
    for attempt in range(1, 3):
        if not retry_queue or (time.monotonic() - t0) >= TIME_BUDGET_SEC:
            break
        wait_sec = 3.0 * attempt
        ctx.log.info(f"第 {attempt} 轮重试 {len(retry_queue)} 个吧（先等待 {wait_sec:.0f}s）...")
        time.sleep(wait_sec)

        if need_tbs_refresh:
            try:
                _, new_tbs, err = _client_login(ctx.http, bduss)
                if new_tbs:
                    tbs = new_tbs
                    need_tbs_refresh = False
                else:
                    ctx.log.warn(f"刷新 tbs 失败：{err}")
            except Exception as exc:
                ctx.log.warn(f"刷新 tbs 异常：{type(exc).__name__}")

        next_retry: list[dict[str, Any]] = []
        for forum in retry_queue:
            if (time.monotonic() - t0) >= TIME_BUDGET_SEC:
                failed_items.append((forum["name"], "timeout", "接近超时上限中止重试"))
                continue
            st, code, msg = _sign_one_forum(ctx.http, bduss, tbs, forum)
            if st == "signed":
                signed += 1
            elif st == "already":
                already += 1
            elif st == "auth_expired":
                return TaskResult.need_action("百度贴吧 Cookie(BDUSS) 已失效，请重新导入", action="cookie", cooldown=True)
            elif st == "tbs_invalid":
                need_tbs_refresh = True
                if attempt < 2:
                    next_retry.append(forum)
                else:
                    failed_items.append((forum["name"], code, msg))
            elif st in ("rate_limit", "network_error"):
                if attempt < 2:
                    next_retry.append(forum)
                else:
                    failed_items.append((forum["name"], code, msg))
            else:
                failed_items.append((forum["name"], code, msg))
            time.sleep(0.8)
        retry_queue = next_retry

    for forum in retry_queue:
        failed_items.append((forum["name"], "timeout", "超出单次时间预算未完成"))

    failed = len(failed_items)
    if failed_items:
        sample = "；".join(f"{name}({code}:{msg})" for name, code, msg in failed_items[:10])
        ctx.log.warn(f"失败贴吧明细（前 {min(10, failed)} 条）：{sample}")

    summary = f"贴吧签到完成：新签 {signed}、已签 {already}、失败 {failed}（共 {total} 个有效吧）"
    if failed_items:
        first_name, first_code, first_msg = failed_items[0]
        summary += f"；示例失败：{first_name}({first_code or first_msg})"

    if total > 0 and signed == 0 and already == 0:
        return TaskResult.failed(summary)
    if failed > 0:
        return TaskResult.partial(summary)
    return TaskResult.ok(summary, slot_tag="纯 HTTP")
