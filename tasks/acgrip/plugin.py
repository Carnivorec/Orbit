"""Anime 字幕论坛 (bbs.acgrip.com) 每日签到与 30 天红包任务插件。

采用账密自动登录为主（勾选 30 天自动登录持久化会话，失效时自动重登），
优先走纯 HTTP (curl_cffi)，遇 Cloudflare 挑战自动回退 Camoufox 过 Turnstile。
"""

from __future__ import annotations

import hashlib
import html as html_lib
import random
import re
import time
from typing import Any, Protocol
from urllib.parse import urlencode, urljoin, urlsplit

from orbit_sdk import TaskContext, TaskResult

META = {
    "id": "acgrip",
    "name": "Anime 字幕论坛签到与红包",
    "version": "1.0.1",
    "description": "账密自动登录 bbs.acgrip.com（失效自动重登，遇 Cloudflare 盾切 Camoufox），完成 DSU 每日签到并自动检查领取 30 天一次的红包任务。",
    "needs_browser": True,
    "default_engine": "camoufox",
    "default_cron": "15 6 * * *",
    "interactive_auth": ["cookie"],
    "extra_deps": [],
}

DEFAULT_BASE_URL = "https://bbs.acgrip.com"
SIGN_PAGE_PATH = "/dsu_paulsign-sign.html"
SIGN_FALLBACK_PATH = "/plugin.php?id=dsu_paulsign:sign"
LOGIN_PAGE_PATH = "/member.php?mod=logging&action=login"

MOOD_CODES = ("kx", "ng", "ym", "wl", "nu", "ch", "fd", "yl", "shuai")
DEFAULT_SAY_POOL = (
    "日常冒泡签到~",
    "今天也来逛逛~",
    "每日签到打卡~",
    "一切随缘~",
    "签到领活跃度~",
)

_CF_HINTS = (
    "just a moment",
    "challenge-platform",
    "cf-turnstile",
    "attention required",
    "请验证您是真人",
    "正在进行安全验证",
    "verify you are human",
)

_LOGIN_ERROR_HINTS = (
    "密码错误",
    "密码不正确",
    "登录失败",
    "还可以尝试",
    "密码空或包含非法字符",
    "安全提问",
    "回答错误",
    "账号不存在",
    "用户不存在",
    "已被锁定",
    "被锁定",
    "已被禁用",
    "被禁止",
    "尝试次数过多",
    "15 分钟后重新登录",
)

_SIGNED_MARKERS = (
    "【今天已签到】",
    "您今天已经签到",
    "今天已经签到",
    "今日已经签到",
    "今日已签到",
    "您今日已经签到",
    "已经签到过了",
    "请明天再来",
)

_SIGN_SUCCESS_MARKERS = (
    "恭喜你签到成功",
    "恭喜您签到成功",
    "签到成功",
    "获得随机奖励",
)

_TASK_DONE_MARKERS = (
    "任务已成功完成",
    "恭喜您，任务已成功完成",
    "恭喜您,任务已成功完成",
    "您已获得奖励",
    "您将收到站短通知",
    "领取成功",
)


class _CloudflareChallengeError(RuntimeError):
    """HTTP 请求命中 Cloudflare 挑战页，需要切换浏览器通道。"""


class _FetchResp:
    __slots__ = ("status_code", "url", "text")

    def __init__(self, *, status_code: int, url: str, text: str) -> None:
        self.status_code = status_code
        self.url = url
        self.text = text


class _Fetcher(Protocol):
    def get(self, url: str, *, referer: str | None = None) -> _FetchResp: ...
    def post(self, url: str, data: dict[str, str], *, referer: str | None = None) -> _FetchResp: ...


# ---------- HTML / 文本解析纯函数（供单元测试与双通道复用） ----------


def _is_cf_challenge(status_code: int, text: str) -> bool:
    if status_code in (403, 503):
        low = text[:8000].lower()
        if any(h in low for h in _CF_HINTS) or "cloudflare" in low:
            return True
        # 403/503 且不是正常 Discuz 页面（没有 discuz_uid 与 formhash）也按防护处理
        if "discuz_uid" not in text and "Powered by Discuz" not in text:
            return True
    low = text[:6000].lower()
    return any(h in low for h in _CF_HINTS)


def _strip_html(raw: str) -> str:
    """将 Discuz AJAX XML / HTML 剥离成单行纯文本，便于稳健匹配与日志输出。"""
    text = raw or ""
    cdata = re.search(r"<!\[CDATA\[([\s\S]*?)\]\]>", text)
    if cdata:
        text = cdata.group(1)
    text = re.sub(r"<script[\s\S]*?</script>", " ", text, flags=re.I)
    text = re.sub(r"<style[\s\S]*?</style>", " ", text, flags=re.I)
    text = re.sub(r"<[^>]+>", " ", text)
    text = html_lib.unescape(text)
    return " ".join(text.split())


def _discuz_pwmd5(password: str) -> str:
    """复刻 Discuz static/js/md5.js 的 hex_md5（chrsz=8, hexcase=0）。"""
    raw = bytes(ord(ch) & 0xFF for ch in password)
    return hashlib.md5(raw).hexdigest()


def _extract_discuz_uid(html: str) -> int:
    m = re.search(r"discuz_uid\s*=\s*['\"](\d+)['\"]", html)
    if m:
        try:
            return int(m.group(1))
        except ValueError:
            return 0
    return 0


