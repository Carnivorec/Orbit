"""NexusPHP 页面魔力值与连续签到天数解析辅助模块。"""

from __future__ import annotations

import re


def parse_magic_and_streak(html: str) -> str:
    text = re.sub(r"<[^>]+>", " ", html)
    text = " ".join(text.split())
    parts: list[str] = ["签到/保号成功"]

    days = re.search(r"连续(?:签到|打卡)\s*(\d+)\s*天", text)
    if days:
        parts.append(f"连续 {days.group(1)} 天")

    reward = re.search(r"(?:本次签到)?获得\s*(\d+(?:\.\d+)?)\s*(?:点|个)?(?:魔力|憨豆|积分)", text)
    if reward:
        parts.append(f"+{reward.group(1)} 魔力")

    magic = re.search(r"魔力值[：:\s]*([0-9,]+(?:\.[0-9]+)?)", text)
    if magic:
        parts.append(f"当前魔力 {magic.group(1)}")

    return " · ".join(parts)
