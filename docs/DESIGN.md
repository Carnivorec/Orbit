# Orbit — 个人自动化任务调度与能力底座设计规格书

> **定位**：自托管、可整包迁移的个人自动化调度台与共享能力底座，集中托管定时签到、活动报名与自动保号任务。  
> **状态**：`/grill-me` 需求对齐完成，待确认启动实施。

---

## 1. 基础标识与部署架构

| 项目 | 约定 |
|---|---|
| 项目名 / 品牌 | **Orbit**（对外登录页保持中性控制台风格，不暴露具体签到业务） |
| 公网域名 | `https://orbit.carnivoretech.com`（接入 `rn` 现有 `/etc/caddy/Caddyfile`） |
| 本地 Git 仓库 | `D:\workspace\orbit`（Python `uv` + 前端 React / Vite / Tailwind） |
| 底座 Docker 镜像 | `ghcr.io/carnivorec/orbit`（GitHub Actions 自动构建推送） |
| 服务器部署与迁移目录 | `/root/dockercomposeyml/orbit/`（整包拷贝即可迁移至任意新 VPS） |
| 容器网络模式 | `network_mode: host`（仅监听 `127.0.0.1:<port>`，交由 Caddy 反代） |

### 宿主机持久化目录结构（`/root/dockercomposeyml/orbit/`）

```text
/root/dockercomposeyml/orbit/
├── compose.yaml            # Docker Compose 编排（拉取 ghcr.io/carnivorec/orbit）
├── config.yaml             # 非敏感引导配置（监听端口、RP ID、时区、浏览器互斥数等）
├── data/
│   ├── secret.key          # 本地对称加密主密钥（600 权限，同 Strmline）
│   ├── orbit.db            # SQLite（WAL）：任务实例、执行历史、代理池、Passkey、加密凭据/会话
│   ├── sessions/           # 各任务实例独立持久化 Cookie / storage_state / 浏览器资料
│   ├── screenshots/        # 失败现场截图与交互二维码临时缓存（自动按天清理）
│   └── uv-cache/           # 插件 extra_deps 隔离依赖缓存
├── tasks/                  # 热加载插件目录（改/增/删插件免重建镜像！）
│   ├── 115_anniversary/
│   ├── nodeseek/
│   ├── dian115/
│   ├── nexusphp_pt/
│   ├── hhpt/
│   ├── ehentai/
│   └── tieba/
└── logs/                   # 系统主日志与每次运行的独立结构化日志
```

---

## 2. 系统分层架构

```mermaid
flowchart TD
    UI["Web 控制台 (React + Vite + Tailwind)<br/>Passkey 认证 · 任务实例 · 实时日志/截图 · 插件编辑器 · 扫码/2FA 弹窗"]
    API["Control Plane (FastAPI + APScheduler)<br/>常驻内存 < 80MB · 加密 Vault · 通知路由 · 交互会话桥"]
    QUEUE["全局调度队列<br/>纯 HTTP 任务并发执行 · 浏览器任务强制互斥并发=1 (防 OOM)"]
    RUNNER["独立短生命周期 Python 子进程沙箱<br/>加载 tasks/<plugin> · 超时强杀 · 退出 100% 释放内存"]
    SDK["orbit_sdk 共享能力底座<br/>HTTP/Proxy · Camoufox/Chromium+Xvfb · Turnstile/Aliyun/OCR/TOTP · Vault/Session"]

    UI <--> API
    API --> QUEUE
    QUEUE --> RUNNER
    RUNNER --> SDK
```

---

## 3. 核心领域模型（插件模板 × 运行实例分离）

1. **插件模板（`Plugin`，文件位于 `tasks/<plugin_id>/`）**
   - 支持单文件（`tasks/tieba.py`）或目录（`tasks/nexusphp_pt/plugin.py` + 辅助模块）。
   - 声明 `META`：名称、版本、说明、`needs_browser`、`default_engine`（`camoufox` / `chromium` / `http`）、`default_cron`、`extra_deps`（可选第三方包）、`config_schema`（描述该插件需要哪些配置字段与敏感凭据字段，用于前端自动生成表单）、`interactive_auth`（是否支持扫码 / 2FA / Cookie 导入）。
   - 唯一业务入口：`run(ctx) -> TaskResult`；平台不限制站点内部流程。
   - **Web 在线管理**：支持新建、浏览、编辑、删除 `tasks/` 内插件代码；保存前通过独立子进程执行 `ast` 语法检查与 `META` 校验，通过后热重载，绝不因语法错误或异常搞崩主服务。
