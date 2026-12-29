"""通用 PT 保号与签到插件（支持 NexusPHP、AGSV、M-Team、PTTime、KamePT、U2 动漫花园与 Gazelle/JPopsuki）。"""

from __future__ import annotations

import base64
import random
import re
import time
from datetime import datetime, timedelta, timezone
from typing import Any
from urllib.parse import urljoin, urlsplit

import httpx
from parsers import (
    discover_attendance_url,
    parse_attendance_post_form,
    parse_gazelle_stats,
    parse_magic_and_streak,
    parse_u2_showup_form,
    parse_u2_showup_result,
)

from orbit_sdk import TaskContext, TaskResult

META = {
    "id": "nexusphp_pt",
    "name": "NexusPHP 通用 PT 保号签到",
    "version": "2.5.1",
    "description": "统一支持账密自动登录（AGSV / M-Team）、会话签到遇盾自动切 Camoufox（不可躺 / PTTime / KamePT）、U2 问答签到（支持 Responses API 与 Chat Completions 视觉识图）与 Gazelle 保号（JPopsuki）。",
    "needs_browser": True,
    "default_engine": "camoufox",
    "default_cron": "25 6 * * *",
    "interactive_auth": ["cookie"],
    "extra_deps": [],
}

_U2_DEFAULT_MESSAGES = (
    "一切随缘~",
    "日常冒泡签到~",
    "今天也来逛逛~",
    "路过打卡签到~",
    "每日签到报道~",
)

_LOGIN_ERROR_HINTS = (
    "密码错误",
    "密码不正确",
    "用户名或密码",
    "账号或密码",
    "二步验证",
    "两步验证",
    "动态码",
    "验证码错误",
    "已被禁用",
    "被禁用",
    "登录失败",
    "尝试机会",
)

_CF_HINTS = (
    "just a moment",
    "challenge-platform",
    "cf-turnstile",
    "attention required",
    "请验证您是真人",
    "正在进行安全验证",
)


def _is_cf_challenge(status_code: int, html: str) -> bool:
    if status_code in (403, 503):
        return True
    low = html[:6000].lower()
    return any(h in low for h in _CF_HINTS)


def _is_gateway_error(status_code: int, html: str) -> bool:
    if status_code in (502, 504, 520, 521, 522, 523, 524):
        return True
    low = html[:6000].lower()
    return any(
        k in low
        for k in (
            "error code 522",
            "error code 521",
            "error code 520",
            "error code 524",
            "connection timed out",
            "web server is down",
            "bad gateway",
        )
    ) and "cloudflare" in low


def _is_mteam_logged_in(page) -> bool:
    try:
        txt = page.locator("body").inner_text()
        if any(k in txt for k in ("當前活動", "当前活动", "種子列表", "种子列表", "魔力值")):
            return True
    except Exception:
        pass
    return False


def _is_logged_in(url: str, html: str) -> bool:
    low_url = url.lower()
    if any(k in low_url for k in ("login.php", "/login", "portal.php", "takelogin.php")):
        return False
    return any(
        k in html
        for k in ("logout.php", "退出", "Logout", "签到", "簽到", "魔力", "UCoin", "Bonus:", "Ratio:", "attendance")
    )


def _load_merged_cookies(ctx: TaskContext, *, include_secret_cookie: bool = True) -> dict[str, str]:
    cookies = ctx.session.load_cookies_dict()
    if include_secret_cookie:
        cookie_raw = ctx.secrets.get("cookie", "").strip()
        if cookie_raw:
            for part in cookie_raw.split(";"):
                if "=" in part:
                    k, v = part.split("=", 1)
                    if k.strip():
                        cookies[k.strip()] = v.strip()
    return cookies


def _inject_cookies_if_needed(br: Any, site_url: str, cookies: dict[str, str]) -> None:
    if not cookies:
        return
    try:
        existing = {c.get("name") for c in br.context.cookies([site_url])}
    except Exception:
        existing = set()
    host = urlsplit(site_url).hostname or ""
    domain = "." + host.lstrip(".") if host else ""
    missing = [
        {"name": k, "value": v, "domain": domain, "path": "/", "secure": site_url.startswith("https")}
        for k, v in cookies.items()
        if k and k not in existing
    ]
    if missing and domain:
        try:
            br.context.add_cookies(missing)
        except Exception:
            pass


def _extract_login_error(page, dialog_msgs: list[str], validate_json: dict[str, Any] | None) -> str:
    if validate_json and validate_json.get("success") is False:
        msg = str(validate_json.get("msg") or validate_json.get("message") or "").strip()
        return msg or "站点拒绝登录（请核对账号、密码或二步验证）"
    if dialog_msgs:
        return dialog_msgs[-1].replace("登录失败:", "").replace("登录失败：", "").strip() or dialog_msgs[-1]
    try:
        body = " ".join(page.locator("body").inner_text().split())
        for hint in _LOGIN_ERROR_HINTS:
            if hint in body and "次连续登录失败" not in body:
                return body[:160]
    except Exception:
        pass
    return ""


