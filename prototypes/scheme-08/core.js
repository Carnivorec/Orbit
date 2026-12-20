/* Orbit 控制台运行时：状态、模拟执行引擎与通用组件 */
(function () {
  "use strict";
  const M = window.ORBIT_MOCK;
  const I = window.ORBIT_ICONS;
  const clone = (o) => JSON.parse(JSON.stringify(o));
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const rand = (a, b) => a + Math.random() * (b - a);
  const pad = (n) => String(n).padStart(2, "0");
  let uidN = 0;
  const uid = (p) => `${p}-${Date.now().toString(36)}${(uidN++).toString(36)}`;
  const icon = (name, size = 16) => (I[name] ? I[name](size) : "");
  const reduced = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  /* ---------- 时钟（以服务器时间为基准走真实时间） ---------- */
  const BASE = new Date(2026, 11, 20, 15, 40, 18).getTime();
  const T0 = Date.now();
  const now = () => new Date(BASE + (Date.now() - T0));
  const hms = (d = now()) => `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  const hm = (d = now()) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const stamp = (d = now()) => `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${hm(d)}`;

  /* ---------- 文案 ---------- */
  const STATUS = Object.assign({}, M.statusLabels, { queued: "排队中", idle: "尚未执行", cancelled: "已取消" });
  const POLICY = M.notifyPolicyLabels;
  const POLICY_ORDER = ["on_fail", "on_success", "always", "silent"];
  const POLICY_SHORT = { on_fail: "失败时推送", on_success: "成功时推送", always: "全部推送", silent: "静默" };
  const ENGINE = { camoufox: "Camoufox", chromium: "Chromium", http: "纯 HTTP" };
  const AUTH = { qr: "扫码", cookie: "Cookie", "2fa": "2FA" };

  /* ---------- 事件总线 ---------- */
  const subs = new Set();
  const on = (fn) => (subs.add(fn), () => subs.delete(fn));
  const emit = (type, payload) => subs.forEach((f) => { try { f(type, payload); } catch (e) { console.error(e); } });
  /* 组件订阅：元素离开文档后自动退订 */
  function bind(el, fn) {
    const off = on((t, p) => {
      if (!el.isConnected) { if (el.__seen) off(); return; }
      el.__seen = true;
      fn(t, p);
    });
    requestAnimationFrame(() => { if (el.isConnected) el.__seen = true; });
    return off;
  }

  /* ---------- Cron ---------- */
  const CRON_RANGE = [[0, 59], [0, 23], [1, 31], [1, 12], [0, 7]];
  function cronField(expr, [lo, hi]) {
    const set = new Set();
    for (const part of expr.split(",")) {
      const m = part.match(/^(\*|\d+(?:-\d+)?)(?:\/(\d+))?$/);
      if (!m) return null;
      let a = lo, b = hi;
      if (m[1] !== "*") { const r = m[1].split("-").map(Number); a = r[0]; b = r.length > 1 ? r[1] : (m[2] ? hi : r[0]); }
      const step = m[2] ? Number(m[2]) : 1;
      if (a < lo || b > hi || a > b || step < 1) return null;
      for (let v = a; v <= b; v += step) set.add(v);
    }
    return set;
  }
  function parseCron(src) {
    const parts = String(src || "").trim().split(/\s+/);
    if (parts.length !== 5) return { error: "需要 5 段：分 时 日 月 周" };
    const names = ["分钟", "小时", "日期", "月份", "星期"];
    const sets = [];
    for (let i = 0; i < 5; i++) {
      const s = cronField(parts[i], CRON_RANGE[i]);
      if (!s) return { error: `第 ${i + 1} 段「${parts[i]}」不是有效的${names[i]}` };
      sets.push(s);
    }
    if (sets[4].has(7)) sets[4].add(0);
    return { sets, wildDom: parts[2] === "*", wildDow: parts[4] === "*" };
  }
  function nextRun(cron, from = now()) {
    const c = parseCron(cron);
    if (c.error) return null;
    const d = new Date(from.getTime());
    d.setSeconds(0, 0);
    for (let i = 0; i < 60 * 24 * 40; i++) {
      d.setMinutes(d.getMinutes() + 1);
      const domOk = c.sets[2].has(d.getDate()), dowOk = c.sets[4].has(d.getDay());
      const dayOk = c.wildDom && c.wildDow ? true : c.wildDom ? dowOk : c.wildDow ? domOk : domOk || dowOk;
      if (c.sets[0].has(d.getMinutes()) && c.sets[1].has(d.getHours()) && c.sets[3].has(d.getMonth() + 1) && dayOk) return new Date(d);
    }
    return null;
  }
  function relDay(d) {
    const n = now();
    const a = new Date(n.getFullYear(), n.getMonth(), n.getDate()).getTime();
    const b = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    const diff = Math.round((b - a) / 864e5);
    const pre = diff === 0 ? "今天" : diff === 1 ? "明天" : diff === 2 ? "后天" : `${d.getMonth() + 1}月${d.getDate()}日`;
    return `${pre} ${hm(d)}`;
  }
  function describeCron(cron) {
    const p = String(cron).trim().split(/\s+/);
    if (p.length === 5 && /^\d+$/.test(p[0]) && /^\d+$/.test(p[1]) && p[2] === "*" && p[3] === "*" && p[4] === "*") return `每天 ${pad(p[1])}:${pad(p[0])}`;
    if (p.length === 5 && /^\d+$/.test(p[0]) && p[1] === "*") return `每小时第 ${p[0]} 分`;
    return "自定义周期";
  }

  /* ---------- 状态 ---------- */
  const S = {
    unlocked: false,
    started: false,
    jobs: [],
    plugins: clone(M.plugins).map((p) => Object.assign(p, { loadedAt: p.updatedAt, drafts: {}, custom: false })),
    proxies: clone(M.proxies),
    notify: clone(M.notifications),
    passkeys: clone(M.passkeys),
    queue: { max: M.meta.browserQueue.maxConcurrency, active: null, queued: [] },
    host: clone(M.meta.hostMemory),
  };

  const SUCCESS = {
    "115_anniversary": { mid: [["INFO", "复用已保存会话成功 (slot=I1)"], ["INFO", "[好运天天见] 第 9 期未报名，开始拼图验证"], ["INFO", "阿里云拼图识别 hole_x=142.3px, score=0.451"], ["INFO", "拼图验证第 1 次通过（误差 0.6px）"]], summary: "第 9 期好运天天见报名成功；老乡星期五第 3 期进度 3/3" },
    nodeseek: { mid: [["INFO", "检测到 Cloudflare Turnstile，开始定位可见 challenge frame"], ["INFO", "Turnstile 点击通过，已重新登录"], ["INFO", "签到接口返回 success=true，今日 +7 鸡腿"]], summary: "重新登录并完成签到，今日 +7 鸡腿" },
    dian115: { mid: [["INFO", "页面已就绪，正在等待 Turnstile 校验返回..."], ["INFO", "Turnstile 点击通过，跳转用户中心"], ["INFO", "签到完成：今日 +15 积分"]], summary: "Turnstile 一次通过，签到 +15 积分" },
    nexusphp_pt: { mid: [["INFO", "GET /attendance.php -> 200 OK"], ["INFO", "解析魔力值 94,420.5"]], summary: "签到成功 · 魔力值 94,420.5" },
    hhpt: { mid: [["INFO", "Cookie 有效，调用每日打卡接口"], ["INFO", "图形验证 ddddocr 识别成功，提交打卡"], ["INFO", "签到成功：第 43 天，+180 魔力值"]], summary: "连续签到第 43 天，+180 魔力" },
    ehentai: { mid: [["INFO", "GET https://e-hentai.org/news.php -> 200 OK"], ["INFO", "获得每日登录奖励 +10 EXP / +450 Credits"]], summary: "Dawn of a New Day +10 EXP / +450 Credits" },
    tieba: { mid: [["INFO", "获取关注贴吧列表 28 个，开始并发签到"], ["INFO", "全部 28 个贴吧签到成功"]], summary: "已签到 28 / 28 个贴吧，无失败" },
  };
  const FAIL_TEXT = { nodeseek: "Turnstile 验证超时", "115_anniversary": "拼图验证 8 次未通过", dian115: "Turnstile 验证超时", hhpt: "图形码识别失败" };

  const job = (id) => S.jobs.find((j) => j.id === id);
  const plugin = (id) => S.plugins.find((p) => p.id === id);
  const proxy = (id) => S.proxies.find((p) => p.id === id);
  const defaultProxy = () => S.proxies.find((p) => p.isDefault) || S.proxies[0];
  const proxyOf = (j) => (j.proxyId === "default" ? defaultProxy() : proxy(j.proxyId) || defaultProxy());
  const proxyLabel = (j) => (j.proxyId === "default" ? `跟随默认（${defaultProxy().name}）` : (proxy(j.proxyId) || defaultProxy()).name);

  function parseLast(text) {
    if (/^今天/.test(text)) return `12-20 ${text.replace(/^今天\s*/, "")}`;
    if (/^昨天/.test(text)) return `12-19 ${text.replace(/^昨天\s*/, "")}`;
    return stamp();
  }

  function initJob(src) {
    const j = Object.assign({}, src);
    j.status = src.status === "disabled" || src.status === "running" ? "ok" : src.status;
    j.cooldown = src.status === "need_action";
    j.run = null;
    j.history = [];
    const days = ["12-14", "12-15", "12-16", "12-17", "12-18", "12-19", "12-20"];
    const hhmm = (() => { const p = src.cron.split(" "); return `${pad(p[1])}:${pad(Number(p[0]) + 1)}`; })();
    let lastIdx = -1;
    src.streak7d.forEach((s, i) => { if (s !== "disabled") lastIdx = i; });
    src.streak7d.forEach((s, i) => {
      if (s === "disabled") return;
      const latest = i === lastIdx;
      const st = s === "running" ? "running" : s;
      const rec = {
        id: uid("run"),
        at: latest ? parseLast(src.lastRunAt) : `${days[i]} ${hhmm}`,
        trigger: latest && src.status === "running" ? "手动" : "定时",
        status: st,
        duration: latest ? src.lastDurationSec : Math.round(src.lastDurationSec * rand(0.75, 1.25) * 10) / 10,
        summary: latest ? src.summary : st === "ok" ? (SUCCESS[src.pluginId] || {}).summary || "执行成功" : FAIL_TEXT[src.pluginId] || "执行失败",
        logs: latest ? src.logs.slice() : [`${hhmm}:0${i} [INFO] 定时触发执行`, `${hhmm}:1${i} [${st === "ok" ? "INFO" : "ERROR"}] ${st === "ok" ? (SUCCESS[src.pluginId] || {}).summary || "执行成功" : FAIL_TEXT[src.pluginId] || "执行失败"}`],
        screenshot: latest ? src.screenshot : null,
      };
      j.history.unshift(rec);
    });
    j.logs = undefined;
    return j;
  }
  S.jobs = clone(M.jobs).map(initJob);
  S.jobs.forEach(refreshNext);

  function refreshNext(j) {
    if (!j.enabled) j.nextRunAt = "已停用";
    else if (j.cooldown) j.nextRunAt = "已暂停（冷却防锁号）";
    else { const n = nextRun(j.cron); j.nextRunAt = n ? relDay(n) : "—"; }
  }

  const displayStatus = (j) => (j.run ? j.run.phase : !j.enabled ? "disabled" : j.status);
  const latest = (j) => j.history[0] || null;

  /* ---------- 执行引擎 ---------- */
  function shouldPush(policy, status) {
    if (!S.notify.telegram.enabled && !S.notify.webhook.enabled) return false;
    if (policy === "always") return true;
    if (policy === "silent") return false;
    if (policy === "on_success") return status === "ok";
    return status === "failed" || status === "need_action";
  }
  function buildRun(j) {
    const px = proxyOf(j);
    const lines = [];
    if (j.cooldown) {
      lines.push(["INFO", "检测已存会话状态 -> 已失效 (code=99)"]);
      lines.push(["WARN", "会话尚未恢复，继续保持冷却，避免触发风控锁号"]);
      const outcome = { status: "need_action", summary: "会话仍未恢复，请先通过会话急救扫码或更新 Cookie", screenshot: null };
      lines.push(["INFO", `通知策略=${j.notifyPolicy}，${shouldPush(j.notifyPolicy, "need_action") ? "已推送 Telegram 告警" : "本次不推送"}`]);
      return { lines, outcome, browser: false };
    }
    lines.push(["INFO", j.needsBrowser ? `启动 ${ENGINE[j.engine] || j.engine} + Xvfb，出口代理：${px.name}` : `纯 HTTP 模式免排队直接执行 (proxy=${px.name})`]);
    let outcome;
    if (j.pluginId === "nodeseek" && px.id === "proxy-main") {
      lines.push(["INFO", "检测到 Cloudflare Turnstile，开始定位可见 challenge frame"]);
      lines.push(["WARN", "第 1 次点击后仍停留在挑战页，准备重试..."]);
      lines.push(["ERROR", "Turnstile 超过 45.0s 未放行，已保存现场截图 turnstile_timeout.png"]);
      outcome = { status: "failed", summary: `Cloudflare Turnstile 验证超时（出口：${px.name}，建议切换住宅代理）`, screenshot: M.failShotSvg };
    } else {
      const s = SUCCESS[j.pluginId] || { mid: [["INFO", `加载插件 tasks/${j.pluginId}/plugin.py`], ["INFO", "run(ctx) 返回 TaskResult.ok"]], summary: "执行成功" };
      s.mid.forEach((l) => lines.push(l));
      outcome = { status: "ok", summary: s.summary, screenshot: null };
    }
    const push = shouldPush(j.notifyPolicy, outcome.status);
    lines.push(["INFO", `${j.needsBrowser ? `释放 ${ENGINE[j.engine] || j.engine} 进程，` : ""}通知策略=${j.notifyPolicy}，${push ? "已推送 Telegram" : "本次不推送"}`]);
    return { lines, outcome, browser: j.needsBrowser };
  }
  function log(j, lv, msg) {
    const rec = j.run ? j.run.rec : latest(j);
    if (!rec) return;
    const line = `${hms()} [${lv}] ${msg}`;
    rec.logs.push(line);
    emit("log", { id: j.id, rec: rec.id, line });
  }
  function runJob(id, trigger = "手动") {
    const j = job(id);
    if (!j) return false;
    if (j.run) { toast(`${j.name} 已在${STATUS[j.run.phase]}`, "info"); return false; }
    if (!j.enabled) { toast("实例已停用，先启用再执行", "warn"); return false; }
    const plan = buildRun(j);
    const rec = { id: uid("run"), at: stamp(), trigger, status: "queued", duration: null, summary: "", logs: [], screenshot: null, t0: Date.now() };
    j.history.unshift(rec);
    if (j.history.length > 14) j.history.length = 14;
    j.run = { phase: "queued", rec, plan, idx: 0 };
    log(j, "INFO", `${trigger}触发执行`);
    if (plan.browser) {
      log(j, "INFO", "申请全局浏览器互斥锁...");
      if (S.queue.active) {
        S.queue.queued.push(j.id);
        log(j, "WARN", `浏览器互斥锁被「${job(S.queue.active).name}」占用，排队第 ${S.queue.queued.length} 位`);
        emit("queue", S.queue);
        emit("job", j.id);
        toast(`${j.name} 已进入浏览器队列（第 ${S.queue.queued.length} 位）`, "info");
        return true;
      }
      acquire(j);
    } else start(j);
    toast(`${j.name} 开始执行`, "info");
    return true;
  }
  function acquire(j) {
    S.queue.active = j.id;
    log(j, "INFO", "获取全局浏览器互斥锁成功 (1/1)");
    emit("queue", S.queue);
    start(j);
  }
  function start(j) {
    j.run.phase = "running";
    j.run.rec.status = "running";
    j.run.rec.t0 = Date.now();
    emit("job", j.id);
    if (S.started) setTimeout(() => step(j), rand(700, 1100));
  }
  function step(j) {
    if (!j.run || !S.jobs.includes(j)) return;
    const { plan } = j.run;
    if (j.run.idx < plan.lines.length) {
      const [lv, msg] = plan.lines[j.run.idx++];
      log(j, lv, msg);
      setTimeout(() => step(j), rand(650, 1250));
      return;
    }
    finish(j);
  }
  function finish(j) {
    const { rec, plan } = j.run;
    const o = plan.outcome;
    rec.status = o.status;
    rec.summary = o.summary;
    rec.screenshot = o.screenshot;
    rec.duration = Math.round(((Date.now() - rec.t0) / 1000) * 10) / 10;
    j.status = o.status;
    j.summary = o.summary;
    j.lastRunAt = `今天 ${hm()}`;
    j.lastDurationSec = rec.duration;
    j.streak7d = j.streak7d.slice(0, 6).concat(o.status);
    j.screenshot = o.screenshot;
    j.run = null;
    if (o.status === "need_action") j.cooldown = true;
    refreshNext(j);
    if (plan.browser && S.queue.active === j.id) {
      S.queue.active = null;
      const next = S.queue.queued.shift();
      emit("queue", S.queue);
      if (next && job(next)) acquire(job(next));
    }
    emit("job", j.id);
    emit("jobs");
    toast(`${j.name}：${STATUS[o.status]}`, o.status === "ok" ? "ok" : o.status === "failed" ? "err" : "warn");
  }

  /* 初始运行态：点115 · 小号占用浏览器，憨憨 PT 排队 */
  (function seedRuntime() {
    const alt = job(M.meta.browserQueue.activeJobId);
    if (alt) {
      const plan = buildRun(alt);
      plan.lines = plan.lines.slice(2);
      const rec = alt.history[0];
      rec.status = "running";
      rec.t0 = Date.now() - 12000;
      alt.run = { phase: "running", rec, plan, idx: 0 };
      S.queue.active = alt.id;
    }
    M.meta.browserQueue.queuedJobIds.forEach((qid) => {
      const q = job(qid);
      if (!q) return;
      const plan = buildRun(q);
      const rec = { id: uid("run"), at: stamp(), trigger: "定时", status: "queued", duration: null, summary: "", t0: Date.now(), screenshot: null, logs: [`15:40:07 [INFO] 定时补偿触发执行`, `15:40:07 [INFO] 申请全局浏览器互斥锁...`, `15:40:07 [WARN] 浏览器互斥锁被「${alt ? alt.name : "—"}」占用，排队第 1 位`] };
      q.history.unshift(rec);
      q.run = { phase: "queued", rec, plan, idx: 0 };
      S.queue.queued.push(q.id);
    });
  })();
  function startEngine() {
    if (S.started) return;
    S.started = true;
    S.jobs.forEach((j) => { if (j.run && j.run.phase === "running") setTimeout(() => step(j), 1600); });
  }

  /* ---------- 实例管理 ---------- */
  function toggleJob(id, force) {
    const j = job(id);
    if (!j) return;
    j.enabled = typeof force === "boolean" ? force : !j.enabled;
    if (!j.enabled && j.run && j.run.phase === "queued") {
      S.queue.queued = S.queue.queued.filter((x) => x !== j.id);
      j.run.rec.status = "cancelled";
      j.run.rec.summary = "停用实例，已移出队列";
      j.run.rec.logs.push(`${hms()} [WARN] 实例已停用，移出浏览器队列`);
      j.run = null;
      emit("queue", S.queue);
    }
    refreshNext(j);
    emit("job", j.id);
    emit("jobs");
    toast(`${j.name} ${j.enabled ? "已启用" : "已停用"}`, j.enabled ? "ok" : "info");
  }
  function setCron(id, cron) {
    const j = job(id);
    const c = parseCron(cron);
    if (c.error) return c.error;
    j.cron = cron.trim().split(/\s+/).join(" ");
    refreshNext(j);
    emit("job", id);
    emit("jobs");
    toast(`执行周期已更新，下次 ${j.nextRunAt}`, "ok");
    return null;
  }
  function setProxy(id, pid) {
    const j = job(id);
    j.proxyId = pid;
    emit("job", id);
    emit("jobs");
    toast(`出口已切换为「${proxyLabel(j)}」`, "ok");
  }
  function setPolicy(id, pol) {
    const j = job(id);
    j.notifyPolicy = pol;
    emit("job", id);
    emit("jobs");
    toast(`通知策略：${POLICY[pol]}`, "ok");
  }
  function addJob({ pluginId, name, cron, proxyId, notifyPolicy }) {
    const p = plugin(pluginId);
    const j = {
      id: uid("job"), name, pluginId, pluginName: p.name, enabled: true, status: "idle",
      needsBrowser: p.needsBrowser, engine: p.defaultEngine, cron, cronHour: 0, randomDelaySec: 300,
      proxyId, notifyPolicy, slotTag: p.needsBrowser ? ENGINE[p.defaultEngine] : "纯 HTTP",
      lastRunAt: "尚未执行", nextRunAt: "", lastDurationSec: null, summary: "尚未执行，等待首次调度或手动执行",
      streak7d: ["none", "none", "none", "none", "none", "none", "none"], screenshot: null, cooldown: false, run: null, history: [],
    };
    refreshNext(j);
    S.jobs.push(j);
    emit("jobs");
    emit("job-created", j.id);
    toast(`已新建实例「${name}」`, "ok");
    return j.id;
  }
  function deleteJob(id) {
    const j = job(id);
    if (!j) return false;
    if (j.run && j.run.phase === "running") { toast("实例正在执行，结束后再删除", "warn"); return false; }
    S.queue.queued = S.queue.queued.filter((x) => x !== id);
    S.jobs = S.jobs.filter((x) => x !== j);
    emit("queue", S.queue);
    emit("jobs");
    emit("job-deleted", id);
    toast(`已删除实例「${j.name}」`, "info");
    return true;
  }
  const RESCUE_LABEL = { qr: "扫码登录", sms: "短信 / 2FA 验证码", cookie: "粘贴 Cookie" };
  function rescue(id, method, detail) {
    const j = job(id);
    j.cooldown = false;
    j.status = "ok";
    j.summary = `会话已通过${RESCUE_LABEL[method]}恢复，冷却已解除`;
    if (method === "qr") j.slotTag = `${detail} · 已恢复`;
    refreshNext(j);
    const rec = { id: uid("run"), at: stamp(), trigger: "会话急救", status: "ok", duration: 0, summary: j.summary, screenshot: null, logs: [
      `${hms()} [INFO] 收到面板会话急救请求（${RESCUE_LABEL[method]}${detail ? ` · ${detail}` : ""}）`,
      `${hms()} [INFO] 新会话校验通过，已加密写入 sessions/${j.id}/`,
      `${hms()} [INFO] 冷却已解除，下次按计划执行：${j.nextRunAt}`,
    ] };
    j.history.unshift(rec);
    emit("job", id);
    emit("jobs");
    toast(`${j.name} 会话已恢复`, "ok");
  }
  function filterJobs({ group = "all", q = "", pluginId = null } = {}) {
    const qq = q.trim().toLowerCase();
    return S.jobs.filter((j) => {
      const st = displayStatus(j);
      if (pluginId && j.pluginId !== pluginId) return false;
      if (group === "attention" && !(st === "need_action" || st === "failed")) return false;
      if (group === "active" && !(st === "running" || st === "queued")) return false;
      if (group === "ok" && st !== "ok" && st !== "idle") return false;
      if (group === "disabled" && st !== "disabled") return false;
      if (qq && !`${j.name} ${j.pluginName} ${j.pluginId} ${j.cron} ${proxyLabel(j)}`.toLowerCase().includes(qq)) return false;
      return true;
    });
  }
  const GROUPS = [
    { id: "all", label: "全部" },
    { id: "attention", label: "需关注" },
    { id: "active", label: "执行中" },
    { id: "ok", label: "正常" },
    { id: "disabled", label: "已停用" },
  ];
  const groupCount = (g) => filterJobs({ group: g }).length;

  /* ---------- 代理池 ---------- */
  const LOCS = ["日本 · 东京", "新加坡", "美国 · 圣何塞", "中国香港", "德国 · 法兰克福", "韩国 · 首尔"];
  function testProxy(id) {
    const p = proxy(id);
    if (!p || p.status === "testing") return;
    p.status = "testing";
    emit("proxies");
    setTimeout(() => {
      let ok = true;
      if (p.protocol !== "direct") { try { new URL(p.url); } catch { ok = false; } }
      if (ok) {
        if (!p.lastExitIp) { p.lastExitIp = `${Math.floor(rand(30, 220))}.${Math.floor(rand(1, 254))}.${Math.floor(rand(1, 254))}.${Math.floor(rand(1, 254))}`; p.lastLocation = LOCS[Math.floor(rand(0, LOCS.length))]; p.lastLatencyMs = Math.round(rand(40, 160)); }
        p.lastLatencyMs = Math.max(8, Math.round(p.lastLatencyMs * rand(0.8, 1.2)));
        p.status = "ok";
        toast(`${p.name}：${p.lastLatencyMs} ms · ${p.lastExitIp} · ${p.lastLocation}`, "ok");
      } else {
        p.status = "error";
        toast(`${p.name}：连接失败，请检查地址`, "err");
      }
      p.lastChecked = "刚刚";
      emit("proxies");
      emit("jobs");
    }, rand(700, 1500));
  }
  function setDefaultProxy(id) {
    S.proxies.forEach((p) => (p.isDefault = p.id === id));
    emit("proxies");
    emit("jobs");
    toast(`全局默认出口：${proxy(id).name}`, "ok");
  }
  function saveProxy(data) {
    if (data.id) {
      const p = proxy(data.id);
      const changed = p.url !== data.url;
      Object.assign(p, data);
      if (changed) { p.lastExitIp = ""; p.lastLocation = "未检测"; p.lastChecked = "未检测"; p.status = "idle"; p.lastLatencyMs = 0; }
      toast(`已保存代理「${p.name}」`, "ok");
    } else {
      S.proxies.push(Object.assign({ id: uid("proxy"), builtin: false, isDefault: false, lastLatencyMs: 0, lastExitIp: "", lastLocation: "未检测", lastChecked: "未检测", status: "idle" }, data));
      toast(`已新增代理「${data.name}」`, "ok");
    }
    emit("proxies");
    emit("jobs");
  }
  function deleteProxy(id) {
    const p = proxy(id);
    if (!p || p.builtin) return;
    S.jobs.forEach((j) => { if (j.proxyId === id) j.proxyId = "default"; });
    S.proxies = S.proxies.filter((x) => x !== p);
    if (p.isDefault) S.proxies[0].isDefault = true;
    emit("proxies");
    emit("jobs");
    toast(`已删除代理「${p.name}」`, "info");
  }
  const proxyUsers = (id) => S.jobs.filter((j) => j.proxyId === id || (j.proxyId === "default" && proxy(id) && proxy(id).isDefault));

  /* ---------- 通知 / 通行密钥 / 登录 ---------- */
  function setNotify(path, value) {
    const [a, b] = path.split(".");
    S.notify[a][b] = value;
    emit("notify");
    toast("通知设置已保存", "ok");
  }
  function testNotify(kind) {
    return new Promise((res) => {
      setTimeout(() => {
        if (kind === "telegram") {
          if (!S.notify.telegram.enabled) { toast("Telegram 推送未开启", "warn"); return res(false); }
          toast(`测试消息已送达 Chat ${S.notify.telegram.chatId}`, "ok");
        } else {
          let ok = false;
          try { ok = /^https?:/.test(new URL(S.notify.webhook.url).protocol); } catch { ok = false; }
          if (!ok) { toast("Webhook 地址无效", "err"); return res(false); }
          toast(`Webhook 返回 200 OK（${S.notify.webhook.method}）`, "ok");
        }
        res(true);
      }, rand(600, 1100));
    });
  }
  function removePasskey(id) {
    if (S.passkeys.length <= 1) { toast("至少保留一个通行密钥，否则将无法登录", "warn"); return false; }
    const k = S.passkeys.find((p) => p.id === id);
    S.passkeys = S.passkeys.filter((p) => p.id !== id);
    emit("passkeys");
    toast(`已解绑「${k.label}」`, "info");
    return true;
  }
  const bindCommand = (label) => `docker exec orbit orbit-cli admin passkey-link --label "${(label || "新设备").replace(/"/g, "")}" --ttl 10m`;
  function lock() { S.unlocked = false; emit("lock", true); }
  function unlockImmediate() { S.unlocked = true; startEngine(); emit("lock", false); }
  function passkeyLogin() {
    return new Promise((res) => setTimeout(() => { S.unlocked = true; startEngine(); emit("lock", false); res(true); }, 1100));
  }
  function recoveryLogin(code) {
    const c = String(code || "").trim().toUpperCase();
    const ok = /^\d{6}$/.test(c) || /^[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(c);
    return new Promise((res) => setTimeout(() => {
      if (ok) { S.unlocked = true; startEngine(); emit("lock", false); }
      res(ok);
    }, 800));
  }

  /* ---------- 插件 ---------- */
  function validateCode(file, code) {
    if (file.endsWith(".json")) {
      try { JSON.parse(code); return { ok: true }; } catch (e) {
        const m = String(e.message).match(/position (\d+)/);
        const line = m ? code.slice(0, Number(m[1])).split("\n").length : 1;
        return { ok: false, line, msg: `JSON 解析失败（${file}，第 ${line} 行）` };
      }
    }
    const lines = code.split("\n");
    const stack = [];
    let q = null, q3 = false, qLine = 0;
    const BLOCK = /^\s*(def|class|if|elif|else|for|while|with|try|except|finally|async\s+def)\b/;
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      if (!q && /\bdef\s*\(/.test(l)) return { ok: false, line: i + 1, msg: `SyntaxError: invalid syntax（${file}，第 ${i + 1} 行：def 后缺少函数名）` };
      const startDepth = stack.length;
      let code0 = "";
      for (let k = 0; k < l.length; k++) {
        const ch = l[k];
        if (q) {
          if (q3) { if (l.startsWith(q.repeat(3), k)) { q = null; q3 = false; k += 2; } }
          else if (ch === "\\") k++;
          else if (ch === q) q = null;
          continue;
        }
        if (ch === "#") break;
        if (ch === '"' || ch === "'") {
          if (l.startsWith(ch.repeat(3), k)) { q = ch; q3 = true; qLine = i + 1; k += 2; } else { q = ch; qLine = i + 1; }
          continue;
        }
        code0 += ch;
        if ("([{".includes(ch)) stack.push([ch, i + 1]);
        if (")]}".includes(ch)) {
          const top = stack.pop();
          if (!top || "([{".indexOf(top[0]) !== ")]}".indexOf(ch)) return { ok: false, line: i + 1, msg: `SyntaxError: 括号不匹配（${file}，第 ${i + 1} 行）` };
        }
      }
      if (q && !q3) return { ok: false, line: i + 1, msg: `SyntaxError: 字符串未闭合（${file}，第 ${i + 1} 行）` };
      if (!q && startDepth === 0 && stack.length === 0 && BLOCK.test(l) && !/:\s*$/.test(code0.trimEnd()))
        return { ok: false, line: i + 1, msg: `SyntaxError: 期望 ':'（${file}，第 ${i + 1} 行）` };
    }
    if (q) return { ok: false, line: qLine, msg: `SyntaxError: 三引号字符串未闭合（${file}，第 ${qLine} 行）` };
    if (stack.length) { const [, ln] = stack[stack.length - 1]; return { ok: false, line: ln, msg: `SyntaxError: 括号未闭合（${file}，第 ${ln} 行）` }; }
    if (file === "plugin.py") {
      if (!/^META\s*=/m.test(code)) return { ok: false, line: 1, msg: "META 校验失败：缺少 META 声明" };
      if (!/^def run\(/m.test(code)) return { ok: false, line: 1, msg: "META 校验失败：缺少入口函数 run(ctx)" };
    }
    return { ok: true };
  }
  const pluginFile = (p, f) => (p.drafts[f] != null ? p.drafts[f] : p.files[f]);
  const isDirty = (p) => Object.keys(p.drafts).some((f) => p.drafts[f] !== p.files[f]);
  function setDraft(pid, file, code) {
    const p = plugin(pid);
    p.drafts[file] = code;
    emit("plugin-draft", pid);
  }
  function reloadPlugin(pid) {
    const p = plugin(pid);
    for (const f of Object.keys(p.files)) {
      const r = validateCode(f, pluginFile(p, f));
      if (!r.ok) { emit("plugin-error", { id: pid, file: f, line: r.line, msg: r.msg }); toast(r.msg, "err"); return Object.assign({ file: f }, r); }
    }
    const changed = isDirty(p);
    Object.keys(p.drafts).forEach((f) => (p.files[f] = p.drafts[f]));
    p.drafts = {};
    if (changed) { const v = p.version.split(".").map(Number); v[2]++; p.version = v.join("."); p.updatedAt = stamp(); }
    p.loadedAt = `${stamp()}:${pad(now().getSeconds())}`;
    emit("plugins");
    emit("plugin", pid);
    toast(`${p.name} 校验通过，已热重载 v${p.version}`, "ok");
    return { ok: true };
  }
  function trialRun(pid, out) {
    const p = plugin(pid);
    const f = Object.keys(p.files)[0];
    const lines = [[`$ orbit-cli plugin dry-run ${p.id}`, "cmd"]];
    let bad = null;
    for (const fn of Object.keys(p.files)) { const r = validateCode(fn, pluginFile(p, fn)); if (!r.ok) { bad = r; break; } }
    if (bad) lines.push([`[ERROR] ${bad.msg}`, "err"], ["进程退出 code=1，未执行 run(ctx)", "dim"]);
    else {
      lines.push([`[INFO] 语法与 META 校验通过（${Object.keys(p.files).length} 个文件，入口 ${f}）`, "info"]);
      lines.push([`[INFO] 沙箱子进程 pid ${Math.floor(rand(2000, 9000))} 启动 · 试运行模式不提交写操作${p.needsBrowser ? " · 跳过浏览器步骤" : ""}`, "info"]);
      const s = SUCCESS[p.id];
      (s ? s.mid : [["INFO", "run(ctx) 已调用"]]).slice(0, 2).forEach(([lv, m]) => lines.push([`[${lv}] ${m}`, "info"]));
      lines.push([`[OK] TaskResult.ok("${s ? s.summary : "执行成功"}")`, "ok"]);
      lines.push([`进程退出 code=0 · 耗时 ${rand(0.8, 2.4).toFixed(1)}s · 峰值内存 ${Math.round(rand(32, 58))}MB`, "dim"]);
    }
    let i = 0;
    out([]);
    const acc = [];
    (function tick() {
      if (i >= lines.length) return;
      acc.push(lines[i++]);
      out(acc.slice());
      setTimeout(tick, i === 1 ? 300 : rand(260, 520));
    })();
  }
  function createPlugin({ id, name, engine, auth, cron }) {
    const needs = engine !== "http";
    const code = `"""${name}"""\nfrom orbit_sdk import TaskContext, TaskResult\n\nMETA = {\n    "id": "${id}",\n    "name": "${name}",\n    "needs_browser": ${needs ? "True" : "False"},\n    "default_engine": "${engine}",\n    "default_cron": "${cron}",\n    "interactive_auth": [${auth.map((a) => `"${a}"`).join(", ")}],\n}\n\n\ndef run(ctx: TaskContext) -> TaskResult:\n    ${needs ? `with ctx.browser(engine="${engine}") as br:\n        page = br.open(ctx.config["base_url"])\n        ctx.log.info(page.title())\n    ` : `r = ctx.http.get(ctx.config["base_url"])\n    ctx.log.info(f"HTTP {r.status_code}")\n    `}return TaskResult.ok("执行成功")\n`;
    const p = { id, name, version: "0.1.0", description: "新建插件，编辑 run(ctx) 实现业务逻辑。", needsBrowser: needs, defaultEngine: engine, defaultCron: cron, interactiveAuth: auth, extraDeps: [], updatedAt: stamp(), loadedAt: stamp(), files: { "plugin.py": code }, drafts: {}, custom: true };
    S.plugins.push(p);
    emit("plugins");
    emit("plugin-created", id);
    toast(`已新建插件 ${id}`, "ok");
    return id;
  }
  function deletePlugin(id) {
    const users = S.jobs.filter((j) => j.pluginId === id).length;
    if (users) { toast(`仍有 ${users} 个实例使用该插件，请先删除实例`, "warn"); return false; }
    const p = plugin(id);
    S.plugins = S.plugins.filter((x) => x.id !== id);
    emit("plugins");
    emit("plugin-deleted", id);
    toast(`已删除插件 ${p.name}`, "info");
    return true;
  }

  /* ---------- 通用：视图切换、复制、Toast ---------- */
  function transition(fn) {
    if (document.startViewTransition && !reduced()) return document.startViewTransition(fn);
    fn();
    return null;
  }
  async function copy(text) {
    try { await navigator.clipboard.writeText(text); }
    catch {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.cssText = "position:fixed;opacity:0;pointer-events:none";
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand("copy"); } catch { /* 忽略 */ }
      ta.remove();
    }
    toast("已复制到剪贴板", "ok");
  }
  let toastHost;
  function toast(msg, kind = "info") {
    if (!toastHost) {
      toastHost = document.createElement("div");
      toastHost.className = "o-toasts";
      toastHost.setAttribute("role", "status");
      toastHost.setAttribute("aria-live", "polite");
      document.body.appendChild(toastHost);
    }
    const ic = { ok: "checkCircle", err: "xCircle", warn: "alert", info: "activity" }[kind] || "activity";
    const t = document.createElement("div");
    t.className = `o-toast o-toast--${kind}`;
    t.innerHTML = `${icon(ic, 16)}<span>${esc(msg)}</span>`;
    toastHost.appendChild(t);
    while (toastHost.children.length > 4) toastHost.firstChild.remove();
    setTimeout(() => { t.classList.add("is-out"); setTimeout(() => t.remove(), 320); }, 3200);
  }
  const h = (html) => { const t = document.createElement("template"); t.innerHTML = html.trim(); return t.content.firstElementChild; };
  const pill = (st) => `<span class="o-pill" data-s="${st}"><i></i>${STATUS[st] || st}</span>`;

  /* ---------- 原生 dialog ---------- */
  const dialogs = {};
  function dlg(key, cls = "") {
    if (dialogs[key]) return dialogs[key];
    const d = document.createElement("dialog");
    d.className = `o-dlg ${cls}`;
    d.setAttribute("closedby", "any");
    if (!("closedBy" in HTMLDialogElement.prototype)) {
      d.addEventListener("click", (e) => {
        if (e.target !== d) return;
        const r = d.getBoundingClientRect();
        if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) d.close();
      });
    }
    d.addEventListener("click", (e) => { if (e.target.closest("[data-close]")) d.close(); });
    document.body.appendChild(d);
    dialogs[key] = d;
    return d;
  }
  const head = (title, sub = "", ic = "") => `<header class="o-dlg__head">${ic ? `<span class="o-dlg__ic">${icon(ic, 18)}</span>` : ""}<div class="o-dlg__titles"><h2 class="o-dlg__title">${esc(title)}</h2>${sub ? `<p class="o-dlg__sub">${esc(sub)}</p>` : ""}</div><button type="button" class="o-iconbtn" data-close aria-label="关闭">${icon("close", 18)}</button></header>`;

  function confirmDlg({ title, body, ok = "确认", danger = false }) {
    return new Promise((res) => {
      const d = dlg("confirm", "o-dlg--sm");
      d.innerHTML = `${head(title, "", danger ? "alert" : "")}<div class="o-dlg__body"><p class="o-dlg__text">${body}</p></div><footer class="o-dlg__foot"><button type="button" class="o-btn" data-close>取消</button><button type="button" class="o-btn ${danger ? "o-btn--danger" : "o-btn--primary"}" data-ok>${esc(ok)}</button></footer>`;
      let result = false;
      d.querySelector("[data-ok]").onclick = () => { result = true; d.close(); };
      d.addEventListener("close", () => res(result), { once: true });
      d.showModal();
      d.querySelector("[data-ok]").focus();
    });
  }
  function lightbox(src, caption) {
    const d = dlg("lightbox", "o-dlg--lightbox");
    d.innerHTML = `${head("失败现场截图", caption, "image")}<div class="o-dlg__body o-lightbox"><img src="${src}" alt="失败现场截图：${esc(caption)}"></div>`;
    d.showModal();
  }

  /* 会话急救 */
  function openRescue(jobId, tab = "qr") {
    const j = job(jobId);
    const d = dlg("rescue", "o-dlg--rescue");
    let slot = "tv", timer = null, left = 120;
    const p = plugin(j.pluginId);
    const supports = p ? p.interactiveAuth : [];
    d.innerHTML = `${head("会话急救", `${j.name} · ${j.cooldown ? "冷却中，自动重试已暂停" : "手动更新登录会话"}`, "shield")}
      <div class="o-dlg__body">
        <div class="o-tabs" role="tablist">
          <button type="button" role="tab" class="o-tab" data-tab="qr">${icon("qr", 15)}扫码登录</button>
          <button type="button" role="tab" class="o-tab" data-tab="sms">${icon("key", 15)}短信 / 2FA</button>
          <button type="button" role="tab" class="o-tab" data-tab="cookie">${icon("file", 15)}粘贴 Cookie</button>
        </div>
        <section class="o-tabpanel" data-panel="qr">
          <div class="o-qr">
            <div class="o-qr__code" data-qr>${M.qrSvg}<div class="o-qr__state" data-qrstate hidden></div></div>
            <div class="o-qr__side">
              <div class="o-field"><span class="o-label">扫码终端槽位</span>
                <div class="o-seg" role="radiogroup" aria-label="扫码终端槽位">
                  ${["tv", "wechatmini", "alipaymini"].map((s) => `<button type="button" role="radio" class="o-seg__opt" data-slot="${s}" aria-checked="${s === slot}">${s}</button>`).join("")}
                </div>
                <span class="o-hint" data-slothint>tv 为独立终端，扫码后不会挤掉手机与电脑上的登录。</span>
              </div>
              <ol class="o-steps"><li>用手机 App 扫描左侧二维码</li><li>在手机上点「确认登录」</li><li>Orbit 自动保存会话并解除冷却</li></ol>
              <p class="o-hint" data-expire>二维码 <b class="o-mono" data-left>120</b> 秒后过期</p>
              <button type="button" class="o-btn o-btn--primary o-btn--block" data-scan>${icon("check", 16)}模拟扫码确认</button>
            </div>
          </div>
        </section>
        <section class="o-tabpanel" data-panel="sms" hidden>
          <p class="o-dlg__text">站点已向绑定手机发送验证码，或填写身份验证器中的 6 位动态码。</p>
          <div class="o-otp" data-otp>${Array.from({ length: 6 }, (_, i) => `<input class="o-otp__cell" inputmode="numeric" maxlength="1" aria-label="第 ${i + 1} 位" autocomplete="one-time-code">`).join("")}</div>
          <p class="o-err" data-smserr hidden></p>
          <button type="button" class="o-btn o-btn--primary o-btn--block" data-sms>${icon("send", 16)}提交验证码</button>
        </section>
        <section class="o-tabpanel" data-panel="cookie" hidden>
          <label class="o-field"><span class="o-label">Cookie 字符串</span>
            <textarea class="o-input o-input--area o-mono" rows="4" data-cookie placeholder="UID=...; CID=...; SEID=..."></textarea>
          </label>
          <p class="o-hint">从已登录的浏览器开发者工具复制，保存后加密存储，日志中自动脱敏。</p>
          <p class="o-err" data-cookieerr hidden></p>
          <button type="button" class="o-btn o-btn--primary o-btn--block" data-cookiesave>${icon("check", 16)}校验并保存</button>
        </section>
      </div>`;
    const tabs = d.querySelectorAll(".o-tab");
    const setTab = (t) => {
      tabs.forEach((b) => { b.setAttribute("aria-selected", b.dataset.tab === t); b.tabIndex = b.dataset.tab === t ? 0 : -1; });
      d.querySelectorAll(".o-tabpanel").forEach((pn) => (pn.hidden = pn.dataset.panel !== t));
      if (t === "sms") d.querySelector(".o-otp__cell").focus();
    };
    tabs.forEach((b) => (b.onclick = () => setTab(b.dataset.tab)));
    setTab(tab);
    const slotHints = { tv: "tv 为独立终端，扫码后不会挤掉手机与电脑上的登录。", wechatmini: "微信小程序端，会与其他小程序端登录互斥。", alipaymini: "支付宝小程序端，会与其他小程序端登录互斥。" };
    d.querySelectorAll("[data-slot]").forEach((b) => (b.onclick = () => {
      slot = b.dataset.slot;
      d.querySelectorAll("[data-slot]").forEach((x) => x.setAttribute("aria-checked", x === b));
      d.querySelector("[data-slothint]").textContent = slotHints[slot];
      left = 120;
    }));
    timer = setInterval(() => { left = Math.max(0, left - 1); const el = d.querySelector("[data-left]"); if (el) el.textContent = left; if (!left) left = 120; }, 1000);
    const done = (method, detail) => {
      rescue(jobId, method, detail);
      setTimeout(() => d.close(), 900);
    };
    d.querySelector("[data-scan]").onclick = (e) => {
      const btn = e.currentTarget;
      const st = d.querySelector("[data-qrstate]");
      btn.disabled = true;
      st.hidden = false;
      st.className = "o-qr__state is-scanned";
      st.innerHTML = `${icon("refresh", 22)}<b>已扫码</b><span>等待手机确认…</span>`;
      setTimeout(() => {
        st.className = "o-qr__state is-ok";
        st.innerHTML = `${icon("checkCircle", 26)}<b>登录成功</b><span>槽位 ${slot}</span>`;
        done("qr", slot);
      }, 1400);
    };
    const cells = [...d.querySelectorAll(".o-otp__cell")];
    cells.forEach((c, i) => {
      c.addEventListener("input", () => { c.value = c.value.replace(/\D/g, "").slice(-1); if (c.value && cells[i + 1]) cells[i + 1].focus(); });
      c.addEventListener("keydown", (e) => { if (e.key === "Backspace" && !c.value && cells[i - 1]) cells[i - 1].focus(); if (e.key === "Enter") d.querySelector("[data-sms]").click(); });
      c.addEventListener("paste", (e) => {
        const t = (e.clipboardData.getData("text") || "").replace(/\D/g, "").slice(0, 6);
        if (!t) return;
        e.preventDefault();
        t.split("").forEach((ch, k) => { if (cells[k]) cells[k].value = ch; });
        (cells[t.length] || cells[5]).focus();
      });
    });
    d.querySelector("[data-sms]").onclick = (e) => {
      const code = cells.map((c) => c.value).join("");
      const err = d.querySelector("[data-smserr]");
      if (!/^\d{6}$/.test(code)) { err.hidden = false; err.textContent = "请输入完整的 6 位数字验证码"; return; }
      err.hidden = true;
      const btn = e.currentTarget;
      btn.disabled = true;
      btn.innerHTML = `${icon("refresh", 16)}正在校验…`;
      setTimeout(() => { btn.innerHTML = `${icon("checkCircle", 16)}验证通过`; done("sms", `${code.slice(0, 2)}****`); }, 900);
    };
    d.querySelector("[data-cookiesave]").onclick = (e) => {
      const v = d.querySelector("[data-cookie]").value.trim();
      const err = d.querySelector("[data-cookieerr]");
      const pairs = v.split(";").map((x) => x.trim()).filter(Boolean);
      const valid = pairs.length >= 2 && pairs.every((x) => /^[A-Za-z0-9_\-.]+=[^\s]+$/.test(x));
      const need115 = j.pluginId === "115_anniversary";
      if (!valid) { err.hidden = false; err.textContent = "格式不正确，应为 name=value; name2=value2 形式"; return; }
      if (need115 && !(/(^|;\s*)UID=/.test(v) && /(^|;\s*)CID=/.test(v))) { err.hidden = false; err.textContent = "缺少 UID 或 CID 字段"; return; }
      err.hidden = true;
      e.currentTarget.disabled = true;
      e.currentTarget.innerHTML = `${icon("checkCircle", 16)}已保存 ${pairs.length} 个字段`;
      done("cookie", `${pairs.length} 个字段`);
    };
    d.addEventListener("close", () => clearInterval(timer), { once: true });
    d.showModal();
    void supports;
  }

  /* 新建实例 */
  function proxyOptions(sel) {
    return `<option value="default" ${sel === "default" ? "selected" : ""}>跟随默认（${esc(defaultProxy().name)}）</option>` + S.proxies.map((p) => `<option value="${p.id}" ${sel === p.id ? "selected" : ""}>${esc(p.name)}</option>`).join("");
  }
  function policyOptions(sel) { return POLICY_ORDER.map((k) => `<option value="${k}" ${sel === k ? "selected" : ""}>${POLICY[k]}</option>`).join(""); }
  function openNewJob(pluginId) {
    const d = dlg("newjob", "o-dlg--form");
    const pid = pluginId && plugin(pluginId) ? pluginId : S.plugins[0].id;
    const suggest = (id) => { const p = plugin(id); const n = S.jobs.filter((j) => j.pluginId === id).length; return `${p.name} · ${n ? `小号 ${n + 1}` : "主号"}`; };
    d.innerHTML = `${head("新建实例", "同一插件可建多个实例，各自独立账号、代理与周期", "plus")}
      <form class="o-dlg__body o-form" data-form novalidate>
        <label class="o-field"><span class="o-label">插件模板</span><select class="o-input" name="plugin">${S.plugins.map((p) => `<option value="${p.id}" ${p.id === pid ? "selected" : ""}>${esc(p.name)}（${S.jobs.filter((j) => j.pluginId === p.id).length} 个实例）</option>`).join("")}</select></label>
        <label class="o-field"><span class="o-label">实例名称</span><input class="o-input" name="name" value="${esc(suggest(pid))}" required></label>
        <div class="o-form__row">
          <label class="o-field"><span class="o-label">执行周期 (Cron)</span><input class="o-input o-mono" name="cron" value="${esc(plugin(pid).defaultCron)}" spellcheck="false"><span class="o-hint" data-cronhint></span></label>
          <label class="o-field"><span class="o-label">出口代理</span><select class="o-input" name="proxy">${proxyOptions("default")}</select></label>
        </div>
        <label class="o-field"><span class="o-label">通知策略</span><select class="o-input" name="policy">${policyOptions("on_fail")}</select></label>
        <p class="o-err" data-err hidden></p>
      </form>
      <footer class="o-dlg__foot"><button type="button" class="o-btn" data-close>取消</button><button type="button" class="o-btn o-btn--primary" data-create>${icon("plus", 16)}创建实例</button></footer>`;
    const f = d.querySelector("[data-form]");
    const hint = d.querySelector("[data-cronhint]");
    const upd = () => { const c = parseCron(f.cron.value); hint.textContent = c.error ? c.error : `${describeCron(f.cron.value)} · 下次 ${relDay(nextRun(f.cron.value))}`; hint.classList.toggle("is-err", !!c.error); };
    f.plugin.onchange = () => { f.name.value = suggest(f.plugin.value); f.cron.value = plugin(f.plugin.value).defaultCron; upd(); };
    f.cron.oninput = upd;
    upd();
    const submit = () => {
      const err = d.querySelector("[data-err]");
      const c = parseCron(f.cron.value);
      if (!f.name.value.trim()) { err.hidden = false; err.textContent = "请填写实例名称"; return; }
      if (c.error) { err.hidden = false; err.textContent = `Cron 无效：${c.error}`; return; }
      addJob({ pluginId: f.plugin.value, name: f.name.value.trim(), cron: f.cron.value.trim(), proxyId: f.proxy.value, notifyPolicy: f.policy.value });
      d.close();
    };
    f.onsubmit = (e) => { e.preventDefault(); submit(); };
    d.querySelector("[data-create]").onclick = submit;
    d.showModal();
  }

  /* 代理编辑 */
  function openProxyEdit(id) {
    const p = id ? proxy(id) : null;
    const d = dlg("proxy", "o-dlg--form");
    let proto = p ? p.protocol : "http", hostport = "", user = "";
    if (p && p.url) { try { const u = new URL(p.url); hostport = u.host; user = decodeURIComponent(u.username || ""); } catch { hostport = p.url; } }
    d.innerHTML = `${head(p ? "编辑代理" : "新增代理", "任务实例可按名称选择出口", "globe")}
      <form class="o-dlg__body o-form" data-form novalidate>
        <label class="o-field"><span class="o-label">名称</span><input class="o-input" name="name" value="${esc(p ? p.name : "")}" placeholder="例如：新加坡机房出口" required></label>
        <div class="o-form__row o-form__row--proto">
          <label class="o-field"><span class="o-label">协议</span><select class="o-input" name="proto">${["http", "https", "socks5"].map((x) => `<option ${x === proto ? "selected" : ""}>${x}</option>`).join("")}</select></label>
          <label class="o-field"><span class="o-label">地址与端口</span><input class="o-input o-mono" name="host" value="${esc(hostport)}" placeholder="host:port" spellcheck="false"></label>
        </div>
        <div class="o-form__row">
          <label class="o-field"><span class="o-label">用户名（可选）</span><input class="o-input" name="user" value="${esc(user)}" autocomplete="off"></label>
          <label class="o-field"><span class="o-label">密码（可选）</span><input class="o-input" name="pass" type="password" autocomplete="new-password" placeholder="${p ? "不修改请留空" : ""}"></label>
        </div>
        <p class="o-hint" data-preview></p>
        <p class="o-err" data-err hidden></p>
      </form>
      <footer class="o-dlg__foot"><button type="button" class="o-btn" data-close>取消</button><button type="button" class="o-btn o-btn--primary" data-save>${icon("check", 16)}保存</button></footer>`;
    const f = d.querySelector("[data-form]");
    const prev = d.querySelector("[data-preview]");
    const build = () => `${f.proto.value}://${f.user.value ? `${encodeURIComponent(f.user.value)}:***@` : ""}${f.host.value.trim()}`;
    const upd = () => (prev.textContent = f.host.value.trim() ? `连接串：${build()}` : "");
    f.oninput = upd;
    upd();
    const save = () => {
      const err = d.querySelector("[data-err]");
      const name = f.name.value.trim();
      const host = f.host.value.trim();
      if (!name) { err.hidden = false; err.textContent = "请填写名称"; return; }
      if (S.proxies.some((x) => x.name === name && x !== p)) { err.hidden = false; err.textContent = "已有同名代理"; return; }
      if (!/^[A-Za-z0-9.\-[\]:]+:\d{1,5}$/.test(host) || Number(host.split(":").pop()) > 65535) { err.hidden = false; err.textContent = "地址格式应为 host:port，端口 1–65535"; return; }
      const url = `${f.proto.value}://${f.user.value ? `${encodeURIComponent(f.user.value)}:${encodeURIComponent(f.pass.value || "x")}@` : ""}${host}`;
      saveProxy({ id: p ? p.id : undefined, name, protocol: f.proto.value, url });
      d.close();
    };
    f.onsubmit = (e) => { e.preventDefault(); save(); };
    d.querySelector("[data-save]").onclick = save;
    d.showModal();
  }

  /* 新建插件 */
  function openNewPlugin() {
    const d = dlg("newplugin", "o-dlg--form");
    d.innerHTML = `${head("新建插件", "写入 tasks/ 目录，保存即热加载，无需重建镜像", "code")}
      <form class="o-dlg__body o-form" data-form novalidate>
        <div class="o-form__row">
          <label class="o-field"><span class="o-label">插件 ID</span><input class="o-input o-mono" name="id" placeholder="my_site" spellcheck="false"><span class="o-hint">小写字母、数字与下划线，作为目录名</span></label>
          <label class="o-field"><span class="o-label">显示名称</span><input class="o-input" name="name" placeholder="某站每日签到"></label>
        </div>
        <div class="o-field"><span class="o-label">运行方式</span>
          <div class="o-seg" role="radiogroup" aria-label="运行方式">
            <button type="button" role="radio" class="o-seg__opt" data-engine="http" aria-checked="true">纯 HTTP</button>
            <button type="button" role="radio" class="o-seg__opt" data-engine="camoufox" aria-checked="false">Camoufox</button>
            <button type="button" role="radio" class="o-seg__opt" data-engine="chromium" aria-checked="false">Chromium</button>
          </div>
          <span class="o-hint" data-enginehint>不占用浏览器槽位，可与其他任务并发。</span>
        </div>
        <div class="o-field"><span class="o-label">会话急救方式</span>
          <div class="o-checks">${Object.entries(AUTH).map(([k, v]) => `<label class="o-check"><input type="checkbox" value="${k}" ${k === "cookie" ? "checked" : ""}><span>${v}</span></label>`).join("")}</div>
        </div>
        <label class="o-field"><span class="o-label">默认周期 (Cron)</span><input class="o-input o-mono" name="cron" value="30 7 * * *" spellcheck="false"></label>
        <p class="o-err" data-err hidden></p>
      </form>
      <footer class="o-dlg__foot"><button type="button" class="o-btn" data-close>取消</button><button type="button" class="o-btn o-btn--primary" data-create>${icon("plus", 16)}创建并打开</button></footer>`;
    let engine = "http";
    d.querySelectorAll("[data-engine]").forEach((b) => (b.onclick = () => {
      engine = b.dataset.engine;
      d.querySelectorAll("[data-engine]").forEach((x) => x.setAttribute("aria-checked", x === b));
      d.querySelector("[data-enginehint]").textContent = engine === "http" ? "不占用浏览器槽位，可与其他任务并发。" : "需要浏览器，执行时进入全局浏览器队列（同时只运行 1 个）。";
    }));
    const f = d.querySelector("[data-form]");
    const create = () => {
      const err = d.querySelector("[data-err]");
      const id = f.id.value.trim();
      const name = f.name.value.trim() || id;
      if (!/^[a-z][a-z0-9_]{1,31}$/.test(id)) { err.hidden = false; err.textContent = "插件 ID 需以小写字母开头，仅含小写字母、数字、下划线"; return; }
      if (plugin(id)) { err.hidden = false; err.textContent = "插件 ID 已存在"; return; }
      const c = parseCron(f.cron.value);
      if (c.error) { err.hidden = false; err.textContent = `Cron 无效：${c.error}`; return; }
      const auth = [...d.querySelectorAll(".o-check input:checked")].map((x) => x.value);
      createPlugin({ id, name, engine, auth, cron: f.cron.value.trim() });
      d.close();
    };
    f.onsubmit = (e) => { e.preventDefault(); create(); };
    d.querySelector("[data-create]").onclick = create;
    d.showModal();
    f.id.focus();
  }

  /* ---------- 代码编辑器 ---------- */
  function hlPy(src) {
    const re = /(#[^\n]*)|("""[\s\S]*?"""|'''[\s\S]*?'''|\b[rfb]?"(?:\\.|[^"\\\n])*"|\b[rfb]?'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*')|\b(\d+(?:\.\d+)?)\b|\b(def|class)(\s+)([A-Za-z_]\w*)|\b(return|if|else|elif|for|while|in|not|and|or|with|as|import|from|try|except|finally|raise|lambda|pass|yield|is|async|await|def|class)\b|\b(None|True|False|self)\b|(@\w+)|\b([A-Za-z_]\w*)(?=\()/g;
    let out = "", last = 0, m;
    while ((m = re.exec(src))) {
      out += esc(src.slice(last, m.index));
      if (m[1]) out += `<span class="t-com">${esc(m[1])}</span>`;
      else if (m[2]) out += `<span class="t-str">${esc(m[2])}</span>`;
      else if (m[3]) out += `<span class="t-num">${m[3]}</span>`;
      else if (m[4]) out += `<span class="t-kw">${m[4]}</span>${m[5]}<span class="t-fn">${m[6]}</span>`;
      else if (m[7]) out += `<span class="t-kw">${m[7]}</span>`;
      else if (m[8]) out += `<span class="t-const">${m[8]}</span>`;
      else if (m[9]) out += `<span class="t-deco">${m[9]}</span>`;
      else if (m[10]) out += `<span class="t-call">${m[10]}</span>`;
      last = re.lastIndex;
    }
    return out + esc(src.slice(last));
  }
  function hlJson(src) {
    return esc(src).replace(/(&quot;(?:[^&]|&(?!quot;))*?&quot;)(\s*:)?|\b(true|false|null)\b|(-?\d+(?:\.\d+)?)/g, (all, s, colon, k, n) => {
      if (s) return colon ? `<span class="t-key">${s}</span>${colon}` : `<span class="t-str">${s}</span>`;
      if (k) return `<span class="t-const">${k}</span>`;
      return `<span class="t-num">${n}</span>`;
    });
  }
  function editor({ value = "", lang = "py", onInput }) {
    const el = h(`<div class="o-editor"><div class="o-editor__gutter" aria-hidden="true"><div class="o-editor__nums"></div></div><div class="o-editor__area"><div class="o-editor__errline" hidden></div><pre class="o-editor__hl" aria-hidden="true"><code></code></pre><textarea class="o-editor__ta" spellcheck="false" autocapitalize="off" autocomplete="off" autocorrect="off" wrap="off" aria-label="代码编辑器"></textarea></div></div>`);
    const ta = el.querySelector("textarea"), code = el.querySelector("code"), pre = el.querySelector("pre"), nums = el.querySelector(".o-editor__nums"), errl = el.querySelector(".o-editor__errline");
    let errLine = null, curLang = lang;
    const paint = () => {
      const v = ta.value;
      code.innerHTML = (curLang === "json" ? hlJson(v) : hlPy(v)) + "\n";
      const n = v.split("\n").length;
      let s = "";
      for (let i = 1; i <= n; i++) s += `<div${i === errLine ? ' class="is-err"' : ""}>${i}</div>`;
      nums.innerHTML = s;
      sync();
    };
    const sync = () => {
      pre.scrollTop = ta.scrollTop;
      pre.scrollLeft = ta.scrollLeft;
      nums.style.transform = `translateY(${-ta.scrollTop}px)`;
      if (errLine) {
        const cs = getComputedStyle(ta);
        const lh = parseFloat(cs.lineHeight) || 20;
        errl.hidden = false;
        errl.style.transform = `translateY(${parseFloat(cs.paddingTop) + (errLine - 1) * lh - ta.scrollTop}px)`;
        errl.style.height = `${lh}px`;
      } else errl.hidden = true;
    };
    ta.addEventListener("input", () => { if (errLine) { errLine = null; } paint(); onInput && onInput(ta.value); });
    ta.addEventListener("scroll", sync);
    ta.addEventListener("keydown", (e) => {
      if (e.key === "Tab" && !e.shiftKey) { e.preventDefault(); ta.setRangeText("    ", ta.selectionStart, ta.selectionEnd, "end"); ta.dispatchEvent(new Event("input")); }
    });
    ta.value = value;
    paint();
    return {
      el, ta,
      set(v, l) { curLang = l || curLang; errLine = null; ta.value = v; ta.scrollTop = 0; ta.scrollLeft = 0; paint(); },
      get: () => ta.value,
      mark(line) {
        errLine = line;
        paint();
        if (line) { const lh = parseFloat(getComputedStyle(ta).lineHeight) || 20; ta.scrollTop = Math.max(0, (line - 4) * lh); sync(); }
      },
      focusLine(line) {
        const lines = ta.value.split("\n");
        const pos = lines.slice(0, line - 1).join("\n").length + (line > 1 ? 1 : 0);
        ta.focus();
        ta.setSelectionRange(pos, pos + (lines[line - 1] || "").length);
      },
    };
  }

  /* ---------- 插件工作台 ---------- */
  function workbench({ initial } = {}) {
    const el = h(`<div class="o-wb">
      <aside class="o-wb__side" aria-label="插件模板">
        <div class="o-wb__sidehead"><span class="o-wb__sidetitle">插件模板 <b class="o-mono" data-pcount></b></span><button type="button" class="o-btn o-btn--sm" data-newplugin>${icon("plus", 14)}新建插件</button></div>
        <ul class="o-wb__plist" data-plist></ul>
      </aside>
      <section class="o-wb__main">
        <header class="o-wb__head" data-phead></header>
        <div class="o-wb__files" data-files role="tablist" aria-label="文件"></div>
        <div class="o-wb__editor" data-editor></div>
        <div class="o-wb__bar">
          <span class="o-wb__state" data-state></span>
          <div class="o-wb__actions">
            <button type="button" class="o-btn o-btn--ghost o-btn--danger-text" data-delplugin>${icon("trash", 15)}删除插件</button>
            <button type="button" class="o-btn" data-trial>${icon("terminal", 15)}试运行</button>
            <button type="button" class="o-btn o-btn--primary" data-reload>${icon("refresh", 15)}语法校验并热重载</button>
          </div>
        </div>
        <div class="o-wb__console" data-console aria-live="polite"><div class="o-wb__consolehead">${icon("terminal", 14)}输出</div><div class="o-wb__out" data-out><span class="o-dim">校验与试运行结果显示在这里</span></div></div>
      </section>
    </div>`);
    let cur = initial && plugin(initial) ? initial : S.plugins[0].id;
    let file = "plugin.py";
    const ed = editor({ value: "", onInput: (v) => setDraft(cur, file, v) });
    el.querySelector("[data-editor]").appendChild(ed.el);
    const out = el.querySelector("[data-out]");
    const writeOut = (lines) => { out.innerHTML = lines.map(([t, k]) => `<div class="o-out o-out--${k}">${esc(t)}</div>`).join("") || ""; out.scrollTop = out.scrollHeight; };
    const renderList = () => {
      el.querySelector("[data-pcount]").textContent = S.plugins.length;
      el.querySelector("[data-plist]").innerHTML = S.plugins.map((p) => {
        const n = S.jobs.filter((j) => j.pluginId === p.id).length;
        return `<li><button type="button" class="o-wb__pitem" data-pid="${p.id}" aria-current="${p.id === cur}">
          <span class="o-wb__pname">${esc(p.name)}${isDirty(p) ? '<i class="o-dot-dirty" title="有未保存修改"></i>' : ""}</span>
          <span class="o-wb__pmeta"><span class="o-mono">${p.id}</span><span class="o-mono">v${p.version}</span></span>
          <span class="o-wb__ptags"><span class="o-tag">${p.needsBrowser ? ENGINE[p.defaultEngine] : "纯 HTTP"}</span><span class="o-tag">${n} 个实例</span></span>
        </button></li>`;
      }).join("");
    };
    const renderHead = () => {
      const p = plugin(cur);
      el.querySelector("[data-phead]").innerHTML = `<div class="o-wb__ptitle"><h3>${esc(p.name)}</h3><span class="o-mono o-wb__ver">v${p.version}</span></div>
        <p class="o-wb__desc">${esc(p.description)}</p>
        <dl class="o-wb__facts"><div><dt>目录</dt><dd class="o-mono">tasks/${p.id}/</dd></div><div><dt>运行方式</dt><dd>${p.needsBrowser ? `浏览器 · ${ENGINE[p.defaultEngine]}` : "纯 HTTP"}</dd></div><div><dt>默认周期</dt><dd class="o-mono">${p.defaultCron}</dd></div><div><dt>会话急救</dt><dd>${p.interactiveAuth.map((a) => AUTH[a]).join(" / ") || "—"}</dd></div><div><dt>已加载</dt><dd class="o-mono">${p.loadedAt}</dd></div></dl>`;
      const files = Object.keys(p.files);
      el.querySelector("[data-files]").innerHTML = `<span class="o-wb__dir">${icon("folder", 14)}<span class="o-mono">tasks/${p.id}/</span></span>` + files.map((f) => `<button type="button" role="tab" class="o-wb__file" data-file="${f}" aria-selected="${f === file}">${icon("file", 13)}<span class="o-mono">${f}</span>${p.drafts[f] != null && p.drafts[f] !== p.files[f] ? '<i class="o-dot-dirty"></i>' : ""}</button>`).join("");
      const users = S.jobs.filter((j) => j.pluginId === p.id).length;
      const del = el.querySelector("[data-delplugin]");
      del.disabled = users > 0;
      del.title = users ? `仍有 ${users} 个实例使用，需先删除实例` : "删除插件目录";
      renderState();
    };
    const renderState = () => {
      const p = plugin(cur);
      el.querySelector("[data-state]").innerHTML = isDirty(p) ? `<i class="o-dot-dirty"></i>有未生效的修改` : `${icon("check", 14)}与运行版本一致`;
    };
    const open = (pid, f) => {
      cur = pid;
      const p = plugin(pid);
      file = f && p.files[f] != null ? f : Object.keys(p.files)[0];
      ed.set(pluginFile(p, file), file.endsWith(".json") ? "json" : "py");
      renderList();
      renderHead();
    };
    el.addEventListener("click", (e) => {
      const pi = e.target.closest("[data-pid]");
      if (pi) { open(pi.dataset.pid); out.innerHTML = '<span class="o-dim">校验与试运行结果显示在这里</span>'; return; }
      const fi = e.target.closest("[data-file]");
      if (fi) { open(cur, fi.dataset.file); return; }
      if (e.target.closest("[data-newplugin]")) openNewPlugin();
      if (e.target.closest("[data-reload]")) {
        const r = reloadPlugin(cur);
        if (r.ok) writeOut([[`[OK] ${plugin(cur).name} 校验通过 · v${plugin(cur).version} 已热重载 · ${plugin(cur).loadedAt}`, "ok"]]);
        else { if (r.file !== file) open(cur, r.file); ed.mark(r.line); writeOut([[`[ERROR] ${r.msg}`, "err"], ["运行中的版本保持不变，修正后重新校验", "dim"]]); }
      }
      if (e.target.closest("[data-trial]")) trialRun(cur, writeOut);
      if (e.target.closest("[data-delplugin]")) {
        const p = plugin(cur);
        confirmDlg({ title: `删除插件「${p.name}」？`, body: `将移除 <code>tasks/${esc(p.id)}/</code> 目录下的全部文件，此操作不可撤销。`, ok: "删除插件", danger: true }).then((ok) => { if (ok && deletePlugin(cur)) open(S.plugins[0].id); });
      }
    });
    bind(el, (t, p) => {
      if (t === "plugin-created") open(p);
      else if (t === "plugins" || t === "jobs") { if (!plugin(cur)) cur = S.plugins[0].id; renderList(); renderHead(); }
      else if (t === "plugin-draft" && p === cur) { renderList(); renderHead(); }
    });
    open(cur);
    return { el, open };
  }

  /* ---------- 任务详情 ---------- */
  function jobDetail(jobId, opts = {}) {
    const mode = opts.actions || "all";
    const el = h(`<div class="o-jd" data-job="${jobId}"><div class="o-jd__in">
      <div class="o-jd__main">
        <header class="o-jd__head" data-sec="head"></header>
        <section class="o-jd__cfg" data-sec="cfg" aria-label="调度与推送"></section>
      </div>
      <div class="o-jd__side">
        <section class="o-jd__hist" data-sec="hist" aria-label="执行记录"></section>
        <section class="o-jd__logs" aria-label="日志">
          <div class="o-jd__loghead"><span class="o-jd__logtitle">${icon("terminal", 14)}<span data-logtitle>日志</span></span><span class="o-jd__live" data-live hidden><i></i>实时</span></div>
          <div class="o-log" data-log role="log"></div>
        </section>
      </div>
    </div></div>`);
    let selRec = null;
    const j = () => job(jobId);
    const renderHead = () => {
      const x = j();
      if (!x) return;
      const st = displayStatus(x);
      const rec = latest(x);
      const runBusy = !!x.run;
      el.querySelector("[data-sec=head]").innerHTML = `
        <div class="o-jd__title"><div><h2 class="o-jd__name">${esc(x.name)}</h2><p class="o-jd__plugin">${esc(x.pluginName)} <span class="o-mono">${x.pluginId}</span></p></div>${pill(st)}</div>
        ${mode === "all" ? `<div class="o-jd__actions">
          <button type="button" class="o-btn o-btn--primary" data-act="run" ${runBusy || !x.enabled ? "disabled" : ""}>${icon(runBusy ? "refresh" : "play", 15)}${runBusy ? STATUS[x.run.phase] + "…" : "立即执行"}</button>
          <label class="o-switch"><input type="checkbox" role="switch" data-act="toggle" ${x.enabled ? "checked" : ""}><span class="o-switch__track"><span class="o-switch__thumb"></span></span><span class="o-switch__label">${x.enabled ? "已启用" : "已停用"}</span></label>
          <button type="button" class="o-btn ${x.cooldown ? "o-btn--warn" : ""}" data-act="rescue">${icon("shield", 15)}会话急救</button>
          <button type="button" class="o-iconbtn o-iconbtn--danger" data-act="delete" aria-label="删除实例" title="删除实例">${icon("trash", 16)}</button>
        </div>` : ""}
        <p class="o-jd__summary ${st === "failed" ? "is-err" : st === "need_action" ? "is-warn" : ""}">${esc(x.summary)}</p>
        <dl class="o-jd__facts">
          <div><dt>上次执行</dt><dd>${esc(x.lastRunAt)}</dd></div>
          <div><dt>耗时</dt><dd class="o-mono">${x.lastDurationSec != null ? x.lastDurationSec.toFixed(1) + " s" : "—"}</dd></div>
          <div><dt>下次执行</dt><dd>${esc(x.nextRunAt)}</dd></div>
          <div><dt>运行通道</dt><dd>${x.needsBrowser ? `浏览器 · ${ENGINE[x.engine]}` : "纯 HTTP · 可并发"}</dd></div>
        </dl>
        ${mode === "manage" ? `<div class="o-jd__manage"><button type="button" class="o-btn o-btn--ghost o-btn--danger-text" data-act="delete">${icon("trash", 15)}删除实例</button></div>` : ""}`;
    };
    const renderCfg = () => {
      const x = j();
      if (!x) return;
      el.querySelector("[data-sec=cfg]").innerHTML = `
        <h3 class="o-jd__sectitle">调度与推送</h3>
        <label class="o-field"><span class="o-label">执行周期 (Cron)</span>
          <span class="o-inline"><input class="o-input o-mono" data-cfg="cron" value="${esc(x.cron)}" spellcheck="false" aria-describedby="cronhint-${x.id}"><button type="button" class="o-btn o-btn--sm" data-cfg="cronapply">应用</button></span>
          <span class="o-hint" id="cronhint-${x.id}" data-cronhint>${describeCron(x.cron)} · 随机延迟 ≤ ${Math.round(x.randomDelaySec / 60)} 分钟</span></label>
        <label class="o-field"><span class="o-label">出口代理</span><select class="o-input" data-cfg="proxy">${proxyOptions(x.proxyId)}</select></label>
        <div class="o-field"><span class="o-label">通知策略</span>
          <div class="o-seg o-seg--4" role="radiogroup" aria-label="通知策略">${POLICY_ORDER.map((k) => `<button type="button" role="radio" class="o-seg__opt" data-policy="${k}" aria-checked="${x.notifyPolicy === k}">${POLICY[k]}</button>`).join("")}</div>
        </div>`;
    };
    const renderHist = () => {
      const x = j();
      if (!x) return;
      const recs = x.history.slice(0, 8);
      const cur = selRec && recs.find((r) => r.id === selRec) ? selRec : recs[0] && recs[0].id;
      el.querySelector("[data-sec=hist]").innerHTML = `<h3 class="o-jd__sectitle">执行记录 <span class="o-mono o-dim">${x.history.length}</span></h3>` + (recs.length ? `<ol class="o-hist">${recs.map((r) => `<li><button type="button" class="o-hist__item" data-rec="${r.id}" aria-current="${r.id === cur}">
          <i class="o-hist__dot" data-s="${r.status}"></i><span class="o-hist__at o-mono">${r.at}</span><span class="o-hist__trig">${r.trigger}</span>
          <span class="o-hist__dur o-mono">${r.duration != null ? r.duration.toFixed(1) + "s" : STATUS[r.status]}</span>
          ${r.screenshot ? `<span class="o-hist__shot" title="有失败现场截图">${icon("image", 13)}</span>` : ""}
        </button></li>`).join("")}</ol>` : `<p class="o-empty">尚无执行记录，可点击「立即执行」试跑一次。</p>`);
    };
    const renderLog = () => {
      const x = j();
      if (!x) return;
      const r = (selRec && x.history.find((q) => q.id === selRec)) || x.history[0];
      const box = el.querySelector("[data-log]");
      el.querySelector("[data-live]").hidden = !(x.run && r && x.run.rec === r);
      el.querySelector("[data-logtitle]").textContent = r ? `日志 · ${r.at}` : "日志";
      if (!r) { box.innerHTML = `<p class="o-empty">暂无日志</p>`; return; }
      box.innerHTML = (r.screenshot ? `<button type="button" class="o-shot" data-shot="${r.id}"><img src="${r.screenshot}" alt=""><span>${icon("image", 14)}失败现场截图 · 点击放大</span></button>` : "") + r.logs.map(logLine).join("") + (r.summary && r.status !== "running" && r.status !== "queued" ? `<div class="o-log__result" data-s="${r.status}">${pill(r.status)}<span>${esc(r.summary)}</span></div>` : "");
      box.scrollTop = box.scrollHeight;
    };
    el.addEventListener("click", (e) => {
      const a = e.target.closest("[data-act]");
      const x = j();
      if (!x) return;
      if (a && a.dataset.act === "run") runJob(x.id);
      if (a && a.dataset.act === "rescue") openRescue(x.id);
      if (a && a.dataset.act === "delete") askDelete(x.id);
      const r = e.target.closest("[data-rec]");
      if (r) { selRec = r.dataset.rec; renderHist(); renderLog(); }
      const s = e.target.closest("[data-shot]");
      if (s) { const rec = x.history.find((q) => q.id === s.dataset.shot); lightbox(rec.screenshot, `${x.name} · ${rec.at}`); }
      const pol = e.target.closest("[data-policy]");
      if (pol) setPolicy(x.id, pol.dataset.policy);
      if (e.target.closest("[data-cfg=cronapply]")) applyCron();
    });
    const applyCron = () => {
      const inp = el.querySelector("[data-cfg=cron]");
      const x = j();
      if (inp.value.trim() === x.cron) return;
      const err = setCron(x.id, inp.value);
      const hint = el.querySelector("[data-cronhint]");
      if (err) { hint.textContent = err; hint.classList.add("is-err"); inp.setAttribute("aria-invalid", "true"); }
    };
    el.addEventListener("change", (e) => {
      const t = e.target;
      if (t.dataset.act === "toggle") toggleJob(jobId, t.checked);
      if (t.dataset.cfg === "proxy") setProxy(jobId, t.value);
    });
    el.addEventListener("keydown", (e) => { if (e.target.dataset.cfg === "cron" && e.key === "Enter") { e.preventDefault(); applyCron(); } });
    el.addEventListener("input", (e) => {
      if (e.target.dataset.cfg !== "cron") return;
      const c = parseCron(e.target.value);
      const hint = el.querySelector("[data-cronhint]");
      hint.classList.toggle("is-err", !!c.error);
      e.target.removeAttribute("aria-invalid");
      hint.textContent = c.error ? c.error : `${describeCron(e.target.value)} · 下次 ${relDay(nextRun(e.target.value))} · 回车或点「应用」生效`;
    });
    bind(el, (t, p) => {
      if (t === "job" && p === jobId) {
        const x = j();
        if (x && x.run && x.run.rec.id !== selRec && (!selRec || selRec === (x.history[1] || {}).id)) selRec = null;
        renderHead();
        if (!el.querySelector("[data-sec=cfg]").contains(document.activeElement)) renderCfg();
        renderHist();
        renderLog();
      } else if (t === "log" && p.id === jobId) {
        const x = j();
        const r = (selRec && x.history.find((q) => q.id === selRec)) || x.history[0];
        if (r && r.id === p.rec) {
          const box = el.querySelector("[data-log]");
          const empty = box.querySelector(".o-empty");
          if (empty) empty.remove();
          box.insertAdjacentHTML("beforeend", logLine(p.line, true));
          box.scrollTop = box.scrollHeight;
          renderHist();
        }
      } else if (t === "proxies") {
        if (!el.querySelector("[data-sec=cfg]").contains(document.activeElement)) renderCfg();
      }
    });
    renderHead();
    renderCfg();
    renderHist();
    renderLog();
    return el;
  }
  function logLine(line, fresh) {
    const m = String(line).match(/^(.*?)\s*\[(\w+)\]\s*(.*)$/);
    const [t, lv, msg] = m ? [m[1], m[2], m[3]] : ["", "INFO", line];
    return `<div class="o-log__line${fresh ? " is-new" : ""}" data-lv="${lv}"><span class="o-log__t">${esc(t)}</span><span class="o-log__lv">${lv}</span><span class="o-log__m">${esc(msg)}</span></div>`;
  }
  function askDelete(id) {
    const x = job(id);
    if (x.run && x.run.phase === "running") { toast("实例正在执行，结束后再删除", "warn"); return Promise.resolve(false); }
    return confirmDlg({ title: `删除实例「${x.name}」？`, body: `执行记录、日志与会话目录 <code>sessions/${esc(x.id)}/</code> 将一并删除。插件模板 ${esc(x.pluginName)} 不受影响。`, ok: "删除实例", danger: true }).then((ok) => ok && deleteJob(id));
  }

  /* ---------- 设置：代理池 / 通知 / 通行密钥 ---------- */
  function proxyPool() {
    const el = h(`<section class="o-set o-set--proxy" aria-label="命名代理池"><header class="o-set__head"><div><h3 class="o-set__title">${icon("globe", 16)}命名代理池</h3><p class="o-set__desc">任务实例按名称选择出口；未指定的实例跟随全局默认。</p></div><button type="button" class="o-btn o-btn--sm" data-addproxy>${icon("plus", 14)}新增代理</button></header><ul class="o-plist" data-list></ul></section>`);
    const render = () => {
      el.querySelector("[data-list]").innerHTML = S.proxies.map((p) => {
        const users = proxyUsers(p.id).length;
        const testing = p.status === "testing";
        return `<li class="o-prow ${p.isDefault ? "is-default" : ""}" data-pid="${p.id}">
          <div class="o-prow__id"><span class="o-prow__name">${esc(p.name)}</span>${p.isDefault ? `<span class="o-tag o-tag--accent">默认</span>` : ""}<span class="o-tag">${p.protocol === "direct" ? "直连" : p.protocol.toUpperCase()}</span></div>
          <div class="o-prow__url o-mono">${p.url ? esc(p.url.replace(/\/\/([^:@/]+):[^@/]+@/, "//$1:***@")) : "不经过代理"}</div>
          <div class="o-prow__probe ${p.status === "error" ? "is-err" : ""}">${testing ? `<span class="o-spin"></span>检测中…` : p.status === "error" ? "连接失败" : p.lastExitIp ? `<span class="o-mono">${p.lastLatencyMs} ms</span><span class="o-mono">${p.lastExitIp}</span><span>${esc(p.lastLocation)}</span>` : "尚未检测"}<span class="o-dim">${esc(p.lastChecked)} · ${users} 个实例</span></div>
          <div class="o-prow__acts">
            <button type="button" class="o-btn o-btn--sm" data-ptest ${testing ? "disabled" : ""}>${icon("activity", 14)}测速与出口 IP</button>
            ${p.isDefault ? "" : `<button type="button" class="o-btn o-btn--sm o-btn--ghost" data-pdefault>设为默认</button>`}
            ${p.builtin ? "" : `<button type="button" class="o-iconbtn" data-pedit aria-label="编辑 ${esc(p.name)}" title="编辑">${icon("sliders", 15)}</button><button type="button" class="o-iconbtn o-iconbtn--danger" data-pdel aria-label="删除 ${esc(p.name)}" title="删除">${icon("trash", 15)}</button>`}
          </div>
        </li>`;
      }).join("");
    };
    el.addEventListener("click", (e) => {
      if (e.target.closest("[data-addproxy]")) return openProxyEdit(null);
      const row = e.target.closest("[data-pid]");
      if (!row) return;
      const id = row.dataset.pid;
      if (e.target.closest("[data-ptest]")) testProxy(id);
      if (e.target.closest("[data-pdefault]")) setDefaultProxy(id);
      if (e.target.closest("[data-pedit]")) openProxyEdit(id);
      if (e.target.closest("[data-pdel]")) {
        const p = proxy(id);
        const n = S.jobs.filter((j) => j.proxyId === id).length;
        confirmDlg({ title: `删除代理「${p.name}」？`, body: n ? `有 ${n} 个实例正在使用，删除后将改为跟随全局默认出口。` : "没有实例使用这个代理。", ok: "删除代理", danger: true }).then((ok) => ok && deleteProxy(id));
      }
    });
    bind(el, (t) => { if (t === "proxies" || t === "jobs") render(); });
    render();
    return el;
  }
  function notifyCenter() {
    const el = h(`<section class="o-set o-set--notify" aria-label="通知"><header class="o-set__head"><div><h3 class="o-set__title">${icon("bell", 16)}通知</h3><p class="o-set__desc">每个实例的推送时机在实例里单独设置，这里配置推送渠道。</p></div></header><div class="o-set__body" data-body></div></section>`);
    const sw = (path, val, label) => `<label class="o-switch"><input type="checkbox" role="switch" data-path="${path}" ${val ? "checked" : ""}><span class="o-switch__track"><span class="o-switch__thumb"></span></span><span class="o-switch__label">${label}</span></label>`;
    const render = () => {
      const n = S.notify;
      el.querySelector("[data-body]").innerHTML = `
        <div class="o-ncard">
          <div class="o-ncard__head"><span class="o-ncard__title">${icon("send", 15)}Telegram Bot</span>${sw("telegram.enabled", n.telegram.enabled, n.telegram.enabled ? "已开启" : "已关闭")}</div>
          <div class="o-form__row">
            <label class="o-field"><span class="o-label">Bot Token</span><input class="o-input o-mono" data-path="telegram.botMasked" value="${esc(n.telegram.botMasked)}" spellcheck="false" ${n.telegram.enabled ? "" : "disabled"}></label>
            <label class="o-field"><span class="o-label">Chat ID</span><input class="o-input o-mono" data-path="telegram.chatId" value="${esc(n.telegram.chatId)}" inputmode="numeric" ${n.telegram.enabled ? "" : "disabled"}></label>
          </div>
          <div class="o-ncard__foot">${sw("telegram.attachScreenshot", n.telegram.attachScreenshot, "失败时附带现场截图")}<button type="button" class="o-btn o-btn--sm" data-test="telegram" ${n.telegram.enabled ? "" : "disabled"}>${icon("send", 14)}发送测试消息</button></div>
        </div>
        <div class="o-ncard">
          <div class="o-ncard__head"><span class="o-ncard__title">${icon("zap", 15)}通用 Webhook</span>${sw("webhook.enabled", n.webhook.enabled, n.webhook.enabled ? "已开启" : "已关闭")}</div>
          <div class="o-form__row o-form__row--hook">
            <label class="o-field"><span class="o-label">方法</span><select class="o-input" data-path="webhook.method" ${n.webhook.enabled ? "" : "disabled"}>${["POST", "GET"].map((m) => `<option ${m === n.webhook.method ? "selected" : ""}>${m}</option>`).join("")}</select></label>
            <label class="o-field"><span class="o-label">地址</span><input class="o-input o-mono" data-path="webhook.url" value="${esc(n.webhook.url)}" placeholder="https://example.com/hook" spellcheck="false" ${n.webhook.enabled ? "" : "disabled"}></label>
          </div>
          <div class="o-ncard__foot"><span class="o-hint">推送内容为 JSON：实例、状态、摘要、截图链接。</span><button type="button" class="o-btn o-btn--sm" data-test="webhook" ${n.webhook.enabled ? "" : "disabled"}>${icon("send", 14)}发送测试</button></div>
        </div>
        <div class="o-ncard">
          <div class="o-ncard__head"><span class="o-ncard__title">${icon("clock", 15)}每日晨报</span>${sw("dailyDigest.enabled", n.dailyDigest.enabled, n.dailyDigest.enabled ? "已开启" : "已关闭")}</div>
          <div class="o-form__row o-form__row--digest">
            <label class="o-field"><span class="o-label">发送时间</span><input class="o-input o-mono" type="time" data-path="dailyDigest.time" value="${n.dailyDigest.time}" ${n.dailyDigest.enabled ? "" : "disabled"}></label>
            <div class="o-field"><span class="o-label">发送条件</span>${sw("dailyDigest.onlyWhenIssues", n.dailyDigest.onlyWhenIssues, "仅当有失败或待介入时")}</div>
          </div>
          <p class="o-hint">把当天全部实例结果合并成一条消息，避免刷屏。</p>
        </div>`;
    };
    el.addEventListener("change", (e) => {
      const p = e.target.dataset.path;
      if (!p) return;
      setNotify(p, e.target.type === "checkbox" ? e.target.checked : e.target.value);
    });
    el.addEventListener("click", (e) => {
      const b = e.target.closest("[data-test]");
      if (!b) return;
      b.disabled = true;
      const old = b.innerHTML;
      b.innerHTML = `<span class="o-spin"></span>发送中…`;
      testNotify(b.dataset.test).then(() => { b.disabled = false; b.innerHTML = old; });
    });
    bind(el, (t) => {
      if (t !== "notify") return;
      const a = document.activeElement;
      const path = el.contains(a) ? a.dataset.path : null;
      if (path && a.type !== "checkbox") return;
      render();
      if (path) { const f = el.querySelector(`[data-path="${path}"]`); if (f) f.focus(); }
    });
    render();
    return el;
  }
  function passkeyPanel() {
    const el = h(`<section class="o-set o-set--keys" aria-label="通行密钥"><header class="o-set__head"><div><h3 class="o-set__title">${icon("key", 16)}通行密钥</h3><p class="o-set__desc">仅支持通行密钥登录。新设备需在服务器上生成一次性绑定链接。</p></div></header><ul class="o-klist" data-list></ul>
      <div class="o-bind"><div class="o-bind__row"><label class="o-field"><span class="o-label">新设备名称</span><input class="o-input" data-label value="新设备" maxlength="32"></label><button type="button" class="o-btn o-btn--sm" data-gen>${icon("terminal", 14)}生成绑定指令</button></div>
      <div class="o-bind__out" data-out hidden><pre class="o-code o-mono" data-cmd></pre><button type="button" class="o-btn o-btn--sm" data-copy>${icon("copy", 14)}复制</button><p class="o-hint">在服务器执行后会输出 10 分钟内有效的绑定链接，用新设备打开即可完成绑定。</p></div></div></section>`);
    const render = () => {
      el.querySelector("[data-list]").innerHTML = S.passkeys.map((k) => `<li class="o-krow"><span class="o-krow__ic">${icon("key", 16)}</span><div class="o-krow__main"><span class="o-krow__name">${esc(k.label)}</span><span class="o-krow__meta">${esc(k.device)} · 添加于 <span class="o-mono">${k.createdAt}</span> · 最近使用 ${esc(k.lastUsedAt)}</span></div><button type="button" class="o-btn o-btn--sm o-btn--ghost o-btn--danger-text" data-unbind="${k.id}">解绑</button></li>`).join("");
    };
    el.addEventListener("click", (e) => {
      const u = e.target.closest("[data-unbind]");
      if (u) {
        const k = S.passkeys.find((x) => x.id === u.dataset.unbind);
        if (S.passkeys.length <= 1) return toast("至少保留一个通行密钥，否则将无法登录", "warn");
        confirmDlg({ title: `解绑「${k.label}」？`, body: "解绑后这台设备将无法再登录 Orbit，需要重新生成绑定链接才能恢复。", ok: "解绑", danger: true }).then((ok) => ok && removePasskey(k.id));
      }
      if (e.target.closest("[data-gen]")) {
        el.querySelector("[data-cmd]").textContent = bindCommand(el.querySelector("[data-label]").value);
        el.querySelector("[data-out]").hidden = false;
      }
      if (e.target.closest("[data-copy]")) copy(el.querySelector("[data-cmd]").textContent);
    });
    el.addEventListener("input", (e) => { if (e.target.dataset.label != null && !el.querySelector("[data-out]").hidden) el.querySelector("[data-cmd]").textContent = bindCommand(e.target.value); });
    bind(el, (t) => { if (t === "passkeys") render(); });
    render();
    return el;
  }

  window.OrbitCore = {
    M, S, I, icon, esc, h, pill, STATUS, POLICY, POLICY_ORDER, POLICY_SHORT, ENGINE, GROUPS,
    on, emit, bind, now, hms, hm, stamp, reduced, transition, copy, toast,
    job, plugin, proxy, proxyOf, proxyLabel, defaultProxy, displayStatus, latest, filterJobs, groupCount,
    parseCron, nextRun, describeCron, relDay,
    runJob, toggleJob, setCron, setProxy, setPolicy, addJob, deleteJob, askDelete, rescue,
    testProxy, setDefaultProxy, saveProxy, deleteProxy, proxyUsers,
    setNotify, testNotify, removePasskey, bindCommand, lock, unlockImmediate, passkeyLogin, recoveryLogin,
    validateCode, reloadPlugin, trialRun, createPlugin, deletePlugin, isDirty,
    dlg, confirm: confirmDlg, lightbox, openRescue, openNewJob, openProxyEdit, openNewPlugin,
    editor, workbench, jobDetail, logLine, proxyPool, notifyCenter, passkeyPanel,
  };
})();
