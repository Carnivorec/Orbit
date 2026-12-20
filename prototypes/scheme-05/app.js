/* 方案 05：机架通道模块 + 实体开关 + 通道锁指示 */
(function () {
  "use strict";
  const C = window.OrbitCore;
  const { icon, esc, S } = C;
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  $$("[data-ic]").forEach((el) => { const [n, s] = el.dataset.ic.split(":"); el.insertAdjacentHTML("afterbegin", icon(n, Number(s) || 16)); });

  const st = { mode: "channels", group: "all", q: "" };
  const gate = $("#gate"), rack = $("#rack"), deck = $("#deck");
  const pad2 = (n) => String(n).padStart(2, "0");

  /* ---------------- 登录 ---------------- */
  const pkKey = $("#pkKey");
  pkKey.addEventListener("click", () => {
    if (pkKey.classList.contains("is-wait")) return;
    pkKey.classList.add("is-wait");
    $("#pkKeyText").textContent = "验证中";
    $("#gateSt").textContent = "正在等待通行密钥…";
    $("#gateLed").dataset.s = "running";
    C.passkeyLogin().then(() => {
      pkKey.classList.remove("is-wait");
      pkKey.classList.add("is-ok");
      $("#pkKeyText").textContent = "已验证";
      $("#gateSt").textContent = "认证通过";
      $("#gateLed").dataset.s = "ok";
      setTimeout(enter, 480);
    });
  });
  function resetGate() {
    pkKey.className = "bigkey";
    $("#pkKeyText").textContent = "通行密钥登录";
    $("#gateSt").textContent = "等待认证";
    $("#gateLed").dataset.s = "";
    $("#recBox").hidden = true;
    $("#recToggle").setAttribute("aria-expanded", "false");
    $("#recToggle .kled").classList.remove("is-on");
  }
  function enter() {
    C.transition(() => { gate.hidden = true; rack.hidden = false; renderMaster(); renderDeck(); });
  }
  $("#recToggle").addEventListener("click", (e) => {
    const box = $("#recBox");
    box.hidden = !box.hidden;
    e.currentTarget.setAttribute("aria-expanded", !box.hidden);
    e.currentTarget.querySelector(".kled").classList.toggle("is-on", !box.hidden);
    if (!box.hidden) $("#recInput").focus();
  });
  $("#recBox").addEventListener("submit", (e) => {
    e.preventDefault();
    const btn = $("#recBtn"), err = $("#recErr");
    btn.disabled = true;
    btn.textContent = "正在验证…";
    C.recoveryLogin($("#recInput").value).then((ok) => {
      btn.disabled = false;
      btn.textContent = "验证并进入";
      if (!ok) { err.hidden = false; err.textContent = "恢复码无效或已过期，请重新在服务器生成"; $("#gateSt").textContent = "恢复码无效"; return; }
      err.hidden = true;
      $("#recInput").value = "";
      $("#gateSt").textContent = "认证通过";
      enter();
    });
  });
  $("#lockBtn").addEventListener("click", () => {
    const sc = document.querySelector("dialog[open]");
    if (sc) sc.close();
    C.transition(() => { C.lock(); rack.hidden = true; gate.hidden = false; resetGate(); });
  });

  /* ---------------- 主控面板 ---------------- */
  const VU_N = 16;
  $("#vu").innerHTML = Array.from({ length: VU_N }, () => "<i></i>").join("");
  $("#beads").innerHTML = Array.from({ length: 6 }, () => '<i class="bead"></i>').join("");
  function renderMaster() {
    const q = S.queue;
    const a = q.active && C.job(q.active);
    $("#bigled").classList.toggle("is-on", !!a);
    $("#lockCount").textContent = `${a ? 1 : 0}/${q.max}`;
    const jobEl = $("#lockJob");
    jobEl.textContent = a ? a.name : "通道空闲";
    jobEl.classList.toggle("is-idle", !a);
    $("#lockLcd").disabled = !a;
    $("#lockLcd").dataset.id = a ? a.id : "";
    $("#lockLcd").setAttribute("aria-label", a ? `浏览器通道占用中：${a.name}，打开详情` : "浏览器通道空闲");
    $$("#beads .bead").forEach((b, i) => b.classList.toggle("is-on", i < q.queued.length));
    $("#qnames").textContent = q.queued.length ? `${q.queued.length} 个等待：${q.queued.map((id) => C.job(id).name).join("、")}` : "无排队";
    const used = S.host.usedMb + (a ? 410 : 0);
    const ratio = used / S.host.totalMb;
    $$("#vu i").forEach((el, i) => { el.classList.toggle("is-on", i < Math.round(ratio * VU_N)); el.classList.toggle("is-hi", i >= VU_N * 0.75); });
    $("#vuText").textContent = `内存 ${(used / 1024).toFixed(2)} / ${(S.host.totalMb / 1024).toFixed(2)} GB`;
    tick();
  }
  $("#lockLcd").addEventListener("click", (e) => { const id = e.currentTarget.dataset.id; if (id) openScope(id); });
  function tick() {
    $("#clock").textContent = C.hms();
    const a = S.queue.active && C.job(S.queue.active);
    $("#lockT").textContent = a && a.run ? `${((Date.now() - a.run.rec.t0) / 1000).toFixed(0)}s` : "";
    $$("[data-live]").forEach((el) => {
      const j = C.job(el.dataset.live);
      el.textContent = j && j.run ? (j.run.phase === "running" ? `${((Date.now() - j.run.rec.t0) / 1000).toFixed(1)}s` : "等待") : "";
    });
  }
  setInterval(tick, 1000);
  $$(".modes [data-mode]").forEach((b) => b.addEventListener("click", () => setMode(b.dataset.mode)));
  function setMode(m) {
    if (m === st.mode) return;
    C.transition(() => { st.mode = m; renderDeck(); });
  }

  /* ---------------- 面板区 ---------------- */
  const cache = {};
  function renderDeck() {
    $$(".modes [data-mode]").forEach((b) => b.setAttribute("aria-current", b.dataset.mode === st.mode ? "page" : "false"));
    if (!cache[st.mode]) cache[st.mode] = build(st.mode);
    deck.replaceChildren(cache[st.mode]);
    if (st.mode === "channels") syncChannels();
  }
  function build(m) {
    if (m === "channels") {
      const el = C.h(`<div class="deck" style="gap:14px">
        <div class="strip panel">
          <div class="banks" role="tablist" aria-label="按状态筛选"></div>
          <label class="lcdsearch lcd">${icon("search", 14)}<input id="q" placeholder="搜索通道 / 插件 / 代理" autocomplete="off" spellcheck="false" aria-label="搜索通道"></label>
          <button type="button" class="key key--orange" data-new>${icon("plus", 15)}新建通道</button>
        </div>
        <section class="channels" aria-label="任务通道"></section>
      </div>`);
      el.querySelector("#q").addEventListener("input", (e) => { st.q = e.target.value; syncChannels(); });
      el.addEventListener("click", (e) => {
        const b = e.target.closest("[data-g]");
        if (b) { st.group = b.dataset.g; syncChannels(); return; }
        if (e.target.closest("[data-new]")) { C.openNewJob(); return; }
        const k = e.target.closest("[data-k]");
        if (!k) return;
        const id = k.closest(".ch").dataset.id;
        if (k.dataset.k === "run") C.runJob(id);
        if (k.dataset.k === "rescue") C.openRescue(id);
        if (k.dataset.k === "detail") openScope(id);
      });
      el.addEventListener("change", (e) => {
        if (e.target.matches(".lever input")) C.toggleJob(e.target.closest(".ch").dataset.id, e.target.checked);
      });
      return el;
    }
    if (m === "plugins") {
      const el = C.h(`<section class="bezel" aria-label="插件代码"><div class="bezel__label"><b>插件代码</b><span class="eng">tasks/ · 保存即热加载</span></div><div class="scr wbscr"></div></section>`);
      el.querySelector(".scr").appendChild(C.workbench().el);
      return el;
    }
    const el = C.h(`<section class="panel setpanel"></section>`);
    el.appendChild(m === "proxies" ? C.proxyPool() : m === "notify" ? C.notifyCenter() : C.passkeyPanel());
    return el;
  }

  /* 通道模块 */
  function chSkeleton(j) {
    return C.h(`<article class="ch" data-id="${j.id}" style="view-transition-name:ch-${j.id.replace(/[^a-z0-9-]/gi, "")}">
      <div class="ch__top"><span class="led" data-f="led"></span><span class="ch__no" data-f="no"></span><span class="ch__eng" data-f="eng"></span></div>
      <div class="ch__id"><h3 class="ch__name" data-f="name"></h3><span class="ch__plugin" data-f="plugin"></span></div>
      <div class="ch__stat" data-f="stat"></div>
      <p class="ch__sum" data-f="sum"></p>
      <div class="ch__lcd lcd"><span><em>CRON</em><b data-f="cron"></b></span><span><em>NEXT</em><b data-f="next"></b></span></div>
      <div class="meter" data-f="meter"><span>耗时</span><span class="meter__segs">${"<i></i>".repeat(14)}</span><span class="meter__v" data-f="dur"></span></div>
      <div class="streak7"><span class="eng">近 7 次</span><span data-f="streak"></span></div>
      <dl class="ch__route"><div><dt>出口</dt><dd data-f="proxy"></dd></div><div><dt>推送</dt><dd data-f="policy"></dd></div></dl>
      <div class="ch__ctl">
        <label class="lever"><input type="checkbox" role="switch" aria-label="启用 ${esc(j.name)}"><span class="lever__slot"><span class="lever__bat"></span></span><span class="lever__lbl" data-f="lever"></span></label>
        <button type="button" class="key key--orange" data-k="run"></button>
      </div>
      <div class="ch__keys"><button type="button" class="key" data-k="rescue"><span class="kled"></span>会话急救</button><button type="button" class="key" data-k="detail">${icon("eye", 14)}监视</button></div>
    </article>`);
  }
  function paint(el, j, idx) {
    const s = C.displayStatus(j);
    const f = (k) => el.querySelector(`[data-f="${k}"]`);
    el.dataset.s = s;
    f("led").dataset.s = s;
    f("no").textContent = `CH ${pad2(idx + 1)}`;
    f("eng").textContent = j.needsBrowser ? j.engine : "http";
    f("eng").classList.toggle("is-br", j.needsBrowser);
    f("name").textContent = j.name;
    f("name").title = j.name;
    f("plugin").textContent = j.pluginName;
    f("stat").innerHTML = `<span data-s="${s}" style="color:var(--sc)">${C.STATUS[s]}</span>${j.run ? `<span class="o-mono" data-live="${j.id}" style="color:var(--text-3);font-weight:500"></span>` : ""}`;
    f("sum").textContent = j.summary;
    f("sum").className = `ch__sum ${s === "failed" ? "is-err" : s === "need_action" ? "is-warn" : ""}`;
    f("cron").textContent = j.cron;
    f("next").textContent = j.nextRunAt;
    const live = !!(j.run && j.run.phase === "running");
    f("meter").classList.toggle("is-live", live);
    const dur = j.lastDurationSec;
    const n = dur == null ? 0 : Math.max(1, Math.min(14, Math.ceil((dur / 60) * 14)));
    $$(".meter__segs i", el).forEach((seg, i) => { seg.className = !live && i < n ? `is-on${i >= 9 ? " is-hi" : ""}${i >= 12 ? " is-max" : ""}` : ""; });
    f("dur").innerHTML = live ? `<span data-live="${j.id}"></span>` : dur == null ? "—" : `${dur.toFixed(1)}s`;
    f("streak").innerHTML = j.streak7d.map((x) => `<i data-s="${x}" title="${C.STATUS[x] || "无记录"}"></i>`).join("");
    f("proxy").textContent = C.proxyLabel(j);
    f("policy").textContent = C.POLICY[j.notifyPolicy];
    const lever = el.querySelector(".lever input");
    if (lever.checked !== j.enabled) lever.checked = j.enabled;
    f("lever").textContent = j.enabled ? "启用" : "停用";
    const run = el.querySelector('[data-k="run"]');
    run.disabled = !!j.run || !j.enabled;
    run.innerHTML = j.run ? `${icon("refresh", 14)}${C.STATUS[j.run.phase]}` : `${icon("play", 14)}立即执行`;
    run.title = !j.enabled ? "通道已停用" : "";
    el.querySelector('[data-k="rescue"] .kled').classList.toggle("is-on", !!j.cooldown);
  }
  function syncChannels() {
    const root = cache.channels;
    if (!root || !root.isConnected) return;
    root.querySelector(".banks").innerHTML = C.GROUPS.map((g) => `<button type="button" role="tab" class="key" data-g="${g.id}" aria-selected="${st.group === g.id}" aria-pressed="${st.group === g.id}"><span class="kled"></span>${g.label}<b>${pad2(C.groupCount(g.id))}</b></button>`).join("");
    const grid = root.querySelector(".channels");
    const show = new Set(C.filterJobs({ group: st.group, q: st.q }).map((j) => j.id));
    const existing = new Map($$(".ch", grid).map((el) => [el.dataset.id, el]));
    existing.forEach((el, id) => { if (!C.job(id)) el.remove(); });
    S.jobs.forEach((j, i) => {
      let el = existing.get(j.id);
      if (!el) { el = chSkeleton(j); }
      grid.appendChild(el);
      paint(el, j, i);
      el.hidden = !show.has(j.id);
    });
    let empty = grid.querySelector(".chempty");
    if (!show.size) { if (!empty) grid.insertAdjacentHTML("beforeend", `<div class="chempty">没有符合条件的通道</div>`); }
    else if (empty) empty.remove();
    tick();
  }

  /* 监视器（详情） */
  let scopeId = null;
  function openScope(id) {
    const j = C.job(id);
    if (!j) return;
    scopeId = id;
    const d = C.dlg("scope", "o-dlg--scope");
    const idx = S.jobs.indexOf(j);
    d.innerHTML = `<header class="o-dlg__head"><span class="o-dlg__ic">${icon("activity", 18)}</span><div class="o-dlg__titles"><h2 class="o-dlg__title">CH ${pad2(idx + 1)} · ${esc(j.name)}</h2><p class="o-dlg__sub">执行记录、日志与调度设置</p></div><button type="button" class="o-iconbtn" data-close aria-label="关闭">${icon("close", 18)}</button></header><div class="o-dlg__body"><div class="scope__screen"></div></div>`;
    d.querySelector(".scope__screen").appendChild(C.jobDetail(id, { actions: "manage" }));
    if (!d.open) d.showModal();
    d.addEventListener("close", () => { scopeId = null; }, { once: true });
  }

  C.on((t, p) => {
    if (rack.hidden) return;
    if (t === "queue") renderMaster();
    if (t === "job" || t === "jobs") syncChannels();
    if (t === "job-deleted" && p === scopeId) { const d = document.querySelector("dialog.o-dlg--scope[open]"); if (d) d.close(); }
    if (t === "job-created") {
      st.group = "all"; st.q = "";
      if (st.mode !== "channels") setMode("channels");
      setTimeout(() => {
        const q = $("#q"); if (q) q.value = "";
        syncChannels();
        const el = $(`.ch[data-id="${p}"]`);
        if (el) { el.scrollIntoView({ block: "center", behavior: C.reduced() ? "auto" : "smooth" }); el.animate([{ boxShadow: "0 0 0 3px #ff5a1f" }, { boxShadow: "0 0 0 0 transparent" }], { duration: 1400 }); }
      }, 60);
    }
  });

  C.unlockImmediate();
  gate.hidden = true;
  rack.hidden = false;
  renderMaster();
  renderDeck();
})();