def _is_logged_in_html(html: str) -> bool:
    uid = _extract_discuz_uid(html)
    if uid > 0:
        return True
    if "您需要先登录才能继续本操作" in html:
        return False
    if re.search(r"discuz_uid\s*=\s*['\"]0['\"]", html):
        return False
    return any(k in html for k in ("action=logout", "欢迎您回来", "succeedhandle_"))


def _extract_formhash(html: str) -> str:
    m = re.search(r'<input[^>]+name=["\']formhash["\'][^>]+value=["\']([0-9a-fA-F]{4,32})["\']', html, re.I)
    if m:
        return m.group(1)
    m = re.search(r'value=["\']([0-9a-fA-F]{4,32})["\'][^>]+name=["\']formhash["\']', html, re.I)
    if m:
        return m.group(1)
    m = re.search(r"formhash=([0-9a-fA-F]{6,16})", html)
    return m.group(1) if m else ""


def _parse_login_form(html: str, base_url: str) -> dict[str, Any]:
    """解析 Discuz 登录页表单结构：action、formhash、是否启用 pwmd5、是否存在验证码。"""
    form_m = re.search(
        r'(<form[^>]+(?:id=["\']loginform_[^"\']+["\']|name=["\']login["\'])[\s\S]*?</form>)',
        html,
        re.I,
    )
    form_html = form_m.group(1) if form_m else html
    action_m = re.search(r'action=["\']([^"\']+)["\']', form_html, re.I)
    action_raw = html_lib.unescape(action_m.group(1)) if action_m else ""
    action_url = urljoin(base_url + "/", action_raw) if action_raw else f"{base_url}{LOGIN_PAGE_PATH}&loginsubmit=yes"
    formhash = _extract_formhash(form_html) or _extract_formhash(html)
    uses_pwmd5 = "pwmd5(" in form_html or "static/js/md5.js" in html
    has_captcha = bool(re.search(r'name=["\'](?:seccodeverify|secanswer)["\']', form_html, re.I))
    return {
        "found": bool(form_m and action_raw),
        "action_url": action_url,
        "formhash": formhash,
        "uses_pwmd5": uses_pwmd5,
        "has_captcha": has_captcha,
    }


def _extract_login_error(raw_resp: str) -> str:
    txt = _strip_html(raw_resp)
    if "欢迎您回来" in txt or "succeedhandle_" in raw_resp:
        return ""
    for hint in _LOGIN_ERROR_HINTS:
        if hint in txt:
            # 优先截出包含核心提示的紧凑片段
            m = re.search(r"([^。！!]*?(?:" + re.escape(hint) + r")[^。！!]*[。！!]?)", txt)
            return (m.group(1).strip() if m else txt[:140])[:160]
    if "errorhandle_" in raw_resp:
        m = re.search(r"errorhandle_[^(]+\(\s*['\"]([^'\"]+)['\"]", raw_resp)
        if m:
            return html_lib.unescape(m.group(1)).strip()[:160]
    return ""


def _resolve_loginfield(configured: str, username: str) -> str:
    val = (configured or "auto").strip().lower()
    if val in ("username", "email"):
        return val
    return "email" if "@" in username else "username"


def _parse_sign_stats(html: str) -> dict[str, str]:
    """提取 DSU 签到服务台的用户统计（累计天数、本月天数、总奖励、上次奖励、等级）。"""
    txt = _strip_html(html)
    stats: dict[str, str] = {}
    m_total = re.search(r"累计已签到\s*[:：]\s*(\d+)\s*天", txt)
    if m_total:
        stats["total_days"] = m_total.group(1)
    m_month = re.search(r"本月已累计签到\s*[:：]\s*(\d+)\s*天", txt)
    if m_month:
        stats["month_days"] = m_month.group(1)
    m_last = re.search(r"上次获得的奖励为\s*[:：]\s*([^\s,.，。]+(?:\s*\d+)?)", txt)
    if m_last:
        stats["last_reward"] = m_last.group(1).strip()
    m_sum = re.search(r"目前获得的总奖励为\s*[:：]\s*([^\s,.，。]+(?:\s*\d+)?)", txt)
    if m_sum:
        stats["total_reward"] = m_sum.group(1).strip()
    m_lv = re.search(r"目前的等级\s*[:：]\s*(\[[^\]]+\][^\s,.，。]+)", txt)
    if m_lv:
        stats["level"] = m_lv.group(1).strip()
    return stats


def _parse_sign_page(html: str, base_url: str) -> dict[str, Any]:
    """解析 dsu_paulsign 签到页：是否已签到、表单 action、formhash、统计信息。"""
    form_m = re.search(r'(<form[^>]+id=["\']qiandao["\'][\s\S]*?</form>)', html, re.I)
    form_html = form_m.group(1) if form_m else ""
    action_url = ""
    if form_html:
        act_m = re.search(r'action=["\']([^"\']+)["\']', form_html, re.I)
        if act_m:
            action_url = urljoin(base_url + "/", html_lib.unescape(act_m.group(1)))
    formhash = _extract_formhash(form_html) or _extract_formhash(html)
    txt = _strip_html(html)
    has_form = bool(form_m)
    already_signed = (not has_form) and (
        any(m in txt for m in _SIGNED_MARKERS) or ("签到服务台" in txt and "今天未签到" not in txt)
    )
    return {
        "has_form": has_form,
        "already_signed": already_signed,
        "action_url": action_url or f"{base_url}/plugin.php?id=dsu_paulsign:sign&operation=qiandao&infloat=1",
        "formhash": formhash,
        "stats": _parse_sign_stats(html),
    }


