# Orbit — 个人自动化任务调度台与共享能力底座

自托管、单目录整包迁移的自动化任务调度平台（`https://orbit.carnivoretech.com`）：

- **插件模板 × 运行实例分离**：一份插件代码（单文件或文件夹）可实例化多个独立账号/站点，各自独立启停、Cron、代理出口、会话与通知策略。
- **子进程沙箱 + 浏览器互斥排队**：每次执行起短生命周期独立 Python 子进程（退出 100% 释放内存），浏览器任务强制并发上限 1 防小内存 VPS OOM，纯 HTTP 任务并行直通。
- **双引擎共享验证 SDK (`orbit_sdk`)**：内置 `Camoufox`（主攻 Cloudflare Turnstile）+ 系统 `Chromium`（主攻阿里云拼图滑块/Chrome 站）+ `ddddocr` 图形码 + `pyotp` TOTP + 115 多端防互踢扫码。
- **命名代理池与灵活通知**：内置直连，自由增删命名 HTTP/SOCKS5 代理并一键测出口 IP；每个任务独立 4 档通知规则（仅失败或需介入 / 仅成功 / 都推 / 静默）+ 可选每日定时合并晨报 + 失败附现场截图。
- **Passkey 中性安全入口**：纯 WebAuthn 通行密钥认证（适配 Bitwarden），首次绑定与恢复通过 CLI 一次性链接完成。

## 整包迁移与 Docker 部署（`/root/dockercomposeyml/orbit/`）

迁移到新 VPS 只需打包复制 `/root/dockercomposeyml/orbit/` 整个目录并运行：

```bash
cd /root/dockercomposeyml/orbit
cp config.example.yaml config.yaml
docker compose up -d
```

### 首次绑定通行密钥 / 恢复登录

```bash
# 生成 10 分钟一次性 Passkey 注册链接
docker exec -it orbit orbit admin passkey-link --ttl 600

# 或生成 SSH 隧道 / 应急一次性登录码
docker exec -it orbit orbit admin login-code --ttl 600

# 幂等初始化 8 个规划收编任务的默认实例框架
docker exec -it orbit orbit seed-defaults
```

## 本地开发与校验

```bash
# 后端依赖与测试
uv sync
uv run pytest
uv run orbit validate-plugins

# 前端（React + Vite + Tailwind，支持 ?demo=1 离线演示）
cd web && npm ci && npm run build
```
