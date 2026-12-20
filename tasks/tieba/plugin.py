"""百度贴吧一键批量签到插件（mylike 拿吧名 + 客户端 c.tieba.baidu.com 签名签到防 need vcode）。"""

from __future__ import annotations

import hashlib
import re
import time

from orbit_sdk import TaskContext, TaskResult

META = {
    "id": "tieba",
    "name": "百度贴吧一键签到",
    "version": "1.3.0",
    "description": "纯 HTTP 拉取关注贴吧并走贴吧客户端签名接口批量签到（规避网页端 need vcode 限制）。",
    "needs_browser": False,
    "default_engine": "http",
    "default_cron": "45 6 * * *",
    "interactive_auth": ["cookie"],
    "extra_deps": [],
    "config_schema": [
        {"key": "cookie", "label": "完整百度贴吧 Cookie（含 BDUSS/STOKEN）", "type": "secret", "required": True},
    ],
}


def _load_cookie_str_and_bduss(ctx: TaskContext) -> tuple[str, str]:
    raw = ctx.secrets.get("cookie", "").strip()
    if raw.lower().startswith("cookie:"):
        raw = raw[7:].strip()
    bduss = ""
    for part in raw.split(";"):
        if "=" in part:
            k, v = part.split("=", 1)
            if k.strip() == "BDUSS":
                bduss = v.strip()
                break
    return raw, bduss


def _sign_md5(data: dict[str, str]) -> str:
    raw = "".join(f"{k}={data[k]}" for k in sorted(data.keys())) + "tiebaclient!!!"
    return hashlib.md5(raw.encode("utf-8")).hexdigest().upper()


def run(ctx: TaskContext) -> TaskResult:
    cookie_header, bduss = _load_cookie_str_and_bduss(ctx)
    if not cookie_header or not bduss:
        return TaskResult.need_action("缺少包含 BDUSS 的百度贴吧 Cookie", action="cookie", cooldown=True)

    headers = {
        "Cookie": cookie_header,
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36",
        "Referer": "https://tieba.baidu.com/",
    }

    # 1. 拉取关注贴吧列表
    first = ctx.http.get("https://tieba.baidu.com/f/like/mylike", headers=headers)
    html1 = first.text
    if "passport.baidu.com" in str(first.url) or "请登录" in html1:
        return TaskResult.need_action("百度贴吧 Cookie 已失效，请重新导入", action="cookie", cooldown=True)

    bars: list[str] = []
    seen: set[str] = set()
    pages = [1]
    for pm in re.findall(r"mylike\?&amp;pn=(\d+)|mylike\?pn=(\d+)", html1):
        pnum = int(pm[0] or pm[1])
        if pnum not in pages and pnum <= 20:
            pages.append(pnum)
    pages.sort()

    for pnum in pages:
        html = html1 if pnum == 1 else ctx.http.get(f"https://tieba.baidu.com/f/like/mylike?pn={pnum}", headers=headers).text
        for name in re.findall(r'href="/f\?kw=[^"]+"\s+title="([^"]+)"', html):
            if name and name not in seen:
                seen.add(name)
                bars.append(name)

    # 2. 获取 tbs（完整 Cookie header）
    tbs_data = ctx.http.get("https://tieba.baidu.com/dc/common/tbs", headers=headers).json()
    tbs = str(tbs_data.get("tbs") or "")
    if not tbs:
        return TaskResult.need_action("获取百度 tbs 失败，请检查 Cookie 是否有效", action="cookie", cooldown=True)

    # 3. 使用客户端签名接口批量签到（规避网页端 need vcode）
    signed = 0
    already = 0
    failed = 0
    for kw in bars:
        payload = {
            "BDUSS": bduss,
            "_client_type": "2",
            "_client_version": "12.52.1.0",
            "kw": kw,
            "tbs": tbs,
        }
        payload["sign"] = _sign_md5(payload)
        try:
            r = ctx.http.post(
                "https://c.tieba.baidu.com/c/c/forum/sign",
                data=payload,
                headers={"User-Agent": "bdtb for Android 12.52.1.0"},
            ).json()
            ec = str(r.get("error_code") or "")
            if ec == "0":
                signed += 1
            elif ec in ("160002", "1101", "1102"):
                already += 1
            else:
                failed += 1
        except Exception:
            failed += 1
        time.sleep(0.2)

    summary = f"贴吧签到完成：新签 {signed}、已签 {already}、失败 {failed}（共 {len(bars)} 个吧）"
    if len(bars) > 0 and signed == 0 and already == 0:
        return TaskResult.failed(summary)
    return TaskResult.ok(summary, slot_tag="纯 HTTP")