def _parse_sign_submit_response(raw_resp: str) -> tuple[str, str]:
    """解析 DSU 签到 POST 回执，返回 (status, detail)。

    status 取值：signed / already / failed
    """
    txt = _strip_html(raw_resp)
    if any(m in txt for m in _SIGNED_MARKERS):
        return "already", txt[:140]
    if any(m in txt for m in _SIGN_SUCCESS_MARKERS):
        m_rew = re.search(r"获得(?:随机)?奖励\s*([^\s!！。,.，]+(?:\s*\d+\s*[^\s!！。,.，]*)?)", txt)
        if m_rew:
            return "signed", m_rew.group(1).strip()
        m_act = re.search(r"(活跃度\s*\+?\s*\d+|VC币\s*\+?\s*\d+)", txt)
        if m_act:
            return "signed", m_act.group(1).strip()
        return "signed", ""
    # 某些 DSU 版本成功时仅通过 JS 刷新页面或提示“成功”
    if "恭喜" in txt and "签到" in txt and "失败" not in txt and "错误" not in txt:
        return "signed", ""
    return "failed", txt[:160] or "签到接口返回空响应"


def _find_task_action_href(html: str, *, action: str, task_id: int) -> str:
    """在任务详情页 HTML 中查找指定 task_id 的 do=apply 或 do=draw 链接。"""
    pattern = re.compile(r'href=["\']([^"\']*home\.php\?[^"\']*mod=task[^"\']*)["\']', re.I)
    for m in pattern.finditer(html):
        href = html_lib.unescape(m.group(1))
        if f"do={action}" in href and re.search(rf"(?:^|[?&])id={task_id}(?:$|[&#])", href):
            return href
    return ""


def _parse_task_view(html: str, *, task_id: int) -> dict[str, Any]:
    """解析 Discuz 任务详情页（home.php?mod=task&do=view&id=N）。"""
    apply_href = _find_task_action_href(html, action="apply", task_id=task_id)
    draw_href = _find_task_action_href(html, action="draw", task_id=task_id)

    title_m = re.search(r'<h1[^>]*class=["\'][^"\']*xs2[^"\']*["\'][^>]*>(.*?)</h1>', html, re.I | re.S)
    title = _strip_html(title_m.group(1)) if title_m else f"任务 #{task_id}"

    reward = ""
    rew_m = re.search(r"<th[^>]*>\s*奖励\s*</th>\s*<td[^>]*>([\s\S]*?)</td>", html, re.I)
    if rew_m:
        reward = _strip_html(rew_m.group(1))
        reward = re.sub(r"^积分\s+", "", reward)

    txt = _strip_html(html)
    body_m = re.search(r'<div[^>]+id=["\']messagetext["\'][^>]*>([\s\S]*?)</div>', html, re.I)
    if not body_m:
        body_m = re.search(r'<div[^>]+class=["\'][^"\']*\bmn\b[^"\']*["\'][^>]*>([\s\S]*?)<div[^>]+class=["\'][^"\']*\bappl\b', html, re.I)
    preview_txt = _strip_html(body_m.group(1)) if body_m else txt

    next_time = ""
    m_next = re.search(r"(\d{4}-\d{1,2}-\d{1,2}\s+\d{1,2}:\d{2})\s*后可以再次申请", txt)
    if m_next:
        next_time = m_next.group(1)
    else:
        m_rel = re.search(r"(\d+\s*(?:天|小时|分钟)(?:\s*\d+\s*(?:小时|分钟))?)\s*后可以再次申请", txt)
        if m_rel:
            next_time = m_rel.group(1)

    last_done_m = re.search(r'完成于\s*<span[^>]+title=["\']([^"\']+)["\']', html, re.I)
    last_done = last_done_m.group(1).strip() if last_done_m else ""

    in_cooldown = (not apply_href and not draw_href) and (
        bool(next_time)
        or "后可以再次申请" in txt
        or "disallow.gif" in html
        or "您已经申请过此任务" in txt
        or "已经完成了此任务" in txt
    )

    if draw_href:
        state = "can_draw"
    elif apply_href:
        state = "can_apply"
    elif in_cooldown:
        state = "cooldown"
    else:
        state = "unknown"

    return {
        "state": state,
        "title": title,
        "reward": reward,
        "apply_href": apply_href,
        "draw_href": draw_href,
        "next_time": next_time,
        "last_done": last_done,
        "text_preview": preview_txt[:180],
    }


def _parse_task_action_response(raw_resp: str) -> tuple[str, str]:
    """解析 do=apply 或 do=draw 的页面响应，返回 (hint, preview)。"""
    txt = _strip_html(raw_resp)
    if any(m in txt for m in _TASK_DONE_MARKERS):
        return "done", txt[:160]
    if "任务申请成功" in txt or "申请成功" in txt:
        return "applied", txt[:160]
    if "后可以再次申请" in txt or "已经申请过此任务" in txt:
        return "cooldown", txt[:160]
    if any(k in txt for k in ("抱歉", "不存在", "无权", "人数已满", "失败", "条件")):
        return "error", txt[:160]
    return "unknown", txt[:160]


# ---------- HTTP / 浏览器双通道适配 ----------


