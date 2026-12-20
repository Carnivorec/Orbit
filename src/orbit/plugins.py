"""插件模板扫描、在线 CRUD、静态 AST + 子进程 META 校验热重载与试运行。"""

from __future__ import annotations

import ast
import json
import os
import re
import shutil
import subprocess
import sys
import time
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

CST = timezone(timedelta(hours=8))
PLUGIN_ID_RE = re.compile(r"^[a-z][a-z0-9_]{1,40}$")
SAFE_FILENAME_RE = re.compile(r"^[A-Za-z0-9_.-]{1,64}$")
TEXT_EXTS = {".py", ".json", ".yaml", ".yml", ".md", ".txt", ".toml"}


class PluginValidationError(ValueError):
    def __init__(self, message: str, *, line: int | None = None) -> None:
        super().__init__(message)
        self.line = line


@dataclass
class PluginRecord:
    id: str
    name: str
    version: str
    description: str
    needs_browser: bool
    default_engine: str
    default_cron: str
    interactive_auth: list[str] = field(default_factory=list)
    extra_deps: list[str] = field(default_factory=list)
    config_schema: list[dict[str, Any]] = field(default_factory=list)
    entry_path: Path = Path()
    is_dir: bool = True
    files: list[str] = field(default_factory=list)
    updated_at: str = ""

    def to_public(self, *, job_count: int = 0) -> dict[str, Any]:
        return {
            "id": self.id,
            "name": self.name,
            "version": self.version,
            "description": self.description,
            "needs_browser": self.needs_browser,
            "default_engine": self.default_engine,
            "default_cron": self.default_cron,
            "interactive_auth": self.interactive_auth,
            "extra_deps": self.extra_deps,
            "config_schema": self.config_schema,
            "files": self.files,
            "updated_at": self.updated_at,
            "job_count": job_count,
        }


def _static_validate_source(filename: str, content: str) -> None:
    if filename.endswith(".json"):
        try:
            json.loads(content)
        except json.JSONDecodeError as exc:
            raise PluginValidationError(f"JSON 语法错误（第 {exc.lineno} 行）: {exc.msg}", line=exc.lineno) from exc
        return

    if filename.endswith(".py"):
        try:
            tree = ast.parse(content, filename=filename)
        except SyntaxError as exc:
            raise PluginValidationError(
                f"Python 语法错误（{filename} 第 {exc.lineno or 1} 行）: {exc.msg}",
                line=exc.lineno or 1,
            ) from exc

        if filename == "plugin.py":
            has_run = any(
                isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)) and node.name == "run"
                for node in tree.body
            )
            if not has_run:
                raise PluginValidationError("契约校验失败：plugin.py 必须定义入口函数 def run(ctx)", line=1)


def _extract_meta_ast(py_file: Path) -> dict[str, Any]:
    """优先使用安全的 AST 字面量提取 META，不执行未知代码。"""
    source = py_file.read_text(encoding="utf-8")
    tree = ast.parse(source, filename=str(py_file))
    for node in tree.body:
        if isinstance(node, ast.Assign):
            for target in node.targets:
                if isinstance(target, ast.Name) and target.id == "META":
                    val = ast.literal_eval(node.value)
                    if isinstance(val, dict):
                        return val
    return {}