2. **任务实例（`Job`，存 SQLite）**
   - 绑定 1 个 `Plugin` 模板 + 独立配置（多小号或同类 PT 站共用同一插件代码，但各自独立）。
   - 独立属性：实例名称、启用/停用开关、Cron 表达式 + 随机抖动上限、代理出口选择、加密凭据/参数、独立会话目录、**独立通知策略**、失败自动冷却防锁号开关。
3. **执行记录（`RunRecord`）**
   - 记录触发来源（定时 / 手动 / 恢复后重跑）、状态（`running` / `ok` / `partial` / `need_action` / `failed` / `timeout`）、起止时间与耗时、业务摘要、完整日志、失败现场截图列表、是否已发通知。
4. **命名代理池（`ProxyProfile`）**
   - 内置固定项 `direct`（直连）；用户可自由新增/编辑任意命名 HTTP / SOCKS5 代理（不硬编码特定软件名或端口），支持设为全局默认、面板一键检测连通性与出口 IP。
   - 每个 `Job` 可选：跟随全局默认 / 直连 / 指定命名代理。

---

## 4. 共享能力底座（`orbit_sdk`）

底座 Docker 镜像内置 Python 3.12/3.13 + `uv` + **Camoufox** + **Chromium** + **Xvfb** + `playwright` + `httpx[socks]` + `curl-cffi` + `opencv-python-headless` + `pillow` + `ddddocr` + `pyotp` + `beautifulsoup4` / `lxml`（彻底淘汰 `selenium` / `seleniumbase`）。

| 能力模块 | 提供接口与策略 |
|---|---|
| 双引擎浏览器 | `ctx.browser(engine="camoufox" \| "chromium")`：按需拉起于 Xvfb，退出强制清理进程树；自动注入该实例代理与持久化 Profile/Cookie |
| 过 CF / Turnstile | `ctx.solvers.turnstile(page)`：默认 **Camoufox + 可见 `challenges.cloudflare.com` frame 定位点击**（融合 `nodeseek` / `dian115` 实战策略），支持回退到 **Chromium + 容器坐标拟人曲线点击**（融合 `泡芙自动上号` 策略） |
| 阿里云拼图滑块 | `ctx.solvers.aliyun_puzzle(context)`：复用已实测一次通过的 Alpha 轮廓梯度匹配 + 非线性实时 DOM 闭环拖动 |
| 图形码 & TOTP | `ctx.solvers.ocr(img_bytes)`（`ddddocr`）、`ctx.solvers.totp(secret)`（`pyotp`） |
| 会话与凭据 | `ctx.secrets`（按需解密，日志自动脱敏）、`ctx.session`（持久化 Cookie / `storage_state.json` 读写） |
| 交互急救通道 | `ctx.interactive.show_qr(png_bytes, tip)` / `ctx.interactive.ask_code(prompt)`：实时推送二维码或 2FA 输入请求到 Web 面板（支持多端防互踢扫码，如 115 `tv` 端） |

---

## 5. 通知中心与风控保护

- **通知渠道**：Telegram Bot 为主（附通用 Webhook 可选），统一在平台配置一次，所有插件零通知样板代码。
- **单任务独立推送开关**：每个 `Job` 可独立选择：
  - `仅失败 / 需人工介入推送`（默认推荐）
  - `仅成功推送`
  - `成功与失败都推送`
  - `静默不推送`
- **全局每日合并汇总（可选开关 + 自定义时间）**：每日发一条精简总览，避免刷屏也不遗漏。
- **附带现场截图**：失败或触发验证码异常时，TG 告警直接附带失败页面截图与控制台直达链接。
- **防锁号冷却**：任务返回 `need_action`（如异地短信 2FA、登录异常、Cookie 过期）时，自动标记该实例为“待人工处理”并暂停定时重试，在面板点「扫码 / 填 2FA / 更新 Cookie」恢复后自动解除冷却并可立即补跑。

---

## 6. 安全与认证（沿用 Strmline 成熟方案）