def _cookie_domain_for_url(base_url: str) -> str:
    host = (urlsplit(base_url).hostname or "bbs.acgrip.com").strip().lower()
    parts = host.split(".")
    if len(parts) >= 2:
        return "." + ".".join(parts[-2:])
    return host


def _load_initial_cookies(ctx: TaskContext, base_url: str) -> dict[str, str]:
    host = (urlsplit(base_url).hostname or "").lower()
    root = _cookie_domain_for_url(base_url).lstrip(".")
    # 优先读取上次账密登录持久化下来的会话，避免过期 secrets.cookie 覆盖新会话
    cookies = ctx.session.load_cookies_dict(root)
    if not cookies and host:
        cookies = ctx.session.load_cookies_dict(host)
    if not cookies:
        cookies = ctx.session.load_cookies_dict()
    if not cookies:
        raw = ctx.secrets.get("cookie", "").strip()
        if raw.lower().startswith("cookie:"):
            raw = raw.split(":", 1)[1].strip()
        for part in raw.split(";"):
            if "=" in part:
                k, v = part.split("=", 1)
                if k.strip():
                    cookies[k.strip()] = v.strip()
    return cookies


class _HttpFetcher:
    def __init__(self, sess: Any, base_url: str) -> None:
        self.sess = sess
        self.base_url = base_url.rstrip("/")

    def get(self, url: str, *, referer: str | None = None) -> _FetchResp:
        headers = {
            "Referer": referer or f"{self.base_url}/",
            "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
        }
        resp = self.sess.get(url, headers=headers, allow_redirects=True)
        text = resp.text
        if _is_cf_challenge(resp.status_code, text):
            raise _CloudflareChallengeError(f"HTTP {resp.status_code}")
        return _FetchResp(status_code=resp.status_code, url=str(resp.url), text=text)

    def post(self, url: str, data: dict[str, str], *, referer: str | None = None) -> _FetchResp:
        headers = {
            "Referer": referer or f"{self.base_url}/",
            "Origin": self.base_url,
            "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
            "X-Requested-With": "XMLHttpRequest",
        }
        resp = self.sess.post(url, data=data, headers=headers, allow_redirects=True)
        text = resp.text
        if _is_cf_challenge(resp.status_code, text):
            raise _CloudflareChallengeError(f"HTTP {resp.status_code}")
        return _FetchResp(status_code=resp.status_code, url=str(resp.url), text=text)


class _BrowserFetcher:
    """在已通过 Cloudflare 的真实 Camoufox 页面上下文中执行同源 fetch。"""

    def __init__(self, page: Any, base_url: str) -> None:
        self.page = page
        self.base_url = base_url.rstrip("/")

    def get(self, url: str, *, referer: str | None = None) -> _FetchResp:
        res = self.page.evaluate(
            """async ({ url }) => {
                const r = await fetch(url, {
                    method: 'GET',
                    credentials: 'include',
                    redirect: 'follow',
                    signal: AbortSignal.timeout(25000),
                });
                return { status: r.status, url: r.url, text: await r.text() };
            }""",
            {"url": url},
        )
        return _FetchResp(status_code=int(res["status"]), url=str(res["url"]), text=str(res["text"]))

    def post(self, url: str, data: dict[str, str], *, referer: str | None = None) -> _FetchResp:
        body = urlencode(data)
        res = self.page.evaluate(
            """async ({ url, body }) => {
                const r = await fetch(url, {
                    method: 'POST',
                    credentials: 'include',
                    redirect: 'follow',
                    headers: {
                        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
                        'X-Requested-With': 'XMLHttpRequest',
                    },
                    body,
                    signal: AbortSignal.timeout(25000),
                });
                return { status: r.status, url: r.url, text: await r.text() };
            }""",
            {"url": url, "body": body},
        )
        return _FetchResp(status_code=int(res["status"]), url=str(res["url"]), text=str(res["text"]))


def _export_curl_cookies(sess: Any) -> dict[str, str]:
    out: dict[str, str] = {}
    jar = getattr(sess.cookies, "jar", None)
    if jar is not None:
        for cookie in jar:
            name = getattr(cookie, "name", "")
            value = getattr(cookie, "value", None)
            if name and value is not None and value != "deleted":
                out[str(name)] = str(value)
        return out
    try:
        for k, v in sess.cookies.items():
            if k and v is not None and v != "deleted":
                out[str(k)] = str(v)
    except Exception:
        pass
    return out


# ---------- 业务流程：登录、签到、30 天红包 ----------