def _try_http_attendance(ctx: TaskContext, site_url: str, cookies: dict[str, str], *, slot_tag: str) -> tuple[TaskResult | None, bool]:
    """返回 (结果或 None, 是否遇到 CF 盾)。"""
    if not cookies:
        return None, False
    for attempt in range(1, 3):
        try:
            r_idx = ctx.http.get(f"{site_url}/index.php", cookies=cookies, headers={"Referer": f"{site_url}/"})
            if _is_gateway_error(r_idx.status_code, r_idx.text):
                if attempt < 2:
                    ctx.log.warning(f"{site_url} 源站临时响应异常 (HTTP {r_idx.status_code})，4s 后重试...")
                    time.sleep(4.0)
                    continue
                return TaskResult.failed(f"{site_url} 源站临时不可达 (HTTP {r_idx.status_code})"), False
            if _is_cf_challenge(r_idx.status_code, r_idx.text):
                ctx.log.info(f"HTTP 访问 {site_url} 触发 Cloudflare 防护 (HTTP {r_idx.status_code})，准备切 Camoufox")
                return None, True
            if r_idx.status_code == 200 and _is_logged_in(str(r_idx.url), r_idx.text):
                attend_url = discover_attendance_url(site_url, r_idx.text)
                ctx.log.info(f"已验证登录态，正在访问签到入口: {attend_url}")
                r_att = ctx.http.get(attend_url, cookies=cookies, headers={"Referer": f"{site_url}/index.php"})
                if _is_cf_challenge(r_att.status_code, r_att.text):
                    return None, True
                if r_att.status_code == 200 and _is_logged_in(str(r_att.url), r_att.text):
                    att_html = r_att.text
                    post_form = parse_attendance_post_form(site_url, att_html)
                    if post_form:
                        post_url, form_fields = post_form
                        ctx.log.info(f"检测到二次确认签到表单，正在 POST 提交: {post_url}")
                        r_post = ctx.http.post(
                            post_url,
                            data=form_fields,
                            cookies=cookies,
                            headers={"Referer": str(r_att.url), "Origin": site_url},
                        )
                        if _is_cf_challenge(r_post.status_code, r_post.text):
                            return None, True
                        if r_post.status_code >= 400:
                            return TaskResult.failed(f"{site_url} POST 签到提交失败 (HTTP {r_post.status_code})"), False
                        att_html = r_post.text
                        if parse_attendance_post_form(site_url, att_html) is not None and not any(
                            k in att_html for k in ("今日已签到", "今天已经签到", "签到成功", "本次签到", "已连续签到")
                        ):
                            return TaskResult.failed(f"{site_url} POST 签到后仍停留待签到状态，请核查页面变化"), False
                    summary = parse_magic_and_streak(att_html)
                    ctx.log.info(f"HTTP PT 打卡成功: {summary}")
                    return TaskResult.ok(summary, slot_tag=slot_tag), False
            break
        except Exception as exc:
            if attempt < 2:
                ctx.log.warning(f"HTTP 访问异常 ({exc})，3s 后重试...")
                time.sleep(3.0)
                continue
            ctx.log.warning(f"HTTP 访问异常，将尝试浏览器流程: {exc}")
    return None, False


def _run_keepalive(ctx: TaskContext, site_url: str) -> TaskResult:
    cookies = _load_merged_cookies(ctx, include_secret_cookie=True)
    need_browser = False
    if cookies:
        try:
            r = ctx.http.get(f"{site_url}/index.php", cookies=cookies, headers={"Referer": f"{site_url}/"})
            if _is_cf_challenge(r.status_code, r.text):
                need_browser = True
            elif r.status_code == 200 and _is_logged_in(str(r.url), r.text):
                summary = parse_gazelle_stats(r.text)
                ctx.log.info(f"{site_url} 保号活跃成功: {summary}")
                return TaskResult.ok(summary, slot_tag="会话复用 · 保号")
        except Exception as exc:
            ctx.log.warning(f"HTTP 保号访问失败: {exc}")
            need_browser = True

    username = ctx.secrets.get("username", "").strip()
    password = ctx.secrets.get("password", "").strip()
    if not need_browser and not (username and password):
        return TaskResult.need_action(
            f"{site_url} 未配置用户名或密码（或会话已失效），请在实例设置填写账号密码后保存",
            action="cookie",
            cooldown=True,
        )

    # 优先纯 HTTP Gazelle/JPopsuki 账密登录（免开浏览器，带 keeplogged=1 持久化会话）
    if not need_browser and username and password:
        login_url = f"{site_url}/login.php"
        headers = {
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
            "Referer": login_url,
            "Origin": site_url,
        }
        try:
            with httpx.Client(
                proxy=ctx.proxy_url or None,
                timeout=25.0,
                follow_redirects=True,
                headers=headers,
            ) as client:
                r_get = client.get(login_url)
                if _is_cf_challenge(r_get.status_code, r_get.text):
                    need_browser = True
                else:
                    r_post = client.post(
                        login_url,
                        data={
                            "username": username,
                            "password": password,
                            "keeplogged": "1",
                            "login": "Log In!",
                        },
                    )
                    if _is_cf_challenge(r_post.status_code, r_post.text):
                        need_browser = True
                    elif _is_logged_in(str(r_post.url), r_post.text):
                        host = urlsplit(site_url).hostname or ""
                        dom = "." + host.lstrip(".") if host else ""
                        jar_dict = {k: v for k, v in client.cookies.items() if k}
                        if jar_dict and dom:
                            ctx.session.save_cookies_dict(jar_dict, domain=dom)
                        summary = parse_gazelle_stats(r_post.text)
                        ctx.log.info(f"{site_url} HTTP 账密登录并保号成功: {summary}")
                        return TaskResult.ok(summary, slot_tag="纯 HTTP · 账密保号")
                    else:
                        low_body = r_post.text.lower()
                        if any(
                            k in low_body
                            for k in ("incorrect", "banned", "attempts remaining", "invalid", "密码错误", "登录失败")
                        ):
                            return TaskResult.need_action(
                                f"{site_url} 账密登录被拒绝（已暂停调度防止多次失败封禁 IP，请核对用户名和密码）",
                                action="cookie",
                                cooldown=True,
                            )
                        need_browser = True
        except Exception as exc:
            ctx.log.warning(f"HTTP 账密登录异常 ({exc})，尝试浏览器回退")
            need_browser = True

    with ctx.browser(engine="camoufox") as br:
        _inject_cookies_if_needed(br, site_url, cookies)
        page = br.open(f"{site_url}/index.php")
        ctx.solvers.turnstile(page, timeout=35.0)
        time.sleep(1.5)
        html_now = page.content()
        if _is_logged_in(page.url, html_now):
            ctx.session.save_from_browser(br)
            return TaskResult.ok(parse_gazelle_stats(html_now), slot_tag="Camoufox · 保号")

        if not (username and password):
            shot = ctx.save_screenshot(page, "pt_keepalive_expired")
            return TaskResult.need_action(
                f"{site_url} 会话已失效，请在急救面板导入最新 Cookie 或填写账号密码",
                action="cookie",
                screenshot=shot,
                cooldown=True,
            )

        user_el = page.locator("#username, input[name='username']").first
        pass_el = page.locator("#password, input[name='password'], input[type='password']").first
        if user_el.count() > 0 and pass_el.count() > 0:
            user_el.fill(username)
            pass_el.fill(password)
            keep = page.locator("#keeplogged, input[name='keeplogged']").first
            if keep.count() > 0 and not keep.is_checked():
                try:
                    keep.check()
                except Exception:
                    pass
            page.locator("input[name='login'], input[type='submit'], button[type='submit']").first.click()
            time.sleep(4.0)

        html_after = page.content()
        if _is_logged_in(page.url, html_after):
            ctx.session.save_from_browser(br)
            return TaskResult.ok(parse_gazelle_stats(html_after), slot_tag="Camoufox · 账密保号")
        shot = ctx.save_screenshot(page, "pt_keepalive_login_failed")
        return TaskResult.need_action(
            f"{site_url} 自动登录失败，请查看现场截图或核对凭据",
            action="cookie",
            screenshot=shot,
            cooldown=True,
        )


