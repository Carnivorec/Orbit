"""标准化任务执行返回模型。"""

from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Literal

StatusType = Literal["ok", "partial", "need_action", "failed"]


@dataclass
class TaskResult:
    status: StatusType
    summary: str
    data: dict[str, Any] = field(default_factory=dict)
    screenshot: str | None = None
    action: str | None = None
    cooldown: bool = False
    slot_tag: str | None = None

    @classmethod
    def ok(
        cls,
        summary: str,
        *,
        data: dict[str, Any] | None = None,
        screenshot: str | Path | None = None,
        slot_tag: str | None = None,
    ) -> TaskResult:
        return cls(
            status="ok",
            summary=summary,
            data=data or {},
            screenshot=str(screenshot) if screenshot else None,
            slot_tag=slot_tag,
        )

    @classmethod
    def partial(
        cls,
        summary: str,
        *,
        data: dict[str, Any] | None = None,
        screenshot: str | Path | None = None,
    ) -> TaskResult:
        return cls(
            status="partial",
            summary=summary,
            data=data or {},
            screenshot=str(screenshot) if screenshot else None,
        )

    @classmethod
    def need_action(
        cls,
        summary: str,
        *,
        action: str = "cookie",
        data: dict[str, Any] | None = None,
        screenshot: str | Path | None = None,
        cooldown: bool = True,
    ) -> TaskResult:
        return cls(
            status="need_action",
            summary=summary,
            action=action,
            data=data or {},
            screenshot=str(screenshot) if screenshot else None,
            cooldown=cooldown,
        )

    @classmethod
    def failed(
        cls,
        summary: str,
        *,
        data: dict[str, Any] | None = None,
        screenshot: str | Path | None = None,
        cooldown: bool = False,
    ) -> TaskResult:
        return cls(
            status="failed",
            summary=summary,
            data=data or {},
            screenshot=str(screenshot) if screenshot else None,
            cooldown=cooldown,
        )

    def to_dict(self) -> dict[str, Any]:
        return {
            "status": self.status,
            "summary": self.summary,
            "data": self.data,
            "screenshot": self.screenshot,
            "action": self.action,
            "cooldown": self.cooldown,
            "slot_tag": self.slot_tag,
        }