def _http_login(
    ctx: TaskContext,
    fetcher: _HttpFetcher,
    *,
    base_url: str,
    username: str,
    password: str,
    loginfield_cfg: str,
    questionid: str,
    answer: str,
) -> tuple[bool, str, bool]:
    """纯 HTTP 账密登录。返回 (ok, message, fatal_credentials)。"""
    login_page_url = f"{base_url}{LOGIN_PAGE_PATH}"
    r_get = fetcher.get(login_page_url, referer=f"{base_url}/")
    if _is_logged_in_html(r_get.text):
        return True, "会话已有效", False

    form = _parse_login_form(r_get.text, base_url)
    if not form["found"] or not form["formhash"]:
        return False, "未在登录页解析到有效登录表单或 formhash", False
    if form["has_captcha"]:
        return False, "登录页启用了图形或问答验证码，切换浏览器处理", False

    action_url = form["action_url"]
    if "inajax=1" not in action_url:
        action_url += "&inajax=1" if "?" in action_url else "?inajax=1"

    submitted_pw = _discuz_pwmd5(password) if form["uses_pwmd5"] else password
    loginfield = _resolve_loginfield(loginfield_cfg, username)

    payload = {
        "formhash": form["formhash"],
        "referer": f"{base_url}{SIGN_PAGE_PATH}",
        "loginfield": loginfield,
        "username": username,
        "password": submitted_pw,
        "questionid": questionid or "0",
        "answer": answer if (questionid and questionid != "0") else "",
        "cookietime": "2592000",
        "loginsubmit": "true",
    }
    ctx.log.info(f"正在使用账号密码登录 {base_url}（类型={loginfield}，30 天持久会话）...")
    r_post = fetcher.post(action_url, payload, referer=login_page_url)

    err = _extract_login_error(r_post.text)
    if err:
        return False, err, True

    # 复查是否真正拿到登录态（核验 discuz_uid > 0）
    r_verify = fetcher.get(f"{base_url}{SIGN_PAGE_PATH}", referer=login_page_url)
    if _is_logged_in_html(r_verify.text):
        uid = _extract_discuz_uid(r_verify.text)
        ctx.log.info(f"纯 HTTP 账密登录成功（uid={uid}）")
        return True, f"登录成功 (uid={uid})", False

    preview = _strip_html(r_post.text)[:140]
    return False, f"提交登录后未确认进入登录态（返回: {preview or '空'}）", False


def _choose_say_payload(ctx: TaskContext) -> tuple[str, str, str]:
    mode = str(ctx.config.get("say_mode") or "3").strip()
    if mode not in ("1", "2", "3"):
        mode = "3"
    if mode == "1":
        msg = str(ctx.config.get("todaysay") or "").strip()
        if len(msg) < 3:
            msg = random.choice(DEFAULT_SAY_POOL)
        return "1", msg[:50], "0"
    if mode == "2":
        return "2", "", str(random.randint(0, 7))
    return "3", "", "0"


def _choose_mood(ctx: TaskContext) -> str:
    cfg_mood = str(ctx.config.get("mood") or "random").strip().lower()
    if cfg_mood in MOOD_CODES:
        return cfg_mood
    return random.choice(MOOD_CODES)


def _run_daily_signin(
    ctx: TaskContext,
    fetcher: _Fetcher,
    *,
    base_url: str,
    prefetched_html: str | None = None,
) -> tuple[bool, str, dict[str, Any]]:
    """执行 DSU 每日签到，返回 (ok, 摘要文案, 结构化数据)。"""
    sign_url = f"{base_url}{SIGN_PAGE_PATH}"
    if prefetched_html is not None:
        page_html = prefetched_html
    else:
        r_page = fetcher.get(sign_url, referer=f"{base_url}/")
        if r_page.status_code == 404:
            sign_url = f"{base_url}{SIGN_FALLBACK_PATH}"
            r_page = fetcher.get(sign_url, referer=f"{base_url}/")
        page_html = r_page.text

    if not _is_logged_in_html(page_html):
        return False, "签到页提示未登录", {"status": "unauthenticated"}

    parsed = _parse_sign_page(page_html, base_url)
    stats = parsed["stats"]

    if parsed["already_signed"]:
        extra = []
        if stats.get("total_days"):
            extra.append(f"累计 {stats['total_days']} 天")
        if stats.get("last_reward"):
            extra.append(f"上次 {stats['last_reward']}")
        detail = f"（{'，'.join(extra)}）" if extra else ""
        ctx.log.info(f"今日已完成签到{detail}")
        return True, f"今日已签到{detail}", {"status": "already", "stats": stats}

    if not parsed["has_form"] or not parsed["formhash"]:
        return False, "签到页未发现签到表单或 formhash，站点模板可能已变更", {"status": "failed"}

    mood = _choose_mood(ctx)
    qdmode, todaysay, fastreply = _choose_say_payload(ctx)
    post_url = parsed["action_url"]
    if "inajax=1" not in post_url:
        post_url += "&inajax=1" if "?" in post_url else "?inajax=1"

    ctx.log.info(f"提交每日签到（mood={mood}, qdmode={qdmode}）...")
    r_post = fetcher.post(
        post_url,
        {
            "formhash": parsed["formhash"],
            "qdxq": mood,
            "qdmode": qdmode,
            "todaysay": todaysay,
            "fastreply": fastreply,
        },
        referer=sign_url,
    )
    status, detail = _parse_sign_submit_response(r_post.text)
    ctx.log.info(f"签到接口响应解析: status={status}, detail={detail or '无额外文本'}")

    # 复查签到页获取最新累计天数与严格回执校验
    verify_stats = stats
    verify_signed = False
    try:
        r_after = fetcher.get(sign_url, referer=sign_url)
        after_parsed = _parse_sign_page(r_after.text, base_url)
        verify_stats = after_parsed["stats"] or stats
        verify_signed = after_parsed["already_signed"]
    except _CloudflareChallengeError:
        raise
    except Exception as exc:
        ctx.log.warn(f"签到后复查页面异常（不影响已确认回执）：{exc}")

    if status == "signed" or (status == "failed" and verify_signed):
        parts: list[str] = []
        if detail and status == "signed":
            parts.append(detail)
        elif verify_stats.get("last_reward"):
            parts.append(verify_stats["last_reward"])
        if verify_stats.get("total_days"):
            parts.append(f"累计 {verify_stats['total_days']} 天")
        suffix = f"（{'，'.join(parts)}）" if parts else ""
        return True, f"每日签到成功{suffix}", {"status": "signed", "reward": detail, "stats": verify_stats}

    if status == "already":
        suffix = f"（累计 {verify_stats['total_days']} 天）" if verify_stats.get("total_days") else ""
        return True, f"今日已签到{suffix}", {"status": "already", "stats": verify_stats}

    return False, f"每日签到失败：{detail}", {"status": "failed", "detail": detail}


