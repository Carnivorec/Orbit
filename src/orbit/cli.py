"""Orbit CLI 入口：服务启动、Passkey 一次性注册链接、CLI 登录码与默认实例引导。"""

from __future__ import annotations

import argparse
import sys

import uvicorn

from .api import create_app
from .config import load_config
from .db import OrbitDB
from .plugins import PluginRegistry
from .security import AuthService
from .vault import SecretVault


def _cmd_serve(args: argparse.Namespace) -> int:
    cfg = load_config(args.config)
    if args.host:
        cfg.listen_host = args.host
    if args.port:
        cfg.listen_port = args.port
    app = create_app(cfg)
    uvicorn.run(app, host=cfg.listen_host, port=cfg.listen_port, log_level="info")
    return 0


def _cmd_passkey_link(args: argparse.Namespace) -> int:
    cfg = load_config(args.config)
    db = OrbitDB(cfg.db_path, SecretVault(cfg.secret_key_path))
    auth = AuthService(db, cfg)
    token, exp = auth.issue_one_time_token("enroll", ttl_sec=args.ttl)
    url = f"{cfg.console_origin}/register?token={token}"
    print("已生成一次性通行密钥注册链接（仅限使用一次）：")
    print(url)
    print(f"有效期至：{exp}")
    return 0


def _cmd_login_code(args: argparse.Namespace) -> int:
    cfg = load_config(args.config)
    db = OrbitDB(cfg.db_path, SecretVault(cfg.secret_key_path))
    auth = AuthService(db, cfg)
    code, exp = auth.issue_one_time_token("login_code", ttl_sec=args.ttl)
    print("已生成一次性控制台登录码（仅限使用一次）：")
    print(code)
    print(f"有效期至：{exp}")
    return 0


def _cmd_validate_plugins(args: argparse.Namespace) -> int:
    cfg = load_config(args.config)
    reg = PluginRegistry(cfg.tasks_dir)
    failed = 0
    for pl in reg.list():
        res = reg.trial_run(pl.id)
        mark = "OK" if res["ok"] else "FAIL"
        print(f"[{mark}] {pl.id:18s} v{pl.version} ({pl.default_engine}) - {pl.name}")
        if not res["ok"]:
            print("   ", res.get("error"))
            failed += 1
    return 1 if failed else 0


def _cmd_seed_defaults(args: argparse.Namespace) -> int:
    """按 8 个规划收编清单初始化默认任务实例（幂等，已存在则跳过，默认停用直到填入凭据）。"""
    cfg = load_config(args.config)
    db = OrbitDB(cfg.db_path, SecretVault(cfg.secret_key_path))
    existing_ids = {j["id"] for j in db.list_jobs()}
    seeds = [
        ("job-115-anniv", "115 周年三重礼", "115_anniversary", "15 8 * * *", 900, "direct", "always", {"qr_app": "tv"}),
        ("job-nodeseek", "NodeSeek 每日签到", "nodeseek", "0 6 * * *", 600, "direct", "on_fail", {"random_reward": False}),
        ("job-dian115", "点115 自动签到", "dian115", "10 6 * * *", 300, "direct", "on_fail", {"base_url": "https://m.dian115.com"}),
        ("job-hhpt", "憨憨 PT 签到", "hhpt", "11 7 * * *", 300, "direct", "on_fail", {"base_url": "https://hhanclub.top"}),
        ("job-pt-login", "PT 自动保号", "nexusphp_pt", "0 6 * * *", 600, "direct", "on_fail", {"site_url": "", "mode": "login_and_attend"}),
        ("job-agsvpt", "AGSV PT 签到", "nexusphp_pt", "25 6 * * *", 180, "direct", "on_fail", {"site_url": "https://www.agsvpt.com", "mode": "attend_http"}),
        ("job-ehentai", "E-Hentai 活跃", "ehentai", "15 8 * * *", 180, "direct", "silent", {"news_url": "https://e-hentai.org/news.php"}),
        ("job-tieba", "贴吧一键签到", "tieba", "45 6 * * *", 300, "direct", "on_fail", {}),
        ("job-acgrip", "Anime 字幕论坛签到", "acgrip", "15 6 * * *", 300, "direct", "on_fail", {"base_url": "https://bbs.acgrip.com"}),
    ]
    created = 0
    for jid, name, pid, cron, delay, proxy_id, notify, jcfg in seeds:
        if jid in existing_ids:
            continue
        db.create_job(
            job_id=jid,
            name=name,
            plugin_id=pid,
            cron=cron,
            random_delay_sec=delay,
            proxy_id=proxy_id,
            notify_policy=notify,
            enabled=False,
            config=jcfg,
        )
        created += 1
    print(f"已初始化 {created} 个默认任务实例（总计 {len(db.list_jobs())} 个，请先在控制台填入凭据/扫码后再启用）。")
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="orbit", description="Orbit 个人自动化任务调度台")
    parser.add_argument("-c", "--config", help="config.yaml 路径（也可设 ORBIT_CONFIG）")
    sub = parser.add_subparsers(dest="command", required=True)

    p_serve = sub.add_parser("serve", help="启动 Orbit 控制面与调度器")
    p_serve.add_argument("--host", help="覆盖监听地址")
    p_serve.add_argument("--port", type=int, help="覆盖监听端口")
    p_serve.set_defaults(func=_cmd_serve)

    p_admin = sub.add_parser("admin", help="管理员安全恢复命令")
    admin_sub = p_admin.add_subparsers(dest="admin_cmd", required=True)

    p_link = admin_sub.add_parser("passkey-link", help="生成一次性 Passkey 注册链接")
    p_link.add_argument("--ttl", type=int, default=600, help="有效期秒数（默认 600）")
    p_link.set_defaults(func=_cmd_passkey_link)

    p_code = admin_sub.add_parser("login-code", help="生成一次性登录码（适合 SSH 隧道或恢复）")
    p_code.add_argument("--ttl", type=int, default=600, help="有效期秒数（默认 600）")
    p_code.set_defaults(func=_cmd_login_code)

    p_val = sub.add_parser("validate-plugins", help="校验 tasks/ 下全部插件语法与 META 契约")
    p_val.set_defaults(func=_cmd_validate_plugins)

    p_seed = sub.add_parser("seed-defaults", help="幂等初始化 8 个收编任务实例模板")
    p_seed.set_defaults(func=_cmd_seed_defaults)

    return parser


def main(argv: list[str] | None = None) -> None:
    parser = build_parser()
    args = parser.parse_args(argv)
    sys.exit(args.func(args))


if __name__ == "__main__":
    main()
