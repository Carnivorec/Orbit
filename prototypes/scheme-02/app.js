/* 方案 02：命令面板中枢 + 轨道树 + 三栏分屏 */
(function () {
  "use strict";
  const C = window.OrbitCore;
  const { icon, esc, S } = C;
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const MENU = `<svg class="orbit-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><line x1="4" y1="7" x2="20" y2="7"/><line x1="4" y1="12" x2="20" y2="12"/><line x1="4" y1="17" x2="14" y2="17"/></svg>`;
  const DENSE = `<svg class="orbit-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><line x1="4" y1="5" x2="20" y2="5"/><line x1="4" y1="10" x2="20" y2="10"/><line x1="4" y1="15" x2="20" y2="15"/><line x1="4" y1="20" x2="20" y2="20"/></svg>`;
  const isMac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
  const mod = isMac ? "⌘" : "Ctrl";

  /* 图标占位替换 */
  $$("[data-ic]").forEach((el) => { const [n, s] = el.dataset.ic.split(":"); el.insertAdjacentHTML("afterbegin", icon(n, Number(s) || 16)); });
  $("#menuBtn").innerHTML = MENU;
  $("#cmdKey").textContent = `${mod} K`;

  const st = { view: "jobs", group: "all", q: "", scope: null, compact: false, sel: "job-dian115-alt" };
  const VIEWS = { jobs: "任务实例", plugins: "插件代码", proxies: "代理池", notify: "通知", keys: "通行密钥" };
  const views = {};
  const app = $("#app"), login = $("#login");
  app.appendChild($("#scrim"));
  const narrowDetail = () => window.matchMedia("(max-width: 1180px)").matches;
  const narrowSide = () => window.matchMedia("(max-width: 820px)").matches;

  /* ---------------- 登录 ---------------- */
  const pkBtn = $("#pkBtn");
  const pkIdle = pkBtn.innerHTML;
  function enterApp() {
    C.transition(() => { login.hidden = true; app.hidden = false; renderAll(); });
    setTimeout(() => { pkBtn.className = "o-btn o-btn--primary o-btn--block login__btn"; pkBtn.innerHTML = pkIdle; }, 600);
  }
  pkBtn.addEventListener("click", () => {
    pkBtn.classList.add("is-wait");
    pkBtn.innerHTML = `<span class="o-spin"></span><span>等待通行密钥验证…</span>`;
    C.passkeyLogin().then(() => {
      pkBtn.classList.remove("is-wait");
      pkBtn.classList.add("is-ok");
      pkBtn.innerHTML = `${icon("checkCircle", 16)}<span>已验证</span>`;
      setTimeout(enterApp, 420);
    });
  });
  $("#recToggle").addEventListener("click", (e) => {
    const box = $("#recBox");
    box.hidden = !box.hidden;
    e.currentTarget.setAttribute("aria-expanded", !box.hidden);
    if (!box.hidden) $("#recInput").focus();
  });
  $("#recBox").addEventListener("submit", (e) => {
    e.preventDefault();
    const btn = $("#recBtn"), err = $("#recErr");
    btn.disabled = true;
    btn.innerHTML = `<span class="o-spin"></span>正在验证…`;
    C.recoveryLogin($("#recInput").value).then((ok) => {
      btn.disabled = false;
      btn.textContent = "验证并进入";
      if (!ok) { err.hidden = false; err.textContent = "恢复码无效或已过期，请重新在服务器生成"; return; }
      err.hidden = true;
      $("#recInput").value = "";
      enterApp();
    });
  });
  $("#lockBtn").addEventListener("click", () => {
    closeSheets();
    C.transition(() => { C.lock(); app.hidden = true; login.hidden = false; $("#recBox").hidden = true; $("#recToggle").setAttribute("aria-expanded", "false"); });
  });

  /* ---------------- 侧栏 ---------------- */
  function renderSide() {
    $$(".nav__item").forEach((b) => b.setAttribute("aria-current", b.dataset.view === st.view && !(st.view === "jobs" && st.scope) ? "page" : "false"));
    $("#navJobs").textContent = S.jobs.length;
    $("#navPlugins").textContent = S.plugins.length;
    $("#navProxies").textContent = S.proxies.length;
    $("#tree").innerHTML = S.plugins.map((p) => {
      const js = S.jobs.filter((j) => j.pluginId === p.id);
      if (!js.length) return "";
      return `<button type="button" class="tree__item" data-scope="${p.id}" aria-current="${st.view === "jobs" && st.scope === p.id}"><span class="tree__dots">${js.slice(0, 3).map((j) => `<i data-s="${C.displayStatus(j)}"></i>`).join("")}</span><span class="tree__name">${esc(p.name)}</span><span class="tree__n">${js.length}</span></button>`;
    }).join("");
  }
  function renderMutex() {
    const q = S.queue;
    const a = q.active && C.job(q.active);
    $("#mutex").innerHTML = `<div class="mutex__head"><span>浏览器槽位 · 纯 HTTP 不占用</span><b>${a ? 1 : 0}/${q.max}</b></div>
      ${a ? `<button type="button" class="mutex__slot is-busy" data-goto="${a.id}"><span class="o-spin"></span><span class="mutex__slotname">${esc(a.name)}</span><span class="mutex__el" data-elapsed="${a.id}"></span></button>` : `<div class="mutex__slot">${icon("cpu", 14)}<span class="mutex__slotname">空闲</span></div>`}
      <div class="mutex__queue">${q.queued.length ? q.queued.map((id, i) => `<button type="button" class="mutex__q" data-goto="${id}"><b>#${i + 1}</b>${esc(C.job(id).name)}</button>`).join("") : `<span class="mutex__empty">无排队任务</span>`}</div>`;
    const chip = $("#mqChip");
    chip.classList.toggle("is-busy", !!a);
    $("#mqText").textContent = `${a ? 1 : 0}/1${q.queued.length ? ` +${q.queued.length}` : ""}`;
    const used = S.host.usedMb + (a ? 410 : 0);
    $("#memText").textContent = `内存 ${(used / 1024).toFixed(2)} / ${(S.host.totalMb / 1024).toFixed(2)} GB`;
    $("#memBar").style.width = `${(used / S.host.totalMb) * 100}%`;
    tick();
  }
  function tick() {
    $$("[data-elapsed]").forEach((el) => {
      const j = C.job(el.dataset.elapsed);
      if (!j || !j.run) { el.textContent = ""; return; }
      el.textContent = `${Math.max(0, (Date.now() - j.run.rec.t0) / 1000).toFixed(0)}s`;
    });
  }
  setInterval(tick, 1000);
  $("#side").addEventListener("click", (e) => {
    const nv = e.target.closest("[data-view]");
    if (nv) { st.scope = null; go(nv.dataset.view); closeSheets(); return; }
    const sc = e.target.closest("[data-scope]");
    if (sc) { st.scope = sc.dataset.scope; st.group = "all"; go("jobs"); closeSheets(); return; }
    const g = e.target.closest("[data-goto]");
    if (g) { closeSheets(); select(g.dataset.goto, true); }
  });

  /* ---------------- 视图 ---------------- */
  function go(view) {
    const changed = view !== st.view;
    const run = () => {
      st.view = view;
      app.dataset.view = view;
      renderTitle();
      renderView();
      renderSide();
    };
    if (changed && !app.hidden) C.transition(run); else run();
  }
  function renderTitle() {
    const t = $("#title");
    if (st.view === "jobs") {
      const p = st.scope && C.plugin(st.scope);
      t.innerHTML = `<span>任务实例</span>${p ? `<span class="topbar__scope">${esc(p.name)}<button type="button" data-clearscope aria-label="清除插件筛选">${icon("close", 12)}</button></span>` : ""}`;
      $("#topAction").innerHTML = `<button type="button" class="o-btn o-btn--sm o-btn--primary" data-newjob>${icon("plus", 14)}<span class="topbar__newlbl">新建实例</span></button>`;
    } else {
      t.innerHTML = `<span class="topbar__crumb">配置 /</span><span>${VIEWS[st.view]}</span>`;
      $("#topAction").innerHTML = "";
    }
  }
  $("#main").addEventListener("click", (e) => {
    if (e.target.closest("[data-clearscope]")) { st.scope = null; renderTitle(); renderList(); renderSide(); }
    if (e.target.closest("[data-newjob]")) C.openNewJob(st.scope || (C.job(st.sel) || {}).pluginId);
  });
  function renderView() {
    const host = $("#viewHost");
    if (!views[st.view]) views[st.view] = buildView(st.view);
    Object.entries(views).forEach(([k, el]) => (el.hidden = k !== st.view));
    if (!views[st.view].isConnected) host.appendChild(views[st.view]);
    if (st.view === "jobs") { renderList(); renderDetail(); }
  }
  function buildView(v) {
    if (v === "jobs") {
      const el = C.h(`<div class="view view--jobs" style="display:flex;flex-direction:column;overflow:hidden">
        <div class="toolbar">
          <div class="tabs" role="tablist" aria-label="按状态筛选" id="tabs"></div>
          <label class="search">${icon("search", 14)}<input class="o-input" id="search" placeholder="搜索实例、插件、代理" autocomplete="off" spellcheck="false" aria-label="搜索实例"></label>
          <button type="button" class="o-iconbtn density" data-density aria-pressed="false" aria-label="紧凑列表" title="紧凑列表">${DENSE}</button>
        </div>
        <div class="list" id="list" role="listbox" aria-label="任务实例" tabindex="0"></div>
        <div class="keys"><span><kbd>↑</kbd><kbd>↓</kbd>选择</span><span><kbd>R</kbd>立即执行</span><span><kbd>E</kbd>启停</span><span><kbd>S</kbd>会话急救</span><span><kbd>N</kbd>新建</span><span><kbd>${mod}</kbd><kbd>K</kbd>命令</span></div>
      </div>`);
      el.querySelector("#search").addEventListener("input", (e) => { st.q = e.target.value; renderList(); });
      el.addEventListener("click", (e) => {
        const tb = e.target.closest("[data-g]");
        if (tb) { st.group = tb.dataset.g; renderList(); return; }
        const d = e.target.closest("[data-density]");
        if (d) { st.compact = !st.compact; d.setAttribute("aria-pressed", st.compact); renderList(); return; }
        const r = e.target.closest(".row");
        if (r) select(r.dataset.id, true);
      });
      return el;
    }
    if (v === "plugins") { const el = C.h(`<div class="view view--wb"></div>`); el.appendChild(C.workbench({ initial: (C.job(st.sel) || {}).pluginId }).el); return el; }
    const wrap = C.h(`<div class="view"><div class="view__inner"></div></div>`);
    const inner = wrap.firstElementChild;
    if (v === "proxies") inner.appendChild(C.proxyPool());
    if (v === "notify") inner.appendChild(C.notifyCenter());
    if (v === "keys") inner.appendChild(C.passkeyPanel());
    return wrap;
  }

  /* ---------------- 列表 ---------------- */
  const visible = () => C.filterJobs({ group: st.group, q: st.q, pluginId: st.scope });
  function renderList() {
    if (!views.jobs) return;
    const tabs = $("#tabs");
    tabs.innerHTML = C.GROUPS.map((g) => {
      const n = C.filterJobs({ group: g.id, pluginId: st.scope }).length;
      return `<button type="button" role="tab" class="tabs__btn" data-g="${g.id}" aria-selected="${st.group === g.id}">${g.label}<b class="${g.id === "attention" && n ? "is-hot" : ""}">${n}</b></button>`;
    }).join("");
    const list = $("#list");
    const hadFocus = list.contains(document.activeElement);
    list.classList.toggle("is-compact", st.compact);
    const rows = visible();
    const head = `<div class="lhead" aria-hidden="true"><span></span><span>实例</span><span class="col-sched">周期 · 下次</span><span class="col-route">出口 · 通知</span><span class="num col-dur">耗时</span><span class="num col-streak">近 7 次</span></div>`;
    if (!rows.length) { list.innerHTML = head + `<div class="lempty">${icon("search", 22)}<span>没有符合条件的实例</span></div>`; return; }
    list.innerHTML = head + rows.map((j) => {
      const s = C.displayStatus(j);
      const flag = s === "need_action" || s === "failed" || s === "running" || s === "queued" ? `<span class="row__flag" data-s="${s}">${C.STATUS[s]}</span>` : s === "disabled" ? `<span class="row__flag" data-s="disabled">已停用</span>` : "";
      const subCls = s === "failed" ? "is-err" : s === "need_action" ? "is-warn" : "";
      const streak = j.streak7d.map((x) => `<i data-s="${x}"></i>`).join("");
      return `<div class="row" role="option" tabindex="-1" data-id="${j.id}" aria-selected="${j.id === st.sel}" style="view-transition-name:r-${j.id.replace(/[^a-z0-9-]/gi, "")}">
        <span class="sdot" data-s="${s}"></span>
        <div class="row__main"><div class="row__name"><span>${esc(j.name)}</span>${flag}</div><div class="row__sub ${subCls}">${esc(j.pluginName)} · ${esc(j.summary)}</div></div>
        <div class="row__cell col-sched"><span class="o-mono">${esc(j.cron)}</span><small>${esc(j.nextRunAt)}</small></div>
        <div class="row__cell col-route"><span class="row__route">${icon("globe", 12)}<span>${esc(C.proxyLabel(j))}</span></span><small class="row__route">${icon(j.notifyPolicy === "silent" ? "bellOff" : "bell", 12)}<span>${C.POLICY_SHORT[j.notifyPolicy]}</span></small></div>
        <span class="row__dur num col-dur">${j.run && j.run.phase === "running" ? `<span data-elapsed="${j.id}" style="color:var(--info)"></span>` : j.lastDurationSec != null ? j.lastDurationSec.toFixed(1) + "s" : "—"}</span>
        <div class="streak col-streak" title="近 7 次结果">${streak}</div>
      </div>`;
    }).join("");
    tick();
    if (hadFocus) { const r = list.querySelector(`[data-id="${st.sel}"]`); (r || list).focus({ preventScroll: true }); }
  }

  /* ---------------- 详情 ---------------- */
  let detailFor = null;
  function renderDetail(force) {
    const body = $("#detailBody");
    const j = C.job(st.sel);
    if (!j) {
      detailFor = null;
      body.innerHTML = `<div class="detail__empty">${icon("layers", 26)}<span>选择一个实例查看详情</span><span><kbd>↑</kbd> <kbd>↓</kbd> 切换</span></div>`;
      $("#detailCrumb").textContent = "实例详情";
      return;
    }
    $("#detailCrumb").innerHTML = `<span class="o-mono">${esc(j.pluginId)}</span> / ${esc(j.name)}`;
    if (detailFor === j.id && !force) return;
    detailFor = j.id;
    body.innerHTML = "";
    body.appendChild(C.jobDetail(j.id, { actions: "all" }));
    body.scrollTop = 0;
  }
  function select(id, open) {
    if (!C.job(id)) return;
    const change = () => {
      st.sel = id;
      if (st.view !== "jobs") { st.view = "jobs"; app.dataset.view = "jobs"; renderTitle(); renderView(); renderSide(); }
      $$(".row").forEach((r) => r.setAttribute("aria-selected", r.dataset.id === id));
      const row = $(`.row[data-id="${id}"]`);
      if (!row && views.jobs) { st.group = "all"; st.q = ""; st.scope = null; $("#search").value = ""; renderTitle(); renderList(); renderSide(); }
      const r2 = $(`.row[data-id="${id}"]`);
      if (r2) r2.scrollIntoView({ block: "nearest" });
      renderDetail();
    };
    change();
    if (open && narrowDetail()) openDetail();
  }
  function openDetail() { $("#detail").classList.add("is-open"); $("#scrim").classList.add("is-on"); }
  function closeSheets() {
    $("#detail").classList.remove("is-open");
    $("#side").classList.remove("is-open");
    $("#scrim").classList.remove("is-on");
  }
  $("#detailClose").addEventListener("click", closeSheets);
  $("#scrim").addEventListener("click", closeSheets);
  $("#menuBtn").addEventListener("click", () => { $("#side").classList.add("is-open"); $("#scrim").classList.add("is-on"); });
  $("#mqChip").addEventListener("click", () => { $("#side").classList.add("is-open"); $("#scrim").classList.add("is-on"); });
  $("#sideClose").addEventListener("click", closeSheets);
  window.addEventListener("resize", () => { if (!narrowDetail() && !narrowSide()) closeSheets(); });

  function renderAll() { renderTitle(); renderView(); renderSide(); renderMutex(); }

  C.on((t, p) => {
    if (app.hidden && t !== "toast") return;
    if (t === "jobs" || t === "job") { renderList(); renderSide(); }
    if (t === "queue") { renderMutex(); renderList(); }
    if (t === "job-created") { st.group = "all"; st.q = ""; if (views.jobs) $("#search").value = ""; if (st.scope && C.job(p).pluginId !== st.scope) st.scope = null; select(p, true); renderTitle(); }
    if (t === "job-deleted" && p === st.sel) {
      const rest = visible();
      st.sel = rest[0] ? rest[0].id : S.jobs[0] && S.jobs[0].id;
      renderDetail(true);
      renderList();
      closeSheets();
    }
    if (t === "plugins") renderSide();
  });

  /* ---------------- 命令面板 ---------------- */
  const cmdk = $("#cmdk");
  let cmdItems = [], cmdIdx = 0;
  if (!("closedBy" in HTMLDialogElement.prototype)) {
    cmdk.addEventListener("click", (e) => {
      if (e.target !== cmdk) return;
      const r = cmdk.getBoundingClientRect();
      if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) cmdk.close();
    });
  }
  function commands(q) {
    const sel = C.job(st.sel);
    const out = [];
    const goJob = (j) => () => select(j.id, true);
    if (sel) {
      const g = `当前实例 · ${sel.name}`;
      out.push({ g, ic: "play", label: "立即执行", kbd: "R", run: () => C.runJob(sel.id), dis: !!sel.run || !sel.enabled });
      out.push({ g, ic: sel.enabled ? "pause" : "play", label: sel.enabled ? "停用实例" : "启用实例", kbd: "E", run: () => C.toggleJob(sel.id) });
      out.push({ g, ic: "shield", label: "会话急救", kbd: "S", run: () => C.openRescue(sel.id) });
      out.push({ g, ic: "trash", label: "删除实例", run: () => C.askDelete(sel.id) });
    }
    S.jobs.forEach((j) => out.push({ g: "实例", ic: "chevronRight", label: j.name, sub: `${C.STATUS[C.displayStatus(j)]} · ${j.pluginName}`, keys: `${j.pluginId} ${j.cron}`, run: goJob(j) }));
    if (q) S.jobs.forEach((j) => {
      out.push({ g: "批量操作", ic: "play", label: `执行 ${j.name}`, run: () => C.runJob(j.id), dis: !!j.run || !j.enabled });
      out.push({ g: "批量操作", ic: j.enabled ? "pause" : "play", label: `${j.enabled ? "停用" : "启用"} ${j.name}`, run: () => C.toggleJob(j.id) });
      out.push({ g: "批量操作", ic: "shield", label: `会话急救 ${j.name}`, keys: "扫码 cookie 2fa 验证码", run: () => C.openRescue(j.id) });
    });
    out.push({ g: "新建", ic: "plus", label: "新建实例", kbd: "N", run: () => C.openNewJob(st.scope || (sel || {}).pluginId) });
    out.push({ g: "新建", ic: "code", label: "新建插件", run: () => { go("plugins"); C.openNewPlugin(); } });
    out.push({ g: "新建", ic: "globe", label: "新增代理", run: () => { go("proxies"); C.openProxyEdit(null); } });
    Object.entries(VIEWS).forEach(([k, v]) => out.push({ g: "前往", ic: { jobs: "layers", plugins: "code", proxies: "globe", notify: "bell", keys: "key" }[k], label: v, keys: k, run: () => { st.scope = null; go(k); } }));
    S.proxies.forEach((p) => q && out.push({ g: "代理", ic: "activity", label: `测速 ${p.name}`, keys: "出口 ip 延迟", run: () => { go("proxies"); C.testProxy(p.id); } }));
    out.push({ g: "系统", ic: "lock", label: "锁定控制台", run: () => $("#lockBtn").click() });
    if (!q) return out;
    const toks = q.toLowerCase().split(/\s+/).filter(Boolean);
    return out.filter((c) => { const hay = `${c.label} ${c.sub || ""} ${c.g} ${c.keys || ""}`.toLowerCase(); return toks.every((t) => hay.includes(t)); });
  }
  function renderCmd() {
    const q = $("#cmdkInput").value.trim();
    cmdItems = commands(q).filter((c) => !c.dis);
    cmdIdx = Math.min(cmdIdx, Math.max(0, cmdItems.length - 1));
    const list = $("#cmdkList");
    if (!cmdItems.length) { list.innerHTML = `<div class="cmdk__none">没有匹配的命令</div>`; return; }
    let g = null, html = "";
    cmdItems.forEach((c, i) => {
      if (c.g !== g) { g = c.g; html += `<div class="cmdk__group">${esc(g)}</div>`; }
      html += `<button type="button" class="cmdk__item" role="option" data-i="${i}" id="cmd-${i}" aria-selected="${i === cmdIdx}">${icon(c.ic, 15)}<span class="lbl">${esc(c.label)}${c.sub ? `<em>${esc(c.sub)}</em>` : ""}</span>${c.kbd ? `<kbd>${c.kbd}</kbd>` : ""}</button>`;
    });
    list.innerHTML = html;
    $("#cmdkInput").setAttribute("aria-activedescendant", `cmd-${cmdIdx}`);
    const cur = list.querySelector(`[data-i="${cmdIdx}"]`);
    if (cur) cur.scrollIntoView({ block: "nearest" });
  }
  function openCmd() {
    if (app.hidden) return;
    if (document.querySelector("dialog[open]:not(#cmdk)")) return;
    closeSheets();
    const sel = C.job(st.sel);
    const ctx = $("#cmdkCtx");
    ctx.hidden = !sel;
    if (sel) ctx.textContent = sel.name;
    $("#cmdkInput").value = "";
    cmdIdx = 0;
    renderCmd();
    cmdk.showModal();
    $("#cmdkInput").focus();
  }
  function execCmd(i) {
    const c = cmdItems[i];
    if (!c) return;
    cmdk.close();
    setTimeout(() => c.run(), 30);
  }
  $("#cmdkInput").addEventListener("input", () => { cmdIdx = 0; renderCmd(); });
  $("#cmdkInput").addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown") { e.preventDefault(); cmdIdx = (cmdIdx + 1) % Math.max(1, cmdItems.length); renderCmd(); }
    if (e.key === "ArrowUp") { e.preventDefault(); cmdIdx = (cmdIdx - 1 + cmdItems.length) % Math.max(1, cmdItems.length); renderCmd(); }
    if (e.key === "Enter") { e.preventDefault(); execCmd(cmdIdx); }
  });
  $("#cmdkList").addEventListener("click", (e) => { const b = e.target.closest("[data-i]"); if (b) execCmd(Number(b.dataset.i)); });
  $("#cmdkList").addEventListener("pointermove", (e) => {
    const b = e.target.closest("[data-i]");
    if (b && Number(b.dataset.i) !== cmdIdx) { cmdIdx = Number(b.dataset.i); $$(".cmdk__item").forEach((x) => x.setAttribute("aria-selected", x === b)); }
  });
  $("#cmdBtn").addEventListener("click", openCmd);
  $("#cmdBtn2").addEventListener("click", openCmd);

  /* ---------------- 键盘 ---------------- */
  document.addEventListener("keydown", (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); if (cmdk.open) cmdk.close(); else openCmd(); return; }
    if (app.hidden || document.querySelector("dialog[open]")) return;
    const t = e.target;
    if (t.closest("input, textarea, select, [contenteditable]")) { if (e.key === "Escape") t.blur(); return; }
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === "Escape") { closeSheets(); return; }
    if (st.view !== "jobs") return;
    const rows = visible();
    const i = rows.findIndex((j) => j.id === st.sel);
    const k = e.key.toLowerCase();
    if (k === "arrowdown" || k === "j") { e.preventDefault(); const n = rows[Math.min(rows.length - 1, i + 1)] || rows[0]; if (n) select(n.id); }
    else if (k === "arrowup" || k === "k") { e.preventDefault(); const n = rows[Math.max(0, i - 1)] || rows[0]; if (n) select(n.id); }
    else if (k === "enter" && t.closest(".list, body") && narrowDetail()) { openDetail(); }
    else if (k === "r") C.runJob(st.sel);
    else if (k === "e") C.toggleJob(st.sel);
    else if (k === "s") C.openRescue(st.sel);
    else if (k === "n") C.openNewJob(st.scope || (C.job(st.sel) || {}).pluginId);
    else if (k === "/") { e.preventDefault(); $("#search").focus(); }
    else if (k === "delete") C.askDelete(st.sel);
  });

  C.unlockImmediate();
  login.hidden = true;
  app.hidden = false;
  renderAll();
})();