def _run_redpacket_task(
    ctx: TaskContext,
    fetcher: _Fetcher,
    *,
    base_url: str,
    task_id: int,
) -> tuple[bool, str, dict[str, Any]]:
    """检查并领取 30 天一次的 Discuz 红包任务，返回 (ok, 摘要文案, 结构化数据)。"""
    view_url = f"{base_url}/home.php?mod=task&do=view&id={task_id}"
    r_view = fetcher.get(view_url, referer=f"{base_url}/home.php?mod=task")
    if not _is_logged_in_html(r_view.text):
        return False, "红包任务页提示未登录", {"status": "unauthenticated"}

    info = _parse_task_view(r_view.text, task_id=task_id)
    ctx.log.info(
        f"红包任务 #{task_id}（{info['title']}）状态={info['state']}"
        + (f"，奖励={info['reward']}" if info["reward"] else "")
        + (f"，下次可领={info['next_time']}" if info["next_time"] else "")
    )

    if info["state"] == "cooldown":
        if info["next_time"]:
            return True, f"红包冷却中（{info['next_time']} 后可领）", {"status": "cooldown", **info}
        return True, "红包冷却中（未到 30 天周期）", {"status": "cooldown", **info}

    if info["state"] == "unknown":
        return (
            False,
            f"红包任务状态异常（未见申请/领奖入口或冷却倒计时：{info['text_preview'][:80]}）",
            {"status": "failed", **info},
        )

    action_hint = ""
    action_preview = ""

    # 步骤 1：如果可申请，先执行 do=apply
    if info["state"] == "can_apply" and info["apply_href"]:
        apply_url = urljoin(base_url + "/", info["apply_href"])
        ctx.log.info(f"红包可领取，正在申请任务: {apply_url}")
        r_apply = fetcher.get(apply_url, referer=view_url)
        action_hint, action_preview = _parse_task_action_response(r_apply.text)
        ctx.log.info(f"红包申请返回: hint={action_hint}, msg={action_preview[:100]}")

        # 申请后复查任务详情页：确认是已自动发奖，还是需要第二步 do=draw
        r_check = fetcher.get(view_url, referer=apply_url)
        info = _parse_task_view(r_check.text, task_id=task_id)

    # 步骤 2：如果进入待领奖态（do=draw），执行领奖并再次复查
    if info["state"] == "can_draw" and info["draw_href"]:
        draw_url = urljoin(base_url + "/", info["draw_href"])
        ctx.log.info(f"正在领取红包任务奖励: {draw_url}")
        r_draw = fetcher.get(draw_url, referer=view_url)
        action_hint, action_preview = _parse_task_action_response(r_draw.text)
        ctx.log.info(f"红包领奖返回: hint={action_hint}, msg={action_preview[:100]}")

        r_after = fetcher.get(view_url, referer=draw_url)
        info = _parse_task_view(r_after.text, task_id=task_id)

    # 严格回执核验：必须复查变为 cooldown（已完成）或明确返回完成提示
    if info["state"] == "cooldown" or action_hint == "done":
        parts = []
        if info["reward"]:
            parts.append(info["reward"])
        if info["next_time"]:
            parts.append(f"下次 {info['next_time']}")
        suffix = f"（{'，'.join(parts)}）" if parts else ""
        return True, f"红包已领取{suffix}", {"status": "claimed", **info}

    return (
        False,
        f"红包领取未确认完成（{action_preview[:90] or info['text_preview'][:90]}）",
        {"status": "failed", **info},
    )


def _execute_tasks_with_fetcher(
    ctx: TaskContext,
    fetcher: _Fetcher,
    *,
    base_url: str,
    enable_signin: bool,
    enable_redpacket: bool,
    task_id: int,
    slot_tag: str,
    prefetched_sign_html: str | None = None,
) -> TaskResult:
    summaries: list[str] = []
    data: dict[str, Any] = {}
    ok_count = 0
    fail_count = 0

    if enable_signin:
        ok, msg, sdata = _run_daily_signin(ctx, fetcher, base_url=base_url, prefetched_html=prefetched_sign_html)
        summaries.append(msg)
        data["signin"] = sdata
        if ok:
            ok_count += 1
        else:
            fail_count += 1

    if enable_redpacket:
        ok, msg, rdata = _run_redpacket_task(ctx, fetcher, base_url=base_url, task_id=task_id)
        summaries.append(msg)
        data["redpacket"] = rdata
        if ok:
            ok_count += 1
        else:
            fail_count += 1

    summary = "；".join(summaries) if summaries else "未启用任何子任务（请勾选每日签到或红包任务）"
    if fail_count == 0:
        return TaskResult.ok(summary, data=data, slot_tag=slot_tag)
    if ok_count > 0:
        return TaskResult.partial(summary, data=data)
    return TaskResult.failed(summary, data=data)


