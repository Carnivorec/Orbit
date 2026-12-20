"""NexusPHP / U2 / Gazelle PT 页面状态、魔力值、UCoin 与连续签到解析模块。"""

from __future__ import annotations

import re
from html.parser import HTMLParser
from urllib.parse import urljoin


def _plain_text(html_doc: str) -> str:
    cleaned = re.sub(r"<(script|style)[^>]*>[\s\S]*?</\1>", " ", html_doc, flags=re.I)
    return " ".join(re.sub(r"<[^>]+>", " ", cleaned).split())


def discover_attendance_url(site_url: str, html_doc: str) -> str:
    """从首页动态提取精确签到链接（兼容 PTTime 的 attendance.php?type=sign&uid=...）。"""
    import html as html_lib

    for m in re.finditer(r"""href\s*=\s*["']([^"']*attendance\.php[^"']*)["']""", html_doc, flags=re.I):
        href = html_lib.unescape(m.group(1)).strip()
        if href:
            return urljoin(site_url.rstrip("/") + "/", href)
    return f"{site_url.rstrip('/')}/attendance.php"


def parse_magic_and_streak(html_doc: str) -> str:
    text = _plain_text(html_doc)
    already = any(
        k in text
        for k in (
            "今日已签到",
            "今天已经签到",
            "您今天已经签到",
            "今天已签到",
            "重复签到",
            "重複簽到",
            "已经签到过了",
            "已连续签到",
        )
    )
    parts: list[str] = ["今日已签到" if already and "本次签到" not in text else "签到/保号成功"]

    days = re.search(r"连续(?:签到|打卡)\s*(?:第\s*)?(\d+)\s*天", text)
    if days:
        parts.append(f"连续 {days.group(1)} 天")

    total = re.search(r"第\s*(\d+)\s*次签到", text)
    if total and not days:
        parts.append(f"累计第 {total.group(1)} 次")

    reward = re.search(r"(?:本次签到|签到成功|此次签到)?[^。，\n]{0,12}?获得\s*(\d+(?:\.\d+)?)\s*(?:点|个)?(?:魔力|憨豆|积分)", text)
    if reward:
        parts.append(f"+{reward.group(1)} 魔力")

    magic = re.search(r"魔力值(?:\s*\[[^\]]*\])?[：:\s]*([0-9,]+(?:\.[0-9]+)?)", text)
    if magic:
        parts.append(f"当前魔力 {magic.group(1)}")

    return " · ".join(parts)


def parse_gazelle_stats(html_doc: str) -> str:
    text = _plain_text(html_doc)
    parts: list[str] = ["保号活跃成功"]

    ratio = re.search(r"Ratio:\s*([0-9.,]+|∞|Inf)", text, flags=re.I)
    if ratio:
        parts.append(f"Ratio {ratio.group(1)}")

    bonus = re.search(r"Bonus:\s*([0-9,]+(?:\.[0-9]+)?)", text, flags=re.I)
    if bonus:
        parts.append(f"Bonus {bonus.group(1)}")

    up = re.search(r"Up:\s*([0-9.,]+\s*[KMGTPE]?i?B)", text, flags=re.I)
    if up:
        parts.append(f"Up {up.group(1)}")

    return " · ".join(parts)


class _U2ShowupFormParser(HTMLParser):
    def __init__(self) -> None:
        super().__init__()
        self.in_form = False
        self.action = ""
        self.captcha_img_src = ""
        self.hidden: dict[str, str] = {}
        self.captchas: list[tuple[str, str]] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        amap = {k.lower(): (v or "") for k, v in attrs}
        t = tag.lower()
        if t == "form" and not self.action and "action=show" in amap.get("action", "").lower():
            self.in_form = True
            self.action = amap.get("action", "")
        elif self.in_form and t == "img" and not self.captcha_img_src:
            src = amap.get("src", "").strip()
            if src:
                self.captcha_img_src = src
        elif self.in_form and t == "input":
            itype = amap.get("type", "").lower()
            name = amap.get("name", "")
            val = amap.get("value", "")
            if itype == "hidden" and name:
                self.hidden[name] = val
            elif itype == "submit" and name.startswith("captcha_"):
                self.captchas.append((name, val))

    def handle_endtag(self, tag: str) -> None:
        if tag.lower() == "form" and self.in_form:
            self.in_form = False


def parse_u2_showup_form(html_doc: str) -> tuple[str, dict[str, str], list[tuple[str, str]], str]:
    p = _U2ShowupFormParser()
    p.feed(html_doc)
    return p.action, p.hidden, p.captchas, p.captcha_img_src


def parse_u2_showup_result(html_doc: str, *, already: bool = False) -> str:
    text = _plain_text(html_doc)
    parts: list[str] = []
    if already or any(k in text for k in ("今天已经签到", "您今天已经签到", "已签到", "已經簽到")):
        parts.append("U2 今日已签到（保持活跃）")
    elif "回答正确" in text or "回答正確" in text:
        parts.append("U2 问答签到成功（回答正确）")
    elif "回答错误" in text or "回答錯誤" in text:
        parts.append("U2 问答签到完成（基础保底）")
    else:
        parts.append("U2 签到/保号成功")

    ucoin = re.search(r"UCoin[：:\s]*([0-9,]+(?:\.[0-9]+)?)", text, flags=re.I)
    if ucoin:
        parts.append(f"UCoin {ucoin.group(1)}")

    ratio = re.search(r"分享率[：:\s]*([0-9,]+(?:\.[0-9]+)?|无限)", text)
    if ratio:
        parts.append(f"分享率 {ratio.group(1)}")

    return " · ".join(parts)