- **纯 Passkey 登录**：RP ID = `orbit.carnivoretech.com`，适配 Bitwarden 跨设备同步，无密码与 TOTP 暴力破解面。
- **中性登录页**：未登录访问 `https://orbit.carnivoretech.com` 仅展示极简中性安全控制台入口，不泄露内部任务名称与业务。
- **CLI 恢复机制**：首次注册、新增设备、设备丢失均通过 `docker exec orbit orbit-cli admin passkey-link` 生成 10 分钟一次性注册链接；SSH 隧道本地访问支持一次性登录码。
- **反代真实 IP**：配合 Caddy 配置可信代理头（与 `Strmline` 一致），确保登录限流与审计日志准确。

---

## 7. 第一版收编清单（8 个任务，替代 `ali` 分散脚本与 `qd`）

| # | 原来源 | 目标插件模板 | 关键复用能力 |
|---|---|---|---|
| 1 | `rn:/root/workspace/115-anniversary` | `115_anniversary` | Chromium + 阿里云拼图 + 独立 `tv` 扫码弹窗 |
| 2 | `ali:/root/workspace/nodeseek-signin` | `nodeseek` | Camoufox + Turnstile Solver |
| 3 | `ali:/root/workspace/dian115-auto-signin` | `dian115` | Camoufox + Turnstile Solver + 多实例/多账号 |
| 4 | `ali:/root/workspace/pt-auto-login` | `nexusphp_pt`（或按站点适配） | Camoufox/HTTP + Turnstile + TOTP |
| 5 | `ali:/root/workspace/hhpt-loginandsignin` | `hhpt` | Camoufox/HTTP + `ddddocr` + Turnstile |
| 6 | `ali` `qd` — `agsvpt` | 复用 `nexusphp_pt` 实例 | 纯 HTTP / Cookie |
| 7 | `ali` `qd` — `E-Hentai` | `ehentai` | 纯 HTTP / 代理池 |
| 8 | `ali` `qd` — `贴吧一键签到` | `tieba` | 纯 HTTP / Cookie |

> **明确保持独立**：`泡芙自动上号 (agy-sniper)` 与 `linuxdo-daily-report` 不并入 Orbit；迁移验证稳定后再由你确认是否下线 `ali` 旧 crontab / `qd` 容器（迁移期间双轨只读核对，不擅自停旧生产）。

---

## 8. 实施路线与前端三方盲选比稿计划

### 阶段 1：工程骨架 + 接口/数据契约 + 前端 9 套盲选比稿（当前启动）
1. 在 `D:\workspace\orbit` 初始化 Git 仓库，冻结前端依赖的核心数据 Schema 与页面清单（`docs/ui-contract.md`）：
   - 覆盖 6 个核心视图/交互：中性 Passkey 登录页、全局轨道总览 & 实例列表、单次执行详情（实时日志 + 失败截图灯箱）、交互急救弹窗（115 实时扫码 / 2FA / Cookie 导入）、插件代码编辑器（文件树 + 校验热加载 + 试运行）、代理池与通知规则设置。
2. 启动 **三方并行设计比稿**（共 **9 套**完全可交互的高保真 HTML 原型 + 1 个盲选总览对比入口页，每套同时覆盖桌面/宽屏与手机端响应式，所有按钮/弹窗/切换/筛选均有真实模拟交互）：
   - **Antigravity（我）× 3 套**
   - **Claude（via `ccw agent --kind claude`）× 3 套**
   - **Codex（via `ccw agent --kind codex --model gpt-6.3-astra --effort xhigh`）× 3 套**
   - 事前划分 9 个彼此不撞车的真实参考美学/实验性结构赛道（差异体现在空间布局、交互范式与视觉语言，而非单纯换皮肤），以**盲选编号（方案 01–09）**呈现给你在浏览器直接体验挑选。

### 阶段 2：后端底座 + 选定前端 React/Vite/Tailwind 工程化落地
- 依据你选定的胜出视觉方案（或融合意见）落地完整前端，并构建 FastAPI + APScheduler + 子进程 Runner + `orbit_sdk` + Passkey 认证 + Docker/GitHub Actions 流水线。

### 阶段 3：8 个既有任务重构迁入与 `rn` 部署联调
- 逐一重构 8 个插件并做单元/实跑验收，部署到 `rn:/root/dockercomposeyml/orbit` 并接入 `orbit.carnivoretech.com`，稳定跑通后再停旧任务。