def _run_via_browser(
    ctx: TaskContext,
    *,
    base_url: str,
    username: str,
    password: str,
    loginfield_cfg: str,
    questionid: str,
    answer: str,
    initial_cookies: dict[str, str],
    enable_signin: bool,
    enable_redpacket: bool,
    task_id: int,
) -> TaskResult:
    """Camoufox 浏览器回退通道：过 Cloudflare Turnstile、原生账密登录并复用同一套业务状态机。"""
    entry_url = f"{base_url}{SIGN_PAGE_PATH}" if enable_signin else f"{base_url}/home.php?mod=task&do=view&id={task_id}"

    with ctx.browser(engine="camoufox") as br:
        if initial_cookies:
            dom = _cookie_domain_for_url(base_url)
            try:
                existing = {c.get("name") for c in br.context.cookies([base_url])}
            except Exception:
                existing = set()
            to_add = [
                {"name": k, "value": v, "domain": dom, "path": "/", "secure": base_url.startswith("https")}
                for k, v in initial_cookies.items()
                if k and k not in existing
            ]
            if to_add:
                try:
                    br.context.add_cookies(to_add)
                except Exception:
                    pass

        page = br.open(entry_url)
        if not ctx.solvers.turnstile(page, timeout=50.0):
            shot = ctx.save_screenshot(page, "acgrip_cf_timeout")
            return TaskResult.failed("Anime 字幕论坛 Cloudflare Turnstile 验证超时", screenshot=shot)

        time.sleep(1.5)
        html_now = page.content()
        logged_in = _is_logged_in_html(html_now)

        if not logged_in:
            if not username or not password:
                shot = ctx.save_screenshot(page, "acgrip_need_credentials")
                return TaskResult.need_action(
                    "会话已失效且未配置 Anime 字幕论坛用户名或密码",
                    action="cookie",
                    screenshot=shot,
                    cooldown=True,
                )

            login_url = f"{base_url}{LOGIN_PAGE_PATH}"
            ctx.log.info("浏览器通道跳转登录页执行账密登录...")
            page.goto(login_url, wait_until="domcontentloaded", timeout=30000)
            if not ctx.solvers.turnstile(page, timeout=50.0):
                shot = ctx.save_screenshot(page, "acgrip_login_cf_timeout")
                return TaskResult.failed("Anime 字幕论坛登录页 Turnstile 超时", screenshot=shot)

            time.sleep(1.0)
            login_html = page.content()
            if not _is_logged_in_html(login_html):
                loginfield = _resolve_loginfield(loginfield_cfg, username)
                lf_sel = page.locator("form[name='login'] select[name='loginfield']").first
                if lf_sel.count() > 0:
                    try:
                        lf_sel.select_option(loginfield)
                    except Exception:
                        pass

                u_inp = page.locator("form[name='login'] input[name='username']").first
                p_inp = page.locator("form[name='login'] input[name='password']").first
                if u_inp.count() == 0 or p_inp.count() == 0:
                    shot = ctx.save_screenshot(page, "acgrip_login_form_missing")
                    return TaskResult.failed("登录页未找到用户名或密码输入框", screenshot=shot)

                u_inp.fill(username)
                p_inp.fill(password)

                if questionid and questionid != "0":
                    q_sel = page.locator("form[name='login'] select[name='questionid']").first
                    if q_sel.count() > 0:
                        q_sel.select_option(questionid)
                        time.sleep(0.3)
                    ans_inp = page.locator("form[name='login'] input[name='answer']").first
                    if ans_inp.count() > 0 and answer:
                        ans_inp.fill(answer)

                chk = page.locator("form[name='login'] input[name='cookietime']").first
                if chk.count() > 0:
                    try:
                        chk.check()
                    except Exception:
                        pass

                sub = page.locator("form[name='login'] button[name='loginsubmit'], form[name='login'] button[type='submit']").first
                sub.click()

                # 等待登录 AJAX 回调或页面跳转
                for _ in range(20):
                    time.sleep(0.75)
                    cur_html = page.content()
                    if _is_logged_in_html(cur_html):
                        logged_in = True
                        break
                    err_txt = _extract_login_error(cur_html)
                    if err_txt:
                        shot = ctx.save_screenshot(page, "acgrip_login_rejected")
                        return TaskResult.need_action(
                            f"Anime 字幕论坛登录失败（已暂停调度防锁号）：{err_txt}",
                            action="cookie",
                            screenshot=shot,
                            cooldown=True,
                        )

                if not logged_in:
                    page.goto(entry_url, wait_until="domcontentloaded", timeout=30000)
                    time.sleep(1.0)
                    html_now = page.content()
                    logged_in = _is_logged_in_html(html_now)

        if not logged_in:
            shot = ctx.save_screenshot(page, "acgrip_login_failed")
            return TaskResult.failed("Camoufox 登录未成功进入登录态，请检查现场截图", screenshot=shot)

        ctx.session.save_from_browser(br)
        ctx.log.info("Camoufox 登录态已核验并持久化会话")

        fetcher = _BrowserFetcher(page, base_url)
        prefetched = html_now if (enable_signin and SIGN_PAGE_PATH in page.url and _is_logged_in_html(html_now)) else None
        res = _execute_tasks_with_fetcher(
            ctx,
            fetcher,
            base_url=base_url,
            enable_signin=enable_signin,
            enable_redpacket=enable_redpacket,
            task_id=task_id,
            slot_tag="Camoufox · 账密",
            prefetched_sign_html=prefetched,
        )
        if res.status in ("failed", "partial") and not res.screenshot:
            res.screenshot = ctx.save_screenshot(page, "acgrip_task_issue")
        return res


