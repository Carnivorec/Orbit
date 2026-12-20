"""百度贴吧一键批量签到插件（原 QD 任务迁移，纯 HTTP 零浏览器开销）。"""

from __future__ import annotations

import hashlib
import time
from typing import Any

from orbit_sdk import TaskContext, TaskResult

META = {
    "id": "tieba",
    "name": "百度贴吧一键签到",
    "version": "1.0.0",
    "description": "纯 HTTP 拉取全部关注贴吧并批量执行每日签到，统计已签与新增成功数量。",
    "needs_browser": False,
    "default_engine": "http",
    "default_cron": "45 6 * * *",
    "interactive_auth": ["cookie"],
    "extra_deps": [],
    "config_schema": [
        {"key": "cookie", "label": "百度 Cookie（需含 BDUSS）", "type": "secret", "required": True},
    ],
}


def _extract_bduss(ctx: TaskContext) -> str:
    cookies = ctx.session.load_cookies_dict("baidu.com")
    raw = ctx.secrets.get("cookie", "").strip()
    if raw:
        for part in raw.split(";"):
            if "=" in part:
                k, v = part.split("=", 1)
                cookies[k.strip()] = v.strip()
        if "BDUSS" not in cookies and "=" not in raw:
            return raw
    return cookies.get("BDUSS", "")


def _sign_md5(data: dict[str, str]) -> str:
    raw = "".join(f"{k}={data[k]}" for k in sorted(data.keys())) + "tiebaclient!!!"
    return hashlib.md5(raw.encode("utf-8")).hexdigest().upper()


def run(ctx: TaskContext) -> TaskResult:
    bduss = _extract_bduss(ctx)
    if not bduss:
        return TaskResult.need_action("缺少百度贴吧 BDUSS Cookie，请在面板导入", action="cookie", cooldown=True)

    cookies = {"BDUSS": bduss}
    tbs_resp = ctx.http.get("https://tieba.baidu.com/dc/common/tbs", cookies=cookies).json()
    if not tbs_resp.get("is_login"):
        return TaskResult.need_action("百度贴吧 BDUSS 已失效，请重新导入 Cookie", action="cookie", cooldown=True)
    tbs = str(tbs_resp.get("tbs") or "")

    # 获取关注贴吧列表
    like_resp = ctx.http.get("https://tieba.baidu.com/mo/q/newmoindex", cookies=cookies).json()
    forums: list[dict[str, Any]] = ((like_resp.get("data") or {}).get("like_forum")) or []
    if not forums:
        return TaskResult.ok("账号下未获取到关注的贴吧", slot_tag="纯 HTTP")

    ok_cnt = 0
    already_cnt = 0
    fail_cnt = 0
    for f in forums:
        name = str(f.get("forum_name") or "").strip()
        if not name:
            continue
        if f.get("is_sign") == 1:
            already_cnt += 1
            continue
        payload = {"kw": name, "tbs": tbs, "BDUSS": bduss}
        payload["sign"] = _sign_md5(payload)
        try:
            r = ctx.http.post("https://c.tieba.baidu.com/c/c/forum/sign", data=payload, cookies=cookies).json()
            err_code = str(r.get("error_code") or "")
            if err_code == "0":
                ok_cnt += 1
            elif err_code == "160002":
                already_cnt += 1
            else:
                fail_cnt += 1
        except Exception:
            fail_cnt += 1
        time.sleep(0.35)

    total = ok_cnt + already_cnt + fail_cnt
    summary = f"贴吧签到完成：新签 {ok_cnt}、已签 {already_cnt}、失败 {fail_cnt}（共 {total} 个）"
    if fail_cnt > 0 and ok_cnt == 0 and already_cnt == 0:
        return TaskResult.failed(summary)
    return TaskResult.ok(summary, slot_tag="纯 HTTP")
