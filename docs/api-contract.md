# Orbit 前后端 API 与实时事件契约（v1）

所有接口均以 `/api` 为前缀（静态前端托管于 `/` 并做 SPA fallback）。除 `/api/health` 与 `/api/auth/*` 公开端点外，其余全部接口均需已验证的 Passkey Session Cookie（未登录返回 `401 Unauthorized`）。

---

## 1. 认证与安全（Passkey + 一次性恢复）

- `GET /api/auth/status`
  - 返回：`{ authenticated: boolean, domain: string, has_passkeys: boolean, server_time: string, timezone: string }`
  - **安全红线**：未登录时绝不返回任何任务名、插件名、代理或内部业务统计。
- `POST /api/auth/passkey/login/options` → 返回 WebAuthn `PublicKeyCredentialRequestOptions` JSON + `challenge_id`
- `POST /api/auth/passkey/login/verify` → `{ challenge_id, credential }` → 设置 `HttpOnly; SameSite=Lax; Secure` 会话 Cookie，返回 `{ ok: true }`
- `POST /api/auth/recovery/login` → `{ code: string }` → 校验服务器 CLI 生成的一次性登录码并建立会话
- `GET /api/auth/register/validate?token=...` → 校验 CLI 生成的 10 分钟一次性 Passkey 注册令牌，返回 `{ valid: boolean, expires_at: string }`
- `POST /api/auth/passkey/register/options` → `{ token?: string, label: string }`（已登录或持有效注册 token）→ 返回 WebAuthn 创建选项
- `POST /api/auth/passkey/register/verify` → `{ challenge_id, label, credential, token?: string }` → 保存新 Passkey 并自动建立会话
- `POST /api/auth/logout` → 清除会话 Cookie
- `GET /api/passkeys` → 返回已绑定通行密钥列表 `[{ id, label, device, created_at, last_used_at }]`
- `DELETE /api/passkeys/{id}` → 解绑指定 Passkey（仅剩最后 1 个时拒绝并返回 400 防锁死）
- `POST /api/passkeys/cli-hint` → 返回建议的服务器 CLI 绑定命令字符串

---

## 2. 总览与浏览器互斥队列

- `GET /api/overview`
  - 返回：
    ```json
    {
      "domain": "orbit.carnivoretech.com",
      "version": "0.1.0",
      "timezone": "Asia/Shanghai",
      "server_time": "2026-12-20 19:24:00",
      "host_memory": { "used_mb": 1920, "total_mb": 3890, "orbit_mb": 64 },
      "browser_queue": {
        "max_concurrency": 1,
        "active_job_id": "job-1",
        "active_job_name": "点115 · 小号",
        "active_engine": "camoufox",
        "active_started_at": "2026-12-20T19:23:40+08:00",
        "queued_jobs": [{ "id": "job-2", "name": "憨憨 PT" }]
      },
      "summary": {
        "total": 9,
        "enabled": 8,
        "ok": 5,
        "running": 1,
        "need_action": 1,
        "failed": 1,
        "disabled": 1
      }
    }
    ```

---

## 3. 任务实例（Jobs）与执行记录（Runs）

- `GET /api/jobs` → 返回全部实例数组，每项结构：
  ```json
  {
    "id": "job-115-anniv",
    "name": "115 周年三重礼 · 主号",
    "plugin_id": "115_anniversary",
    "plugin_name": "115 周年三重礼",
    "enabled": true,
    "status": "ok",
    "needs_browser": true,
    "engine": "chromium",
    "cron": "15 8 * * *",
    "random_delay_sec": 900,
    "proxy_id": "direct",
    "notify_policy": "always",
    "slot_tag": "tv · I1",
    "cooldown_reason": null,
    "config": { "qr_app": "tv" },
    "secret_keys": ["account", "password"],
    "last_run_at": "2026-12-20 08:19:42",
    "next_run_at": "2026-12-21 08:15:00",
    "last_duration_sec": 16.4,
    "summary": "第 8 期好运天天见报名成功",
    "streak_7d": [
      { "date": "2026-12-14", "status": "ok" },
      { "date": "2026-12-15", "status": "ok" },
      { "date": "2026-12-16", "status": "ok" },
      { "date": "2026-12-17", "status": "ok" },
      { "date": "2026-12-18", "status": "ok" },
      { "date": "2026-12-19", "status": "ok" },
      { "date": "2026-12-20", "status": "ok" }
    ],
    "latest_run_id": "run-abc",
    "latest_screenshot_url": "/api/runs/run-abc/screenshot",
    "interactive_auth": ["qr", "cookie"]
  }
  ```
