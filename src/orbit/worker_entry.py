"""独立短生命周期子进程插件执行器（由 runner.py 拉起，退出后 100% 释放内存）。"""

from __future__ import annotations

import importlib.util
import json
import sys
import traceback
from pathlib import Path

from orbit_sdk import TaskContext, TaskResult


def _load_plugin_module(entry_path: Path):
    parent = str(entry_path.parent)
    if parent not in sys.path:
        sys.path.insert(0, parent)
    pkg_name = f"orbit_plugin_{entry_path.parent.name if entry_path.name == 'plugin.py' else entry_path.stem}"
    spec = importlib.util.spec_from_file_location(pkg_name, str(entry_path))
    if not spec or not spec.loader:
        raise RuntimeError(f"无法加载插件入口: {entry_path}")
    module = importlib.util.module_from_spec(spec)
    sys.modules[pkg_name] = module
    spec.loader.exec_module(module)
    return module


def main() -> int:
    raw = sys.stdin.read()
    payload = json.loads(raw)
    entry_path = Path(payload["entry_path"])

    ctx = TaskContext(
        job_id=payload["job_id"],
        job_name=payload["job_name"],
        plugin_id=payload["plugin_id"],
        run_id=payload["run_id"],
        config=payload.get("config") or {},
        secrets=payload.get("secrets") or {},
        proxy_url=payload.get("proxy_url"),
        proxy_name=payload.get("proxy_name") or "直连",
        session_dir=Path(payload["session_dir"]),
        screenshots_dir=Path(payload["screenshots_dir"]),
        default_engine=payload.get("default_engine") or "camoufox",
    )

    try:
        mod = _load_plugin_module(entry_path)
        run_fn = getattr(mod, "run", None)
        if not callable(run_fn):
            raise RuntimeError("插件缺少可执行函数 run(ctx)")
        res = run_fn(ctx)
        if not isinstance(res, TaskResult):
            res = TaskResult.ok(str(res or "执行完成"))
    except Exception as exc:
        tb = traceback.format_exc()
        ctx.log.error(f"插件运行异常: {exc}")
        for ln in tb.strip().splitlines()[-4:]:
            ctx.log.error(ln)
        res = TaskResult.failed(f"运行异常: {exc}")
    finally:
        ctx.close()

    sys.stdout.write(json.dumps({"type": "result", "result": res.to_dict()}, ensure_ascii=False) + "\n")
    sys.stdout.flush()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
