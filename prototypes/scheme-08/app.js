/* 方案 08：可交互调度拓扑 + 浮层检查器 + 清单 / 纵向管线 */
(function () {
  "use strict";
  const C = window.OrbitCore;
  const { icon, esc, S } = C;
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  $$("[data-ic]").forEach((el) => { const [n, s] = el.dataset.ic.split(":"); el.insertAdjacentHTML("afterbegin", icon(n, Number(s) || 16)); });

  const st = { view: "topo", group: "all", q: "", insp: null, hover: null, paused: false };
  const sheet = $("#sheet"), app = $("#app");
  const pad2 = (n) => String(n).padStart(2, "0");

  /* ---------------- 登录 ---------------- */
  const pkBtn = $("#pkBtn");
  const pkIdle = pkBtn.innerHTML;
  setInterval(() => { $("#sheetClock").textContent = `${C.hms()} CST`; }, 1000);
  pkBtn.addEventListener("click", () => {
    if (sheet.classList.contains("is-wait")) return;
    sheet.classList.add("is-wait");
    pkBtn.disabled = true;
    pkBtn.innerHTML = `<span class="o-spin"></span><span>正在验证通行密钥…</span>`;
    $("#sheetState").textContent = "验证中";
    C.passkeyLogin().then(() => {
      sheet.classList.remove("is-wait");
      pkBtn.classList.add("is-ok");
      pkBtn.innerHTML = `${icon("checkCircle", 16)}<span>验证通过</span>`;
      $("#sheetState").textContent = "已验证";
      setTimeout(enter, 420);
    });
  });
  function enter() {
    C.transition(() => { sheet.hidden = true; app.hidden = false; renderAll(); });
    setTimeout(() => { pkBtn.disabled = false; pkBtn.className = "o-btn o-btn--primary o-btn--block sheet__btn"; pkBtn.innerHTML = pkIdle; $("#sheetState").textContent = "等待验证"; }, 600);
  }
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
    btn.innerHTML = `<span class="o-spin"></span>`;
    C.recoveryLogin($("#recInput").value).then((ok) => {
      btn.disabled = false;
      btn.textContent = "验证";
      if (!ok) { err.hidden = false; err.textContent = "恢复码无效或已过期，请重新在服务器生成"; return; }
      err.hidden = true;
      $("#recInput").value = "";
      enter();
    });
  });
  $("#lockBtn").addEventListener("click", () => {
    closeInsp();
    C.transition(() => { C.lock(); app.hidden = true; sheet.hidden = false; $("#recBox").hidden = true; $("#recToggle").setAttribute("aria-expanded", "false"); });
  });

  /* ---------------- 顶栏 ---------------- */
  function renderFilters() {
    $("#filters").innerHTML = C.GROUPS.map((g) => {
      const n = C.groupCount(g.id);
      return `<button type="button" class="chip ${g.id === "attention" && n ? "is-hot" : ""}" data-g="${g.id}" aria-pressed="${st.group === g.id}">${g.label}<b>${n}</b></button>`;
    }).join("");
  }
  $("#filters").addEventListener("click", (e) => { const b = e.target.closest("[data-g]"); if (!b) return; st.group = b.dataset.g; renderFilters(); applyFilter(); renderLedger(); });
  $("#q").addEventListener("input", (e) => { st.q = e.target.value; applyFilter(); renderLedger(); });
  $$(".vswitch [data-view]").forEach((b) => b.addEventListener("click", () => {
    if (st.view === b.dataset.view) return;
    C.transition(() => {
      st.view = b.dataset.view;
      $$(".vswitch [data-view]").forEach((x) => x.setAttribute("aria-pressed", x === b));
      $("#canvas").hidden = st.view !== "topo";
      $("#ledger").hidden = st.view !== "list";
      if (st.view === "list") renderLedger(); else requestAnimationFrame(drawWires);
    });
  }));
  function renderQmini() {
    const a = S.queue.active && C.job(S.queue.active);
    const q = $("#qmini");
    q.classList.toggle("is-busy", !!a);
    $("#qminiText").innerHTML = `<span class="lbl">浏览器 </span>${a ? 1 : 0}/1${S.queue.queued.length ? ` <em><span class="lbl">排队 </span>+${S.queue.queued.length}</em>` : ""}`;
  }
  $("#qmini").addEventListener("click", () => openInsp("ch:browser"));
  $("#keysBtn").addEventListener("click", () => openInsp("keys"));
  $("#animToggle").addEventListener("click", (e) => {
    st.paused = !st.paused;
    $("#wires").classList.toggle("is-paused", st.paused);
    e.currentTarget.setAttribute("aria-pressed", st.paused);
    e.currentTarget.innerHTML = `${icon(st.paused ? "play" : "pause", 12)}<span>${st.paused ? "恢复连线流动" : "暂停连线流动"}</span>`;
  });

  /* ---------------- 拓扑 ---------------- */
  const COLS = [
    { k: "a", code: "A", title: "出口代理" },
    { k: "b", code: "B", title: "执行通道" },
    { k: "c", code: "C", title: "插件模板" },
    { k: "d", code: "D", title: "任务实例" },
    { k: "e", code: "E", title: "通知策略" },
    { k: "f", code: "F", title: "推送渠道" },
  ];
  let nodeJobs = new Map();
  let segs = [];
  const chainOf = (j) => {
    const c = [`px:${C.proxyOf(j).id}`, `ch:${j.needsBrowser ? "browser" : "http"}`, `pl:${j.pluginId}`, `jb:${j.id}`, `po:${j.notifyPolicy}`];
    if (j.notifyPolicy !== "silent") c.push("out:push");
    return c;
  };
  function computeGraph() {
    nodeJobs = new Map();
    const segMap = new Map();
    S.jobs.forEach((j) => {
      const c = chainOf(j);
      c.forEach((n) => { if (!nodeJobs.has(n)) nodeJobs.set(n, new Set()); nodeJobs.get(n).add(j.id); });
      for (let i = 0; i < c.length - 1; i++) {
        const key = `${c[i]}>${c[i + 1]}`;
        if (!segMap.has(key)) segMap.set(key, { from: c[i], to: c[i + 1], jobs: [] });
        segMap.get(key).jobs.push(j.id);
      }
    });
    segs = [...segMap.values()];
  }
  function nodeHTML() {
    const cols = {};
    cols.a = S.proxies.map((p, i) => {
      const n = (nodeJobs.get(`px:${p.id}`) || new Set()).size;
      return `<button type="button" class="node" data-node="px:${p.id}"><div class="node__top"><span class="node__title">${esc(p.name)}</span><span class="idx">A-${pad2(i + 1)}</span></div>
        <div class="node__row"><span class="mono">${p.status === "testing" ? "检测中…" : p.status === "error" ? "连接失败" : p.lastExitIp ? `${p.lastLatencyMs} ms · ${esc(p.lastLocation)}` : "尚未检测"}</span>${p.isDefault ? `<span class="tagx tagx--accent">默认</span>` : `<span class="tagx">${p.protocol === "direct" ? "直连" : p.protocol}</span>`}</div>
        <div class="node__sub">${n} 个实例${p.lastExitIp ? ` · ${p.lastExitIp}` : ""}</div></button>`;
    }).join("") + `<button type="button" class="node node--add" data-add="proxy">${icon("plus", 14)}新增代理</button>`;
    const a = S.queue.active && C.job(S.queue.active);
    const httpRunning = S.jobs.filter((j) => !j.needsBrowser && j.run).length;
    cols.b = `<button type="button" class="node node--mutex" data-node="ch:browser"><div class="node__top"><span class="node__title">浏览器互斥队列</span><span class="idx">B-01</span></div>
        <div class="node__row"><span>并发上限 ${S.queue.max}</span><span class="mono">${a ? 1 : 0}/${S.queue.max}</span></div>
        <div class="slot ${a ? "is-busy" : ""}">${a ? `<span class="o-spin"></span><span>${esc(a.name)}</span><span class="mono" data-elapsed="${a.id}"></span>` : `${icon("cpu", 13)}<span>槽位空闲</span>`}</div>
        <div class="qlist">${S.queue.queued.length ? S.queue.queued.map((id, i) => `<div><b>Q${i + 1}</b><span>${esc(C.job(id).name)}</span></div>`).join("") : `<div><span style="color:var(--text-3)">无排队任务</span></div>`}</div></button>
      <button type="button" class="node" data-node="ch:http"><div class="node__top"><span class="node__title">纯 HTTP 通道</span><span class="idx">B-02</span></div>
        <div class="node__row"><span>不限并发 · 不占浏览器</span><span class="mono">${httpRunning} 执行中</span></div>
        <div class="node__sub">${(nodeJobs.get("ch:http") || new Set()).size} 个实例</div></button>`;
    cols.c = S.plugins.map((p, i) => `<button type="button" class="node" data-node="pl:${p.id}"><div class="node__top"><span class="node__title">${esc(p.name)}</span><span class="idx">C-${pad2(i + 1)}</span></div>
        <div class="node__row"><span class="mono">${p.id}</span><span class="mono">v${p.version}</span></div>
        <div class="node__sub">${p.needsBrowser ? C.ENGINE[p.defaultEngine] : "纯 HTTP"} · ${(nodeJobs.get(`pl:${p.id}`) || new Set()).size} 个实例${C.isDirty(p) ? " · 有未生效修改" : ""}</div></button>`).join("") + `<button type="button" class="node node--add" data-add="plugin">${icon("plus", 14)}新建插件</button>`;
    cols.d = S.jobs.map((j, i) => {
      const s = C.displayStatus(j);
      return `<button type="button" class="node node--job" data-node="jb:${j.id}" data-s="${s}"><div class="node__top"><i class="ndot" data-s="${s}"></i><span class="node__title">${esc(j.name)}</span><span class="idx">D-${pad2(i + 1)}</span></div>
        <div class="node__row"><span style="color:var(--sc)" data-s="${s}">${C.STATUS[s]}${j.run && j.run.phase === "running" ? ` · <span class="mono" data-elapsed="${j.id}"></span>` : ""}</span><span class="mono">${j.lastDurationSec != null ? j.lastDurationSec.toFixed(1) + "s" : "—"}</span></div>
        <div class="node__row"><span class="mono">${esc(j.cron)}</span><span class="nstreak">${j.streak7d.map((x) => `<i data-s="${x}"></i>`).join("")}</span></div></button>`;
    }).join("") + `<button type="button" class="node node--add" data-add="job">${icon("plus", 14)}新建实例</button>`;
    cols.e = C.POLICY_ORDER.map((k, i) => `<button type="button" class="node" data-node="po:${k}"><div class="node__top"><span class="node__title">${C.POLICY[k]}</span><span class="idx">E-${pad2(i + 1)}</span></div><div class="node__sub">${(nodeJobs.get(`po:${k}`) || new Set()).size} 个实例${k === "silent" ? " · 不推送" : ""}</div></button>`).join("");
    const n = S.notify;
    cols.f = `<button type="button" class="node" data-node="out:push"><div class="node__top"><span class="node__title">Telegram / Webhook</span><span class="idx">F-01</span></div>
      <div class="node__row"><span>Telegram</span><span class="tagx ${n.telegram.enabled ? "tagx--accent" : ""}">${n.telegram.enabled ? "开" : "关"}</span></div>
      <div class="node__row"><span>Webhook</span><span class="tagx ${n.webhook.enabled ? "tagx--accent" : ""}">${n.webhook.enabled ? "开" : "关"}</span></div>
      <div class="node__row"><span>每日晨报</span><span class="mono">${n.dailyDigest.enabled ? n.dailyDigest.time : "关"}</span></div></button>`;
    return COLS.map((c) => `<div class="col col--${c.k}"><div class="col__head"><b>${c.code}</b><span>${c.title}</span><em>${c.k === "a" ? S.proxies.length : c.k === "c" ? S.plugins.length : c.k === "d" ? S.jobs.length : ""}</em></div><div class="col__nodes">${cols[c.k]}</div></div>`).join("");
  }
  function renderTopo() {
    computeGraph();
    const topo = $("#topo");
    const svg = $("#wires");
    $$(".col", topo).forEach((c) => c.remove());
    topo.insertAdjacentHTML("beforeend", nodeHTML());
    if (st.insp) { const sel = topo.querySelector(`[data-node="${st.insp}"]`); if (sel) sel.classList.add("is-sel"); }
    applyFilter();
    requestAnimationFrame(drawWires);
    renderTitleblock();
    tick();
    void svg;
  }
  function drawWires() {
    const topo = $("#topo"), svg = $("#wires");
    if (!topo || $("#canvas").hidden || getComputedStyle(svg).display === "none") return;
    const box = topo.getBoundingClientRect();
    svg.setAttribute("viewBox", `0 0 ${box.width} ${box.height}`);
    const pos = (id) => { const el = topo.querySelector(`[data-node="${id}"]`); return el ? el.getBoundingClientRect() : null; };
    svg.innerHTML = segs.map((s, i) => {
      const a = pos(s.from), b = pos(s.to);
      if (!a || !b) return "";
      const x1 = a.right - box.left, y1 = a.top + a.height / 2 - box.top, x2 = b.left - box.left, y2 = b.top + b.height / 2 - box.top;
      const dx = Math.max(24, (x2 - x1) * 0.5);
      const states = s.jobs.map((id) => C.displayStatus(C.job(id)));
      let cls = "wire";
      if (states.includes("running")) cls += " is-run";
      else if (s.to.startsWith("jb:") || s.from.startsWith("jb:")) {
        if (states.every((x) => x === "disabled")) cls += " is-off";
        else if (states.includes("failed")) cls += " is-err";
        else if (states.includes("need_action")) cls += " is-warn";
      }
      return `<path class="${cls}" data-seg="${i}" d="M${x1.toFixed(1)} ${y1.toFixed(1)} C${(x1 + dx).toFixed(1)} ${y1.toFixed(1)}, ${(x2 - dx).toFixed(1)} ${y2.toFixed(1)}, ${x2.toFixed(1)} ${y2.toFixed(1)}"/>`;
    }).join("");
    applyHighlight();
  }
  function focusJobs() {
    const key = st.hover || st.insp;
    if (!key) return null;
    if (nodeJobs.has(key)) return nodeJobs.get(key);
    return null;
  }
  function applyHighlight() {
    const set = focusJobs();
    $$("#topo [data-node]").forEach((n) => {
      const js = nodeJobs.get(n.dataset.node);
      const hit = set && js && [...js].some((x) => set.has(x));
      n.classList.toggle("is-hot", !!(set && hit && n.dataset.node !== st.insp));
      n.classList.toggle("is-dim", !!(set && !hit && n.dataset.node !== (st.hover || st.insp)));
    });
    $$("#wires .wire").forEach((p) => {
      const s = segs[Number(p.dataset.seg)];
      const hit = set && s.jobs.some((x) => set.has(x));
      p.classList.toggle("is-hot", !!hit);
      p.classList.toggle("is-dim", !!(set && !hit));
    });
  }
  function applyFilter() {
    const show = new Set(C.filterJobs({ group: st.group, q: st.q }).map((j) => j.id));
    const active = st.group !== "all" || st.q.trim();
    $$("#topo [data-node^='jb:']").forEach((n) => n.classList.toggle("is-filtered", !!(active && !show.has(n.dataset.node.slice(3)))));
  }
  function renderTitleblock() {
    const a = S.queue.active && C.job(S.queue.active);
    $("#titleblock").innerHTML = `<div><span>节点</span><b>${$$("#topo [data-node]").length}</b></div><div><span>连线</span><b>${segs.length}</b></div><div><span>浏览器槽位</span><b>${a ? "占用" : "空闲"} · 排队 ${S.queue.queued.length}</b></div><div><span>版本 ${esc(C.M.meta.version)}</span><b id="tbClock">${C.hms()} CST</b></div>`;
  }
  function tick() {
    const c = $("#tbClock"); if (c) c.textContent = `${C.hms()} CST`;
    $$("[data-elapsed]").forEach((el) => { const j = C.job(el.dataset.elapsed); el.textContent = j && j.run ? `${((Date.now() - j.run.rec.t0) / 1000).toFixed(0)}s` : ""; });
  }
  setInterval(tick, 1000);
  const topoEl = $("#topo");
  topoEl.addEventListener("pointerover", (e) => {
    const n = e.target.closest("[data-node]");
    const key = n ? n.dataset.node : null;
    if (key === st.hover) return;
    st.hover = key;
    applyHighlight();
  });
  topoEl.addEventListener("pointerleave", () => { st.hover = null; applyHighlight(); });
  topoEl.addEventListener("focusin", (e) => { const n = e.target.closest("[data-node]"); if (n) { st.hover = n.dataset.node; applyHighlight(); } });
  topoEl.addEventListener("focusout", () => { st.hover = null; applyHighlight(); });
  topoEl.addEventListener("click", (e) => {
    const add = e.target.closest("[data-add]");
    if (add) {
      if (add.dataset.add === "proxy") C.openProxyEdit(null);
      if (add.dataset.add === "plugin") C.openNewPlugin();
      if (add.dataset.add === "job") C.openNewJob(st.insp && st.insp.startsWith("pl:") ? st.insp.slice(3) : undefined);
      return;
    }
    const n = e.target.closest("[data-node]");
    if (n) openInsp(n.dataset.node);
  });
  new ResizeObserver(() => requestAnimationFrame(drawWires)).observe(topoEl);

  /* ---------------- 清单 ---------------- */
  function renderLedger() {
    if (st.view !== "list") return;
    const rows = C.filterJobs({ group: st.group, q: st.q });
    const sel = st.insp && st.insp.startsWith("jb:") ? st.insp.slice(3) : null;
    $("#ledger").innerHTML = `<table><thead><tr><th>状态</th><th>实例</th><th>插件</th><th>出口 → 通道</th><th>周期 · 下次</th><th>通知</th><th>耗时</th></tr></thead><tbody>${rows.map((j) => {
      const s = C.displayStatus(j);
      return `<tr class="lrow ${sel === j.id ? "is-sel" : ""}" data-id="${j.id}" tabindex="0"><td class="c-stat"><span class="lstat" data-s="${s}"><i class="ndot" data-s="${s}"></i>${C.STATUS[s]}</span></td>
        <td class="name">${esc(j.name)}<span class="lsum">${esc(j.summary)}</span></td>
        <td class="c-plug">${esc(j.pluginName)}</td>
        <td class="c-route">${esc(C.proxyLabel(j))} → ${j.needsBrowser ? "浏览器队列" : "纯 HTTP"}</td>
        <td class="c-sched"><span class="mono">${esc(j.cron)}</span> · ${esc(j.nextRunAt)}</td>
        <td class="c-pol">${C.POLICY[j.notifyPolicy]}</td>
        <td class="c-ch mono">${j.run && j.run.phase === "running" ? `<span data-elapsed="${j.id}"></span>` : j.lastDurationSec != null ? j.lastDurationSec.toFixed(1) + "s" : "—"}</td></tr>`;
    }).join("")}</tbody></table>${rows.length ? "" : `<div class="ledger__empty">没有符合条件的实例</div>`}`;
    tick();
  }
  $("#ledger").addEventListener("click", (e) => { const r = e.target.closest("[data-id]"); if (r) openInsp(`jb:${r.dataset.id}`); });
  $("#ledger").addEventListener("keydown", (e) => { if (e.key === "Enter") { const r = e.target.closest("[data-id]"); if (r) openInsp(`jb:${r.dataset.id}`); } });

  /* ---------------- 检查器 ---------------- */
  const insp = $("#insp");
  function idxOf(key) {
    const n = $(`#topo [data-node="${key}"] .idx`);
    return n ? n.textContent : "";
  }
  function openInsp(key) {
    st.insp = key;
    const body = $("#inspBody");
    const [type, id] = key.split(/:(.+)/);
    body.innerHTML = "";
    let kind = "";
    if (type === "jb") { const j = C.job(id); if (!j) return closeInsp(); kind = "任务实例"; body.appendChild(C.jobDetail(id, { actions: "all" })); }
    else if (type === "px") { kind = "出口代理"; body.appendChild(proxyPanel(id)); }
    else if (type === "ch") { kind = "执行通道"; body.appendChild(channelPanel(id)); }
    else if (type === "pl") { kind = "插件模板"; body.appendChild(pluginPanel(id)); }
    else if (type === "po") { kind = "通知策略"; body.appendChild(policyPanel(id)); }
    else if (type === "out") { kind = "推送渠道"; const w = C.h(`<div class="ipanel"><div><h2>推送渠道</h2><p class="ipanel__sub">实例按自己的通知策略决定何时推送，这里配置推送到哪里。</p></div></div>`); w.appendChild(C.notifyCenter()); body.appendChild(w); }
    else if (type === "keys") { kind = "安全"; const w = C.h(`<div class="ipanel"><div><h2>通行密钥</h2><p class="ipanel__sub">仅支持通行密钥登录。新设备需在服务器上生成一次性绑定链接。</p></div></div>`); w.appendChild(C.passkeyPanel()); body.appendChild(w); }
    $("#inspIdx").textContent = idxOf(key) || (type === "keys" ? "SEC" : "");
    $("#inspKind").textContent = kind;
    insp.classList.add("is-open");
    app.classList.add("has-insp");
    insp.setAttribute("aria-hidden", "false");
    body.scrollTop = 0;
    $$("#topo .is-sel").forEach((n) => n.classList.remove("is-sel"));
    const sel = $(`#topo [data-node="${key}"]`);
    if (sel) sel.classList.add("is-sel");
    applyHighlight();
    renderLedger();
  }
  function closeInsp() {
    st.insp = null;
    insp.classList.remove("is-open");
    app.classList.remove("has-insp");
    insp.setAttribute("aria-hidden", "true");
    $$("#topo .is-sel").forEach((n) => n.classList.remove("is-sel"));
    applyHighlight();
    renderLedger();
  }
  $("#inspClose").addEventListener("click", closeInsp);
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !document.querySelector("dialog[open]") && st.insp) closeInsp(); });
  const jobList = (ids, title) => `<div class="ilist"><span class="ilist__t">${title}</span>${ids.length ? ids.map((id) => { const j = C.job(id); const s = C.displayStatus(j); return `<button type="button" class="ijob" data-open="jb:${j.id}"><i class="ndot" data-s="${s}"></i><span>${esc(j.name)}</span><small>${C.STATUS[s]}</small></button>`; }).join("") : `<p class="o-empty">暂无</p>`}</div>`;
  insp.addEventListener("click", (e) => { const o = e.target.closest("[data-open]"); if (o) openInsp(o.dataset.open); });

  function proxyPanel(id) {
    const el = C.h(`<div class="ipanel"></div>`);
    const render = () => {
      const p = C.proxy(id);
      if (!p) { closeInsp(); return; }
      const users = C.proxyUsers(id).map((j) => j.id);
      el.innerHTML = `<div><h2>${esc(p.name)}</h2><p class="ipanel__sub">${p.isDefault ? "全局默认出口，未指定代理的实例走这里。" : "命名出口，实例可按名称选择。"}</p></div>
        <dl class="ifacts"><div><dt>协议</dt><dd>${p.protocol === "direct" ? "直连" : p.protocol.toUpperCase()}</dd></div><div><dt>地址</dt><dd class="mono">${p.url ? esc(p.url.replace(/\/\/([^:@/]+):[^@/]+@/, "//$1:***@")) : "不经过代理"}</dd></div>
        <div><dt>延迟</dt><dd class="mono">${p.status === "testing" ? "检测中…" : p.status === "error" ? "连接失败" : p.lastLatencyMs ? p.lastLatencyMs + " ms" : "—"}</dd></div><div><dt>出口 IP</dt><dd class="mono">${esc(p.lastExitIp || "—")}</dd></div>
        <div><dt>归属地</dt><dd>${esc(p.lastLocation)}</dd></div><div><dt>上次检测</dt><dd>${esc(p.lastChecked)}</dd></div></dl>
        <div class="ipanel__acts"><button type="button" class="o-btn o-btn--primary" data-x="test" ${p.status === "testing" ? "disabled" : ""}>${icon("activity", 15)}测速与出口 IP</button>
          ${p.isDefault ? "" : `<button type="button" class="o-btn" data-x="default">设为默认</button>`}
          ${p.builtin ? "" : `<button type="button" class="o-btn" data-x="edit">${icon("sliders", 15)}编辑</button><button type="button" class="o-btn o-btn--ghost o-btn--danger-text" data-x="del">${icon("trash", 15)}删除</button>`}</div>
        ${jobList(users, `使用此出口的实例 · ${users.length}`)}`;
    };
    el.addEventListener("click", (e) => {
      const x = e.target.closest("[data-x]");
      if (!x) return;
      const p = C.proxy(id);
      if (x.dataset.x === "test") C.testProxy(id);
      if (x.dataset.x === "default") C.setDefaultProxy(id);
      if (x.dataset.x === "edit") C.openProxyEdit(id);
      if (x.dataset.x === "del") {
        const n = S.jobs.filter((j) => j.proxyId === id).length;
        C.confirm({ title: `删除代理「${p.name}」？`, body: n ? `有 ${n} 个实例正在使用，删除后将改为跟随全局默认出口。` : "没有实例使用这个代理。", ok: "删除代理", danger: true }).then((ok) => { if (ok) { C.deleteProxy(id); closeInsp(); } });
      }
    });
    C.bind(el, (t) => { if (t === "proxies" || t === "jobs") render(); });
    render();
    return el;
  }
  function channelPanel(id) {
    const el = C.h(`<div class="ipanel"></div>`);
    const render = () => {
      if (id === "browser") {
        const a = S.queue.active && C.job(S.queue.active);
        el.innerHTML = `<div><h2>浏览器互斥队列</h2><p class="ipanel__sub">同一时间只运行 1 个浏览器任务，避免小内存主机被挤爆；其余浏览器任务按顺序排队，纯 HTTP 任务不受影响。</p></div>
          <dl class="ifacts"><div><dt>并发上限</dt><dd class="mono">${S.queue.max}</dd></div><div><dt>当前占用</dt><dd>${a ? esc(a.name) : "空闲"}</dd></div><div><dt>引擎</dt><dd>${a ? C.ENGINE[a.engine] : "—"}</dd></div><div><dt>已运行</dt><dd class="mono">${a ? `<span data-elapsed="${a.id}"></span>` : "—"}</dd></div></dl>
          ${jobList(a ? [a.id] : [], "执行中")}
          ${jobList(S.queue.queued.slice(), `排队中 · ${S.queue.queued.length}`)}
          ${jobList(S.jobs.filter((j) => j.needsBrowser && !j.run).map((j) => j.id), "其他浏览器实例")}`;
      } else {
        el.innerHTML = `<div><h2>纯 HTTP 通道</h2><p class="ipanel__sub">不启动浏览器，直接并发执行，几乎不占内存。</p></div>
          ${jobList(S.jobs.filter((j) => !j.needsBrowser).map((j) => j.id), "走此通道的实例")}`;
      }
      tick();
    };
    C.bind(el, (t) => { if (t === "queue" || t === "jobs" || t === "job") render(); });
    render();
    return el;
  }
  function pluginPanel(id) {
    const el = C.h(`<div class="ipanel"></div>`);
    const render = () => {
      const p = C.plugin(id);
      if (!p) { closeInsp(); return; }
      el.innerHTML = `<div><h2>${esc(p.name)}</h2><p class="ipanel__sub">${esc(p.description)}</p></div>
        <dl class="ifacts"><div><dt>插件 ID</dt><dd class="mono">${p.id}</dd></div><div><dt>版本</dt><dd class="mono">v${p.version}</dd></div><div><dt>运行方式</dt><dd>${p.needsBrowser ? `浏览器 · ${C.ENGINE[p.defaultEngine]}` : "纯 HTTP"}</dd></div><div><dt>默认周期</dt><dd class="mono">${p.defaultCron}</dd></div><div><dt>文件</dt><dd class="mono">${Object.keys(p.files).join(" · ")}</dd></div><div><dt>已加载</dt><dd class="mono">${p.loadedAt}</dd></div></dl>
        <div class="ipanel__acts"><button type="button" class="o-btn o-btn--primary" data-x="code">${icon("code", 15)}编辑插件代码</button></div>
        ${jobList(S.jobs.filter((j) => j.pluginId === id).map((j) => j.id), "使用此插件的实例")}`;
    };
    el.addEventListener("click", (e) => { if (e.target.closest('[data-x="code"]')) openWorkbench(id); });
    C.bind(el, (t) => { if (t === "plugins" || t === "jobs" || t === "plugin") render(); });
    render();
    return el;
  }
  const POLICY_DESC = { on_fail: "执行失败或需要人工介入时才推送，日常成功不打扰。", on_success: "只在执行成功时推送。", always: "每次执行结束都推送结果。", silent: "从不推送，结果只记录在面板里。" };
  function policyPanel(k) {
    const el = C.h(`<div class="ipanel"></div>`);
    const render = () => {
      el.innerHTML = `<div><h2>${C.POLICY[k]}</h2><p class="ipanel__sub">${POLICY_DESC[k]}在实例里可随时切换策略。</p></div>${jobList(S.jobs.filter((j) => j.notifyPolicy === k).map((j) => j.id), "采用此策略的实例")}`;
    };
    C.bind(el, (t) => { if (t === "jobs") render(); });
    render();
    return el;
  }

  /* 插件代码工作台（全屏图框） */
  let wb = null;
  function openWorkbench(pid) {
    const d = C.dlg("wb", "o-dlg--wb");
    if (!wb) {
      d.innerHTML = `<header class="o-dlg__head"><span class="o-dlg__ic">${icon("code", 18)}</span><div class="o-dlg__titles"><h2 class="o-dlg__title">插件代码</h2><p class="o-dlg__sub">tasks/ 目录 · 校验通过后热重载，不影响正在运行的任务</p></div><button type="button" class="o-iconbtn" data-close aria-label="关闭">${icon("close", 18)}</button></header><div class="o-dlg__body"></div>`;
      wb = C.workbench({ initial: pid });
      d.querySelector(".o-dlg__body").appendChild(wb.el);
    } else if (pid && C.plugin(pid)) wb.open(pid);
    if (!d.open) d.showModal();
  }

  /* ---------------- 事件 ---------------- */
  function renderAll() { renderFilters(); renderQmini(); renderTopo(); renderLedger(); }
  C.on((t, p) => {
    if (app.hidden) return;
    if (["jobs", "job", "queue", "proxies", "plugins", "notify"].includes(t)) {
      renderFilters();
      renderQmini();
      renderTopo();
      renderLedger();
      if (st.insp && !$(`#topo [data-node="${st.insp}"]`) && !["keys"].includes(st.insp.split(":")[0])) {
        const [type] = st.insp.split(":");
        if (type === "jb" || type === "px" || type === "pl") closeInsp();
      }
    }
    if (t === "job-created") { st.group = "all"; st.q = ""; $("#q").value = ""; renderFilters(); applyFilter(); openInsp(`jb:${p}`); const n = $(`#topo [data-node="jb:${p}"]`); if (n) n.scrollIntoView({ block: "center", behavior: C.reduced() ? "auto" : "smooth" }); }
    if (t === "plugin-created") openWorkbench(p);
  });

  C.unlockImmediate();
  sheet.hidden = true;
  app.hidden = false;
  renderAll();
})();
