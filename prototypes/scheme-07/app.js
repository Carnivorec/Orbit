(function () {
  "use strict";

  const RAW = window.ORBIT_MOCK;
  const ICONS = window.ORBIT_ICONS;
  if (!RAW || !ICONS) {
    console.error("Orbit shared mock-data.js or icons.js missing.");
    return;
  }

  /* ========================================================================
     1. Application State
     ======================================================================== */

  const state = {
    view: "overview", // overview | plugins | settings | gate
    clockDate: parseServerTime(RAW.meta.serverTime),
    meta: clone(RAW.meta),
    notifyPolicyLabels: clone(RAW.notifyPolicyLabels),
    statusLabels: clone(RAW.statusLabels),
    proxies: clone(RAW.proxies),
    notifications: clone(RAW.notifications),
    passkeys: clone(RAW.passkeys),
    plugins: clone(RAW.plugins).map((p) => ({ ...p, custom: false })),
    jobs: clone(RAW.jobs),
    qrSvg: RAW.qrSvg,
    failShotSvg: RAW.failShotSvg,
    puzzleShotSvg: RAW.puzzleShotSvg,

    // UI Filters & Selections
    filterStatus: "all", // all | attention | running | ok | disabled
    filterEngine: "all", // all | browser | http
    searchQuery: "",
    activeDrawerJobId: null,
    activeRescueJobId: null,
    activeRescueTab: "qr",
    qrCountdown: 120,
    qrBusy: false,

    // Plugin Workbench State
    selectedPluginId: RAW.plugins[0].id,
    selectedFileName: Object.keys(RAW.plugins[0].files)[0],
    editorErrorLine: null,

    // Runtime Engine State
    activeBrowserRun: {
      jobId: RAW.meta.browserQueue.activeJobId,
      elapsed: 12,
      targetDuration: 17,
      stepIdx: 0,
    },
    httpRunningIds: new Set(),
    pendingConfirmFn: null,
    lastCliToken: null,
  };

  /* ========================================================================
     2. Utility Helpers
     ======================================================================== */

  function clone(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  function escapeHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function pad2(n) {
    return String(n).padStart(2, "0");
  }

  function parseServerTime(str) {
    const m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(str);
    if (!m) return new Date(2026, 11, 20, 15, 40, 18);
    return new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
  }

  function formatFullTime(d) {
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
  }

  function formatShortTime(d) {
    return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
  }

  function formatDateMinute(d) {
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  }

  function icon(name, size = 16) {
    return ICONS[name] ? ICONS[name](size) : "";
  }

  function hydrateIcons(root = document) {
    root.querySelectorAll("[data-icon]").forEach((el) => {
      const name = el.getAttribute("data-icon");
      const size = Number(el.getAttribute("data-size") || 16);
      el.innerHTML = icon(name, size);
    });
  }

  function getProxyById(id) {
    return state.proxies.find((p) => p.id === id) || state.proxies[0];
  }

  function getDefaultProxy() {
    return state.proxies.find((p) => p.isDefault) || state.proxies[0];
  }

  function getJobById(id) {
    return state.jobs.find((j) => j.id === id);
  }

  function getPluginById(id) {
    return state.plugins.find((p) => p.id === id);
  }

  function showToast(message, tone = "info") {
    const stack = document.getElementById("toast-stack");
    if (!stack) return;
    const item = document.createElement("div");
    item.className = `toast-item ${tone === "ok" ? "t-ok" : tone === "err" ? "t-err" : ""}`;
    const ic = tone === "ok" ? "checkCircle" : tone === "err" ? "alert" : "activity";
    item.innerHTML = `${icon(ic, 15)}<span>${escapeHtml(message)}</span>`;
    stack.appendChild(item);
    setTimeout(() => {
      item.style.opacity = "0";
      item.style.transition = "opacity 180ms ease";
      setTimeout(() => item.remove(), 200);
    }, 3200);
  }

  /* ========================================================================
     3. Native <dialog> Top-Layer Management & Fallbacks (Modern Web Guidance)
     ======================================================================== */

  let supportsDisplayTransition;
  function canTransitionDisplay() {
    if (supportsDisplayTransition !== undefined) return supportsDisplayTransition;
    if (!window.CSS?.supports?.("transition-behavior", "allow-discrete") || !document.body) {
      return false;
    }
    const probe = document.createElement("div");
    probe.style.cssText = "transition: display 1s allow-discrete !important; display: block;";
    document.body.appendChild(probe);
    getComputedStyle(probe).display;
    probe.style.display = "none";
    supportsDisplayTransition = getComputedStyle(probe).display === "block";
    probe.remove();
    return supportsDisplayTransition;
  }

  function supportsTopLayerExit() {
    return Boolean(window.CSS?.supports?.("overlay", "auto") && canTransitionDisplay());
  }

  function openDialog(idOrEl) {
    const dlg = typeof idOrEl === "string" ? document.getElementById(idOrEl) : idOrEl;
    if (!dlg || dlg.open) return;
    dlg.removeAttribute("data-closing");
    dlg.showModal();
  }

  async function closeDialog(idOrEl) {
    const dlg = typeof idOrEl === "string" ? document.getElementById(idOrEl) : idOrEl;
    if (!dlg || !dlg.open) return;
    if (!supportsTopLayerExit()) {
      dlg.setAttribute("data-closing", "");
      const animations = dlg.getAnimations({ subtree: true });
      if (animations.length > 0) {
        await Promise.race([
          Promise.allSettled(animations.map((a) => a.finished)),
          new Promise((r) => setTimeout(r, 400)),
        ]);
      }
      if (!dlg.hasAttribute("data-closing")) return;
      dlg.removeAttribute("data-closing");
    }
    dlg.close();
  }

  function initDialogBehaviors() {
    const hasClosedBy = "closedBy" in HTMLDialogElement.prototype;
    document.querySelectorAll("dialog").forEach((dlg) => {
      // Top-layer exit fallback for Esc / cancel events
      dlg.addEventListener("cancel", (event) => {
        if (!supportsTopLayerExit()) {
          event.preventDefault();
          closeDialog(dlg);
        }
      });

      // Fallback light-dismiss for browsers without closedby="any"
      if (!hasClosedBy) {
        dlg.addEventListener("click", (event) => {
          if (event.target !== dlg) return;
          const rect = dlg.getBoundingClientRect();
          const inside =
            rect.top <= event.clientY &&
            event.clientY <= rect.top + rect.height &&
            rect.left <= event.clientX &&
            event.clientX <= rect.left + rect.width;
          if (!inside) {
            closeDialog(dlg);
          }
        });
      }
    });

    // Global [data-close-dialog] buttons
    document.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-close-dialog]");
      if (btn) {
        closeDialog(btn.getAttribute("data-close-dialog"));
      }
    });
  }

  function openConfirm({ title, message, confirmText = "确认执行", onConfirm }) {
    document.getElementById("confirm-title").textContent = title;
    document.getElementById("confirm-message").textContent = message;
    document.getElementById("btn-confirm-ok").textContent = confirmText;
    state.pendingConfirmFn = onConfirm;
    openDialog("confirmDialog");
  }

  /* ========================================================================
     4. View Transitions & Accessible Focus Routing
     ======================================================================== */

  function navigateTo(nextView) {
    if (state.view === nextView) return;

    const applyUpdate = () => {
      state.view = nextView;
      const isGate = nextView === "gate";
      document.getElementById("view-gate").classList.toggle("hidden", !isGate);
      document.getElementById("app-shell").classList.toggle("hidden", isGate);

      ["overview", "plugins", "settings"].forEach((v) => {
        const panel = document.getElementById(`view-${v}`);
        if (panel) panel.classList.toggle("hidden", v !== nextView);
      });

      document.querySelectorAll(".main-nav [data-nav]").forEach((btn) => {
        const target = btn.getAttribute("data-nav");
        if (target === nextView) {
          btn.setAttribute("aria-current", "page");
        } else {
          btn.removeAttribute("aria-current");
        }
      });

      if (nextView === "overview") renderOverview();
      if (nextView === "plugins") renderPluginsView();
      if (nextView === "settings") renderSettingsView();
      if (nextView === "gate") resetGateState();
    };

    const routeFocus = () => {
      const headingMap = {
        overview: "heading-overview",
        plugins: "heading-plugins",
        settings: "heading-settings",
        gate: "heading-gate",
      };
      const heading = document.getElementById(headingMap[nextView]);
      if (heading) heading.focus({ preventScroll: true });
    };

    if (!document.startViewTransition) {
      applyUpdate();
      routeFocus();
      return;
    }

    const transition = document.startViewTransition(() => {
      applyUpdate();
    });
    transition.finished.finally(() => {
      routeFocus();
    });
  }

  /* ========================================================================
     5. Real-Time Browser Concurrency=1 Mutex Queue Engine
     ======================================================================== */

  function syncQueueToMeta() {
    state.meta.browserQueue.activeJobId = state.activeBrowserRun ? state.activeBrowserRun.jobId : null;
  }

  function triggerJobRun(jobId) {
    const job = getJobById(jobId);
    if (!job) return;

    if (!job.enabled) {
      job.enabled = true;
      job.status = "ok";
      job.nextRunAt = "已重新启用";
    }

    // Pure HTTP job: run immediately in parallel without browser lock
    if (!job.needsBrowser) {
      if (state.httpRunningIds.has(job.id)) {
        showToast(`「${job.name}」正在执行中`, "info");
        return;
      }
      startHttpRun(job);
      return;
    }

    // Browser job: concurrency = 1 mutex queue
    if (state.activeBrowserRun && state.activeBrowserRun.jobId === job.id) {
      showToast(`「${job.name}」当前正占用浏览器执行`, "info");
      return;
    }
    if (state.meta.browserQueue.queuedJobIds.includes(job.id)) {
      showToast(`「${job.name}」已在浏览器排队队列中`, "info");
      return;
    }

    if (!state.activeBrowserRun) {
      startBrowserRun(job);
    } else {
      state.meta.browserQueue.queuedJobIds.push(job.id);
      const pos = state.meta.browserQueue.queuedJobIds.length;
      job.slotTag = `排队 #${pos}`;
      job.logs.push(`${formatShortTime(state.clockDate)} [INFO] 浏览器互斥锁正被占用，已加入等待队列 (位置 #${pos})`);
      showToast(`已将「${job.name}」加入浏览器互斥队列（排队 #${pos}）`, "info");
      refreshAllLiveViews();
    }
  }

  function startBrowserRun(job) {
    job.status = "running";
    job.slotTag = "占用浏览器中";
    job.lastRunAt = "正在执行 (0s)";
    const proxy = getProxyById(job.proxyId);
    job.logs.push(
      `${formatShortTime(state.clockDate)} [INFO] 获取全局浏览器互斥锁 (1/1 · engine=${job.engine} · proxy=${proxy.name})`
    );
    state.activeBrowserRun = {
      jobId: job.id,
      elapsed: 0,
      targetDuration: 5,
      stepIdx: 0,
    };
    syncQueueToMeta();
    refreshAllLiveViews();
    showToast(`开始执行「${job.name}」（已占用浏览器槽位 1/1）`, "info");
  }

  function startHttpRun(job) {
    state.httpRunningIds.add(job.id);
    job.status = "running";
    job.lastRunAt = "正在执行 (HTTP)";
    const proxy = getProxyById(job.proxyId);
    job.logs.push(`${formatShortTime(state.clockDate)} [INFO] 纯 HTTP 模式直接发起请求 (proxy=${proxy.name})`);
    refreshAllLiveViews();
    showToast(`纯 HTTP 任务「${job.name}」免排队执行中`, "info");

    setTimeout(() => {
      state.httpRunningIds.delete(job.id);
      job.status = "ok";
      job.lastDurationSec = Number((1.1 + Math.random() * 1.4).toFixed(1));
      job.lastRunAt = `今天 ${pad2(state.clockDate.getHours())}:${pad2(state.clockDate.getMinutes())}`;
      job.nextRunAt = `明天 ${job.cron.split(" ")[1] ? pad2(job.cron.split(" ")[1]) : "06"}:${job.cron.split(" ")[0] ? pad2(job.cron.split(" ")[0]) : "30"}`;
      job.streak7d = [...job.streak7d.slice(-6), "ok"];
      job.summary = `HTTP 请求 200 OK，已完成本次签到与状态同步（耗时 ${job.lastDurationSec}s）`;
      job.logs.push(`${formatShortTime(state.clockDate)} [INFO] 执行完成 -> 200 OK，耗时 ${job.lastDurationSec}s`);
      refreshAllLiveViews();
      showToast(`「${job.name}」执行成功`, "ok");
    }, 1800);
  }

  function tickBrowserEngine() {
    if (!state.activeBrowserRun) return;
    const run = state.activeBrowserRun;
    const job = getJobById(run.jobId);
    if (!job) {
      state.activeBrowserRun = null;
      syncQueueToMeta();
      return;
    }

    run.elapsed += 1;
    job.lastRunAt = `正在执行 (${run.elapsed}s)`;
    const ts = formatShortTime(state.clockDate);

    if (run.stepIdx === 0 && run.elapsed >= 2) {
      run.stepIdx = 1;
      if (job.engine === "camoufox") {
        job.logs.push(`${ts} [INFO] Camoufox 页面加载完成，正在通过站点安全验证...`);
      } else {
        job.logs.push(`${ts} [INFO] Chromium 会话校验通过，正在提交今日任务表单...`);
      }
    } else if (run.stepIdx === 1 && run.elapsed >= 4) {
      run.stepIdx = 2;
      job.logs.push(`${ts} [INFO] 服务端返回成功回执，正在同步持久化会话...`);
    }

    if (run.elapsed >= run.targetDuration) {
      // Complete active browser job
      const proxy = getProxyById(job.proxyId);
      job.status = "ok";
      job.lastDurationSec = Number((run.elapsed + Math.random() * 0.8).toFixed(1));
      job.lastRunAt = `今天 ${pad2(state.clockDate.getHours())}:${pad2(state.clockDate.getMinutes())}`;
      job.slotTag = job.engine === "camoufox" ? "Camoufox" : "Chromium";
      job.streak7d = [...job.streak7d.slice(-6), "ok"];

      if (job.id === "job-nodeseek") {
        job.summary = `通过代理「${proxy.name}」完成 Turnstile 校验并签到 +5 鸡腿`;
      } else if (job.id === "job-dian115-alt") {
        job.summary = "Turnstile 校验通过，小号签到 +15 积分（累计 1,890 分）";
      } else if (job.id === "job-hhpt") {
        job.summary = "连续签到第 43 天，+180 魔力（ddddocr 识别一次通过）";
      } else {
        job.summary = `浏览器任务执行成功（代理：${proxy.name}，耗时 ${job.lastDurationSec}s）`;
      }

      job.logs.push(`${ts} [INFO] 执行成功并释放浏览器进程，通知策略=${job.notifyPolicy}`);
      showToast(`「${job.name}」执行完成并释放浏览器锁`, "ok");

      state.activeBrowserRun = null;
      syncQueueToMeta();

      // Pop next queued job if any
      if (state.meta.browserQueue.queuedJobIds.length > 0) {
        const nextId = state.meta.browserQueue.queuedJobIds.shift();
        // Refresh queue labels for remaining items
        state.meta.browserQueue.queuedJobIds.forEach((qid, idx) => {
          const qj = getJobById(qid);
          if (qj) qj.slotTag = `排队 #${idx + 1}`;
        });
        const nextJob = getJobById(nextId);
        if (nextJob) {
          startBrowserRun(nextJob);
          return;
        }
      }
    }

    refreshAllLiveViews();
  }

  function refreshAllLiveViews() {
    renderHeaderTelemetry();
    if (state.view === "overview") renderOverview();
    if (state.activeDrawerJobId && document.getElementById("drawerDialog").open) {
      renderDrawerContent(state.activeDrawerJobId);
    }
    if (document.getElementById("queueDialog").open) {
      renderQueueDialog();
    }
  }

  /* ========================================================================
     6. Header & Telemetry Rendering
     ======================================================================== */

  function renderHeaderTelemetry() {
    const fullStr = formatFullTime(state.clockDate);
    document.getElementById("meta-clock").textContent = `${fullStr} CST`;
    document.getElementById("gate-clock").textContent = fullStr;

    const browserBusy = Boolean(state.activeBrowserRun);
    const liveUsedMb = state.meta.hostMemory.usedMb + (browserBusy ? 340 : 0);
    const totalGb = (state.meta.hostMemory.totalMb / 1024).toFixed(2);
    const usedGb = (liveUsedMb / 1024).toFixed(2);
    document.getElementById("meta-mem").textContent =
      `MEM ${usedGb} / ${totalGb} GB · ORBIT ${state.meta.hostMemory.orbitMb} MB`;

    const lockBtn = document.getElementById("btn-browser-lock");
    const lockLabel = document.getElementById("lock-label");
    const qBadge = document.getElementById("lock-queue-badge");
    const qLen = state.meta.browserQueue.queuedJobIds.length;

    lockBtn.classList.toggle("is-busy", browserBusy);
    if (browserBusy) {
      const activeJob = getJobById(state.activeBrowserRun.jobId);
      const shortName = activeJob ? activeJob.name : "运行中";
      lockLabel.textContent = `LOCK 1/1 · ${shortName}`;
    } else {
      lockLabel.textContent = "LOCK 0/1 · 空闲";
    }

    if (qLen > 0) {
      qBadge.textContent = `排队 +${qLen}`;
      qBadge.classList.remove("hidden");
    } else {
      qBadge.classList.add("hidden");
    }

    document.getElementById("nav-count-jobs").textContent = pad2(state.jobs.length);
    document.getElementById("nav-count-plugins").textContent = pad2(state.plugins.length);
  }

  /* ========================================================================
     7. VIEW 1: Overview Rendering & Interactions
     ======================================================================== */

  function renderOverview() {
    renderOverviewKpis();
    renderDispatchAlerts();
    renderFilterStrip();
    renderJobMatrix();
  }

  function renderOverviewKpis() {
    const total = state.jobs.length;
    const okCount = state.jobs.filter((j) => j.status === "ok").length;
    const enabledCount = state.jobs.filter((j) => j.enabled).length;
    const disabledCount = total - enabledCount;
    const alertCount = state.jobs.filter((j) => j.status === "need_action" || j.status === "failed").length;

    const activeRun = state.activeBrowserRun;
    const activeJob = activeRun ? getJobById(activeRun.jobId) : null;
    const queuedJobs = state.meta.browserQueue.queuedJobIds.map(getJobById).filter(Boolean);

    const liveUsedMb = state.meta.hostMemory.usedMb + (activeJob ? 340 : 0);
    const memPct = Math.min(100, Math.round((liveUsedMb / state.meta.hostMemory.totalMb) * 100));

    const queueChips = [];
    if (activeJob) {
      queueChips.push(
        `<button type="button" class="queue-chip is-active" data-open-drawer="${escapeHtml(activeJob.id)}">运行: ${escapeHtml(activeJob.name)}</button>`
      );
    }
    queuedJobs.forEach((qj, idx) => {
      queueChips.push(
        `<button type="button" class="queue-chip" data-open-drawer="${escapeHtml(qj.id)}">#${idx + 1} ${escapeHtml(qj.name)}</button>`
      );
    });

    document.getElementById("kpi-grid").innerHTML = `
      <div class="kpi-cell">
        <div class="kpi-label"><span>今日正常</span><span class="kpi-num-id">01</span></div>
        <div class="kpi-figure">${pad2(okCount)}<span class="kpi-denom">/${pad2(total)}</span></div>
        <div class="kpi-foot">
          <span>启用 ${enabledCount} · 停用 ${disabledCount}</span>
        </div>
      </div>

      <div class="kpi-cell ${alertCount > 0 ? "kpi-alert-active" : ""}">
        <div class="kpi-label"><span>需处理异常</span><span class="kpi-num-id">02</span></div>
        <div class="kpi-figure ${alertCount > 0 ? "is-danger" : "is-ok"}">${pad2(alertCount)}</div>
        <div class="kpi-foot">
          <span>${alertCount > 0 ? "含扫码介入或失败任务" : "所有运行实例无异常"}</span>
        </div>
      </div>

      <div class="kpi-cell">
        <div class="kpi-label"><span>浏览器互斥锁</span><span class="kpi-num-id">03</span></div>
        <div class="kpi-figure">${activeJob ? "1" : "0"}<span class="kpi-denom">/1</span></div>
        <div class="kpi-foot">
          ${
            queueChips.length > 0
              ? `<div class="queue-chip-list">${queueChips.join("")}</div>`
              : `<span>槽位空闲 · 并发上限 1</span>`
          }
        </div>
      </div>

      <div class="kpi-cell">
        <div class="kpi-label"><span>常驻内存</span><span class="kpi-num-id">04</span></div>
        <div class="kpi-figure">${state.meta.hostMemory.orbitMb}<span class="kpi-denom">MB</span></div>
        <div class="kpi-foot">
          <span class="mono" style="font-size:11px;">主机 ${liveUsedMb} / ${state.meta.hostMemory.totalMb} MB (${memPct}%)</span>
          <div class="mem-meter" aria-hidden="true"><div class="mem-meter-fill" style="width:${memPct}%"></div></div>
        </div>
      </div>
    `;
  }

  function renderDispatchAlerts() {
    const alerts = state.jobs
      .filter((j) => j.status === "need_action" || j.status === "failed")
      .sort((a, b) => (a.status === "need_action" ? -1 : 1));

    document.getElementById("dispatch-count").textContent = `${pad2(alerts.length)} 项`;
    const listEl = document.getElementById("dispatch-list");

    if (alerts.length === 0) {
      listEl.innerHTML = `
        <div class="dispatch-clear">
          ${icon("checkCircle", 18)}
          <div>
            <div>全部任务运行平稳</div>
            <div style="font-size:12px;font-weight:500;opacity:0.88;">当前没有等待介入或执行失败的实例</div>
          </div>
        </div>
      `;
      return;
    }

    listEl.innerHTML = alerts
      .map((job) => {
        const isNeedAction = job.status === "need_action";
        return `
          <article class="dispatch-card">
            <div class="dispatch-card-head">
              <div class="dispatch-job-name">${escapeHtml(job.name)}</div>
              <span class="status-stamp st-${job.status}">
                <span class="stamp-dot"></span>
                <span>${escapeHtml(state.statusLabels[job.status])}</span>
              </span>
            </div>
            <p class="dispatch-summary">${escapeHtml(job.summary)}</p>
            <div class="dispatch-actions">
              ${
                isNeedAction
                  ? `<button type="button" class="btn btn-danger btn-sm" data-open-rescue="${escapeHtml(job.id)}">${icon("qr", 13)}<span>会话急救</span></button>`
                  : job.screenshot
                  ? `<button type="button" class="btn btn-danger-outline btn-sm" data-open-shot="${escapeHtml(job.id)}">${icon("image", 13)}<span>失败截图</span></button>`
                  : ""
              }
              <button type="button" class="btn btn-sm" data-open-drawer="${escapeHtml(job.id)}">查看详情与处理</button>
            </div>
          </article>
        `;
      })
      .join("");
  }

  function renderFilterStrip() {
    const counts = {
      all: state.jobs.length,
      attention: state.jobs.filter((j) => j.status === "need_action" || j.status === "failed").length,
      running: state.jobs.filter((j) => j.status === "running").length,
      ok: state.jobs.filter((j) => j.status === "ok").length,
      disabled: state.jobs.filter((j) => j.status === "disabled").length,
    };

    const items = [
      { key: "all", label: "全部" },
      { key: "attention", label: "异常" },
      { key: "running", label: "执行中" },
      { key: "ok", label: "正常" },
      { key: "disabled", label: "已停用" },
    ];

    document.getElementById("status-filter-strip").innerHTML = items
      .map(
        (it) => `
          <button type="button" class="filter-tab ${state.filterStatus === it.key ? "is-active" : ""}" data-status-filter="${it.key}">
            <span>${it.label}</span>
            <span class="tab-cnt">${pad2(counts[it.key])}</span>
          </button>
        `
      )
      .join("");
  }

  function getFilteredJobs() {
    const q = state.searchQuery.trim().toLowerCase();
    return state.jobs.filter((job) => {
      if (state.filterStatus === "attention" && job.status !== "need_action" && job.status !== "failed") return false;
      if (state.filterStatus === "running" && job.status !== "running") return false;
      if (state.filterStatus === "ok" && job.status !== "ok") return false;
      if (state.filterStatus === "disabled" && job.status !== "disabled") return false;

      if (state.filterEngine === "browser" && !job.needsBrowser) return false;
      if (state.filterEngine === "http" && job.needsBrowser) return false;

      if (q) {
        const proxy = getProxyById(job.proxyId);
        const hay = `${job.name} ${job.pluginName} ${job.engine} ${job.summary} ${proxy ? proxy.name : ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  function renderJobMatrix() {
    const container = document.getElementById("job-matrix-list");
    const jobs = getFilteredJobs();

    if (jobs.length === 0) {
      container.innerHTML = `<div class="empty-matrix">未找到匹配的任务实例，请调整筛选条件或新建实例。</div>`;
      return;
    }

    container.innerHTML = jobs
      .map((job, idx) => {
        const proxy = getProxyById(job.proxyId);
        const policyLabel = state.notifyPolicyLabels[job.notifyPolicy] || job.notifyPolicy;
        const queuePos = state.meta.browserQueue.queuedJobIds.indexOf(job.id);
        const isQueued = queuePos !== -1;
        const isAlert = job.status === "need_action" || job.status === "failed";
        const isRunning = job.status === "running";
        const rowClass = [
          "job-row",
          isAlert ? "is-alert" : "",
          isRunning ? "is-running" : "",
          !job.enabled ? "is-disabled" : "",
        ]
          .filter(Boolean)
          .join(" ");

        const streakHtml = (job.streak7d || [])
          .map((st) => `<span class="streak-bar s-${st}" title="7日状态"></span>`)
          .join("");

        let actionBtnHtml = "";
        if (job.status === "need_action") {
          actionBtnHtml = `<button type="button" class="btn btn-danger btn-sm" data-stop-row data-open-rescue="${escapeHtml(job.id)}">${icon("qr", 13)}<span>急救</span></button>`;
        } else if (isRunning) {
          actionBtnHtml = `<button type="button" class="btn btn-sm" disabled>${icon("activity", 13)}<span>执行中</span></button>`;
        } else if (isQueued) {
          actionBtnHtml = `<button type="button" class="btn btn-sm" disabled>${icon("clock", 13)}<span>排队 #${queuePos + 1}</span></button>`;
        } else {
          actionBtnHtml = `<button type="button" class="btn btn-sm" data-stop-row data-run-job="${escapeHtml(job.id)}">${icon("play", 12)}<span>执行</span></button>`;
        }

        const displaySlotTag =
          job.slotTag && !(isQueued && job.slotTag.includes("排队")) ? job.slotTag : "";

        return `
          <div class="${rowClass}" data-open-drawer="${escapeHtml(job.id)}" role="button" tabindex="0" aria-label="打开 ${escapeHtml(job.name)} 详情">
            <div class="job-idx">${pad2(idx + 1)}</div>

            <div class="job-primary">
              <div class="job-title-line">
                <span class="job-name">${escapeHtml(job.name)}</span>
                ${isQueued ? `<span class="tag-chip tag-queued">排队 #${queuePos + 1}</span>` : ""}
              </div>
              <div class="job-sub">
                <span>${escapeHtml(job.pluginName)}</span>
                <span class="tag-chip">${escapeHtml(job.needsBrowser ? job.engine : "HTTP")}</span>
                ${displaySlotTag ? `<span class="tag-chip">${escapeHtml(displaySlotTag)}</span>` : ""}
              </div>
            </div>

            <div class="job-status-col">
              <span class="status-stamp st-${job.status}">
                <span class="stamp-dot"></span>
                <span>${escapeHtml(state.statusLabels[job.status])}</span>
              </span>
              <div class="streak-bars" aria-label="近7次运行状态">${streakHtml}</div>
            </div>

            <div class="job-sched-col">
              <span class="sched-cron">${escapeHtml(job.cron)}</span>
              <span class="sched-next" title="${escapeHtml(job.nextRunAt)}">下次: ${escapeHtml(job.nextRunAt)}</span>
              <span class="sched-dur">${escapeHtml(job.lastRunAt)} · ${job.lastDurationSec}s</span>
            </div>

            <div class="job-meta-col">
              <div class="job-summary-text">${escapeHtml(job.summary)}</div>
              <div class="job-routing-line">
                <span class="routing-item">${icon("globe", 11)}${escapeHtml(proxy ? proxy.name : "直连")}</span>
                <span class="routing-item">${icon("bell", 11)}${escapeHtml(policyLabel)}</span>
                ${job.screenshot ? `<span class="routing-item shot-flag">${icon("image", 11)}现场截图</span>` : ""}
              </div>
            </div>

            <div class="job-actions-col">
              <button
                type="button"
                class="mech-switch"
                role="switch"
                aria-checked="${job.enabled ? "true" : "false"}"
                aria-label="切换 ${escapeHtml(job.name)} 启停状态"
                data-stop-row
                data-toggle-job="${escapeHtml(job.id)}"
              ></button>
              ${actionBtnHtml}
            </div>
          </div>
        `;
      })
      .join("");
  }

  /* ========================================================================
     8. Right Editorial Drawer (Task Instance Detail & Live Controls)
     ======================================================================== */

  function openJobDrawer(jobId) {
    state.activeDrawerJobId = jobId;
    renderDrawerContent(jobId);
    openDialog("drawerDialog");
  }

  function renderDrawerContent(jobId) {
    const job = getJobById(jobId);
    if (!job) return;
    const indexNum = state.jobs.findIndex((j) => j.id === job.id) + 1;

    document.getElementById("drawer-kicker").textContent =
      `INSTANCE #${pad2(indexNum)} · ${job.pluginId.toUpperCase()}`;
    document.getElementById("drawer-title").textContent = job.name;

    const proxyOptions = state.proxies
      .map(
        (p) =>
          `<option value="${escapeHtml(p.id)}" ${job.proxyId === p.id ? "selected" : ""}>${escapeHtml(p.name)}${p.isDefault ? "（默认）" : ""} · ${escapeHtml(p.lastLocation)}</option>`
      )
      .join("");

    const policies = ["on_fail", "on_success", "always", "silent"];
    const policyRadios = policies
      .map(
        (key) => `
          <label class="policy-option">
            <input type="radio" name="drawer-notify-policy" value="${key}" ${job.notifyPolicy === key ? "checked" : ""} />
            <span>${escapeHtml(state.notifyPolicyLabels[key])}</span>
          </label>
        `
      )
      .join("");

    const logsHtml = job.logs
      .map((line) => {
        const cls = line.includes("[ERROR]") ? "lv-err" : line.includes("[WARN]") ? "lv-warn" : "";
        return `<div class="log-line ${cls}">${escapeHtml(line)}</div>`;
      })
      .join("");

    const shotBlock = job.screenshot
      ? `
        <div class="drawer-block">
          <span class="field-label">现场捕获截图</span>
          <div class="shot-preview-box">
            <img class="shot-preview-img" src="${job.screenshot}" alt="${escapeHtml(job.name)} 现场截图" data-open-shot="${escapeHtml(job.id)}" />
            <div class="shot-preview-bar">
              <span>点击画面或右侧按钮放大查看</span>
              <button type="button" class="btn btn-sm" data-open-shot="${escapeHtml(job.id)}">${icon("eye", 13)}<span>灯箱预览</span></button>
            </div>
          </div>
        </div>
      `
      : "";

    document.getElementById("drawer-body").innerHTML = `
      <div class="drawer-block">
        <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;">
          <span class="status-stamp st-${job.status}">
            <span class="stamp-dot"></span>
            <span>${escapeHtml(state.statusLabels[job.status])}</span>
          </span>
          <span class="mono" style="font-size:11.5px;color:var(--ink-2);">上次：${escapeHtml(job.lastRunAt)} · 耗时 ${job.lastDurationSec}s</span>
        </div>
        <p style="margin:4px 0 0;font-size:13px;line-height:1.55;">${escapeHtml(job.summary)}</p>
      </div>

      <div class="drawer-block">
        <span class="field-label">调度与代理出口（修改即时保存）</span>
        <div class="drawer-form-grid">
          <div class="field-group">
            <label class="field-label" for="drawer-cron">Cron 表达式</label>
            <input id="drawer-cron" class="field-input mono" type="text" value="${escapeHtml(job.cron)}" />
          </div>
          <div class="field-group">
            <label class="field-label" for="drawer-delay">随机延迟（秒）</label>
            <input id="drawer-delay" class="field-input mono" type="number" min="0" max="3600" value="${job.randomDelaySec}" />
          </div>
        </div>
        <div class="field-group">
          <label class="field-label" for="drawer-proxy">绑定命名代理</label>
          <select id="drawer-proxy" class="field-select">${proxyOptions}</select>
        </div>
      </div>

      <div class="drawer-block">
        <span class="field-label">任务通知策略（4 档独立配置）</span>
        <div class="policy-radio-grid" id="drawer-policy-group">${policyRadios}</div>
      </div>

      ${shotBlock}

      <div class="drawer-block">
        <div style="display:flex;align-items:center;justify-content:space-between;">
          <span class="field-label" style="margin:0;">实时与历史执行日志</span>
          <span class="mono" style="font-size:11px;color:var(--ink-3);">${job.logs.length} 条记录</span>
        </div>
        <div class="log-stream" id="drawer-log-stream">${logsHtml}</div>
      </div>
    `;

    const isQueued = state.meta.browserQueue.queuedJobIds.includes(job.id);
    const isRunning = job.status === "running";

    document.getElementById("drawer-footer").innerHTML = `
      <button type="button" class="btn btn-danger-outline btn-sm" style="margin-right:auto;" id="btn-drawer-delete">
        ${icon("trash", 13)}<span>删除实例</span>
      </button>
      <button type="button" class="btn btn-sm" id="btn-drawer-rescue">
        ${icon("qr", 13)}<span>会话急救</span>
      </button>
      <button type="button" class="btn btn-primary btn-sm" id="btn-drawer-run" ${isRunning || isQueued ? "disabled" : ""}>
        ${icon("play", 12)}<span>${isRunning ? "执行中" : isQueued ? "队列等待中" : "立即执行"}</span>
      </button>
    `;

    // Bind live save listeners inside drawer
    document.getElementById("drawer-cron").addEventListener("change", (e) => {
      const val = e.target.value.trim();
      if (!val) return;
      job.cron = val;
      showToast(`已更新「${job.name}」Cron 为 ${val}`, "ok");
      renderOverview();
    });

    document.getElementById("drawer-delay").addEventListener("change", (e) => {
      job.randomDelaySec = Math.max(0, Number(e.target.value) || 0);
      showToast(`已更新随机延迟为 ${job.randomDelaySec}s`, "ok");
    });

    document.getElementById("drawer-proxy").addEventListener("change", (e) => {
      job.proxyId = e.target.value;
      const px = getProxyById(job.proxyId);
      job.logs.push(`${formatShortTime(state.clockDate)} [INFO] 出口代理已切换为「${px.name}」(${px.lastLocation})`);
      showToast(`已将出口代理切换为「${px.name}」`, "ok");
      renderOverview();
      renderDrawerContent(job.id);
    });

    document.getElementById("drawer-policy-group").addEventListener("change", (e) => {
      if (e.target.name === "drawer-notify-policy") {
        job.notifyPolicy = e.target.value;
        showToast(`通知策略已设为「${state.notifyPolicyLabels[job.notifyPolicy]}」`, "ok");
        renderOverview();
      }
    });

    document.getElementById("btn-drawer-run").addEventListener("click", () => {
      triggerJobRun(job.id);
    });

    document.getElementById("btn-drawer-rescue").addEventListener("click", () => {
      openRescueModal(job.id);
    });

    document.getElementById("btn-drawer-delete").addEventListener("click", () => {
      openConfirm({
        title: "删除任务实例",
        message: `确认删除实例「${job.name}」？删除后将停止定时调度并移除该实例的历史日志，但不会删除所属插件模板。`,
        confirmText: "确认删除",
        onConfirm: () => {
          state.jobs = state.jobs.filter((j) => j.id !== job.id);
          state.meta.browserQueue.queuedJobIds = state.meta.browserQueue.queuedJobIds.filter((id) => id !== job.id);
          if (state.activeBrowserRun && state.activeBrowserRun.jobId === job.id) {
            state.activeBrowserRun = null;
            syncQueueToMeta();
          }
          state.activeDrawerJobId = null;
          closeDialog("drawerDialog");
          refreshAllLiveViews();
          showToast(`已删除任务实例「${job.name}」`, "ok");
        },
      });
    });

    const logBox = document.getElementById("drawer-log-stream");
    logBox.scrollTop = logBox.scrollHeight;
  }

  /* ========================================================================
     9. Session Rescue Modal (QR / 2FA / Cookie)
     ======================================================================== */

  function openRescueModal(jobId) {
    const job = getJobById(jobId);
    if (!job) return;
    state.activeRescueJobId = job.id;
    state.qrCountdown = 120;
    state.qrBusy = false;

    document.getElementById("rescue-title").textContent = `会话急救 — ${job.name}`;
    document.getElementById("rescue-job-banner").textContent =
      `目标实例：${job.name} ｜ 当前状态：${state.statusLabels[job.status]} ｜ 插件：${job.pluginId}`;
    document.getElementById("rescue-qr-frame").innerHTML = state.qrSvg;

    // Reset forms & steps
    updateQrSlotCaption();
    setQrStep(0);
    document.getElementById("btn-sim-qr-confirm").disabled = false;
    document.getElementById("otp-code-input").value = "";
    document.getElementById("otp-error").classList.add("hidden");
    document.getElementById("cookie-textarea").value = "";
    document.getElementById("cookie-error").classList.add("hidden");
    switchRescueTab("qr");

    openDialog("rescueDialog");
  }

  function switchRescueTab(tabKey) {
    state.activeRescueTab = tabKey;
    ["qr", "2fa", "cookie"].forEach((k) => {
      const tab = document.getElementById(`tab-${k}`);
      const panel = document.getElementById(`panel-${k}`);
      const selected = k === tabKey;
      tab.setAttribute("aria-selected", selected ? "true" : "false");
      panel.classList.toggle("hidden", !selected);
    });
  }

  function getSelectedQrSlot() {
    const checked = document.querySelector('input[name="qr-slot"]:checked');
    return checked ? checked.value : "tv";
  }

  function updateQrSlotCaption() {
    const slot = getSelectedQrSlot();
    document.getElementById("rescue-qr-caption").textContent = `槽位: ${slot} · 有效 ${state.qrCountdown}s`;
  }

  function setQrStep(stepIndex) {
    document.querySelectorAll("#qr-steps .qr-step").forEach((el) => {
      const s = Number(el.getAttribute("data-step"));
      el.classList.toggle("is-done", s < stepIndex);
      el.classList.toggle("is-current", s === stepIndex);
    });
  }

  function completeSessionRecovery(methodLabel, detailNote, slotTagOverride) {
    const job = getJobById(state.activeRescueJobId);
    if (!job) return;
    const ts = formatShortTime(state.clockDate);
    job.status = "ok";
    job.enabled = true;
    job.nextRunAt = `明天 ${pad2(job.cron.split(" ")[1] || "08")}:${pad2(job.cron.split(" ")[0] || "25")}`;
    job.lastRunAt = `今天 ${pad2(state.clockDate.getHours())}:${pad2(state.clockDate.getMinutes())}`;
    if (slotTagOverride) job.slotTag = slotTagOverride;
    job.streak7d = [...job.streak7d.slice(-6), "ok"];
    job.summary = `已通过${methodLabel}恢复有效会话，冷却锁已自动解除（${detailNote}）`;
    job.logs.push(`${ts} [INFO] 会话急救成功 (${methodLabel}: ${detailNote})，冷却状态已清除`);

    refreshAllLiveViews();
    showToast(`「${job.name}」会话已恢复正常`, "ok");
  }

  /* ========================================================================
     10. Screenshot Lightbox & Browser Queue Monitor Dialog
     ======================================================================== */

  function openScreenshotLightbox(jobId) {
    const job = getJobById(jobId);
    if (!job || !job.screenshot) return;
    document.getElementById("lightbox-sub").textContent = `${job.pluginId.toUpperCase()} · ${job.lastRunAt}`;
    document.getElementById("lightbox-title").textContent = `${job.name} — 现场捕获截图`;
    document.getElementById("lightbox-img").src = job.screenshot;
    openDialog("lightboxDialog");
  }

  function renderQueueDialog() {
    const body = document.getElementById("queue-dialog-body");
    const activeJob = state.activeBrowserRun ? getJobById(state.activeBrowserRun.jobId) : null;
    const queuedIds = state.meta.browserQueue.queuedJobIds;

    const activeHtml = activeJob
      ? `
        <div class="queue-slot-banner">
          <div>
            <div class="mono" style="font-size:11px;color:var(--vermilion);font-weight:700;">ACTIVE SLOT 1/1 · ${escapeHtml(activeJob.engine.toUpperCase())}</div>
            <div style="font-family:var(--font-display);font-size:17px;font-weight:900;margin-top:3px;">${escapeHtml(activeJob.name)}</div>
            <div class="mono" style="font-size:11.5px;color:var(--ink-2);margin-top:2px;">已运行 ${state.activeBrowserRun.elapsed}s · 代理：${escapeHtml(getProxyById(activeJob.proxyId).name)}</div>
          </div>
          <button type="button" class="btn btn-sm" data-queue-inspect="${escapeHtml(activeJob.id)}">查看实时日志</button>
        </div>
      `
      : `
        <div class="queue-slot-banner">
          <div>
            <div class="mono" style="font-size:11px;color:var(--green);font-weight:700;">ACTIVE SLOT 0/1 · IDLE</div>
            <div style="font-weight:800;margin-top:3px;">浏览器槽位当前空闲</div>
          </div>
        </div>
      `;

    const listHtml =
      queuedIds.length === 0
        ? `<div class="mono" style="font-size:12px;color:var(--ink-3);padding:12px;border:var(--rule-thin);">等待队列为空。纯 HTTP 任务不进入浏览器互斥队列。</div>`
        : queuedIds
            .map((id, i) => {
              const qj = getJobById(id);
              if (!qj) return "";
              return `
                <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 12px;border:var(--rule-thin);background:var(--paper-bright);">
                  <div>
                    <span class="mono" style="font-weight:800;color:var(--vermilion);margin-right:8px;">#${i + 1}</span>
                    <strong>${escapeHtml(qj.name)}</strong>
                    <span class="tag-chip" style="margin-left:6px;">${escapeHtml(qj.engine)}</span>
                  </div>
                  <button type="button" class="btn btn-sm" data-cancel-queue="${escapeHtml(qj.id)}">移出队列</button>
                </div>
              `;
            })
            .join("");

    body.innerHTML = `
      <p style="margin:0;font-size:12.5px;color:var(--ink-2);">
        全局浏览器并发上限固定为 <strong>1</strong>，避免多实例同时拉起浏览器导致低内存主机 OOM。纯 HTTP 任务始终独立并行。
      </p>
      ${activeHtml}
      <div style="display:flex;flex-direction:column;gap:8px;">
        <span class="field-label" style="margin:0;">等待排队任务（${queuedIds.length}）</span>
        ${listHtml}
      </div>
    `;

    body.querySelectorAll("[data-queue-inspect]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const jid = btn.getAttribute("data-queue-inspect");
        closeDialog("queueDialog");
        openJobDrawer(jid);
      });
    });

    body.querySelectorAll("[data-cancel-queue]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const jid = btn.getAttribute("data-cancel-queue");
        state.meta.browserQueue.queuedJobIds = state.meta.browserQueue.queuedJobIds.filter((x) => x !== jid);
        const qj = getJobById(jid);
        if (qj) qj.slotTag = qj.engine;
        showToast("已移出浏览器等待队列", "info");
        refreshAllLiveViews();
      });
    });
  }

  /* ========================================================================
     11. New Job Instance Modal
     ======================================================================== */

  function openNewJobModal() {
    const pSel = document.getElementById("nj-plugin");
    pSel.innerHTML = state.plugins
      .map((p) => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.name)} (${escapeHtml(p.defaultEngine)})</option>`)
      .join("");

    const pxSel = document.getElementById("nj-proxy");
    pxSel.innerHTML = state.proxies
      .map(
        (px) =>
          `<option value="${escapeHtml(px.id)}" ${px.isDefault ? "selected" : ""}>${escapeHtml(px.name)}${px.isDefault ? "（默认）" : ""}</option>`
      )
      .join("");

    const firstPlugin = state.plugins[0];
    if (firstPlugin) {
      document.getElementById("nj-cron").value = firstPlugin.defaultCron;
      document.getElementById("nj-name").value = `${firstPlugin.name} · 新实例`;
    }
    openDialog("newJobDialog");
  }

  /* ========================================================================
     12. VIEW 2: Plugin Code Workbench + Syntax Validator & Hot Reload
     ======================================================================== */

  function renderPluginsView() {
    if (!getPluginById(state.selectedPluginId) && state.plugins.length > 0) {
      state.selectedPluginId = state.plugins[0].id;
    }
    const plugin = getPluginById(state.selectedPluginId);
    const listEl = document.getElementById("plugin-list");

    listEl.innerHTML = state.plugins
      .map((p, idx) => {
        const fileCount = Object.keys(p.files).length;
        const selected = p.id === state.selectedPluginId;
        return `
          <button type="button" class="plugin-item ${selected ? "is-selected" : ""}" data-select-plugin="${escapeHtml(p.id)}">
            <div class="plugin-item-top">
              <span class="plugin-item-name">${pad2(idx + 1)} · ${escapeHtml(p.name)}</span>
              <span class="plugin-item-ver">v${escapeHtml(p.version)}</span>
            </div>
            <div class="plugin-item-meta">
              <span>${escapeHtml(p.id)}</span>
              <span>/</span>
              <span>${escapeHtml(p.needsBrowser ? p.defaultEngine : "http")}</span>
              ${fileCount > 1 ? `<span>· ${fileCount} 文件</span>` : ""}
              ${p.custom ? `<span>· 自定义</span>` : ""}
            </div>
          </button>
        `;
      })
      .join("");

    if (!plugin) return;

    const fileNames = Object.keys(plugin.files);
    if (!fileNames.includes(state.selectedFileName)) {
      state.selectedFileName = fileNames[0];
    }

    document.getElementById("active-plugin-name").textContent = plugin.name;
    document.getElementById("active-plugin-ver").textContent = `v${plugin.version}`;
    document.getElementById("active-plugin-engine").textContent = plugin.needsBrowser
      ? `浏览器 · ${plugin.defaultEngine}`
      : "纯 HTTP";
    document.getElementById("active-plugin-updated").textContent = `已加载 ${plugin.updatedAt}`;
    document.getElementById("active-plugin-desc").textContent = plugin.description;

    const tabsEl = document.getElementById("plugin-file-tabs");
    tabsEl.innerHTML = fileNames
      .map(
        (fn) => `
          <button type="button" class="file-tab ${fn === state.selectedFileName ? "is-active" : ""}" role="tab" aria-selected="${fn === state.selectedFileName ? "true" : "false"}" data-select-file="${escapeHtml(fn)}">
            ${icon("file", 13)}<span>${escapeHtml(fn)}</span>
          </button>
        `
      )
      .join("");

    const editor = document.getElementById("plugin-code-editor");
    editor.value = plugin.files[state.selectedFileName] || "";
    renderEditorGutter(editor.value, state.editorErrorLine);
  }

  function renderEditorGutter(code, errorLine = null) {
    const lines = code.split("\n").length;
    const html = [];
    for (let i = 1; i <= Math.max(lines, 16); i++) {
      html.push(`<div class="gutter-line ${errorLine === i ? "is-error-line" : ""}">${i}</div>`);
    }
    document.getElementById("editor-gutter").innerHTML = html.join("");
  }

  function validatePluginCode(filename, code) {
    if (filename.endsWith(".json")) {
      try {
        JSON.parse(code);
        return { ok: true };
      } catch (err) {
        return { ok: false, line: 1, message: `JSONDecodeError: ${err.message}` };
      }
    }

    const lines = code.split("\n");
    const stack = [];
    const pairs = { "(": ")", "[": "]", "{": "}" };
    const closing = new Set([")", "]", "}"]);
    let inTripleQuote = null;

    for (let i = 0; i < lines.length; i++) {
      const lineNum = i + 1;
      const raw = lines[i];
      const trimmed = raw.trim();

      // Track triple-quoted docstrings
      const tripleMatches = raw.match(/("""|''')/g);
      if (tripleMatches) {
        tripleMatches.forEach((tok) => {
          if (!inTripleQuote) inTripleQuote = tok;
          else if (inTripleQuote === tok) inTripleQuote = null;
        });
        continue;
      }
      if (inTripleQuote) continue;
      if (!trimmed || trimmed.startsWith("#")) continue;

      // Explicit check for malformed def or class declarations
      if (/^def\s*\(/.test(trimmed)) {
        return {
          ok: false,
          line: lineNum,
          message: `SyntaxError: line ${lineNum}: invalid function definition — 缺少函数名称\n  > ${lineNum} | ${raw}`,
        };
      }
      if (/^def\b/.test(trimmed) && !/^def\s+[A-Za-z_]\w*\s*\(/.test(trimmed)) {
        return {
          ok: false,
          line: lineNum,
          message: `SyntaxError: line ${lineNum}: invalid function header — 需符合 def name(...) 格式\n  > ${lineNum} | ${raw}`,
        };
      }
      if (/^class\b/.test(trimmed) && !/^class\s+[A-Za-z_]\w*\s*[:(]/.test(trimmed)) {
        return {
          ok: false,
          line: lineNum,
          message: `SyntaxError: line ${lineNum}: invalid class definition — 缺少类名\n  > ${lineNum} | ${raw}`,
        };
      }

      // Strip string literals & comments for bracket checking
      let quote = null;
      let escaped = false;
      let codeOnly = "";
      for (let c = 0; c < raw.length; c++) {
        const ch = raw[c];
        if (escaped) {
          escaped = false;
          continue;
        }
        if (quote) {
          if (ch === "\\") escaped = true;
          else if (ch === quote) quote = null;
          continue;
        }
        if (ch === "#") break;
        if (ch === "'" || ch === '"') {
          quote = ch;
          continue;
        }
        codeOnly += ch;
        if (pairs[ch]) {
          stack.push({ ch, line: lineNum });
        } else if (closing.has(ch)) {
          const top = stack.pop();
          if (!top || pairs[top.ch] !== ch) {
            return {
              ok: false,
              line: lineNum,
              message: `SyntaxError: line ${lineNum}: unmatched '${ch}'\n  > ${lineNum} | ${raw}`,
            };
          }
        }
      }

      if (quote) {
        return {
          ok: false,
          line: lineNum,
          message: `SyntaxError: line ${lineNum}: unterminated string literal\n  > ${lineNum} | ${raw}`,
        };
      }

      // Check missing colon on single-line block headers when brackets balanced
      const cleanTrim = codeOnly.trim();
      if (
        stack.length === 0 &&
        /^(def|class|if|elif|else|for|while|with|try|except|finally)\b/.test(cleanTrim) &&
        !cleanTrim.endsWith(":") &&
        !cleanTrim.endsWith("\\")
      ) {
        return {
          ok: false,
          line: lineNum,
          message: `SyntaxError: line ${lineNum}: expected ':' at end of block header\n  > ${lineNum} | ${raw}`,
        };
      }
    }

    if (stack.length > 0) {
      const unclosed = stack[stack.length - 1];
      return {
        ok: false,
        line: unclosed.line,
        message: `SyntaxError: line ${unclosed.line}: '${unclosed.ch}' was never closed\n  > ${unclosed.line} | ${lines[unclosed.line - 1]}`,
      };
    }

    return { ok: true };
  }

  function bumpPatchVersion(ver) {
    const parts = ver.split(".").map((n) => Number(n) || 0);
    while (parts.length < 3) parts.push(0);
    parts[2] += 1;
    return parts.join(".");
  }

  function setPluginConsole(statusText, bodyText, mode = "neutral") {
    document.getElementById("plugin-console-status").textContent = statusText;
    const pre = document.getElementById("plugin-console-body");
    pre.textContent = bodyText;
    pre.classList.remove("is-error", "is-ok");
    if (mode === "error") pre.classList.add("is-error");
    if (mode === "ok") pre.classList.add("is-ok");
  }

  function handlePluginValidateAndReload() {
    const plugin = getPluginById(state.selectedPluginId);
    if (!plugin) return;
    const editor = document.getElementById("plugin-code-editor");
    plugin.files[state.selectedFileName] = editor.value;

    // Validate all files in plugin
    for (const [fn, code] of Object.entries(plugin.files)) {
      const res = validatePluginCode(fn, code);
      if (!res.ok) {
        state.selectedFileName = fn;
        state.editorErrorLine = res.line;
        renderPluginsView();
        setPluginConsole("校验失败", `[FAIL] ${plugin.id}/${fn}\n${res.message}\n\n热重载已中止，保持上一版本 v${plugin.version} 运行。`, "error");
        showToast(`${fn} 第 ${res.line} 行存在语法错误`, "err");
        return;
      }
    }

    state.editorErrorLine = null;
    plugin.version = bumpPatchVersion(plugin.version);
    plugin.updatedAt = formatDateMinute(state.clockDate);
    renderPluginsView();
    setPluginConsole(
      "热重载成功",
      `[OK] AST 静态校验通过（共检查 ${Object.keys(plugin.files).length} 个文件）\n[RELOAD] 插件 ${plugin.id} 已热重载至 v${plugin.version}\n[TIME] ${formatFullTime(state.clockDate)} CST`,
      "ok"
    );
    showToast(`插件「${plugin.name}」已热重载至 v${plugin.version}`, "ok");
  }

  function handlePluginDryRun() {
    const plugin = getPluginById(state.selectedPluginId);
    if (!plugin) return;
    const editor = document.getElementById("plugin-code-editor");
    plugin.files[state.selectedFileName] = editor.value;

    const res = validatePluginCode(state.selectedFileName, editor.value);
    if (!res.ok) {
      state.editorErrorLine = res.line;
      renderEditorGutter(editor.value, res.line);
      setPluginConsole("试运行中止", `[FAIL] 语法未通过，无法试运行\n${res.message}`, "error");
      showToast("请先修复语法错误后再试运行", "err");
      return;
    }

    state.editorErrorLine = null;
    renderEditorGutter(editor.value, null);
    const ts = formatShortTime(state.clockDate);
    setPluginConsole("试运行中...", `[${ts}] 启动隔离沙箱执行 ${plugin.id}.run(ctx) ...`, "neutral");

    setTimeout(() => {
      const ts2 = formatShortTime(state.clockDate);
      const dur = plugin.needsBrowser ? "3.42s" : "0.68s";
      const mem = plugin.needsBrowser ? "182 MB" : "24 MB";
      setPluginConsole(
        "试运行通过",
        `[${ts}] 加载插件 ${plugin.id} v${plugin.version} (engine=${plugin.defaultEngine})\n[${ts}] 注入模拟上下文 TaskContext(dry_run=True)\n[${ts2}] 返回 TaskResult.ok("试运行断言通过，接口响应正常")\n[DONE] 耗时 ${dur} · 内存峰值 ${mem}`,
        "ok"
      );
      showToast(`「${plugin.name}」沙箱试运行通过`, "ok");
    }, 650);
  }

  /* ========================================================================
     13. VIEW 3: Proxies, Notifications & Passkey Settings
     ======================================================================== */

  function renderSettingsView() {
    const defProxy = getDefaultProxy();
    document.getElementById("settings-summary-line").textContent =
      `代理节点 ${state.proxies.length} · 默认出口：${defProxy.name} · 通行密钥 ${state.passkeys.length} 把`;

    renderProxyPool();
    renderNotificationsPanel();
    renderPasskeysPanel();
  }

  function renderProxyPool() {
    const grid = document.getElementById("proxy-grid");
    grid.innerHTML = state.proxies
      .map((px) => {
        const latencyClass = px._testing ? "is-testing" : px.lastLatencyMs > 100 ? "is-slow" : "";
        const latencyText = px._testing ? "测速中..." : `${px.lastLatencyMs} ms`;
        return `
          <article class="proxy-card ${px.isDefault ? "is-default" : ""}">
            <div class="proxy-card-head">
              <div>
                <div class="proxy-name">${escapeHtml(px.name)}</div>
                <div class="proxy-url">${px.builtin ? "本机直出（不经代理转发）" : escapeHtml(px.url)}</div>
              </div>
              <div style="display:flex;gap:5px;flex-wrap:wrap;justify-content:flex-end;">
                <span class="tag-chip">${escapeHtml(px.protocol.toUpperCase())}</span>
                ${px.isDefault ? `<span class="tag-chip" style="background:var(--ink);color:var(--paper);border-color:var(--ink);">全局默认</span>` : ""}
              </div>
            </div>

            <div class="proxy-stats">
              <div>
                <div style="font-size:10px;color:var(--ink-3);margin-bottom:3px;">RTT 延迟</div>
                <div class="proxy-latency ${latencyClass}">${latencyText}</div>
              </div>
              <div>
                <div>出口 IP：<strong>${escapeHtml(px.lastExitIp)}</strong></div>
                <div>归属地：${escapeHtml(px.lastLocation)}</div>
                <div style="color:var(--ink-3);">检测：${escapeHtml(px.lastChecked)}</div>
              </div>
            </div>

            <div class="proxy-actions">
              <button type="button" class="btn btn-sm" data-test-proxy="${escapeHtml(px.id)}" ${px._testing ? "disabled" : ""}>
                ${icon("zap", 13)}<span>测速与出口 IP</span>
              </button>
              ${
                !px.isDefault
                  ? `<button type="button" class="btn btn-sm" data-default-proxy="${escapeHtml(px.id)}">设为默认</button>`
                  : ""
              }
              ${
                !px.builtin
                  ? `<button type="button" class="btn btn-sm" data-edit-proxy="${escapeHtml(px.id)}">编辑</button>
                     <button type="button" class="btn btn-danger-outline btn-sm" data-delete-proxy="${escapeHtml(px.id)}">删除</button>`
                  : `<span class="mono" style="font-size:11px;color:var(--ink-3);align-self:center;margin-left:auto;">内置节点</span>`
              }
            </div>
          </article>
        `;
      })
      .join("");
  }

  function testProxySpeed(proxyId) {
    const px = getProxyById(proxyId);
    if (!px || px._testing) return;
    px._testing = true;
    renderProxyPool();

    setTimeout(() => {
      px._testing = false;
      const base = px.builtin ? 14 : px.protocol === "socks5" ? 36 : 55;
      px.lastLatencyMs = Math.round(base + Math.random() * 42);
      px.lastChecked = "刚刚";
      if (!px.lastExitIp || px.lastExitIp === "待检测") {
        const samples = [
          { ip: "104.28.214.63", loc: "新加坡" },
          { ip: "45.144.225.91", loc: "中国香港" },
          { ip: "103.149.248.44", loc: "日本 · 东京" },
        ];
        const pick = samples[Math.floor(Math.random() * samples.length)];
        px.lastExitIp = pick.ip;
        px.lastLocation = pick.loc;
      }
      renderProxyPool();
      showToast(`「${px.name}」连通正常：${px.lastLatencyMs} ms · ${px.lastLocation}`, "ok");
    }, 850);
  }

  function openProxyDialog(editId = null) {
    const isEdit = Boolean(editId);
    const px = isEdit ? getProxyById(editId) : null;
    document.getElementById("proxy-dialog-title").textContent = isEdit ? "编辑命名代理" : "新增命名代理";
    document.getElementById("px-edit-id").value = px ? px.id : "";
    document.getElementById("px-name").value = px ? px.name : "";
    document.getElementById("px-protocol").value = px ? px.protocol : "socks5";
    document.getElementById("px-url").value = px ? px.url : "";
    document.getElementById("px-default").checked = px ? px.isDefault : false;
    openDialog("proxyDialog");
  }

  function renderNotificationsPanel() {
    const tg = state.notifications.telegram;
    const wh = state.notifications.webhook;
    const dg = state.notifications.dailyDigest;

    document.getElementById("tg-enabled-switch").setAttribute("aria-checked", tg.enabled ? "true" : "false");
    document.getElementById("tg-token").value = tg.botMasked;
    document.getElementById("tg-chat-id").value = tg.chatId;
    document.getElementById("tg-attach-shot").checked = tg.attachScreenshot;

    document.getElementById("wh-enabled-switch").setAttribute("aria-checked", wh.enabled ? "true" : "false");
    document.getElementById("wh-method").value = wh.method;
    document.getElementById("wh-url").value = wh.url;

    document.getElementById("dg-enabled-switch").setAttribute("aria-checked", dg.enabled ? "true" : "false");
    document.getElementById("dg-time").value = dg.time;
    document.getElementById("dg-only-issues").checked = dg.onlyWhenIssues;

    const okCnt = state.jobs.filter((j) => j.status === "ok").length;
    const errCnt = state.jobs.filter((j) => j.status === "failed" || j.status === "need_action").length;
    document.getElementById("digest-preview").textContent = dg.enabled
      ? `预览：每日 ${dg.time} 推送汇总｜当前覆盖 ${state.jobs.length} 个实例（正常 ${okCnt} · 异常 ${errCnt}）${dg.onlyWhenIssues ? " · 仅异常触发" : " · 每日必发"}`
      : "每日合并晨报已关闭，仅按单个实例通知策略即时推送。";
  }

  function renderPasskeysPanel() {
    const list = document.getElementById("passkey-list");
    list.innerHTML = state.passkeys
      .map(
        (pk) => `
          <div class="passkey-row">
            <div class="passkey-info">
              <div class="passkey-label">${escapeHtml(pk.label)}</div>
              <div class="passkey-meta">
                <span>设备：${escapeHtml(pk.device)}</span>
                <span>AAGUID：${escapeHtml(pk.aaguid.slice(0, 18))}...</span>
                <span>绑定：${escapeHtml(pk.createdAt)}</span>
                <span>最近使用：${escapeHtml(pk.lastUsedAt)}</span>
              </div>
            </div>
            <button type="button" class="btn btn-danger-outline btn-sm" data-unbind-pk="${escapeHtml(pk.id)}">
              ${icon("trash", 13)}<span>解绑</span>
            </button>
          </div>
        `
      )
      .join("");
  }

  /* ========================================================================
     14. VIEW 4: Neutral Passkey Gate Logic
     ======================================================================== */

  function resetGateState() {
    const statusBox = document.getElementById("gate-status");
    statusBox.className = "gate-status-box hidden";
    statusBox.textContent = "";
    document.getElementById("btn-passkey-login").disabled = false;
    document.getElementById("recovery-panel").classList.add("hidden");
    document.getElementById("btn-toggle-recovery").setAttribute("aria-expanded", "false");
    document.getElementById("recovery-code-input").value = "";
  }

  function handlePasskeyUnlock() {
    const btn = document.getElementById("btn-passkey-login");
    const statusBox = document.getElementById("gate-status");
    btn.disabled = true;
    statusBox.className = "gate-status-box";
    statusBox.innerHTML = `${icon("shield", 15)}<span>正在唤起系统通行密钥认证器...</span>`;

    setTimeout(() => {
      statusBox.className = "gate-status-box is-ok";
      statusBox.innerHTML = `${icon("checkCircle", 15)}<span>WebAuthn 签名验证通过，正在进入控制台...</span>`;
      if (state.passkeys[0]) {
        state.passkeys[0].lastUsedAt = "刚刚";
      }
      setTimeout(() => {
        navigateTo("overview");
        showToast("已通过通行密钥验证", "ok");
      }, 420);
    }, 520);
  }

  /* ========================================================================
     15. Global Event Delegation & Bindings
     ======================================================================== */

  function bindAllEvents() {
    // Navigation clicks
    document.addEventListener("click", (e) => {
      const navBtn = e.target.closest("[data-nav]");
      if (navBtn) {
        navigateTo(navBtn.getAttribute("data-nav"));
        return;
      }

      // Stop row propagation for inline switches/buttons
      const toggleBtn = e.target.closest("[data-toggle-job]");
      if (toggleBtn) {
        e.stopPropagation();
        const job = getJobById(toggleBtn.getAttribute("data-toggle-job"));
        if (!job) return;
        job.enabled = !job.enabled;
        if (!job.enabled) {
          job.status = "disabled";
          job.nextRunAt = "已停用";
          job.streak7d = [...job.streak7d.slice(-6), "disabled"];
          showToast(`已停用「${job.name}」`, "info");
        } else {
          job.status = "ok";
          job.nextRunAt = `明天 ${pad2(job.cron.split(" ")[1] || "06")}:${pad2(job.cron.split(" ")[0] || "30")}`;
          showToast(`已启用「${job.name}」`, "ok");
        }
        refreshAllLiveViews();
        return;
      }

      const runBtn = e.target.closest("[data-run-job]");
      if (runBtn) {
        e.stopPropagation();
        triggerJobRun(runBtn.getAttribute("data-run-job"));
        return;
      }

      const rescueBtn = e.target.closest("[data-open-rescue]");
      if (rescueBtn) {
        e.stopPropagation();
        openRescueModal(rescueBtn.getAttribute("data-open-rescue"));
        return;
      }

      const shotBtn = e.target.closest("[data-open-shot]");
      if (shotBtn) {
        e.stopPropagation();
        openScreenshotLightbox(shotBtn.getAttribute("data-open-shot"));
        return;
      }

      const drawerTrigger = e.target.closest("[data-open-drawer]");
      if (drawerTrigger && !e.target.closest("[data-stop-row]")) {
        openJobDrawer(drawerTrigger.getAttribute("data-open-drawer"));
        return;
      }

      const statusTab = e.target.closest("[data-status-filter]");
      if (statusTab) {
        state.filterStatus = statusTab.getAttribute("data-status-filter");
        renderOverview();
        return;
      }

      const pluginBtn = e.target.closest("[data-select-plugin]");
      if (pluginBtn) {
        // Save current buffer before switching
        const curPlugin = getPluginById(state.selectedPluginId);
        if (curPlugin) {
          curPlugin.files[state.selectedFileName] = document.getElementById("plugin-code-editor").value;
        }
        state.selectedPluginId = pluginBtn.getAttribute("data-select-plugin");
        const nextP = getPluginById(state.selectedPluginId);
        state.selectedFileName = nextP ? Object.keys(nextP.files)[0] : "plugin.py";
        state.editorErrorLine = null;
        renderPluginsView();
        setPluginConsole("就绪", `已切换至插件 ${state.selectedPluginId}（${Object.keys(nextP.files).length} 个文件）。`);
        return;
      }

      const fileTab = e.target.closest("[data-select-file]");
      if (fileTab) {
        const curPlugin = getPluginById(state.selectedPluginId);
        if (curPlugin) {
          curPlugin.files[state.selectedFileName] = document.getElementById("plugin-code-editor").value;
        }
        state.selectedFileName = fileTab.getAttribute("data-select-file");
        state.editorErrorLine = null;
        renderPluginsView();
        return;
      }

      // Proxy pool actions
      const testPx = e.target.closest("[data-test-proxy]");
      if (testPx) {
        testProxySpeed(testPx.getAttribute("data-test-proxy"));
        return;
      }

      const defPx = e.target.closest("[data-default-proxy]");
      if (defPx) {
        const id = defPx.getAttribute("data-default-proxy");
        state.proxies.forEach((p) => {
          p.isDefault = p.id === id;
        });
        renderSettingsView();
        showToast(`已将「${getProxyById(id).name}」设为全局默认出口`, "ok");
        return;
      }

      const editPx = e.target.closest("[data-edit-proxy]");
      if (editPx) {
        openProxyDialog(editPx.getAttribute("data-edit-proxy"));
        return;
      }

      const delPx = e.target.closest("[data-delete-proxy]");
      if (delPx) {
        const px = getProxyById(delPx.getAttribute("data-delete-proxy"));
        if (!px || px.builtin) return;
        const boundCount = state.jobs.filter((j) => j.proxyId === px.id).length;
        openConfirm({
          title: "删除命名代理",
          message: `确认删除代理「${px.name}」？${boundCount > 0 ? `当前有 ${boundCount} 个任务绑定此代理，删除后将自动回退至直连节点。` : ""}`,
          confirmText: "确认删除",
          onConfirm: () => {
            state.proxies = state.proxies.filter((p) => p.id !== px.id);
            if (px.isDefault && state.proxies[0]) state.proxies[0].isDefault = true;
            state.jobs.forEach((j) => {
              if (j.proxyId === px.id) j.proxyId = getDefaultProxy().id;
            });
            renderSettingsView();
            showToast(`已删除代理「${px.name}」`, "ok");
          },
        });
        return;
      }

      // Passkey unbind
      const unbindBtn = e.target.closest("[data-unbind-pk]");
      if (unbindBtn) {
        const pkId = unbindBtn.getAttribute("data-unbind-pk");
        const pk = state.passkeys.find((k) => k.id === pkId);
        if (!pk) return;
        if (state.passkeys.length <= 1) {
          showToast("至少需保留 1 把通行密钥以防管理员失锁", "err");
          return;
        }
        openConfirm({
          title: "解绑通行密钥",
          message: `确认解绑「${pk.label}」？解绑后该设备将无法继续登录此控制台。`,
          confirmText: "确认解绑",
          onConfirm: () => {
            state.passkeys = state.passkeys.filter((k) => k.id !== pkId);
            renderSettingsView();
            showToast(`已解绑通行密钥「${pk.label}」`, "ok");
          },
        });
        return;
      }
    });

    // Keyboard activation for clickable task rows
    document.addEventListener("keydown", (e) => {
      if ((e.key === "Enter" || e.key === " ") && e.target.matches(".job-row[data-open-drawer]")) {
        e.preventDefault();
        openJobDrawer(e.target.getAttribute("data-open-drawer"));
      }
    });

    // Search & Engine Filter
    document.getElementById("job-search").addEventListener("input", (e) => {
      state.searchQuery = e.target.value;
      renderJobMatrix();
    });

    document.getElementById("engine-filter").addEventListener("change", (e) => {
      state.filterEngine = e.target.value;
      renderJobMatrix();
    });

    // Browser Lock Header Button
    document.getElementById("btn-browser-lock").addEventListener("click", () => {
      renderQueueDialog();
      openDialog("queueDialog");
    });

    // New Job Modal
    document.getElementById("btn-open-new-job").addEventListener("click", openNewJobModal);
    document.getElementById("nj-plugin").addEventListener("change", (e) => {
      const p = getPluginById(e.target.value);
      if (p) {
        document.getElementById("nj-cron").value = p.defaultCron;
        document.getElementById("nj-name").value = `${p.name} · 新实例`;
      }
    });

    document.getElementById("form-new-job").addEventListener("submit", (e) => {
      e.preventDefault();
      const plugin = getPluginById(document.getElementById("nj-plugin").value);
      const name = document.getElementById("nj-name").value.trim();
      const cron = document.getElementById("nj-cron").value.trim() || plugin.defaultCron;
      const delay = Math.max(0, Number(document.getElementById("nj-delay").value) || 0);
      const proxyId = document.getElementById("nj-proxy").value;
      const notifyPolicy = document.getElementById("nj-notify").value;
      if (!plugin || !name) return;

      const newJob = {
        id: `job-custom-${Date.now()}`,
        name,
        pluginId: plugin.id,
        pluginName: plugin.name,
        enabled: true,
        status: "ok",
        needsBrowser: plugin.needsBrowser,
        engine: plugin.defaultEngine,
        cron,
        cronHour: 7.5,
        randomDelaySec: delay,
        proxyId,
        notifyPolicy,
        slotTag: plugin.needsBrowser ? plugin.defaultEngine : "纯 HTTP",
        lastRunAt: "尚未执行",
        nextRunAt: `按计划 (${cron})`,
        lastDurationSec: 0,
        summary: "实例已创建并纳入调度，可点击执行立即验证。",
        streak7d: ["ok", "ok", "ok", "ok", "ok", "ok", "ok"],
        screenshot: null,
        logs: [`${formatShortTime(state.clockDate)} [INFO] 新建实例「${name}」，绑定模板 ${plugin.id}`],
      };

      state.jobs.unshift(newJob);
      closeDialog("newJobDialog");
      refreshAllLiveViews();
      showToast(`已创建实例「${name}」`, "ok");
    });

    // Rescue Modal Tabs & Flows
    document.querySelectorAll("[data-rescue-tab]").forEach((btn) => {
      btn.addEventListener("click", () => switchRescueTab(btn.getAttribute("data-rescue-tab")));
    });

    document.getElementById("qr-slot-list").addEventListener("change", () => {
      state.qrCountdown = 120;
      updateQrSlotCaption();
    });

    document.getElementById("btn-refresh-qr").addEventListener("click", () => {
      state.qrCountdown = 120;
      setQrStep(0);
      updateQrSlotCaption();
      showToast("已重新生成临时登录二维码", "info");
    });

    document.getElementById("btn-sim-qr-confirm").addEventListener("click", () => {
      if (state.qrBusy) return;
      state.qrBusy = true;
      const btn = document.getElementById("btn-sim-qr-confirm");
      btn.disabled = true;
      const slot = getSelectedQrSlot();
      const slotCodes = { tv: "tv · I1", wechatmini: "wechatmini · W2", alipaymini: "alipaymini · A3" };

      setQrStep(1);
      setTimeout(() => {
        setQrStep(2);
        completeSessionRecovery("扫码登录", `终端槽位 ${slot}`, slotCodes[slot] || slot);
        setTimeout(() => {
          state.qrBusy = false;
          closeDialog("rescueDialog");
        }, 550);
      }, 650);
    });

    document.getElementById("panel-2fa").addEventListener("submit", (e) => {
      e.preventDefault();
      const code = document.getElementById("otp-code-input").value.trim();
      const errEl = document.getElementById("otp-error");
      if (!/^\d{6}$/.test(code)) {
        errEl.textContent = "请输入完整的 6 位数字验证码。";
        errEl.classList.remove("hidden");
        return;
      }
      errEl.classList.add("hidden");
      const mode = document.getElementById("otp-type").value === "totp" ? "TOTP 动态码" : "短信验证码";
      completeSessionRecovery(mode, `验证码 ${code.slice(0, 2)}****`, "2FA 已验证");
      closeDialog("rescueDialog");
    });

    document.getElementById("btn-fill-cookie-sample").addEventListener("click", () => {
      document.getElementById("cookie-textarea").value =
        "UID=381920_A1_176621; CID=9f8a21c4e1b08d; SEID=7b2e19c804d2f6a1";
      document.getElementById("cookie-error").classList.add("hidden");
    });

    document.getElementById("panel-cookie").addEventListener("submit", (e) => {
      e.preventDefault();
      const raw = document.getElementById("cookie-textarea").value.trim();
      const errEl = document.getElementById("cookie-error");
      const pairs = raw
        .split(";")
        .map((s) => s.trim())
        .filter((s) => s.includes("=") && s.split("=")[0].trim().length > 0 && s.split("=")[1].trim().length > 0);
      if (pairs.length === 0) {
        errEl.textContent = "未识别到合法 Cookie 键值对（示例格式：UID=...; CID=...）。";
        errEl.classList.remove("hidden");
        return;
      }
      errEl.classList.add("hidden");
      const keys = pairs.map((p) => p.split("=")[0].trim()).slice(0, 4).join(", ");
      completeSessionRecovery("粘贴 Cookie", `已写入字段 ${keys}`, "Cookie 有效");
      closeDialog("rescueDialog");
    });

    // Plugin Editor Events
    const editor = document.getElementById("plugin-code-editor");
    const gutter = document.getElementById("editor-gutter");
    editor.addEventListener("input", () => {
      const plugin = getPluginById(state.selectedPluginId);
      if (plugin) plugin.files[state.selectedFileName] = editor.value;
      state.editorErrorLine = null;
      renderEditorGutter(editor.value, null);
    });
    editor.addEventListener("scroll", () => {
      gutter.scrollTop = editor.scrollTop;
    });
    editor.addEventListener("keydown", (e) => {
      if (e.key === "Tab") {
        e.preventDefault();
        const start = editor.selectionStart;
        const end = editor.selectionEnd;
        editor.value = `${editor.value.slice(0, start)}    ${editor.value.slice(end)}`;
        editor.selectionStart = editor.selectionEnd = start + 4;
        editor.dispatchEvent(new Event("input"));
      }
    });

    document.getElementById("btn-plugin-validate").addEventListener("click", handlePluginValidateAndReload);
    document.getElementById("btn-plugin-dryrun").addEventListener("click", handlePluginDryRun);

    document.getElementById("btn-open-new-plugin").addEventListener("click", () => {
      document.getElementById("form-new-plugin").reset();
      openDialog("newPluginDialog");
    });

    document.getElementById("form-new-plugin").addEventListener("submit", (e) => {
      e.preventDefault();
      const id = document.getElementById("np-id").value.trim().toLowerCase().replace(/[^a-z0-9_]/g, "_");
      const name = document.getElementById("np-name").value.trim();
      const engine = document.getElementById("np-engine").value;
      const cron = document.getElementById("np-cron").value.trim() || "20 7 * * *";
      const desc = document.getElementById("np-desc").value.trim() || "自定义定时执行插件";
      if (!id || !name) return;
      if (getPluginById(id)) {
        showToast(`插件 ID「${id}」已存在`, "err");
        return;
      }

      const needsBrowser = engine !== "http";
      const skeleton = `"""${name}"""\nfrom orbit_sdk import TaskContext, TaskResult\n\nMETA = {\n    "id": "${id}",\n    "name": "${name}",\n    "needs_browser": ${needsBrowser ? "True" : "False"},\n    "default_engine": "${engine}",\n    "default_cron": "${cron}",\n}\n\n\ndef run(ctx: TaskContext) -> TaskResult:\n    ctx.log.info("开始执行 ${name}")\n    return TaskResult.ok("执行成功")\n`;

      state.plugins.push({
        id,
        name,
        version: "0.1.0",
        description: desc,
        needsBrowser,
        defaultEngine: engine,
        defaultCron: cron,
        interactiveAuth: ["cookie"],
        extraDeps: [],
        updatedAt: formatDateMinute(state.clockDate),
        custom: true,
        files: { "plugin.py": skeleton },
      });

      state.selectedPluginId = id;
      state.selectedFileName = "plugin.py";
      state.editorErrorLine = null;
      closeDialog("newPluginDialog");
      renderHeaderTelemetry();
      renderPluginsView();
      setPluginConsole("已创建", `[NEW] 已生成自定义插件 ${id}/plugin.py，可立即编辑并热重载。`, "ok");
      showToast(`已创建插件「${name}」`, "ok");
    });

    document.getElementById("btn-add-plugin-file").addEventListener("click", () => {
      document.getElementById("nf-name").value = "";
      openDialog("newFileDialog");
    });

    document.getElementById("form-new-file").addEventListener("submit", (e) => {
      e.preventDefault();
      const plugin = getPluginById(state.selectedPluginId);
      const rawName = document.getElementById("nf-name").value.trim();
      if (!plugin || !rawName) return;
      const fn = /\.(py|json)$/.test(rawName) ? rawName : `${rawName}.py`;
      if (plugin.files[fn]) {
        showToast(`文件 ${fn} 已存在`, "err");
        return;
      }
      plugin.files[fn] = fn.endsWith(".json")
        ? `{\n  "fields": []\n}\n`
        : `"""辅助模块 ${fn}"""\n\ndef helper(value: str) -> str:\n    return value.strip()\n`;
      state.selectedFileName = fn;
      state.editorErrorLine = null;
      closeDialog("newFileDialog");
      renderPluginsView();
      showToast(`已新建文件 ${fn}`, "ok");
    });

    document.getElementById("btn-plugin-delete").addEventListener("click", () => {
      const plugin = getPluginById(state.selectedPluginId);
      if (!plugin) return;
      if (state.plugins.length <= 1) {
        showToast("至少需保留 1 个插件模板", "err");
        return;
      }
      const relatedJobs = state.jobs.filter((j) => j.pluginId === plugin.id).length;
      openConfirm({
        title: "删除插件模板",
        message: `确认删除插件「${plugin.name} (${plugin.id})」？${relatedJobs > 0 ? `当前有 ${relatedJobs} 个任务实例引用该插件，删除后这些实例将被停用。` : "该插件当前无关联运行实例。"}`,
        confirmText: "确认删除插件",
        onConfirm: () => {
          state.plugins = state.plugins.filter((p) => p.id !== plugin.id);
          state.jobs.forEach((j) => {
            if (j.pluginId === plugin.id) {
              j.enabled = false;
              j.status = "disabled";
              j.nextRunAt = "插件已移除";
            }
          });
          state.selectedPluginId = state.plugins[0].id;
          state.selectedFileName = Object.keys(state.plugins[0].files)[0];
          state.editorErrorLine = null;
          renderHeaderTelemetry();
          renderPluginsView();
          showToast(`已删除插件「${plugin.name}」`, "ok");
        },
      });
    });

    // Settings: Proxy Pool Modal
    document.getElementById("btn-open-new-proxy").addEventListener("click", () => openProxyDialog(null));
    document.getElementById("form-proxy").addEventListener("submit", (e) => {
      e.preventDefault();
      const editId = document.getElementById("px-edit-id").value;
      const name = document.getElementById("px-name").value.trim();
      const protocol = document.getElementById("px-protocol").value;
      const url = document.getElementById("px-url").value.trim();
      const makeDefault = document.getElementById("px-default").checked;
      if (!name || !url) return;

      if (makeDefault) {
        state.proxies.forEach((p) => {
          p.isDefault = false;
        });
      }

      if (editId) {
        const px = getProxyById(editId);
        if (px) {
          px.name = name;
          px.protocol = protocol;
          px.url = url;
          if (makeDefault) px.isDefault = true;
        }
        showToast(`已更新代理「${name}」`, "ok");
      } else {
        state.proxies.push({
          id: `proxy-${Date.now()}`,
          name,
          url,
          protocol,
          builtin: false,
          isDefault: makeDefault,
          lastLatencyMs: 52,
          lastExitIp: "待检测",
          lastLocation: "待测速归属",
          lastChecked: "尚未检测",
          status: "ok",
        });
        showToast(`已新增命名代理「${name}」`, "ok");
      }

      closeDialog("proxyDialog");
      renderSettingsView();
    });

    // Settings: Notifications
    document.getElementById("tg-enabled-switch").addEventListener("click", () => {
      state.notifications.telegram.enabled = !state.notifications.telegram.enabled;
      renderNotificationsPanel();
    });

    document.getElementById("form-telegram").addEventListener("submit", (e) => {
      e.preventDefault();
      state.notifications.telegram.botMasked = document.getElementById("tg-token").value.trim();
      state.notifications.telegram.chatId = document.getElementById("tg-chat-id").value.trim();
      state.notifications.telegram.attachScreenshot = document.getElementById("tg-attach-shot").checked;
      showToast("Telegram Bot 配置已保存", "ok");
    });

    document.getElementById("btn-test-tg").addEventListener("click", () => {
      const chatId = document.getElementById("tg-chat-id").value.trim();
      if (!chatId) {
        showToast("请先填写 Telegram Chat ID", "err");
        return;
      }
      showToast(`测试消息已送达 Chat ${chatId}（耗时 184 ms）`, "ok");
    });

    document.getElementById("wh-enabled-switch").addEventListener("click", () => {
      state.notifications.webhook.enabled = !state.notifications.webhook.enabled;
      renderNotificationsPanel();
    });

    document.getElementById("form-webhook").addEventListener("submit", (e) => {
      e.preventDefault();
      state.notifications.webhook.method = document.getElementById("wh-method").value;
      state.notifications.webhook.url = document.getElementById("wh-url").value.trim();
      showToast("通用 Webhook 配置已保存", "ok");
    });

    document.getElementById("btn-test-wh").addEventListener("click", () => {
      const url = document.getElementById("wh-url").value.trim();
      if (!url) {
        showToast("请先输入回调 Webhook URL", "err");
        return;
      }
      showToast(`Webhook 测试请求返回 HTTP 200 OK`, "ok");
    });

    document.getElementById("dg-enabled-switch").addEventListener("click", () => {
      state.notifications.dailyDigest.enabled = !state.notifications.dailyDigest.enabled;
      renderNotificationsPanel();
    });

    document.getElementById("dg-time").addEventListener("change", (e) => {
      state.notifications.dailyDigest.time = e.target.value || "11:05";
      renderNotificationsPanel();
    });

    document.getElementById("dg-only-issues").addEventListener("change", (e) => {
      state.notifications.dailyDigest.onlyWhenIssues = e.target.checked;
      renderNotificationsPanel();
    });

    document.getElementById("form-digest").addEventListener("submit", (e) => {
      e.preventDefault();
      state.notifications.dailyDigest.time = document.getElementById("dg-time").value || "11:05";
      state.notifications.dailyDigest.onlyWhenIssues = document.getElementById("dg-only-issues").checked;
      renderNotificationsPanel();
      showToast(`每日合并晨报设置已保存（${state.notifications.dailyDigest.time} CST）`, "ok");
    });

    // Settings: Passkeys CLI Enroll
    document.getElementById("btn-gen-cli-enroll").addEventListener("click", () => {
      const rand = Math.random().toString(16).slice(2, 10);
      state.lastCliToken = `orb_pk_${rand}`;
      const cmd = `orbit auth passkey enroll --host ${state.meta.domain} --token ${state.lastCliToken}`;
      document.getElementById("cli-enroll-cmd").textContent = cmd;
      document.getElementById("passkey-cli-box").classList.remove("hidden");
      showToast("已生成 CLI 一次性通行密钥绑定指令", "ok");
    });

    document.getElementById("btn-copy-cli-cmd").addEventListener("click", async () => {
      const cmd = document.getElementById("cli-enroll-cmd").textContent;
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          await navigator.clipboard.writeText(cmd);
        }
        showToast("绑定指令已复制到剪贴板", "ok");
      } catch {
        showToast("已选中绑定指令，可手动复制", "info");
      }
    });

    document.getElementById("btn-simulate-enroll").addEventListener("click", () => {
      const idx = state.passkeys.length + 1;
      state.passkeys.push({
        id: `pk-${Date.now()}`,
        label: `硬件安全密钥 #${idx}`,
        aaguid: `${Math.random().toString(16).slice(2, 10)}-41b8-9c2a-8d71-${Math.random().toString(16).slice(2, 14)}`,
        createdAt: formatDateMinute(state.clockDate),
        lastUsedAt: "刚刚绑定",
        device: "FIDO2 平台认证器",
      });
      document.getElementById("passkey-cli-box").classList.add("hidden");
      renderSettingsView();
      showToast("新通行密钥已完成注册并生效", "ok");
    });

    // Gate View Controls
    document.getElementById("btn-passkey-login").addEventListener("click", handlePasskeyUnlock);

    document.getElementById("btn-toggle-recovery").addEventListener("click", () => {
      const panel = document.getElementById("recovery-panel");
      const expanded = panel.classList.toggle("hidden") === false;
      document.getElementById("btn-toggle-recovery").setAttribute("aria-expanded", expanded ? "true" : "false");
      if (expanded) document.getElementById("recovery-code-input").focus();
    });

    document.getElementById("recovery-panel").addEventListener("submit", (e) => {
      e.preventDefault();
      const val = document.getElementById("recovery-code-input").value.trim();
      const statusBox = document.getElementById("gate-status");
      if (val.length < 6) {
        statusBox.className = "gate-status-box is-err";
        statusBox.innerHTML = `${icon("alert", 15)}<span>请输入有效的一次性恢复链接或至少 6 位 CLI 登录码。</span>`;
        return;
      }
      statusBox.className = "gate-status-box is-ok";
      statusBox.innerHTML = `${icon("checkCircle", 15)}<span>一次性恢复凭证校验通过，正在恢复会话...</span>`;
      setTimeout(() => {
        navigateTo("overview");
        showToast("已通过一次性恢复码解锁控制台", "ok");
      }, 450);
    });

    // Universal Confirm OK
    document.getElementById("btn-confirm-ok").addEventListener("click", () => {
      const fn = state.pendingConfirmFn;
      state.pendingConfirmFn = null;
      closeDialog("confirmDialog");
      if (typeof fn === "function") fn();
    });
  }

  /* ========================================================================
     16. Bootstrap & Timers
     ======================================================================== */

  function bootstrap() {
    hydrateIcons(document);
    initDialogBehaviors();
    bindAllEvents();

    renderHeaderTelemetry();
    renderOverview();
    renderPluginsView();
    renderSettingsView();

    // Trigger signature entrance animation on initial load
    requestAnimationFrame(() => {
      document.body.classList.add("has-entered");
    });

    // 1-second live server clock + browser queue progression + QR countdown
    setInterval(() => {
      state.clockDate = new Date(state.clockDate.getTime() + 1000);
      renderHeaderTelemetry();
      tickBrowserEngine();

      if (document.getElementById("rescueDialog").open && state.activeRescueTab === "qr" && !state.qrBusy) {
        state.qrCountdown = state.qrCountdown > 1 ? state.qrCountdown - 1 : 120;
        updateQrSlotCaption();
      }
    }, 1000);
  }

  bootstrap();
})();