- `POST /api/jobs` → 新建任务实例 `{ name, plugin_id, cron, random_delay_sec, proxy_id, notify_policy, enabled, config, secrets }`
- `PATCH /api/jobs/{id}` → 更新实例名称、启用状态、Cron、随机延迟、代理、通知策略（`on_fail`/`on_success`/`always`/`silent`）、`config` 与可选更新 `secrets`（只覆盖传入的非空密文字段）
- `DELETE /api/jobs/{id}` → 删除实例及关联会话缓存
- `POST /api/jobs/{id}/run` → 立即触发执行（若需浏览器且已有占槽则进入队列），返回 `{ run_id, queued: boolean, position: number }`
- `GET /api/jobs/{id}/runs?limit=20` → 返回该实例历史执行列表 `[{ id, trigger, status, started_at, finished_at, duration_sec, summary, screenshot_url, logs }]`
- `GET /api/runs/{run_id}` → 获取单次执行完整日志与截图 URL
- `GET /api/runs/{run_id}/screenshot` → 返回 PNG/SVG 现场截图二进制

### 会话急救接口（扫码 / 2FA / Cookie）
- `POST /api/jobs/{id}/rescue/qr/start` → `{ app: "tv" | "wechatmini" | "alipaymini" | "harmony" | "web" }` → 返回 `{ session_id, qr_image_data_url, app, expires_in_sec }`
- `GET /api/jobs/{id}/rescue/qr/status?session_id=...` → 返回 `{ status: "waiting" | "scanned" | "confirmed" | "expired" | "canceled" | "error", message?: string }`（`confirmed` 时后端自动入库 Cookie、解除冷却并可由前端选择立即补跑）
- `POST /api/jobs/{id}/rescue/2fa` → `{ code: string }` → 提交 6 位短信/动态码完成恢复并解除冷却
- `POST /api/jobs/{id}/rescue/cookie` → `{ cookie: string }` → 校验并加密保存 Cookie，解除冷却

---

## 4. 插件代码工作台（Plugins）

- `GET /api/plugins` → 返回全部插件模板列表 `[{ id, name, version, description, needs_browser, default_engine, default_cron, interactive_auth, extra_deps, config_schema, files: string[], updated_at, job_count }]`
- `GET /api/plugins/{id}/files` → 返回 `{ files: Record<string, string> }`（该插件目录下全部文本文件源码）
- `POST /api/plugins` → 新建插件模板 `{ id, name, default_engine, default_cron, description }` → 生成标准模板并返回
- `PUT /api/plugins/{id}/files/{filename}` → 保存并**先执行 AST + 子进程 `META` 校验后热重载**；校验失败返回 `422` `{ detail, line?: number }` 且不破坏已加载版本
- `POST /api/plugins/{id}/files` → 在插件目录下新建辅助文件 `{ filename, content }`
- `POST /api/plugins/{id}/trial` → 拉起隔离子进程进行静态与干跑试运行，返回 `{ ok, duration_sec, output, error? }`
- `DELETE /api/plugins/{id}` → 删除自定义插件（若仍有绑定实例返回提醒或允许 force）

---

## 5. 命名代理池（Proxies）与通知中心（Notifications）

- `GET /api/proxies` → 返回全部代理（含内置只读 `direct`）`[{ id, name, url, protocol, builtin, is_default, last_latency_ms, last_exit_ip, last_location, last_checked_at, status }]`
- `POST /api/proxies` → `{ name, url, is_default? }`
- `PATCH /api/proxies/{id}` → `{ name?, url?, is_default? }`
- `DELETE /api/proxies/{id}` → 删除自定义代理（并将挂在它上面的实例自动回退到全局默认或直连）
- `POST /api/proxies/{id}/test` → 实时检测连通性、耗时与出口 IP，返回更新后的 `ProxyProfile`
- `GET /api/notifications` → 返回 `{ telegram: { enabled, bot_masked, has_token, chat_id, attach_screenshot }, webhook: { enabled, url, method }, daily_digest: { enabled, time, only_when_issues } }`
- `PUT /api/notifications` → 更新配置（`bot_token` 留空则保持原加密密钥不变）
- `POST /api/notifications/test` → `{ channel: "telegram" | "webhook" | "digest" }` → 立即发一条真实测试推送并返回 `{ ok, message }`

---

## 6. 实时事件流（SSE）

- `GET /api/events`（`text/event-stream`）
  - 实时推送以下事件：
    - `queue_updated`：浏览器互斥队列状态变更
    - `run_started` / `run_log` / `run_finished`：任务执行状态与实时日志行
    - `job_updated`：任务实例启停/配置/冷却解除变更
    - `plugin_reloaded`：插件热重载完成