def _highlight_u2_marker(image: bytes) -> tuple[bytes, str]:
    """用 OpenCV 定位 U2 adbc2 验证图中的半透明圆点并用红圈十字高亮，置信度不足时安全回退原图。"""
    try:
        import cv2
        import numpy as np
    except Exception:
        return image, "未能预定位，请直接观察图中的半透明圆点"
    try:
        frame = cv2.imdecode(np.frombuffer(image, dtype=np.uint8), cv2.IMREAD_COLOR)
        if frame is None:
            return image, "未能预定位，请直接观察图中的半透明圆点"
        gray = cv2.medianBlur(cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY), 5)
        h, w = gray.shape[:2]
        shortest = min(h, w)
        circles = cv2.HoughCircles(
            gray,
            cv2.HOUGH_GRADIENT,
            dp=1.2,
            minDist=max(30, shortest // 10),
            param1=80,
            param2=28,
            minRadius=max(12, int(shortest * 0.035)),
            maxRadius=max(24, int(shortest * 0.085)),
        )
        if circles is None:
            return image, "未能预定位，请直接观察图中的半透明圆点"
        yy, xx = np.ogrid[:h, :w]
        ranked = []
        for raw_x, raw_y, raw_r in circles[0]:
            mask = (xx - raw_x) ** 2 + (yy - raw_y) ** 2 <= (raw_r * 0.72) ** 2
            if not mask.any():
                continue
            ranked.append((float(gray[mask].std()), int(round(raw_x)), int(round(raw_y)), int(round(raw_r))))
        if not ranked:
            return image, "未能预定位，请直接观察图中的半透明圆点"
        deviation, x, y, radius = min(ranked)
        if deviation > 24:
            return image, "预定位置信度不足，请直接观察图中的半透明圆点"
        cv2.circle(frame, (x, y), radius + 7, (0, 0, 255), 4)
        cv2.line(frame, (max(0, x - radius - 12), y), (min(w - 1, x + radius + 12), y), (0, 0, 255), 2)
        cv2.line(frame, (x, max(0, y - radius - 12)), (x, min(h - 1, y + radius + 12)), (0, 0, 255), 2)
        ok, encoded = cv2.imencode(".png", frame)
        horiz = "左侧" if x < w * 0.45 else ("右侧" if x > w * 0.55 else "水平中央")
        vert = "上方" if y < h * 0.4 else ("下方" if y > h * 0.6 else "垂直中央")
        marker = f"圆点中心在整图{horiz}{vert}（x={x}/{w}, y={y}/{h}）"
        return (bytes(encoded) if ok else image), marker
    except Exception:
        return image, "未能预定位，请直接观察图中的半透明圆点"


def _extract_vision_text(data: dict[str, Any]) -> str:
    """兼容提取 OpenAI Responses API 与 Chat Completions API 返回文本。"""
    if isinstance(data.get("output_text"), str) and data["output_text"].strip():
        return data["output_text"]
    output = data.get("output")
    if isinstance(output, list):
        chunks: list[str] = []
        for item in output:
            if not isinstance(item, dict):
                continue
            for block in item.get("content") or []:
                if isinstance(block, dict) and isinstance(block.get("text"), str):
                    chunks.append(block["text"])
        if chunks:
            return "\n".join(chunks)
    choices = data.get("choices")
    if isinstance(choices, list) and choices:
        msg = choices[0].get("message") if isinstance(choices[0], dict) else None
        if isinstance(msg, dict):
            content = msg.get("content")
            if isinstance(content, str):
                return content
            if isinstance(content, list):
                return "\n".join(str(b.get("text") or "") for b in content if isinstance(b, dict))
    return ""


def _solve_u2_vision(
    ctx: TaskContext,
    image_bytes: bytes,
    options: list[str],
    *,
    api_base: str,
    api_key: str,
    model: str,
) -> tuple[int | None, str]:
    """调用现代视觉接口（自动适配 OpenAI Responses API 与 Chat Completions / Gemini 兼容端点），失败返回 (None, 简短原因) 供随机兜底。"""
    highlighted, marker = _highlight_u2_marker(image_bytes)
    b64 = base64.b64encode(highlighted).decode("ascii")
    mime = "image/png" if highlighted.startswith(b"\x89PNG") else "image/jpeg"
    data_url = f"data:{mime};base64,{b64}"
    system_prompt = "你是严谨的动漫海报视觉识别助手。先定位圆点所在海报并比对候选作品，最后一行只输出 FINAL=编号。"
    user_prompt = (
        "这是 U2 动漫花园签到验证图，由多张动漫作品海报拼贴而成，半透明圆形斑点是目标标记。"
        "请先准确定位圆点落在哪一张海报上，不要被其他海报上的文字误导；再根据该海报的角色、画风、标题线索与以下候选作品逐一比对。"
        f"程序预定位提示：{marker}（如果图上有红圈与十字线，它们标记的就是目标圆点位置）。"
        "可简短分析，最后一行必须严格输出 FINAL=编号（1 到 4）；确实无法判断输出 FINAL=0。\n"
        + "\n".join(f"{i + 1}. {opt}" for i, opt in enumerate(options))
    )

    model_name = model.strip() or "gpt-6-luna"
    base = (api_base.strip() or "https://api.openai.com/v1").rstrip("/")
    use_responses = base.endswith("/responses") or (
        not base.endswith("/chat/completions") and "api.openai.com" in base.lower()
    )
    if base.endswith("/responses") or base.endswith("/chat/completions"):
        endpoint = base
    elif use_responses:
        endpoint = f"{base}/responses"
    else:
        endpoint = f"{base}/chat/completions"

    headers = {"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"}

    def _build_payload(as_responses: bool, *, legacy_max_tokens: bool = False) -> dict[str, Any]:
        if as_responses:
            return {
                "model": model_name,
                "instructions": system_prompt,
                "input": [
                    {
                        "role": "user",
                        "content": [
                            {"type": "input_text", "text": user_prompt},
                            {"type": "input_image", "image_url": data_url, "detail": "high"},
                        ],
                    }
                ],
                "max_output_tokens": 2048,
            }
        body: dict[str, Any] = {
            "model": model_name,
            "messages": [
                {"role": "system", "content": system_prompt},
                {
                    "role": "user",
                    "content": [
                        {"type": "text", "text": user_prompt},
                        {"type": "image_url", "image_url": {"url": data_url, "detail": "high"}},
                    ],
                },
            ],
        }
        body["max_tokens" if legacy_max_tokens else "max_completion_tokens"] = 2048
        return body

    fallback_reason = "识图未能确定选项"
    for attempt in range(1, 3):
        try:
            with httpx.Client(timeout=50.0, follow_redirects=True) as client:
                resp = client.post(endpoint, json=_build_payload(use_responses), headers=headers)
                # 若中转站不支持 /responses，自动回退 /chat/completions；若旧中转拒收 max_completion_tokens，自动回退 max_tokens
                if resp.status_code in (404, 405) and use_responses and not base.endswith("/responses"):
                    use_responses = False
                    endpoint = f"{base}/chat/completions"
                    resp = client.post(endpoint, json=_build_payload(False), headers=headers)
                if resp.status_code == 400 and not use_responses and "max_completion_tokens" in resp.text:
                    resp = client.post(endpoint, json=_build_payload(False, legacy_max_tokens=True), headers=headers)
            if resp.status_code >= 400:
                ctx.log.warning(f"U2 视觉接口第 {attempt} 次返回 HTTP {resp.status_code}: {resp.text[:180]}")
                if resp.status_code in (401, 403):
                    return None, f"识图 Key 失效或无权限 HTTP {resp.status_code}"
                if resp.status_code == 429:
                    fallback_reason = "识图额度不足或限流 HTTP 429"
                else:
                    fallback_reason = f"识图接口报错 HTTP {resp.status_code}"
                continue
            content = _extract_vision_text(resp.json())
            m = re.search(r"FINAL\s*[:=]\s*(\d+)", content, flags=re.I)
            if m:
                idx = int(m.group(1)) - 1
                if 0 <= idx < len(options):
                    ctx.log.info(f"U2 视觉识图命中选项 #{idx + 1}（{marker}）: {options[idx][:48]}")
                    return idx, ""
            fallback_reason = "识图模型未给出确定选项"
            ctx.log.warning(f"U2 视觉模型第 {attempt} 次未给出确定选项，重试中")
        except Exception as exc:
            fallback_reason = f"识图调用异常 {type(exc).__name__}"
            ctx.log.warning(f"U2 视觉识图第 {attempt} 次调用异常: {exc}")
    return None, fallback_reason


def _run_u2_showup(ctx: TaskContext, site_url: str) -> TaskResult:
    cookies = _load_merged_cookies(ctx, include_secret_cookie=True)
    if not cookies:
        return TaskResult.need_action("U2 尚未导入会话 Cookie，请在急救面板粘贴最新 Cookie", action="cookie", cooldown=True)

    showup_url = f"{site_url}/showup.php"
    r = ctx.http.get(showup_url, cookies=cookies, headers={"Referer": f"{site_url}/index.php"})
    if _is_cf_challenge(r.status_code, r.text):
        return TaskResult.failed(f"U2 触发 Cloudflare 防护 (HTTP {r.status_code})，请稍后重试或检查出口代理")

    if not _is_logged_in(str(r.url), r.text):
        return TaskResult.need_action("U2 会话已失效，请在急救面板粘贴最新 Cookie", action="cookie", cooldown=True)

    action, hidden, captchas, img_src = parse_u2_showup_form(r.text)
    if not action or not captchas:
        summary = parse_u2_showup_result(r.text, already=True)
        ctx.log.info(f"U2 无需重复签到: {summary}")
        return TaskResult.ok(summary, slot_tag="U2 · 已签")

    vision_key = ctx.secrets.get("vision_api_key", "").strip()
    vision_base = str(ctx.config.get("vision_api_base") or "https://api.openai.com/v1").strip()
    vision_model = str(ctx.config.get("vision_model") or "gpt-6-luna").strip()

    chosen_idx: int | None = None
    used_vision = False
    vision_fallback_reason = ""
    if vision_key and img_src:
        try:
            img_url = urljoin(site_url + "/", img_src)
            r_img = ctx.http.get(img_url, cookies=cookies, headers={"Referer": showup_url})
            if r_img.status_code == 200 and len(r_img.content) > 200:
                ctx.log.info(f"已获取 U2 验证图（{len(r_img.content)} 字节），调用视觉模型 {vision_model} 识别")
                chosen_idx, vision_fallback_reason = _solve_u2_vision(
                    ctx,
                    r_img.content,
                    [v for _, v in captchas],
                    api_base=vision_base,
                    api_key=vision_key,
                    model=vision_model,
                )
                used_vision = chosen_idx is not None
            else:
                vision_fallback_reason = f"验证图下载失败 HTTP {r_img.status_code}"
                ctx.log.warning(f"U2 验证图下载异常 (HTTP {r_img.status_code})，回退随机选项")
        except Exception as exc:
            vision_fallback_reason = f"识图异常 {type(exc).__name__}"
            ctx.log.warning(f"U2 视觉识图流程异常 ({exc})，回退随机选项")
    elif vision_key and not img_src:
        vision_fallback_reason = "未解析到验证图地址"
    elif not vision_key:
        ctx.log.info("未配置视觉识图 API Key，使用默认随机选项完成保号签到")

    if chosen_idx is None:
        chosen_idx = random.randrange(len(captchas))
    chosen_name, chosen_val = captchas[chosen_idx]

    custom_msg = str(ctx.config.get("showup_message") or "").strip()
    message = custom_msg if len(custom_msg) >= 5 else random.choice(_U2_DEFAULT_MESSAGES)

    form_data = dict(hidden)
    form_data["message"] = message
    form_data[chosen_name] = chosen_val
    post_url = urljoin(site_url + "/", action)
    ctx.log.info(f"U2 提交签到（{'视觉识图' if used_vision else '随机保号'}，选项 #{chosen_idx + 1}，留言：{message}）")
    r_post = ctx.http.post(
        post_url,
        data=form_data,
        cookies=cookies,
        headers={"Referer": showup_url, "Origin": site_url},
    )
    if r_post.status_code >= 400:
        return TaskResult.failed(f"U2 签到提交失败 (HTTP {r_post.status_code})")

    # 提交后拉取 showup.php 校验最终签到状态与最新 UCoin
    r_check = ctx.http.get(showup_url, cookies=cookies, headers={"Referer": post_url})
    check_html = r_check.text if r_check.status_code == 200 else r_post.text
    _, _, remaining, _ = parse_u2_showup_form(check_html)
    if remaining and "已签到" not in check_html and "已经签到" not in check_html and "回答" not in r_post.text:
        return TaskResult.failed("U2 签到提交后仍显示待签到状态，可能题目已过期，请重跑一次")

    summary = parse_u2_showup_result(check_html, already=False, post_html=r_post.text)
    if vision_fallback_reason:
        summary = f"{summary} · 已回退随机（{vision_fallback_reason}）"
    ctx.log.info(f"U2 签到完成: {summary}")
    slot_tag = "U2 · 视觉识图" if used_vision else ("U2 · 识图回退" if vision_fallback_reason else "U2 · 随机保号")
    return TaskResult.ok(summary, slot_tag=slot_tag)


_CST = timezone(timedelta(hours=8))

_MTEAM_LOGIN_ERR_HINTS = (
    "密碼錯誤",
    "密码错误",
    "帳號或密碼",
    "账号或密码",
    "驗證碼錯誤",
    "验证码错误",
    "兩步驗證",
    "两步验证",
    "二次驗證",
    "二次验证",
    "登入失敗",
    "登录失败",
    "已被停用",
    "已被禁用",
)


def _parse_mteam_profile_status(
    profile_payload: dict[str, Any] | None,
    *,
    started_at: datetime | None = None,
) -> dict[str, Any]:
    """解析 M-Team /api/member/profile 返回的真实 lastLogin / lastBrowse 与是否刚刷新。"""
    data = (profile_payload or {}).get("data")
    if not isinstance(data, dict):
        return {"last_login": "", "last_browse": "", "login_fresh": False, "browse_fresh": False}
    ms = data.get("memberStatus") if isinstance(data.get("memberStatus"), dict) else {}
    last_login = str(ms.get("lastLogin") or "").strip()
    last_browse = str(ms.get("lastBrowse") or "").strip()

    def _is_fresh(ts_str: str) -> bool:
        if not ts_str or started_at is None:
            return False
        try:
            dt = datetime.strptime(ts_str[:19], "%Y-%m-%d %H:%M:%S").replace(tzinfo=_CST)
        except ValueError:
            return False
        # 允许服务器时钟 ±10 分钟偏差，只要不早于任务开始前 10 分钟即认定为本次刷新
        return dt >= (started_at - timedelta(minutes=10))

    return {
        "last_login": last_login,
        "last_browse": last_browse,
        "login_fresh": _is_fresh(last_login),
        "browse_fresh": _is_fresh(last_browse),
    }


def _extract_mteam_error(page: Any, login_api_msgs: list[str]) -> str:
    for msg in reversed(login_api_msgs):
        if msg:
            return msg[:140]
    try:
        txt = " ".join(page.locator("body").inner_text().split())
        for h in _MTEAM_LOGIN_ERR_HINTS:
            if h in txt:
                m = re.search(r"([^。！!\n]{0,40}" + re.escape(h) + r"[^。！!\n]{0,40})", txt)
                return (m.group(1).strip() if m else txt[:120])[:140]
    except Exception:
        pass
    return ""


def _run_mteam(ctx: TaskContext, site_url: str, username: str, password: str, totp_secret: str) -> TaskResult:
    """M-Team 强制完整重登保号：清空旧会话 -> 账密 + TOTP 登录 -> 浏览种子页 -> 核验 lastLogin/lastBrowse。"""
    started_at = datetime.now(tz=_CST)
    login_url = f"{site_url}/login"

    with ctx.browser(engine="camoufox") as br:
        # 1. 彻底清空旧 Cookie 与同源 localStorage，强制走完整登录（避免复用旧 JWT 跳过登录导致 lastLogin 不刷新）
        br.context.clear_cookies()
        page = br.open(login_url)
        ctx.solvers.turnstile(page, timeout=40.0)
        time.sleep(1.5)
        try:
            page.evaluate("() => { try { localStorage.clear(); sessionStorage.clear(); } catch (e) {} }")
        except Exception:
            pass
        br.context.clear_cookies()

        profile_payload: dict[str, Any] | None = None
        login_api_msgs: list[str] = []
        login_submitted = False

        def _on_resp(resp: Any) -> None:
            nonlocal profile_payload
            u = resp.url.lower()
            if "/api/member/profile" in u and login_submitted:
                try:
                    j = resp.json()
                    if isinstance(j, dict) and isinstance(j.get("data"), dict):
                        profile_payload = j
                except Exception:
                    pass
            elif "/api/login" in u or "/api/member/login" in u:
                try:
                    j = resp.json()
                    if isinstance(j, dict) and str(j.get("code") or "0") != "0":
                        msg = str(j.get("message") or j.get("msg") or "").strip()
                        # 第一步账密通过后服务端返回“需要兩步驗證”属于正常引导，不视为登录失败
                        if msg and not any(k in msg for k in ("需要兩步", "需要两步", "需要二步", "需要二次", "OTP", "otp")):
                            login_api_msgs.append(msg)
                except Exception:
                    pass

        page.on("response", _on_resp)

        ctx.log.info("已清空 M-Team 旧会话，重新打开登录页执行完整保号登录...")
        page.goto(login_url, wait_until="domcontentloaded", timeout=30000)
        ctx.solvers.turnstile(page, timeout=40.0)

        # 等待登录输入框渲染完成
        user_el = page.locator("#username, input[name='username'], input[name='email']").first
        pass_el = page.locator("#password, input[name='password'], input[type='password']").first
        wait_end = time.monotonic() + 18.0
        while time.monotonic() < wait_end:
            if user_el.count() > 0 and user_el.is_visible() and pass_el.count() > 0 and pass_el.is_visible():
                break
            time.sleep(0.5)

        if user_el.count() == 0 or not user_el.is_visible() or pass_el.count() == 0:
            cur_html = page.content()
            if _is_gateway_error(200, cur_html):
                shot = ctx.save_screenshot(page, "mteam_gateway_err")
                return TaskResult.failed(f"{site_url} 源站临时超时 (Cloudflare 5xx)，请稍后重试", screenshot=shot)
            shot = ctx.save_screenshot(page, "mteam_login_form_missing")
            return TaskResult.failed("M-Team 清空会话后未出现登录输入框，请查看现场截图", screenshot=shot)

        user_el.fill(username)
        pass_el.fill(password)
        login_submitted = True
        submit = page.locator(
            "button:has-text('登 錄'), button:has-text('登录'), button:has-text('登入'), input[type='submit'], button[type='submit']"
        ).first
        ctx.log.info("已填入 M-Team 账号密码，提交登录...")
        submit.click()

        # 等待进入 TOTP 界面、已登录态或报错
        otp_locator = page.locator(
            "#otp-code, input[name='two_step_code'], input[name='otp'], input[name='code'], "
            "input[placeholder*='6位'], input[placeholder*='驗證'], input[placeholder*='验证']"
        )
        did_totp = False
        step1_deadline = time.monotonic() + 18.0
        while time.monotonic() < step1_deadline:
            if _is_mteam_logged_in(page):
                break
            if otp_locator.count() > 0 and otp_locator.first.is_visible():
                if not totp_secret:
                    shot = ctx.save_screenshot(page, "mteam_need_totp")
                    return TaskResult.need_action(
                        "M-Team 要求输入二步验证码，请在任务设置补充 TOTP 密钥",
                        action="cookie",
                        screenshot=shot,
                        cooldown=True,
                    )
                otp_code = ctx.solvers.totp(totp_secret)
                ctx.log.info("检测到 M-Team 双重验证界面，已生成并提交 6 位 TOTP 验证码")
                login_api_msgs.clear()
                otp_locator.first.fill(otp_code)
                btn2 = page.locator(
                    "button:has-text('登 錄'), button:has-text('登录'), button:has-text('登入'), button:has-text('確認'), button:has-text('确认'), button[type='submit'], input[type='submit']"
                ).first
                btn2.click()
                did_totp = True
                break
            if login_api_msgs:
                time.sleep(0.6)
                break
            time.sleep(0.5)

        if did_totp:
            step2_deadline = time.monotonic() + 18.0
            while time.monotonic() < step2_deadline:
                if _is_mteam_logged_in(page):
                    break
                if login_api_msgs:
                    time.sleep(0.6)
                    break
                time.sleep(0.5)

        if not _is_mteam_logged_in(page):
            err_msg = _extract_mteam_error(page, login_api_msgs)
            shot = ctx.save_screenshot(page, "mteam_login_failed")
            if err_msg:
                return TaskResult.need_action(
                    f"M-Team 登录被拒绝（已暂停防锁号）：{err_msg}",
                    action="cookie",
                    screenshot=shot,
                    cooldown=True,
                )
            cur_html = page.content()
            if _is_gateway_error(200, cur_html):
                return TaskResult.failed(f"{site_url} 源站临时超时 (Cloudflare 5xx)，请稍后重试", screenshot=shot)
            return TaskResult.failed("M-Team 登录后未确认进入站内页面，请查看现场截图", screenshot=shot)

        # 2. 真实浏览一次种子列表页以同时刷新 lastBrowse，并拉取最新 profile 核验时间戳
        ctx.log.info("M-Team 登录已进入站内，访问种子列表页刷新活跃浏览时间...")
        profile_payload = None
        page.goto(f"{site_url}/browse", wait_until="domcontentloaded", timeout=30000)
        time.sleep(4.5)

        if profile_payload is None:
            page.goto(f"{site_url}/usercp", wait_until="domcontentloaded", timeout=25000)
            for _ in range(12):
                if profile_payload is not None:
                    break
                time.sleep(0.5)

        ctx.session.save_from_browser(br)
        status = _parse_mteam_profile_status(profile_payload, started_at=started_at)
        last_login = status["last_login"]
        last_browse = status["last_browse"]
        ctx.log.info(
            f"M-Team 后台时间戳核验: lastLogin={last_login or '未获取'} (fresh={status['login_fresh']}), "
            f"lastBrowse={last_browse or '未获取'} (fresh={status['browse_fresh']})"
        )

        # 如果拿到了后台时间戳，但 lastLogin 依然是旧时间，绝不假绿灯
        if last_login and not status["login_fresh"]:
            shot = ctx.save_screenshot(page, "mteam_lastlogin_stale")
            return TaskResult.failed(
                f"M-Team 未确认刷新最后登录时间（站内仍显示 lastLogin={last_login}），请查看截图",
                screenshot=shot,
            )

        mode_note = "TOTP 双重认证" if did_totp else "账密登录"
        ts_parts = []
        if last_login:
            ts_parts.append(f"最后登录 {last_login[5:16]}")
        if last_browse:
            ts_parts.append(f"最后浏览 {last_browse[5:16]}")
        ts_suffix = f" · {' · '.join(ts_parts)}" if ts_parts else ""
        slot_tag = "Camoufox · TOTP 重登" if did_totp else "Camoufox · 账密重登"
        return TaskResult.ok(f"{site_url} 完整重登保号成功（{mode_note}）{ts_suffix}", slot_tag=slot_tag)


def run(ctx: TaskContext) -> TaskResult:
    site_url = str(ctx.config.get("site_url") or "").strip().rstrip("/")
    if not site_url:
        return TaskResult.need_action("请先在实例设置中填写 PT 站点地址 (site_url)", action="cookie", cooldown=True)

    mode = str(ctx.config.get("mode") or "login_and_attend")
    is_mteam = "m-team" in site_url.lower()

    if mode == "keepalive":
        return _run_keepalive(ctx, site_url)
    if mode == "u2_showup":
        return _run_u2_showup(ctx, site_url)

    merged_cookies = _load_merged_cookies(ctx, include_secret_cookie=(mode == "attend_http"))

    # 1. 优先尝试纯 HTTP 签到（会话模式合并手动 Cookie；账密模式只复用历史浏览器会话）
    if not is_mteam and merged_cookies:
        hit, hit_cf = _try_http_attendance(
            ctx,
            site_url,
            merged_cookies,
            slot_tag="纯 HTTP" if mode == "attend_http" else "会话复用",
        )
        if hit:
            return hit
        if mode == "attend_http" and not hit_cf and not (
            ctx.secrets.get("username", "").strip() and ctx.secrets.get("password", "").strip()
        ):
            return TaskResult.need_action(
                f"{site_url} 会话已失效，请在急救面板导入新 Cookie 或切换为账密模式",
                action="cookie",
                cooldown=True,
            )
    elif mode == "attend_http" and not merged_cookies and not (
        ctx.secrets.get("username", "").strip() and ctx.secrets.get("password", "").strip()
    ):
        return TaskResult.need_action(
            f"{site_url} 尚未配置会话 Cookie 或账号密码",
            action="cookie",
            cooldown=True,
        )

    username = ctx.secrets.get("username", "").strip()
    password = ctx.secrets.get("password", "").strip()
    totp_secret = ctx.secrets.get("totp_secret", "").strip()

    if is_mteam:
        if not username or not password:
            return TaskResult.need_action("M-Team 未配置用户名或密码", action="cookie", cooldown=True)
        return _run_mteam(ctx, site_url, username, password, totp_secret)

    # 2. 浏览器流程：遇 CF 盾的会话签到（如 KamePT）或账密自动登录（如 AGSV / 常规 NexusPHP）
    with ctx.browser(engine="camoufox") as br:
        if mode == "attend_http" and merged_cookies:
            _inject_cookies_if_needed(br, site_url, merged_cookies)
        page = br.open(f"{site_url}/index.php")

        dialog_msgs: list[str] = []
        validate_json: dict[str, Any] | None = None

        def _on_dialog(dialog) -> None:
            dialog_msgs.append(dialog.message)
            try:
                dialog.dismiss()
            except Exception:
                pass

        def _on_response(resp) -> None:
            nonlocal validate_json
            if "loginvalidate.php" in resp.url.lower():
                try:
                    data = resp.json()
                    if isinstance(data, dict):
                        validate_json = data
                except Exception:
                    pass

        page.on("dialog", _on_dialog)
        page.on("response", _on_response)

        ctx.solvers.turnstile(page, timeout=40.0)
        time.sleep(1.8)

        html_now = page.content()
        if _is_gateway_error(200, html_now):
            ctx.log.warning(f"{site_url} 浏览器访问遇源站 5xx 抖动，5s 后刷新重试一次...")
            time.sleep(5.0)
            page.goto(f"{site_url}/index.php", wait_until="domcontentloaded", timeout=25000)
            ctx.solvers.turnstile(page, timeout=35.0)
            time.sleep(1.5)
            html_now = page.content()
            if _is_gateway_error(200, html_now):
                shot = ctx.save_screenshot(page, "pt_gateway_timeout")
                return TaskResult.failed(f"{site_url} 源站临时超时 (Cloudflare 5xx)，请稍后重试", screenshot=shot)

        if _is_logged_in(page.url, html_now) and page.locator("input[type='password']").count() == 0:
            attend_url = discover_attendance_url(site_url, html_now)
            ctx.log.info(f"浏览器会话有效（已过盾），正在访问签到页: {attend_url}")
            page.goto(attend_url, wait_until="domcontentloaded", timeout=25000)
            ctx.solvers.turnstile(page, timeout=25.0)
            time.sleep(1.5)
            att_html = page.content()
            if _is_logged_in(page.url, att_html):
                if parse_attendance_post_form(site_url, att_html):
                    sub_btn = page.locator("form[action*='attendance'] input[type='submit'], input[value*='立即签到']").first
                    if sub_btn.count() > 0:
                        ctx.log.info("浏览器内点击二次确认签到按钮...")
                        sub_btn.click()
                        time.sleep(2.5)
                        att_html = page.content()
                ctx.session.save_from_browser(br)
                summary = parse_magic_and_streak(att_html)
                ctx.log.info(f"浏览器会话打卡成功: {summary}")
                return TaskResult.ok(summary, slot_tag="Camoufox · 过盾")

        if not username or not password:
            shot = ctx.save_screenshot(page, "pt_session_expired")
            return TaskResult.need_action(
                f"{site_url} 会话已失效且未配置账号密码，请在面板导入新 Cookie 或补充账密",
                action="cookie",
                screenshot=shot,
                cooldown=True,
            )

        if "login" not in page.url.lower() and page.locator("input[type='password']").count() == 0:
            page.goto(f"{site_url}/login.php", wait_until="domcontentloaded", timeout=25000)
            ctx.solvers.turnstile(page, timeout=35.0)
            time.sleep(1.5)

        user_el = page.locator("#username, input[name='username'], input[name='email']").first
        pass_el = page.locator("#password, input[name='password'], input[type='password']").first
        if user_el.count() == 0 or pass_el.count() == 0:
            if _is_gateway_error(200, page.content()):
                shot = ctx.save_screenshot(page, "pt_gateway_timeout")
                return TaskResult.failed(f"{site_url} 登录页源站临时超时 (Cloudflare 5xx)，请稍后重试", screenshot=shot)
            shot = ctx.save_screenshot(page, "pt_login_form_missing")
            return TaskResult.failed(f"{site_url} 未检测到登录输入框，请查看现场截图", screenshot=shot)

        user_el.fill(username)
        pass_el.fill(password)

        inline_otp = page.locator("#two_step_code, input[name='two_step_code']").first
        if totp_secret and inline_otp.count() > 0 and inline_otp.is_visible():
            inline_otp.fill(ctx.solvers.totp(totp_secret))
            ctx.log.info("已填入登录表单内置二步验证码")

        captcha_input = page.locator("input[name='imagestring']").first
        captcha_img = page.locator("img[src*='image.php']").first
        if captcha_input.count() > 0 and captcha_input.is_visible() and captcha_img.count() > 0:
            code = ctx.solvers.ocr(captcha_img.screenshot()).upper()
            if code:
                captcha_input.fill(code)
                ctx.log.info(f"已识别登录图形验证码（长度 {len(code)}）")

        submit = page.locator(
            "#loginBtn, button[type='submit'], input[type='submit'], button:has-text('登录'), button:has-text('登 錄')"
        ).first
        submit.click()

        deadline = time.monotonic() + 10.0
        while time.monotonic() < deadline:
            if "login" not in page.url.lower():
                break
            if validate_json is not None or dialog_msgs:
                time.sleep(0.8)
                break
            time.sleep(0.35)

        err_msg = _extract_login_error(page, dialog_msgs, validate_json)
        if err_msg and "login" in page.url.lower():
            shot = ctx.save_screenshot(page, "pt_login_rejected")
            return TaskResult.need_action(
                f"{site_url} 登录被拒绝：{err_msg}（已自动暂停以防锁 IP，请核对凭据）",
                action="cookie",
                screenshot=shot,
                cooldown=True,
            )

        otp_step2 = page.locator("#otp-code, input[name='two_step_code'], input[name='otp']").first
        if "login" in page.url.lower() and totp_secret and otp_step2.count() > 0 and otp_step2.is_visible():
            otp_step2.fill(ctx.solvers.totp(totp_secret))
            ctx.log.info("已提交第二步 TOTP 验证码")
            page.locator("#loginBtn, button[type='submit'], input[type='submit']").first.click()
            time.sleep(4.0)

        if "login" in page.url.lower():
            shot = ctx.save_screenshot(page, "pt_login_failed")
            return TaskResult.failed(f"{site_url} 登录后仍停留在登录页，请查看现场截图", screenshot=shot)

        ctx.session.save_from_browser(br)
        ctx.log.info("账密登录成功，已保存加密会话，正在访问签到页")
        attend_url = discover_attendance_url(site_url, page.content())
        page.goto(attend_url, wait_until="domcontentloaded", timeout=25000)
        ctx.solvers.turnstile(page, timeout=25.0)
        time.sleep(1.5)

        final_html = page.content()
        if "login" in page.url.lower():
            shot = ctx.save_screenshot(page, "pt_attend_redirect_login")
            return TaskResult.failed(f"{site_url} 访问签到页时回跳登录页，请查看现场截图", screenshot=shot)

        if parse_attendance_post_form(site_url, final_html):
            sub_btn = page.locator("form[action*='attendance'] input[type='submit'], input[value*='立即签到']").first
            if sub_btn.count() > 0:
                ctx.log.info("浏览器内点击二次确认签到按钮...")
                sub_btn.click()
                time.sleep(2.5)
                final_html = page.content()

        ctx.session.save_from_browser(br)
        summary = parse_magic_and_streak(final_html)
        ctx.log.info(f"PT 账密登录并打卡成功: {summary}")
        return TaskResult.ok(summary, slot_tag="Camoufox · 账密")
