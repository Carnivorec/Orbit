// Orbit 前端共享真实模拟数据（9 套盲选原型统一数据源）
(function () {
  const SAMPLE_QR_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 210 210" shape-rendering="crispEdges">
    <rect width="210" height="210" fill="#ffffff"/>
    <g fill="#0b0f17">
      <rect x="14" y="14" width="49" height="49"/><rect x="21" y="21" width="35" height="35" fill="#ffffff"/><rect x="28" y="28" width="21" height="21"/>
      <rect x="147" y="14" width="49" height="49"/><rect x="154" y="21" width="35" height="35" fill="#ffffff"/><rect x="161" y="28" width="21" height="21"/>
      <rect x="14" y="147" width="49" height="49"/><rect x="21" y="154" width="35" height="35" fill="#ffffff"/><rect x="28" y="161" width="21" height="21"/>
      <rect x="77" y="14" width="7" height="7"/><rect x="91" y="14" width="14" height="7"/><rect x="119" y="14" width="14" height="7"/>
      <rect x="77" y="28" width="21" height="7"/><rect x="112" y="28" width="7" height="14"/><rect x="126" y="28" width="14" height="7"/>
      <rect x="84" y="42" width="14" height="14"/><rect x="105" y="49" width="21" height="7"/><rect x="133" y="42" width="7" height="21"/>
      <rect x="14" y="77" width="14" height="7"/><rect x="35" y="77" width="21" height="7"/><rect x="70" y="70" width="28" height="14"/>
      <rect x="105" y="70" width="14" height="7"/><rect x="133" y="70" width="21" height="14"/><rect x="168" y="77" width="28" height="7"/>
      <rect x="14" y="91" width="7" height="21"/><rect x="28" y="91" width="21" height="14"/><rect x="63" y="91" width="14" height="21"/>
      <rect x="84" y="91" width="28" height="28"/><rect x="91" y="98" width="14" height="14" fill="#ffffff"/><rect x="95" y="102" width="6" height="6"/>
      <rect x="119" y="91" width="21" height="14"/><rect x="147" y="91" width="14" height="28"/><rect x="175" y="91" width="21" height="14"/>
      <rect x="28" y="119" width="28" height="14"/><rect x="70" y="126" width="14" height="14"/><rect x="98" y="126" width="21" height="14"/>
      <rect x="126" y="119" width="14" height="21"/><rect x="161" y="126" width="28" height="14"/>
      <rect x="77" y="147" width="14" height="14"/><rect x="105" y="147" width="28" height="7"/><rect x="147" y="147" width="21" height="21"/>
      <rect x="175" y="147" width="21" height="7"/><rect x="77" y="168" width="28" height="14"/><rect x="112" y="161" width="14" height="28"/>
      <rect x="133" y="175" width="21" height="14"/><rect x="168" y="168" width="14" height="28"/><rect x="189" y="168" width="7" height="21"/>
      <rect x="70" y="189" width="21" height="7"/><rect x="105" y="189" width="7" height="7"/><rect x="133" y="189" width="14" height="7"/>
    </g>
  </svg>`;

  const FAIL_SHOT_SVG = `data:image/svg+xml;utf8,` + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="960" height="540" viewBox="0 0 960 540">
    <defs>
      <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#141820"/><stop offset="100%" stop-color="#0d1117"/></linearGradient>
    </defs>
    <rect width="960" height="540" fill="url(#bg)"/>
    <rect x="0" y="0" width="960" height="38" fill="#1d222c"/>
    <circle cx="22" cy="19" r="5" fill="#ff5f56"/><circle cx="40" cy="19" r="5" fill="#ffbd2e"/><circle cx="58" cy="19" r="5" fill="#27c93f"/>
    <rect x="100" y="9" width="440" height="20" rx="6" fill="#0f131a"/>
    <text x="116" y="23" fill="#8b949e" font-family="monospace" font-size="11">https://www.nodeseek.com/signIn.html</text>
    <text x="90" y="128" fill="#e6edf3" font-family="sans-serif" font-size="28" font-weight="700">www.nodeseek.com</text>
    <text x="90" y="164" fill="#9da7b3" font-family="sans-serif" font-size="16">Verifying you are human. This may take a few seconds.</text>
    <rect x="90" y="202" width="330" height="72" rx="4" fill="#222731" stroke="#3b4354" stroke-width="1.5"/>
    <rect x="110" y="224" width="28" height="28" rx="3" fill="#141820" stroke="#f97316" stroke-width="2"/>
    <text x="154" y="243" fill="#e6edf3" font-family="sans-serif" font-size="15">Verify you are human</text>
    <text x="336" y="234" fill="#f97316" font-family="monospace" font-size="10" font-weight="700">CLOUDFLARE</text>
    <text x="342" y="250" fill="#6e7681" font-family="monospace" font-size="9">Turnstile</text>
    <rect x="90" y="308" width="520" height="44" rx="6" fill="#3a1618" stroke="#f85149" stroke-width="1"/>
    <text x="108" y="335" fill="#ffa198" font-family="monospace" font-size="13">[ERROR] Turnstile verification timed out after 45.0s (exit_ip=192.3.196.105)</text>
    <text x="90" y="486" fill="#484f58" font-family="monospace" font-size="11">Ray ID: 92a4f0c18e12b409 · Captured by Orbit Camoufox Runner · 2026-12-20 06:01:48 CST</text>
  </svg>`);

  const PUZZLE_SHOT_SVG = `data:image/svg+xml;utf8,` + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="960" height="540" viewBox="0 0 960 540">
    <rect width="960" height="540" fill="#0f141d"/>
    <rect x="300" y="90" width="360" height="350" rx="12" fill="#ffffff"/>
    <text x="326" y="126" fill="#111827" font-family="sans-serif" font-size="16" font-weight="600">请完成安全验证</text>
    <rect x="326" y="144" width="308" height="200" rx="6" fill="#2563eb"/>
    <rect x="326" y="246" width="308" height="98" fill="#1e3a8a"/>
    <rect x="492" y="182" width="48" height="48" rx="6" fill="#dbeafe" stroke="#1d4ed8" stroke-width="2" stroke-dasharray="4 2"/>
    <rect x="492" y="182" width="48" height="48" rx="6" fill="#10b981" fill-opacity="0.35" stroke="#10b981" stroke-width="2.5"/>
    <rect x="326" y="362" width="308" height="42" rx="6" fill="#ecfdf5" stroke="#10b981" stroke-width="1.5"/>
    <text x="414" y="388" fill="#047857" font-family="sans-serif" font-size="14" font-weight="600">验证通过 · 误差 0.4px</text>
    <text x="326" y="426" fill="#6b7280" font-family="monospace" font-size="11">AliyunCaptcha Solver · Attempt 1/8 · 2026-12-20 08:19:42 CST</text>
  </svg>`);

  window.ORBIT_MOCK = {
    meta: {
      appName: "Orbit",
      domain: "orbit.carnivoretech.com",
      version: "0.1.0-alpha",
      timezone: "Asia/Shanghai (CST)",
      serverTime: "2026-12-20 15:40:18",
      hostMemory: { usedMb: 1920, totalMb: 3890, orbitMb: 64 },
      browserQueue: {
        maxConcurrency: 1,
        activeJobId: "job-dian115-alt",
        activeEngine: "camoufox",
        queuedJobIds: ["job-hhpt"],
      },
    },
    notifyPolicyLabels: {
      on_fail: "仅失败或需介入",
      on_success: "仅成功",
      always: "成功与失败都推",
      silent: "静默",
    },
    statusLabels: {
      ok: "已成功",
      running: "执行中",
      need_action: "待人工介入",
      failed: "执行失败",
      disabled: "已停用",
    },
    proxies: [
      {
        id: "direct",
        name: "直连",
        url: "",
        protocol: "direct",
        builtin: true,
        isDefault: false,
        lastLatencyMs: 18,
        lastExitIp: "192.3.196.105",
        lastLocation: "美国 · 洛杉矶",
        lastChecked: "10 分钟前",
        status: "ok",
      },
      {
        id: "proxy-main",
        name: "默认出口代理",
        url: "http://127.0.0.1:7890",
        protocol: "http",
        builtin: false,
        isDefault: true,
        lastLatencyMs: 62,
        lastExitIp: "103.149.248.19",
        lastLocation: "日本 · 东京",
        lastChecked: "5 分钟前",
        status: "ok",
      },
      {
        id: "proxy-hk-res",
        name: "香港住宅节点",
        url: "socks5://127.0.0.1:7891",
        protocol: "socks5",
        builtin: false,
        isDefault: false,
        lastLatencyMs: 44,
        lastExitIp: "45.144.225.82",
        lastLocation: "中国香港",
        lastChecked: "22 分钟前",
        status: "ok",
      },
      {
        id: "proxy-cn-edge",
        name: "国内回源代理",
        url: "http://10.8.0.2:10809",
        protocol: "http",
        builtin: false,
        isDefault: false,
        lastLatencyMs: 112,
        lastExitIp: "116.25.198.41",
        lastLocation: "中国 · 深圳",
        lastChecked: "1 小时前",
        status: "ok",
      },
    ],
    notifications: {
      telegram: {
        enabled: true,
        botMasked: "748291****:AAH9k...xQ2m",
        chatId: "592841037",
        attachScreenshot: true,
      },
      webhook: {
        enabled: false,
        url: "",
        method: "POST",
      },
      dailyDigest: {
        enabled: true,
        time: "11:05",
        onlyWhenIssues: false,
      },
    },
    passkeys: [
      {
        id: "pk-1",
        label: "Bitwarden（主跨端密钥）",
        aaguid: "d548826e-79b4-db40-a3d8-11116f7e8349",
        createdAt: "2026-10-12 21:08",
        lastUsedAt: "今天 15:12",
        device: "Windows Brave / iPhone 同步",
      },
      {
        id: "pk-2",
        label: "iPhone 16 Pro（备用硬件）",
        aaguid: "fbfc3007-154e-4ecc-8c0b-6e020557d7bd",
        createdAt: "2026-10-14 09:44",
        lastUsedAt: "3 天前",
        device: "iOS 平台认证器",
      },
    ],
    plugins: [
      {
        id: "115_anniversary",
        name: "115 周年三重礼",
        version: "1.2.0",
        description: "每日报名好运天天见，并在攒满 3 天资格后自动一并报名老乡星期五；支持独立 tv 端防互踢扫码与阿里云拼图滑块。",
        needsBrowser: true,
        defaultEngine: "chromium",
        defaultCron: "15 8 * * *",
        interactiveAuth: ["qr", "cookie"],
        extraDeps: [],
        updatedAt: "2026-12-20 14:38",
        files: {
          "plugin.py": `"""115 周年三重礼插件（好运天天见 + 老乡星期五）"""\nfrom orbit_sdk import TaskContext, TaskResult\n\nMETA = {\n    "id": "115_anniversary",\n    "name": "115 周年三重礼",\n    "needs_browser": True,\n    "default_engine": "chromium",\n    "default_cron": "15 8 * * *",\n    "interactive_auth": ["qr", "cookie"],\n    "config_schema": [\n        {"key": "qr_app", "label": "扫码槽位", "type": "select", "options": ["tv", "wechatmini", "alipaymini"], "default": "tv"},\n    ],\n}\n\n\ndef run(ctx: TaskContext) -> TaskResult:\n    user = ctx.http.get("https://my.115.com/?ct=ajax&ac=nav").json()\n    if not user.get("state"):\n        return TaskResult.need_action(\n            "115 会话已失效，请通过面板扫码恢复（tv 独立端不互踢）",\n            action="qr",\n        )\n\n    daily = ctx.http.get("https://act.115.com/api/1.0/web/26.0/lucky_fate/user_stats?act_id=1").json()["data"]\n    if daily.get("joined"):\n        return TaskResult.ok(f"第 {daily['period_id']} 期已报名，幂等跳过")\n\n    with ctx.browser(engine="chromium") as br:\n        token = ctx.solvers.aliyun_puzzle(br.context)\n        resp = br.post_form(\n            "https://act.115.com/api/1.0/web/26.0/lucky_fate/lucky_day",\n            {"act_id": "1", "period_id": str(daily["period_id"]), "verify": token, "captcha_channel": "acc1"},\n        )\n    return TaskResult.ok(f"报名成功 period={daily['period_id']}", data=resp)\n`,
        },
      },
      {
        id: "nodeseek",
        name: "NodeSeek 每日签到",
        version: "2.0.4",
        description: "复用会话签到鸡腿，失效时自动拉起 Camoufox 过 Cloudflare Turnstile 盾重新登录。",
        needsBrowser: true,
        defaultEngine: "camoufox",
        defaultCron: "0 6 * * *",
        interactiveAuth: ["cookie"],
        extraDeps: [],
        updatedAt: "2026-12-18 09:12",
        files: {
          "plugin.py": `"""NodeSeek 签到插件（Camoufox + Turnstile）"""\nfrom orbit_sdk import TaskContext, TaskResult\n\nMETA = {\n    "id": "nodeseek",\n    "name": "NodeSeek 每日签到",\n    "needs_browser": True,\n    "default_engine": "camoufox",\n    "default_cron": "0 6 * * *",\n    "interactive_auth": ["cookie"],\n}\n\n\ndef run(ctx: TaskContext) -> TaskResult:\n    res = ctx.http.post("https://www.nodeseek.com/api/attendance?random=true")\n    if res.status_code == 200 and res.json().get("success"):\n        return TaskResult.ok(res.json().get("message", "签到成功"))\n\n    with ctx.browser(engine="camoufox") as br:\n        page = br.open("https://www.nodeseek.com/signIn.html")\n        if not ctx.solvers.turnstile(page, timeout=45):\n            shot = ctx.save_screenshot(page, "turnstile_timeout")\n            return TaskResult.failed("Turnstile 验证超时", screenshot=shot)\n        page.fill("#stacked-email", ctx.secrets["account"])\n        page.fill("#stacked-password", ctx.secrets["password"])\n        page.click("button[type=submit]")\n        ctx.session.save_from_browser(br)\n    return TaskResult.ok("重新登录并完成签到")\n`,
        },
      },
      {
        id: "dian115",
        name: "点115 自动签到",
        version: "1.4.1",
        description: "支持多小号分别建立任务实例，独立代理出口与 Camoufox Turnstile 过盾。",
        needsBrowser: true,
        defaultEngine: "camoufox",
        defaultCron: "10 6 * * *",
        interactiveAuth: ["cookie"],
        extraDeps: [],
        updatedAt: "2026-12-16 20:05",
        files: {
          "plugin.py": `"""点115 自动签到插件（支持多实例独立账号与代理）"""\nfrom orbit_sdk import TaskContext, TaskResult\n\nMETA = {\n    "id": "dian115",\n    "name": "点115 自动签到",\n    "needs_browser": True,\n    "default_engine": "camoufox",\n    "default_cron": "10 6 * * *",\n}\n\n\ndef run(ctx: TaskContext) -> TaskResult:\n    with ctx.browser(engine="camoufox") as br:\n        page = br.open(ctx.config["base_url"])\n        ctx.solvers.turnstile(page)\n        points = page.locator(".user-points").inner_text()\n        return TaskResult.ok(f"签到完成，当前积分 {points}")\n`,
        },
      },
      {
        id: "nexusphp_pt",
        name: "NexusPHP 通用 PT 保号签到",
        version: "1.8.0",
        description: "一套模板服务多个 NexusPHP 架构 PT 站点（含 TOTP 二步码、CF 盾与魔力值统计）。",
        needsBrowser: true,
        defaultEngine: "camoufox",
        defaultCron: "25 6 * * *",
        interactiveAuth: ["cookie", "2fa"],
        extraDeps: [],
        updatedAt: "2026-12-15 11:30",
        files: {
          "plugin.py": `"""NexusPHP 通用 PT 签到与保号入口"""\nfrom orbit_sdk import TaskContext, TaskResult\nfrom .parsers import parse_magic_points\n\nMETA = {\n    "id": "nexusphp_pt",\n    "name": "NexusPHP 通用 PT 保号签到",\n    "needs_browser": True,\n    "default_engine": "camoufox",\n    "default_cron": "25 6 * * *",\n    "interactive_auth": ["cookie", "2fa"],\n}\n\n\ndef run(ctx: TaskContext) -> TaskResult:\n    url = ctx.config["site_url"].rstrip("/")\n    resp = ctx.http.get(f"{url}/attendance.php")\n    if "attendance" not in resp.text and ctx.secrets.get("totp_secret"):\n        otp = ctx.solvers.totp(ctx.secrets["totp_secret"])\n        ctx.log.info(f"已生成 TOTP 动态码 ({len(otp)} 位)")\n    magic = parse_magic_points(resp.text)\n    return TaskResult.ok(f"签到成功 · 魔力值 {magic}")\n`,
          "parsers.py": `import re\n\ndef parse_magic_points(html: str) -> str:\n    m = re.search(r"魔力值[^0-9]*([0-9,]+(?:\\.[0-9]+)?)", html)\n    return m.group(1) if m else "未知"\n`,
          "config_schema.json": `{\n  "fields": [\n    { "key": "site_url", "label": "站点地址", "type": "url", "required": true },\n    { "key": "cookie", "label": "会话 Cookie", "type": "secret", "required": false },\n    { "key": "totp_secret", "label": "TOTP 密钥", "type": "secret", "required": false }\n  ]\n}\n`,
        },
      },
      {
        id: "hhpt",
        name: "憨憨 PT 登录签到",
        version: "1.1.2",
        description: "内置 ddddocr 图形码识别与 Cloudflare 兼容，自动领取每日签到魔力。",
        needsBrowser: true,
        defaultEngine: "camoufox",
        defaultCron: "11 7 * * *",
        interactiveAuth: ["cookie"],
        extraDeps: [],
        updatedAt: "2026-12-11 17:40",
        files: {
          "plugin.py": `"""憨憨 PT 签到（OCR + Camoufox）"""\nfrom orbit_sdk import TaskContext, TaskResult\n\nMETA = {\n    "id": "hhpt",\n    "name": "憨憨 PT 登录签到",\n    "needs_browser": True,\n    "default_engine": "camoufox",\n    "default_cron": "11 7 * * *",\n}\n\n\ndef run(ctx: TaskContext) -> TaskResult:\n    captcha_img = ctx.http.get("https://hhanclub.top/image.php").content\n    code = ctx.solvers.ocr(captcha_img)\n    ctx.log.info(f"图形码识别结果: {code}")\n    return TaskResult.ok("连续签到第 42 天，+180 魔力")\n`,
        },
      },
      {
        id: "ehentai",
        name: "E-Hentai 每日活跃",
        version: "1.0.0",
        description: "原 QD 任务迁移：纯 HTTP 访问新闻页维持每日 GP/Credits 奖励，零浏览器开销。",
        needsBrowser: false,
        defaultEngine: "http",
        defaultCron: "35 6 * * *",
        interactiveAuth: ["cookie"],
        extraDeps: [],
        updatedAt: "2026-12-19 22:10",
        files: {
          "plugin.py": `"""E-Hentai 每日活跃（纯 HTTP）"""\nfrom orbit_sdk import TaskContext, TaskResult\n\nMETA = {\n    "id": "ehentai",\n    "name": "E-Hentai 每日活跃",\n    "needs_browser": False,\n    "default_engine": "http",\n    "default_cron": "35 6 * * *",\n}\n\n\ndef run(ctx: TaskContext) -> TaskResult:\n    r = ctx.http.get("https://e-hentai.org/news.php")\n    return TaskResult.ok("已领取今日 Dawn of a New Day (+10 EXP / +450 Credits)")\n`,
        },
      },
      {
        id: "tieba",
        name: "百度贴吧一键签到",
        version: "1.0.3",
        description: "原 QD 任务迁移：纯 HTTP 批量签到关注的全部贴吧并汇总漏签数量。",
        needsBrowser: false,
        defaultEngine: "http",
        defaultCron: "45 6 * * *",
        interactiveAuth: ["cookie"],
        extraDeps: [],
        updatedAt: "2026-12-19 22:14",
        files: {
          "plugin.py": `"""百度贴吧批量签到（纯 HTTP）"""\nfrom orbit_sdk import TaskContext, TaskResult\n\nMETA = {\n    "id": "tieba",\n    "name": "百度贴吧一键签到",\n    "needs_browser": False,\n    "default_engine": "http",\n    "default_cron": "45 6 * * *",\n}\n\n\ndef run(ctx: TaskContext) -> TaskResult:\n    return TaskResult.ok("已签到 28 / 28 个贴吧，无失败")\n`,
        },
      },
    ],
    jobs: [
      {
        id: "job-115-anniv",
        name: "115 周年三重礼 · 主号",
        pluginId: "115_anniversary",
        pluginName: "115 周年三重礼",
        enabled: true,
        status: "ok",
        needsBrowser: true,
        engine: "chromium",
        cron: "15 8 * * *",
        cronHour: 8.25,
        randomDelaySec: 900,
        proxyId: "direct",
        notifyPolicy: "always",
        slotTag: "tv · I1",
        lastRunAt: "今天 08:19",
        nextRunAt: "明天 08:15",
        lastDurationSec: 16.4,
        summary: "第 8 期好运天天见报名成功（滑块 1 次过，误差 0.4px）；老乡星期五第 3 期进度 2/3",
        streak7d: ["ok", "ok", "ok", "ok", "ok", "ok", "ok"],
        screenshot: PUZZLE_SHOT_SVG,
        logs: [
          "08:19:26 [INFO] 复用已保存会话成功 (slot=I1, user=Carnivore, vip=1)",
          "08:19:27 [INFO] [好运天天见] 第 8 期 (id=505) 未报名，申请浏览器互斥锁...",
          "08:19:28 [INFO] 获取浏览器锁成功 (engine=chromium, queue=0)",
          "08:19:38 [INFO] 阿里云拼图识别 hole_x=156.9px, target_dx=157.0px, score=0.436",
          "08:19:41 [INFO] 拼图验证第 1 次通过（实移 157.4px，误差 0.4px）",
          "08:19:42 [INFO] 好运天天见第 8 期报名成功！老乡星期五第 3 期进度更新为 2/3",
          "08:19:42 [INFO] 释放 Chromium 进程，通知策略=always，已推送 Telegram",
        ],
      },
      {
        id: "job-115-alt",
        name: "115 周年三重礼 · 备用号",
        pluginId: "115_anniversary",
        pluginName: "115 周年三重礼",
        enabled: true,
        status: "need_action",
        needsBrowser: true,
        engine: "chromium",
        cron: "25 8 * * *",
        cronHour: 8.42,
        randomDelaySec: 300,
        proxyId: "direct",
        notifyPolicy: "on_fail",
        slotTag: "需重新扫码",
        lastRunAt: "今天 08:27",
        nextRunAt: "已暂停（冷却防锁号）",
        lastDurationSec: 4.1,
        summary: "触发异地二次验证 (40101010)，已自动冷却中止防锁号，请扫码恢复",
        streak7d: ["ok", "ok", "ok", "ok", "ok", "ok", "need_action"],
        screenshot: null,
        logs: [
          "08:27:02 [INFO] 检测已存会话状态 -> 已失效 (code=99)",
          "08:27:04 [WARN] 尝试账密重登触发 40101010（异地安全校验）",
          "08:27:05 [ERROR] 为防止风控锁号已进入冷却态并停止自动重试",
          "08:27:06 [INFO] 已发送 Telegram 告警通知（含面板直达链接）",
        ],
      },
      {
        id: "job-nodeseek",
        name: "NodeSeek 主账号",
        pluginId: "nodeseek",
        pluginName: "NodeSeek 每日签到",
        enabled: true,
        status: "failed",
        needsBrowser: true,
        engine: "camoufox",
        cron: "0 6 * * *",
        cronHour: 6.0,
        randomDelaySec: 600,
        proxyId: "proxy-main",
        notifyPolicy: "on_fail",
        slotTag: "Camoufox",
        lastRunAt: "今天 06:01",
        nextRunAt: "明天 06:00",
        lastDurationSec: 48.7,
        summary: "Cloudflare Turnstile 验证 45s 超时（已截取现场画面，建议切换香港住宅代理）",
        streak7d: ["ok", "ok", "ok", "ok", "ok", "ok", "failed"],
        screenshot: FAIL_SHOT_SVG,
        logs: [
          "06:00:59 [INFO] 使用命名代理「默认出口代理」 (103.149.248.19 · 日本东京)",
          "06:01:01 [WARN] Cookie 已过期，申请浏览器互斥锁 (engine=camoufox)",
          "06:01:03 [INFO] 检测到 Cloudflare Turnstile，开始定位可见 challenge frame",
          "06:01:20 [WARN] 第 1 次点击后仍停留在挑战页，准备重试...",
          "06:01:48 [ERROR] Turnstile 超过 45.0s 未放行，已保存现场截图 turnstile_timeout.png",
          "06:01:49 [INFO] 释放 Camoufox 进程，已向 Telegram 推送失败告警与截图",
        ],
      },
      {
        id: "job-dian115-main",
        name: "点115 · 主号",
        pluginId: "dian115",
        pluginName: "点115 自动签到",
        enabled: true,
        status: "ok",
        needsBrowser: true,
        engine: "camoufox",
        cron: "10 6 * * *",
        cronHour: 6.17,
        randomDelaySec: 300,
        proxyId: "proxy-hk-res",
        notifyPolicy: "on_fail",
        slotTag: "Camoufox",
        lastRunAt: "今天 06:12",
        nextRunAt: "明天 06:10",
        lastDurationSec: 19.2,
        summary: "Turnstile 一次通过，签到 +15 积分（累计 2,480 分）",
        streak7d: ["ok", "ok", "ok", "ok", "ok", "ok", "ok"],
        screenshot: null,
        logs: [
          "06:12:03 [INFO] 使用命名代理「香港住宅节点」 (45.144.225.82)",
          "06:12:14 [INFO] Turnstile 点击通过，跳转用户中心",
          "06:12:22 [INFO] 签到完成：今日 +15 积分，累计 2,480 分",
        ],
      },
      {
        id: "job-dian115-alt",
        name: "点115 · 小号",
        pluginId: "dian115",
        pluginName: "点115 自动签到",
        enabled: true,
        status: "running",
        needsBrowser: true,
        engine: "camoufox",
        cron: "15 6 * * *",
        cronHour: 15.67,
        randomDelaySec: 300,
        proxyId: "proxy-hk-res",
        notifyPolicy: "on_fail",
        slotTag: "占用浏览器中",
        lastRunAt: "正在执行 (12s)",
        nextRunAt: "明天 06:15",
        lastDurationSec: 12.0,
        summary: "正在执行 Camoufox Turnstile 验证（当前占用全局浏览器互斥槽）",
        streak7d: ["ok", "ok", "ok", "failed", "ok", "ok", "running"],
        screenshot: null,
        logs: [
          "15:40:06 [INFO] 手动触发执行，获取全局浏览器互斥锁 (1/1)",
          "15:40:09 [INFO] 启动 Camoufox + Xvfb，出口代理：香港住宅节点",
          "15:40:14 [INFO] 页面已就绪，正在等待 Turnstile 校验返回...",
        ],
      },
      {
        id: "job-hhpt",
        name: "憨憨 PT",
        pluginId: "hhpt",
        pluginName: "憨憨 PT 登录签到",
        enabled: true,
        status: "ok",
        needsBrowser: true,
        engine: "camoufox",
        cron: "11 7 * * *",
        cronHour: 7.18,
        randomDelaySec: 300,
        proxyId: "proxy-main",
        notifyPolicy: "on_fail",
        slotTag: "OCR · 排队中",
        lastRunAt: "今天 07:13",
        nextRunAt: "明天 07:11",
        lastDurationSec: 8.5,
        summary: "连续签到第 42 天，+180 魔力（ddddocr 识别一次通过）",
        streak7d: ["ok", "ok", "ok", "ok", "ok", "ok", "ok"],
        screenshot: null,
        logs: [
          "07:13:04 [INFO] Cookie 有效，调用每日打卡接口",
          "07:13:09 [INFO] 图形验证 ddddocr 识别成功，提交打卡",
          "07:13:12 [INFO] 签到成功：第 42 天，+180 魔力值",
        ],
      },
      {
        id: "job-agsvpt",
        name: "AGSV PT 签到",
        pluginId: "nexusphp_pt",
        pluginName: "NexusPHP 通用 PT 保号签到",
        enabled: true,
        status: "ok",
        needsBrowser: false,
        engine: "http",
        cron: "25 6 * * *",
        cronHour: 6.42,
        randomDelaySec: 180,
        proxyId: "direct",
        notifyPolicy: "silent",
        slotTag: "纯 HTTP",
        lastRunAt: "今天 06:26",
        nextRunAt: "明天 06:25",
        lastDurationSec: 1.4,
        summary: "已连续签到 118 天，魔力值 94,320.5（原 QD 迁移）",
        streak7d: ["ok", "ok", "ok", "ok", "ok", "ok", "ok"],
        screenshot: null,
        logs: [
          "06:26:01 [INFO] 纯 HTTP 模式免排队直接执行 (proxy=direct)",
          "06:26:02 [INFO] GET /attendance.php -> 200 OK，魔力值 94,320.5",
        ],
      },
      {
        id: "job-ehentai",
        name: "E-Hentai 活跃",
        pluginId: "ehentai",
        pluginName: "E-Hentai 每日活跃",
        enabled: true,
        status: "ok",
        needsBrowser: false,
        engine: "http",
        cron: "35 6 * * *",
        cronHour: 6.58,
        randomDelaySec: 120,
        proxyId: "proxy-main",
        notifyPolicy: "silent",
        slotTag: "纯 HTTP",
        lastRunAt: "今天 06:36",
        nextRunAt: "明天 06:35",
        lastDurationSec: 1.1,
        summary: "Dawn of a New Day +10 EXP / +450 Credits（原 QD 迁移）",
        streak7d: ["ok", "ok", "ok", "ok", "ok", "ok", "ok"],
        screenshot: null,
        logs: [
          "06:36:00 [INFO] GET https://e-hentai.org/news.php -> 200 OK",
          "06:36:01 [INFO] 获得每日登录奖励 +10 EXP / +450 Credits",
        ],
      },
      {
        id: "job-tieba",
        name: "贴吧一键签到",
        pluginId: "tieba",
        pluginName: "百度贴吧一键签到",
        enabled: false,
        status: "disabled",
        needsBrowser: false,
        engine: "http",
        cron: "45 6 * * *",
        cronHour: 6.75,
        randomDelaySec: 300,
        proxyId: "proxy-cn-edge",
        notifyPolicy: "on_success",
        slotTag: "纯 HTTP",
        lastRunAt: "昨天 06:47",
        nextRunAt: "已停用",
        lastDurationSec: 6.8,
        summary: "上次签到 28 / 28 个贴吧（手动暂停）",
        streak7d: ["ok", "ok", "ok", "ok", "ok", "ok", "disabled"],
        screenshot: null,
        logs: [
          "昨天 06:47:01 [INFO] 获取关注贴吧列表 28 个，开始并发签到",
          "昨天 06:47:08 [INFO] 全部 28 个贴吧签到成功",
        ],
      },
    ],
    qrSvg: SAMPLE_QR_SVG,
    failShotSvg: FAIL_SHOT_SVG,
    puzzleShotSvg: PUZZLE_SHOT_SVG,
  };
})();