def run(ctx: TaskContext) -> TaskResult:
    base_url = str(ctx.config.get("base_url") or DEFAULT_BASE_URL).strip().rstrip("/")
    enable_signin = bool(ctx.config.get("enable_signin", True))
    enable_redpacket = bool(ctx.config.get("enable_redpacket", True))
    try:
        task_id = max(1, int(ctx.config.get("task_id") or 1))
    except (TypeError, ValueError):
        task_id = 1

    if not enable_signin and not enable_redpacket:
        return TaskResult.failed("请至少启用“每日签到”或“30 天红包任务”中的一项")

    username = ctx.secrets.get("username", "").strip()
    password = ctx.secrets.get("password", "").strip()
    loginfield_cfg = str(ctx.config.get("loginfield") or "auto").strip()
    questionid = str(ctx.config.get("questionid") or "0").strip()
    answer = ctx.secrets.get("answer", "").strip()

    initial_cookies = _load_initial_cookies(ctx, base_url)
    if not (username and password) and not initial_cookies:
        return TaskResult.need_action(
            "未配置 Anime 字幕论坛用户名和密码，请在任务设置中填写后保存",
            action="cookie",
            cooldown=True,
        )

    cookie_domain = _cookie_domain_for_url(base_url)
    host = (urlsplit(base_url).hostname or "bbs.acgrip.com").strip().lower()

    # 1. 优先纯 HTTP（curl_cffi 自动对齐 Camoufox Firefox 指纹与持久化 UA），零浏览器开销；遇 CF 或登录异常自动回退 Camoufox
    need_browser = False
    browser_reason = ""
    sess = ctx.curl_session()
    try:
        for k, v in initial_cookies.items():
            try:
                sess.cookies.set(k, v, domain=host, path="/")
            except Exception:
                pass

        fetcher = _HttpFetcher(sess, base_url)
        probe_url = f"{base_url}{SIGN_PAGE_PATH}" if enable_signin else f"{base_url}/home.php?mod=task&do=view&id={task_id}"
        prefetched_sign_html: str | None = None
        logged_in_via_relogin = False

        r_probe = fetcher.get(probe_url, referer=f"{base_url}/")
        if _is_logged_in_html(r_probe.text):
            ctx.log.info(f"复用已保存会话成功（uid={_extract_discuz_uid(r_probe.text)}）")
            if enable_signin:
                prefetched_sign_html = r_probe.text
        else:
            if not (username and password):
                return TaskResult.need_action(
                    "Anime 字幕论坛会话已失效且未配置用户名密码，请在实例设置填写账号密码",
                    action="cookie",
                    cooldown=True,
                )
            ctx.log.info("当前会话未登录或已失效，准备用账号密码自动重新登录")
            # 清空旧认证 Cookie，保留 cf_clearance（如有）重新走账密登录
            cf_clear = initial_cookies.get("cf_clearance")
            sess.cookies.clear()
            if cf_clear:
                try:
                    sess.cookies.set("cf_clearance", cf_clear, domain=cookie_domain, path="/")
                except Exception:
                    pass

            ok, login_msg, fatal = _http_login(
                ctx,
                fetcher,
                base_url=base_url,
                username=username,
                password=password,
                loginfield_cfg=loginfield_cfg,
                questionid=questionid,
                answer=answer,
            )
            if not ok:
                if fatal:
                    return TaskResult.need_action(
                        f"Anime 字幕论坛登录失败（已暂停调度防锁号）：{login_msg}",
                        action="cookie",
                        cooldown=True,
                    )
                need_browser = True
                browser_reason = login_msg
            else:
                logged_in_via_relogin = True
                fresh_cookies = _export_curl_cookies(sess)
                if fresh_cookies:
                    ctx.session.save_cookies_dict(fresh_cookies, domain=cookie_domain)

        if not need_browser:
            slot = "纯 HTTP · 账密重登" if logged_in_via_relogin else "纯 HTTP · 会话复用"
            res = _execute_tasks_with_fetcher(
                ctx,
                fetcher,
                base_url=base_url,
                enable_signin=enable_signin,
                enable_redpacket=enable_redpacket,
                task_id=task_id,
                slot_tag=slot,
                prefetched_sign_html=prefetched_sign_html,
            )
            # 保存最新刷新后的会话 cookies
            latest_cookies = _export_curl_cookies(sess)
            if latest_cookies:
                ctx.session.save_cookies_dict(latest_cookies, domain=cookie_domain)
            return res
    except _CloudflareChallengeError as exc:
        need_browser = True
        browser_reason = f"触发 Cloudflare 防护 ({exc})"
    except Exception as exc:
        need_browser = True
        browser_reason = f"HTTP 执行异常 ({type(exc).__name__}: {exc})"
    finally:
        try:
            sess.close()
        except Exception:
            pass

    ctx.log.warn(f"纯 HTTP 未通过（{browser_reason}），切换 Camoufox 浏览器通道")
    return _run_via_browser(
        ctx,
        base_url=base_url,
        username=username,
        password=password,
        loginfield_cfg=loginfield_cfg,
        questionid=questionid,
        answer=answer,
        initial_cookies=initial_cookies,
        enable_signin=enable_signin,
        enable_redpacket=enable_redpacket,
        task_id=task_id,
    )