class PluginRegistry:
    def __init__(self, tasks_dir: Path) -> None:
        self.tasks_dir = tasks_dir
        self.tasks_dir.mkdir(parents=True, exist_ok=True)
        self._plugins: dict[str, PluginRecord] = {}
        self.reload()

    def reload(self) -> dict[str, PluginRecord]:
        found: dict[str, PluginRecord] = {}
        if not self.tasks_dir.exists():
            self._plugins = found
            return found

        for item in sorted(self.tasks_dir.iterdir()):
            if item.name.startswith((".", "_")):
                continue
            try:
                if item.is_dir() and (item / "plugin.py").exists():
                    rec = self._load_record(item.name, item / "plugin.py", is_dir=True)
                    found[rec.id] = rec
                elif item.is_file() and item.suffix == ".py":
                    rec = self._load_record(item.stem, item, is_dir=False)
                    found[rec.id] = rec
            except Exception:
                # 损坏插件不影响其余插件加载
                continue
        self._plugins = found
        return found

    def _load_record(self, dir_id: str, entry: Path, *, is_dir: bool) -> PluginRecord:
        meta = _extract_meta_ast(entry)
        pid = str(meta.get("id") or dir_id).strip()
        mtime = datetime.fromtimestamp(entry.stat().st_mtime, tz=CST).strftime("%Y-%m-%d %H:%M")

        if is_dir:
            base = entry.parent
            files = sorted(
                f.name for f in base.iterdir() if f.is_file() and f.suffix.lower() in TEXT_EXTS and not f.name.startswith(".")
            )
            # 若存在 config_schema.json，合并到 config_schema
            schema_file = base / "config_schema.json"
            schema_from_file = None
            if schema_file.exists():
                try:
                    parsed = json.loads(schema_file.read_text(encoding="utf-8"))
                    if isinstance(parsed, dict) and isinstance(parsed.get("fields"), list):
                        schema_from_file = parsed["fields"]
                    elif isinstance(parsed, list):
                        schema_from_file = parsed
                except Exception:
                    pass
        else:
            files = [entry.name]
            schema_from_file = None

        config_schema = meta.get("config_schema") or schema_from_file or []
        return PluginRecord(
            id=pid,
            name=str(meta.get("name") or pid),
            version=str(meta.get("version") or "1.0.0"),
            description=str(meta.get("description") or ""),
            needs_browser=bool(meta.get("needs_browser", False)),
            default_engine=str(meta.get("default_engine") or ("camoufox" if meta.get("needs_browser") else "http")),
            default_cron=str(meta.get("default_cron") or "0 8 * * *"),
            interactive_auth=list(meta.get("interactive_auth") or []),
            extra_deps=list(meta.get("extra_deps") or []),
            config_schema=list(config_schema),
            entry_path=entry,
            is_dir=is_dir,
            files=files,
            updated_at=mtime,
        )

    def list(self) -> list[PluginRecord]:
        return list(self._plugins.values())

    def get(self, plugin_id: str) -> PluginRecord | None:
        return self._plugins.get(plugin_id)

    def read_files(self, plugin_id: str) -> dict[str, str]:
        rec = self.get(plugin_id)
        if not rec:
            raise FileNotFoundError(f"未找到插件: {plugin_id}")
        out: dict[str, str] = {}
        base = rec.entry_path.parent if rec.is_dir else self.tasks_dir
        for fn in rec.files:
            fp = base / fn
            if fp.exists() and fp.is_file():
                out[fn] = fp.read_text(encoding="utf-8", errors="replace")
        return out

    def create_plugin(
        self,
        *,
        plugin_id: str,
        name: str,
        default_engine: str = "http",
        default_cron: str = "0 8 * * *",
        description: str = "",
    ) -> PluginRecord:
        pid = plugin_id.strip().lower()
        if not PLUGIN_ID_RE.match(pid):
            raise PluginValidationError("插件标识须为 2-41 位小写字母、数字或下划线，且以字母开头")
        target_dir = self.tasks_dir / pid
        if target_dir.exists() or (self.tasks_dir / f"{pid}.py").exists():
            raise PluginValidationError(f"插件 {pid} 已存在")

        needs_browser = default_engine in ("camoufox", "chromium")
        target_dir.mkdir(parents=True, exist_ok=True)
        template = f'''"""{name} — Orbit 自定义插件"""

from __future__ import annotations

from orbit_sdk import TaskContext, TaskResult

META = {{
    "id": "{pid}",
    "name": "{name}",
    "version": "1.0.0",
    "description": "{description or (name + " 自动化任务插件")}",
    "needs_browser": {needs_browser},
    "default_engine": "{default_engine}",
    "default_cron": "{default_cron}",
    "interactive_auth": ["cookie"],
    "extra_deps": [],
    "config_schema": [
        {{"key": "cookie", "label": "会话 Cookie", "type": "secret", "required": False}},
    ],
}}


def run(ctx: TaskContext) -> TaskResult:
    ctx.log.info("开始执行 {name}...")
    return TaskResult.ok("{name} 执行成功")
'''
        (target_dir / "plugin.py").write_text(template, encoding="utf-8")
        self.reload()
        rec = self.get(pid)
        assert rec is not None
        return rec

    def save_file_and_reload(self, plugin_id: str, filename: str, content: str) -> PluginRecord:
        rec = self.get(plugin_id)
        if not rec:
            raise FileNotFoundError(f"未找到插件: {plugin_id}")
        if not SAFE_FILENAME_RE.match(filename):
            raise PluginValidationError("文件名不合法")

        # 1) 静态 AST / JSON 校验（拦截语法错误，绝不破坏正在运行的旧版本）
        _static_validate_source(filename, content)

        base = rec.entry_path.parent if rec.is_dir else self.tasks_dir
        target = (base / filename).resolve()
        if base.resolve() not in target.parents:
            raise PluginValidationError("非法文件路径")

        # 2) 先写入临时副本并用子进程隔离验证导入无语法/META 损坏
        backup = target.read_text(encoding="utf-8") if target.exists() else None
        target.write_text(content, encoding="utf-8")
        try:
            if filename.endswith(".py"):
                self._subprocess_verify_plugin(rec.entry_path)
            self.reload()
            updated = self.get(plugin_id)
            if not updated:
                raise PluginValidationError("热重载后未识别到有效 META")
            return updated
        except Exception as exc:
            # 回滚原文件，保护现役插件不受损
            if backup is not None:
                target.write_text(backup, encoding="utf-8")
            elif target.exists():
                target.unlink()
            self.reload()
            if isinstance(exc, PluginValidationError):
                raise
            raise PluginValidationError(str(exc)) from exc

    def _subprocess_verify_plugin(self, entry_path: Path) -> None:
        code = (
            "import importlib.util, pathlib, sys; "
            "p = pathlib.Path(sys.argv[1]); "
            "sys.path.insert(0, str(p.parent)); "
            "spec = importlib.util.spec_from_file_location('_orbit_check', str(p)); "
            "mod = importlib.util.module_from_spec(spec); "
            "spec.loader.exec_module(mod); "
            "assert callable(getattr(mod, 'run', None)), '缺少入口函数 run(ctx)'; "
            "assert isinstance(getattr(mod, 'META', {}), dict), 'META 必须是字典'"
        )
        env = dict(os.environ)
        src_root = str(Path(__file__).resolve().parents[1])
        env["PYTHONPATH"] = src_root + (os.pathsep + env["PYTHONPATH"] if env.get("PYTHONPATH") else "")
        proc = subprocess.run(
            [sys.executable, "-I", "-c", code, str(entry_path)],
            capture_output=True,
            text=True,
            timeout=15,
            env=env,
        )
        if proc.returncode != 0:
            err = (proc.stderr or proc.stdout or "子进程校验失败").strip()
            line_m = re.search(r"line (\d+)", err)
            line_no = int(line_m.group(1)) if line_m else None
            raise PluginValidationError(err.splitlines()[-1][:260], line=line_no)

    def trial_run(self, plugin_id: str) -> dict[str, Any]:
        rec = self.get(plugin_id)
        if not rec:
            raise FileNotFoundError(f"未找到插件: {plugin_id}")
        t0 = time.monotonic()
        try:
            self._subprocess_verify_plugin(rec.entry_path)
            dur = round(time.monotonic() - t0, 2)
            return {
                "ok": True,
                "duration_sec": dur,
                "output": (
                    f"[子进程沙箱验证通过]\n"
                    f"插件: {rec.name} ({rec.id} v{rec.version})\n"
                    f"引擎: {rec.default_engine} (needs_browser={rec.needs_browser})\n"
                    f"默认定时: {rec.default_cron}\n"
                    f"文件数: {len(rec.files)} ({', '.join(rec.files)})\n"
                    f"入口函数 run(ctx) 与 META 契约完整，可随时调度执行。"
                ),
            }
        except PluginValidationError as exc:
            return {
                "ok": False,
                "duration_sec": round(time.monotonic() - t0, 2),
                "output": "",
                "error": str(exc),
                "line": exc.line,
            }

    def delete_plugin(self, plugin_id: str) -> bool:
        rec = self.get(plugin_id)
        if not rec:
            return False
        if rec.is_dir:
            shutil.rmtree(rec.entry_path.parent)
        else:
            rec.entry_path.unlink(missing_ok=True)
        self.reload()
        return True
