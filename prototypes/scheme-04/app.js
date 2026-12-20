(function () {
  "use strict";

  const MOCK = window.ORBIT_MOCK;
  const ICONS = window.ORBIT_ICONS;
  if (!MOCK || !ICONS) {
    console.error("Orbit shared mock data or icons failed to load.");
    return;
  }

  /* ========================================================================
     1. Reactive State (deep cloned from ORBIT_MOCK)
     ======================================================================== */
  const state = {
    view: "jobs", // jobs | plugins | settings
    locked: false,
    motionPaused: window.matchMedia("(prefers-reduced-motion: reduce)").matches,
    filterStatus: "all",
    filterEngine: "all",
    searchQuery: "",
    selectedJobId: null,
    selectedPluginId: MOCK.plugins[0].id,
    selectedPluginFile: Object.keys(MOCK.plugins[0].files)[0],
    pluginDrafts: {}, // { [pluginId]: { [fileName]: code } }
    pluginErrorLine: null,
    rescueJobId: null,
    rescueTab: "qr",
    rescueQrSlot: "tv",
    islandExpanded: false,
    meta: JSON.parse(JSON.stringify(MOCK.meta)),
    proxies: JSON.parse(JSON.stringify(MOCK.proxies)),
    notifications: JSON.parse(JSON.stringify(MOCK.notifications)),
    passkeys: JSON.parse(JSON.stringify(MOCK.passkeys)),
    plugins: JSON.parse(JSON.stringify(MOCK.plugins)).map((p) => ({
      ...p,
      isBuiltin: true,
    })),
    jobs: JSON.parse(JSON.stringify(MOCK.jobs)),
    // Live browser queue runtime
    activeElapsedSec: 12,
    activeTargetSec: 26,
    activeJobLogCursor: 0,
    prevJobStatus: {},
    confirmHandler: null,
    clockDate: new Date(2026, 11, 20, 15, 40, 18),
  };

  /* ========================================================================
     2. Utilities
     ======================================================================== */
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  function escHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function icon(name, size = 16) {
    return ICONS[name] ? ICONS[name](size) : "";
  }

  function hydrateIcons(root = document) {
    $$("[data-icon]", root).forEach((el) => {
      const name = el.getAttribute("data-icon");
      const size = Number(el.getAttribute("data-icon-size")) || 16;
      if (ICONS[name]) {
        el.innerHTML = ICONS[name](size);
      }
    });
  }

  function pad2(n) {
    return String(n).padStart(2, "0");
  }

  function formatTimeNow() {
    const d = state.clockDate;
    return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
  }

  function formatDateTimeNow() {
    const d = state.clockDate;
    return `2026-12-20 ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  }

  function showToast(message, tone = "info", opts = {}) {
    if (state.locked && !opts.allowOnLock) return;
    const stack = $("#toast-stack");
    if (!stack) return;
    while (stack.children.length >= 2) {
      stack.firstElementChild.remove();
    }
    const iconName =
      tone === "ok"
        ? "checkCircle"
        : tone === "warn"
        ? "alert"
        : tone === "error"
        ? "xCircle"
        : "activity";
    const item = document.createElement("div");
    item.className = "toast-item";
    item.dataset.tone = tone;
    item.innerHTML = `<span class="toast-dot">${icon(iconName, 16)}</span><span>${escHtml(message)}</span>`;
    stack.appendChild(item);
    setTimeout(() => {
      item.style.opacity = "0";
      item.style.transform = "translateY(8px)";
      item.style.transition = "opacity 0.22s ease, transform 0.22s ease";
      setTimeout(() => item.remove(), 240);
    }, 3000);
  }

  function getProxyById(id) {
    return state.proxies.find((p) => p.id === id) || state.proxies[0];
  }

  function getJobById(id) {
    return state.jobs.find((j) => j.id === id);
  }

  function getPluginById(id) {
    return state.plugins.find((p) => p.id === id);
  }

  function getQueuePosition(jobId) {
    const idx = state.meta.browserQueue.queuedJobIds.indexOf(jobId);
    return idx === -1 ? 0 : idx + 1;
  }

  /* ========================================================================
     3. Theme Controller (<meta name="color-scheme"> per modern-web-guidance)
     ======================================================================== */
  const THEME_STORAGE_KEY = "orbit-scheme04-color-scheme";
  const colorSchemeMeta = $('meta[name="color-scheme"]');
  const darkMediaQuery = window.matchMedia("(prefers-color-scheme: dark)");

  function getSystemScheme() {
    return darkMediaQuery.matches ? "dark" : "light";
  }

  function getStoredScheme() {
    try {
      const val = localStorage.getItem(THEME_STORAGE_KEY);
      return val === "light" || val === "dark" ? val : null;
    } catch {
      return null;
    }
  }

  function getEffectiveScheme() {
    const metaVal = colorSchemeMeta ? colorSchemeMeta.content : "light dark";
    if (metaVal === "dark" || metaVal === "light") return metaVal;
    return getSystemScheme();
  }

  function toggleTheme() {
    const current = getEffectiveScheme();
    const target = current === "dark" ? "light" : "dark";
    const sys = getSystemScheme();
    try {
      if (target !== sys) {
        localStorage.setItem(THEME_STORAGE_KEY, target);
        colorSchemeMeta.content = target;
      } else {
        localStorage.removeItem(THEME_STORAGE_KEY);
        colorSchemeMeta.content = "light dark";
      }
    } catch {
      colorSchemeMeta.content = target;
    }
    opticalBackdrop.syncTheme();
    showToast(target === "dark" ? "已切换至深色外观" : "已切换至浅色外观", "info", { allowOnLock: true });
  }

  window.addEventListener("storage", (e) => {
    if (e.key === THEME_STORAGE_KEY && colorSchemeMeta) {
      colorSchemeMeta.content =
        e.newValue === "light" || e.newValue === "dark" ? e.newValue : "light dark";
      opticalBackdrop.syncTheme();
    }
  });

  darkMediaQuery.addEventListener("change", () => {
    // Never remove stored override when OS changes; only repaint canvas if following system
    opticalBackdrop.syncTheme();
  });

  /* ========================================================================
     4. Atmospheric Fluid Optical Canvas (Aurora Caustics + Orbital Arcs)
     ======================================================================== */
  const opticalBackdrop = (function () {
    const canvas = $("#optical-canvas");
    const ctx = canvas ? canvas.getContext("2d", { alpha: false }) : null;
    let width = 0;
    let height = 0;
    let rafId = null;
    let t = 0;
    let pointerX = 0.5;
    let pointerY = 0.35;
    let smoothPx = 0.5;
    let smoothPy = 0.35;
    let themeBlend = getEffectiveScheme() === "dark" ? 1 : 0; // 0=light, 1=dark

    const orbs = [
      { bx: 0.18, by: 0.22, rx: 0.14, ry: 0.11, sp: 0.00022, ph: 0.4, r: 0.46, lc: [96, 165, 250], dc: [14, 165, 233], la: 0.44, da: 0.34 },
      { bx: 0.80, by: 0.20, rx: 0.13, ry: 0.14, sp: 0.00018, ph: 2.1, r: 0.44, lc: [94, 234, 212], dc: [20, 184, 166], la: 0.40, da: 0.28 },
      { bx: 0.52, by: 0.72, rx: 0.16, ry: 0.12, sp: 0.00015, ph: 3.9, r: 0.52, lc: [167, 139, 250], dc: [99, 102, 241], la: 0.34, da: 0.30 },
      { bx: 0.84, by: 0.82, rx: 0.11, ry: 0.10, sp: 0.00024, ph: 5.2, r: 0.38, lc: [253, 224, 140], dc: [56, 189, 248], la: 0.36, da: 0.22 },
      { bx: 0.16, by: 0.80, rx: 0.12, ry: 0.13, sp: 0.00019, ph: 1.3, r: 0.40, lc: [125, 211, 252], dc: [129, 140, 248], la: 0.38, da: 0.26 },
    ];

    function lerp(a, b, k) {
      return a + (b - a) * k;
    }

    function resize() {
      if (!canvas) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      width = window.innerWidth;
      height = window.innerHeight;
      canvas.width = Math.max(1, Math.floor(width * dpr * 0.72));
      canvas.height = Math.max(1, Math.floor(height * dpr * 0.72));
      renderFrame(false);
    }

    function renderFrame(advance = true) {
      if (!ctx || !canvas) return;
      const w = canvas.width;
      const h = canvas.height;
      const targetBlend = getEffectiveScheme() === "dark" ? 1 : 0;
      themeBlend = advance ? lerp(themeBlend, targetBlend, 0.09) : targetBlend;
      smoothPx = advance ? lerp(smoothPx, pointerX, 0.04) : pointerX;
      smoothPy = advance ? lerp(smoothPy, pointerY, 0.04) : pointerY;

      // Base sky / abyssal gradient
      const topR = Math.round(lerp(226, 5, themeBlend));
      const topG = Math.round(lerp(236, 10, themeBlend));
      const topB = Math.round(lerp(249, 22, themeBlend));
      const botR = Math.round(lerp(237, 8, themeBlend));
      const botG = Math.round(lerp(242, 16, themeBlend));
      const botB = Math.round(lerp(252, 34, themeBlend));

      const baseGrad = ctx.createLinearGradient(0, 0, w, h);
      baseGrad.addColorStop(0, `rgb(${topR}, ${topG}, ${topB})`);
      baseGrad.addColorStop(1, `rgb(${botR}, ${botG}, ${botB})`);
      ctx.fillStyle = baseGrad;
      ctx.fillRect(0, 0, w, h);

      // Luminous fluid caustics
      const minDim = Math.max(w, h);
      for (const o of orbs) {
        const cx =
          (o.bx + Math.sin(t * o.sp + o.ph) * o.rx + (smoothPx - 0.5) * 0.06) * w;
        const cy =
          (o.by + Math.cos(t * o.sp * 1.15 + o.ph) * o.ry + (smoothPy - 0.5) * 0.05) * h;
        const rad = minDim * o.r;
        const r = Math.round(lerp(o.lc[0], o.dc[0], themeBlend));
        const g = Math.round(lerp(o.lc[1], o.dc[1], themeBlend));
        const b = Math.round(lerp(o.lc[2], o.dc[2], themeBlend));
        const a = lerp(o.la, o.da, themeBlend);

        const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, rad);
        grad.addColorStop(0, `rgba(${r}, ${g}, ${b}, ${a.toFixed(3)})`);
        grad.addColorStop(0.55, `rgba(${r}, ${g}, ${b}, ${(a * 0.34).toFixed(3)})`);
        grad.addColorStop(1, `rgba(${r}, ${g}, ${b}, 0)`);
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, w, h);
      }

      // Subtle architectural orbital rings etched into the depth plane
      ctx.save();
      ctx.translate(w * (0.52 + (smoothPx - 0.5) * 0.03), h * (0.44 + (smoothPy - 0.5) * 0.03));
      ctx.rotate(-0.28 + Math.sin(t * 0.00008) * 0.04);
      const ringAlpha = lerp(0.18, 0.10, themeBlend);
      ctx.strokeStyle = themeBlend > 0.5
        ? `rgba(148, 218, 255, ${ringAlpha})`
        : `rgba(255, 255, 255, ${ringAlpha + 0.25})`;
      ctx.lineWidth = Math.max(1, w * 0.0011);

      for (let i = 0; i < 3; i++) {
        ctx.beginPath();
        ctx.ellipse(0, 0, minDim * (0.28 + i * 0.14), minDim * (0.11 + i * 0.055), 0, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.restore();
    }

    function loop() {
      if (state.motionPaused) {
        rafId = null;
        return;
      }
      t += 16.6;
      renderFrame(true);
      rafId = requestAnimationFrame(loop);
    }

    function start() {
      if (state.motionPaused) {
        renderFrame(false);
        return;
      }
      if (!rafId) {
        rafId = requestAnimationFrame(loop);
      }
    }

    function stop() {
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
    }

    function syncTheme() {
      if (state.motionPaused) {
        renderFrame(false);
      }
    }

    window.addEventListener("resize", resize);
    window.addEventListener(
      "pointermove",
      (e) => {
        if (window.innerWidth > 0 && window.innerHeight > 0) {
          pointerX = e.clientX / window.innerWidth;
          pointerY = e.clientY / window.innerHeight;
        }
      },
      { passive: true }
    );

    resize();
    return { start, stop, syncTheme, renderOnce: () => renderFrame(false) };
  })();

  function updateMotionUi() {
    document.body.dataset.motion = state.motionPaused ? "paused" : "running";
    $$(".motion-toggle-btn").forEach((btn) => {
      const label = state.motionPaused ? "恢复背景动效" : "暂停背景动效";
      btn.setAttribute("aria-label", label);
      btn.setAttribute("title", label);
      const slot = $(".icon-slot", btn);
      if (slot) slot.innerHTML = icon(state.motionPaused ? "play" : "pause", 16);
    });
    if (state.motionPaused) {
      opticalBackdrop.stop();
    } else {
      opticalBackdrop.start();
    }
  }

  /* ========================================================================
     5. Pointer-Tracked Specular Glass Sheen
     ======================================================================== */
  let sheenRaf = 0;
  let lastPointerEvt = null;
  document.addEventListener(
    "pointermove",
    (e) => {
      lastPointerEvt = e;
      if (sheenRaf) return;
      sheenRaf = requestAnimationFrame(() => {
        sheenRaf = 0;
        const ev = lastPointerEvt;
        if (!ev) return;
        const target = ev.target && ev.target.closest ? ev.target.closest("[data-sheen]") : null;
        if (!target) return;
        const rect = target.getBoundingClientRect();
        target.style.setProperty("--mx", `${(ev.clientX - rect.left).toFixed(1)}px`);
        target.style.setProperty("--my", `${(ev.clientY - rect.top).toFixed(1)}px`);
      });
    },
    { passive: true }
  );

  /* ========================================================================
     6. Native <dialog> Top-Layer Helpers & Fallbacks (modern-web-guidance)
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

  async function closeTopLayer(dialog) {
    if (!dialog || !dialog.open) return;
    if (!supportsTopLayerExit()) {
      dialog.setAttribute("data-closing", "");
      const animations = dialog.getAnimations({ subtree: true });
      if (animations.length > 0) {
        await Promise.race([
          Promise.allSettled(animations.map((a) => a.finished)),
          new Promise((r) => setTimeout(r, 450)),
        ]);
      }
      if (!dialog.hasAttribute("data-closing")) return;
      dialog.removeAttribute("data-closing");
    }
    dialog.close();
  }

  function openModal(dialog) {
    if (!dialog) return;
    dialog.removeAttribute("data-closing");
    if (!dialog.open) {
      dialog.showModal();
    }
  }

  function initDialogs() {
    const dialogs = $$("dialog");
    const hasNativeClosedBy = "closedBy" in HTMLDialogElement.prototype;

    const isOutside = (e, dialog) => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };

    dialogs.forEach((dialog) => {
      // Fallback for browsers without native closedby="any"
      if (!hasNativeClosedBy && dialog.getAttribute("closedby") === "any") {
        let pressedOutside = false;
        dialog.addEventListener("pointerdown", (e) => {
          pressedOutside = isOutside(e, dialog);
        });
        dialog.addEventListener("pointerup", (e) => {
          if (pressedOutside && isOutside(e, dialog)) {
            closeTopLayer(dialog);
          }
          pressedOutside = false;
        });
      }

      // Route Esc / cancel through animated exit when top-layer exit fallback is needed
      dialog.addEventListener("cancel", (e) => {
        if (!supportsTopLayerExit()) {
          e.preventDefault();
          closeTopLayer(dialog);
        }
      });

      // Reset returnValue on close so stale values never leak
      dialog.addEventListener("close", () => {
        dialog.removeAttribute("data-closing");
        dialog.returnValue = "";
      });
    });

    // Declarative close buttons inside dialogs
    document.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-close-dialog]");
      if (!btn) return;
      const id = btn.getAttribute("data-close-dialog");
      const dlg = document.getElementById(id);
      if (dlg) closeTopLayer(dlg);
    });
  }

  function openConfirmDialog({ title, desc, confirmLabel = "确认删除", onConfirm }) {
    const dlg = $("#confirm-dialog");
    $("#confirm-title").textContent = title;
    $("#confirm-desc").textContent = desc;
    $("#confirm-ok-btn").textContent = confirmLabel;
    state.confirmHandler = onConfirm;
    openModal(dlg);
    $("#confirm-cancel-btn").focus();
  }

  /* ========================================================================
     7. View Transitions & Floating Dock Navigation
     ======================================================================== */
  function updateDockIndicator() {
    const dock = $("#floating-dock");
    const indicator = $("#dock-indicator");
    if (!dock || !indicator) return;
    const activeBtn = dock.querySelector('.dock-item[aria-selected="true"]');
    if (!activeBtn) return;
    indicator.style.width = `${activeBtn.offsetWidth}px`;
    indicator.style.transform = `translateX(${activeBtn.offsetLeft - 6}px)`;
  }

  function applyViewDOM(viewName) {
    state.view = viewName;
    $$(".view-section").forEach((sec) => {
      sec.hidden = sec.getAttribute("data-view") !== viewName;
    });
    $$(".dock-item").forEach((btn) => {
      btn.setAttribute("aria-selected", btn.getAttribute("data-nav") === viewName ? "true" : "false");
    });
    requestAnimationFrame(updateDockIndicator);
  }

  function switchView(viewName) {
    if (state.view === viewName) return;
    const focusHeading = () => {
      const heading = document.getElementById(`heading-${viewName}`);
      if (heading) heading.focus({ preventScroll: true });
    };

    if (!document.startViewTransition || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      applyViewDOM(viewName);
      window.scrollTo({ top: 0, behavior: "instant" });
      focusHeading();
      return;
    }

    const vt = document.startViewTransition(() => {
      applyViewDOM(viewName);
      window.scrollTo({ top: 0, behavior: "instant" });
    });
    vt.finished.finally(focusHeading);
  }

  /* ========================================================================
     8. Neutral Passkey Lock Screen (Capability #1)
     ======================================================================== */
  function setLocked(locked) {
    const apply = () => {
      state.locked = locked;
      $("#lock-screen").hidden = !locked;
      $("#app-shell").hidden = locked;
      if (!locked) {
        requestAnimationFrame(updateDockIndicator);
      } else {
        // Collapse dynamic island & clear console toasts so lock screen remains strictly neutral
        setIslandExpanded(false);
        const toastStack = $("#toast-stack");
        if (toastStack) toastStack.innerHTML = "";
        resetLockScreenUi();
      }
    };

    const routeFocus = () => {
      if (locked) {
        $(".lock-title")?.focus();
      } else {
        document.getElementById(`heading-${state.view}`)?.focus();
      }
    };

    if (!document.startViewTransition || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      apply();
      routeFocus();
      return;
    }

    const vt = document.startViewTransition(apply);
    vt.finished.finally(routeFocus);
  }

  function resetLockScreenUi() {
    const statusPill = $("#passkey-status-pill");
    const emblem = $(".lock-emblem");
    const btn = $("#btn-passkey-login");
    if (statusPill) statusPill.hidden = true;
    if (emblem) emblem.dataset.verifying = "false";
    if (btn) btn.disabled = false;
    $("#recovery-error").hidden = true;
  }

  function handlePasskeyLogin() {
    const btn = $("#btn-passkey-login");
    const statusPill = $("#passkey-status-pill");
    const statusText = $("#passkey-status-text");
    const emblem = $(".lock-emblem");
    btn.disabled = true;
    emblem.dataset.verifying = "true";
    statusPill.hidden = false;
    statusText.textContent = "正在调起通行密钥验证器…";

    setTimeout(() => {
      statusText.textContent = "通行密钥验证通过";
    }, 520);

    setTimeout(() => {
      setLocked(false);
      showToast("通行密钥验证成功，欢迎回到 Orbit", "ok");
    }, 1020);
  }

  /* ========================================================================
     9. Dynamic Island Browser Mutex Queue & Live Runner (Capability #3)
     ======================================================================== */
  function setIslandExpanded(expanded) {
    state.islandExpanded = expanded;
    const island = $("#dynamic-island");
    const trigger = $("#island-trigger");
    const panel = $("#island-panel");
    if (!island || !trigger || !panel) return;
    island.dataset.expanded = expanded ? "true" : "false";
    trigger.setAttribute("aria-expanded", expanded ? "true" : "false");
    panel.hidden = !expanded;
  }

  function renderDynamicIsland() {
    const q = state.meta.browserQueue;
    const activeJob = q.activeJobId ? getJobById(q.activeJobId) : null;
    const busy = Boolean(activeJob);
    const queuedCount = q.queuedJobIds.length;

    const pulse = $("#island-pulse");
    const slotCount = $("#island-slot-count");
    const summary = $("#island-summary");
    const queueBadge = $("#island-queue-badge");
    const memText = $("#island-mem-text");

    if (pulse) pulse.dataset.state = busy ? "busy" : "idle";
    if (slotCount) {
      slotCount.dataset.state = busy ? "busy" : "idle";
      slotCount.textContent = busy ? `1/${q.maxConcurrency}` : `0/${q.maxConcurrency}`;
    }
    if (summary) {
      summary.textContent = busy
        ? `${activeJob.name} · ${state.activeElapsedSec}s`
        : "浏览器通道空闲";
    }
    if (queueBadge) {
      queueBadge.hidden = queuedCount === 0;
      queueBadge.textContent = `排队 ${queuedCount}`;
    }
    if (memText) {
      const m = state.meta.hostMemory;
      memText.textContent = `${(m.usedMb / 1024).toFixed(2)} / ${(m.totalMb / 1024).toFixed(2)} GB`;
    }

    // Active Box
    const activeBox = $("#island-active-box");
    if (activeBox) {
      if (activeJob) {
        activeBox.className = "island-active-box";
        const latestLog = activeJob.logs[activeJob.logs.length - 1] || "正在初始化浏览器环境…";
        activeBox.innerHTML = `
          <div class="island-active-top">
            <span class="island-active-name">${escHtml(activeJob.name)}</span>
            <span class="island-active-meta mono">${escHtml(activeJob.engine)} · ${state.activeElapsedSec}s</span>
          </div>
          <div class="island-active-log mono" title="${escHtml(latestLog)}">${escHtml(latestLog)}</div>
          <div class="island-active-actions">
            <span class="island-active-meta">互斥锁占用中</span>
            <button type="button" class="island-log-btn" data-island-inspect="${escHtml(activeJob.id)}">
              ${icon("terminal", 13)}
              <span>查看实时日志</span>
            </button>
          </div>
        `;
      } else {
        activeBox.className = "island-active-box idle";
        activeBox.innerHTML = `
          <div class="island-active-top">
            <span class="island-active-name">当前无浏览器任务运行</span>
            <span class="island-active-meta mono">空闲 0/1</span>
          </div>
          <div class="island-active-meta">点击任意浏览器任务的「立即执行」将自动申请互斥锁</div>
        `;
      }
    }

    // Queue List
    const queueList = $("#island-queue-list");
    if (queueList) {
      if (queuedCount === 0) {
        queueList.innerHTML = `<div class="island-queue-empty">暂无排队任务</div>`;
      } else {
        queueList.innerHTML = q.queuedJobIds
          .map((id, idx) => {
            const job = getJobById(id);
            if (!job) return "";
            return `
              <div class="island-queue-item">
                <div style="display:flex;align-items:center;gap:8px;min-width:0;">
                  <span class="island-queue-pos mono">#${idx + 1}</span>
                  <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escHtml(job.name)}</span>
                </div>
                <button type="button" class="island-log-btn" data-island-inspect="${escHtml(job.id)}">
                  <span class="mono">${escHtml(job.engine)}</span>
                </button>
              </div>
            `;
          })
          .join("");
      }
    }
  }

  function startBrowserJob(job) {
    state.meta.browserQueue.activeJobId = job.id;
    state.meta.browserQueue.activeEngine = job.engine;
    state.activeElapsedSec = 0;
    state.activeTargetSec = 6;
    state.activeJobLogCursor = 0;
    state.meta.hostMemory.usedMb = 2140;

    job.status = "running";
    job.slotTag = "占用浏览器中";
    job.lastRunAt = "正在执行 (0s)";
    job.summary = `正在通过 ${job.engine} 执行自动化流程（已获取全局浏览器互斥锁 1/1）`;
    const proxy = getProxyById(job.proxyId);
    job.logs.push(
      `${formatTimeNow()} [INFO] 获取全局浏览器互斥锁 (1/1)，引擎=${job.engine}，出口=${proxy.name}`
    );

    renderAllJobSurfaces();
  }

  function completeActiveBrowserJob() {
    const activeId = state.meta.browserQueue.activeJobId;
    if (!activeId) return;
    const job = getJobById(activeId);
    const dur = Math.max(4.2, Number((state.activeElapsedSec + 0.4).toFixed(1)));

    if (job) {
      job.status = "ok";
      job.lastRunAt = "刚刚";
      job.lastDurationSec = dur;
      job.slotTag = job.engine === "chromium" ? "tv · I1" : job.engine;
      job.summary = `手动/队列执行成功（耗时 ${dur}s，验证一次通过并释放浏览器进程）`;
      job.streak7d = [...job.streak7d.slice(1), "ok"];
      job.logs.push(
        `${formatTimeNow()} [INFO] 执行完成，耗时 ${dur}s，释放全局浏览器互斥锁`
      );
      showToast(`「${job.name}」执行完成（${dur}s）`, "ok");
    }

    state.meta.browserQueue.activeJobId = null;
    state.meta.hostMemory.usedMb = 1860;

    // Auto-promote next queued browser job
    if (state.meta.browserQueue.queuedJobIds.length > 0) {
      const nextId = state.meta.browserQueue.queuedJobIds.shift();
      const nextJob = getJobById(nextId);
      if (nextJob && nextJob.enabled) {
        startBrowserJob(nextJob);
        showToast(`队列自动推进：「${nextJob.name}」已获取浏览器锁`, "info");
        return;
      }
    }

    renderAllJobSurfaces();
  }

  function triggerJobRun(jobId) {
    const job = getJobById(jobId);
    if (!job) return;
    if (!job.enabled) {
      showToast("该实例已停用，请先开启后再执行", "warn");
      return;
    }
    if (job.status === "running") return;
    if (getQueuePosition(job.id) > 0) {
      showToast(`「${job.name}」已在浏览器排队中`, "info");
      return;
    }

    if (job.needsBrowser) {
      if (state.meta.browserQueue.activeJobId) {
        state.meta.browserQueue.queuedJobIds.push(job.id);
        const pos = state.meta.browserQueue.queuedJobIds.length;
        job.slotTag = `排队 #${pos}`;
        job.logs.push(
          `${formatTimeNow()} [INFO] 浏览器通道繁忙 (1/1)，已进入等待队列第 ${pos} 位`
        );
        renderAllJobSurfaces();
        showToast(`「${job.name}」已加入浏览器互斥队列（第 ${pos} 位）`, "warn");
      } else {
        startBrowserJob(job);
        showToast(`「${job.name}」已获取浏览器锁开始执行`, "info");
      }
    } else {
      // Pure HTTP fast-lane: runs immediately in parallel without waiting for browser lock
      const prevSummary = job.summary;
      job.status = "running";
      job.lastRunAt = "正在执行…";
      job.summary = "纯 HTTP 通道免排队直通执行中…";
      const proxy = getProxyById(job.proxyId);
      job.logs.push(
        `${formatTimeNow()} [INFO] 纯 HTTP 模式免排队直接执行 (proxy=${proxy.name})`
      );
      renderAllJobSurfaces();
      showToast(`「${job.name}」纯 HTTP 通道立即执行`, "info");

      setTimeout(() => {
        const dur = Number((1.1 + Math.random() * 1.4).toFixed(1));
        job.status = "ok";
        job.lastRunAt = "刚刚";
        job.lastDurationSec = dur;
        job.summary = prevSummary.includes("暂停")
          ? `纯 HTTP 执行成功，耗时 ${dur}s`
          : `本次执行成功（耗时 ${dur}s）· ${prevSummary.replace(/^本次执行成功.*?·\s*/, "")}`;
        job.streak7d = [...job.streak7d.slice(1), "ok"];
        job.logs.push(`${formatTimeNow()} [INFO] 响应 200 OK，执行成功（耗时 ${dur}s）`);
        renderAllJobSurfaces();
        showToast(`「${job.name}」HTTP 执行成功（${dur}s）`, "ok");
      }, 1900);
    }
  }

  // Heartbeat scheduler (1s tick for clock, active elapsed timer, log streaming & queue handoff)
  setInterval(() => {
    state.clockDate = new Date(state.clockDate.getTime() + 1000);
    const clockEl = $("#brand-clock");
    if (clockEl) {
      clockEl.textContent = `CST ${pad2(state.clockDate.getHours())}:${pad2(state.clockDate.getMinutes())}`;
    }

    const activeId = state.meta.browserQueue.activeJobId;
    if (activeId) {
      const job = getJobById(activeId);
      state.activeElapsedSec += 1;
      if (job) {
        job.lastRunAt = `正在执行 (${state.activeElapsedSec}s)`;
        const midSteps = [
          "启动隔离浏览器上下文并注入持久化指纹配置…",
          "检测人机挑战组件，正在等待校验令牌回传…",
          "已提交业务接口响应，正在核验结果并保存会话快照…",
        ];
        if (
          state.activeElapsedSec % 3 === 0 &&
          state.activeJobLogCursor < midSteps.length
        ) {
          job.logs.push(`${formatTimeNow()} [INFO] ${midSteps[state.activeJobLogCursor]}`);
          state.activeJobLogCursor += 1;
          if ($("#job-drawer").open && state.selectedJobId === job.id) {
            renderJobDrawer(job.id);
          }
        }
      }

      if (state.activeElapsedSec >= state.activeTargetSec) {
        completeActiveBrowserJob();
      } else {
        renderDynamicIsland();
        // Lightweight live elapsed update inside the running card without full DOM rebuild
        const runningMeta = document.querySelector(`[data-running-elapsed="${activeId}"]`);
        if (runningMeta) {
          runningMeta.textContent = `正在执行 (${state.activeElapsedSec}s)`;
        }
      }
    }
  }, 1000);

  /* ========================================================================
     10. View 1: Task Instances Rendering & Interactions (Capability #2)
     ======================================================================== */
  function statusIconName(status) {
    switch (status) {
      case "ok": return "checkCircle";
      case "running": return "activity";
      case "need_action": return "alert";
      case "failed": return "xCircle";
      case "queued": return "clock";
      default: return "pause";
    }
  }

  function renderDockBadges() {
    const issueCount = state.jobs.filter(
      (j) => j.status === "need_action" || j.status === "failed"
    ).length;
    const badge = $("#dock-badge-jobs");
    if (badge) {
      badge.hidden = issueCount === 0;
      badge.textContent = String(issueCount);
    }
    const pCount = $("#dock-count-plugins");
    if (pCount) pCount.textContent = String(state.plugins.length);
  }

  function renderStatusFilters() {
    const counts = {
      all: state.jobs.length,
      need_action: state.jobs.filter((j) => j.status === "need_action").length,
      failed: state.jobs.filter((j) => j.status === "failed").length,
      running: state.jobs.filter((j) => j.status === "running" || getQueuePosition(j.id) > 0).length,
      ok: state.jobs.filter((j) => j.status === "ok" && getQueuePosition(j.id) === 0).length,
      disabled: state.jobs.filter((j) => j.status === "disabled").length,
    };

    const defs = [
      { id: "all", label: "全部" },
      { id: "need_action", label: "待人工介入" },
      { id: "failed", label: "执行失败" },
      { id: "running", label: "执行 / 排队" },
      { id: "ok", label: "正常" },
      { id: "disabled", label: "已停用" },
    ];

    const strip = $("#status-filter-strip");
    if (strip) {
      strip.innerHTML = defs
        .map(
          (d) => `
            <button
              type="button"
              class="filter-chip"
              role="tab"
              data-filter="${d.id}"
              aria-selected="${state.filterStatus === d.id ? "true" : "false"}"
            >
              <span>${d.label}</span>
              <span class="chip-count">${counts[d.id]}</span>
            </button>
          `
        )
        .join("");
    }

    const heroSummary = $("#jobs-hero-summary");
    if (heroSummary) {
      const issues = counts.need_action + counts.failed;
      heroSummary.textContent =
        issues > 0
          ? `共 ${counts.all} 个调度实例 · 运行正常 ${counts.ok} 项，${issues} 项待处理`
          : `共 ${counts.all} 个调度实例 · 全部启用实例状态正常`;
    }
  }

  function renderJobsGrid() {
    const grid = $("#jobs-grid");
    if (!grid) return;

    const q = state.searchQuery.trim().toLowerCase();
    const filtered = state.jobs.filter((job) => {
      const qPos = getQueuePosition(job.id);
      if (state.filterStatus !== "all") {
        if (state.filterStatus === "running") {
          if (job.status !== "running" && qPos === 0) return false;
        } else if (state.filterStatus === "ok") {
          if (job.status !== "ok" || qPos > 0) return false;
        } else if (job.status !== state.filterStatus) {
          return false;
        }
      }
      if (state.filterEngine === "browser" && !job.needsBrowser) return false;
      if (state.filterEngine === "http" && job.needsBrowser) return false;
      if (q) {
        const proxy = getProxyById(job.proxyId);
        const hay = `${job.name} ${job.pluginName} ${job.summary} ${proxy ? proxy.name : ""} ${job.engine}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    if (filtered.length === 0) {
      grid.innerHTML = `
        <div class="lg-surface empty-state">
          <p style="margin:0 0 12px;font-size:15px;">当前筛选条件下暂无匹配的任务实例</p>
          <button type="button" class="lg-btn lg-btn-glass" id="btn-reset-filters">重置筛选条件</button>
        </div>
      `;
      return;
    }

    grid.innerHTML = filtered
      .map((job) => {
        const proxy = getProxyById(job.proxyId);
        const qPos = getQueuePosition(job.id);
        const displayStatus = qPos > 0 ? "queued" : job.status;
        const displayLabel =
          qPos > 0 ? `排队 #${qPos}` : MOCK.statusLabels[job.status] || job.status;
        const notifyLabel = MOCK.notifyPolicyLabels[job.notifyPolicy] || job.notifyPolicy;
        const engineLabel =
          job.engine === "http"
            ? "纯 HTTP"
            : job.engine === "chromium"
            ? "Chromium"
            : "Camoufox";
        const canRun = job.enabled && job.status !== "running" && qPos === 0;

        let contextualBtn = "";
        if (job.status === "need_action") {
          contextualBtn = `
            <button type="button" class="lg-btn lg-btn-amber lg-btn-sm" data-card-rescue="${escHtml(job.id)}">
              ${icon("qr", 14)}
              <span>会话急救</span>
            </button>
          `;
        } else if (job.status === "failed" && job.screenshot) {
          contextualBtn = `
            <button type="button" class="lg-btn lg-btn-glass lg-btn-sm" data-card-shot="${escHtml(job.id)}">
              ${icon("image", 14)}
              <span>现场截图</span>
            </button>
          `;
        }

        const streakHtml = job.streak7d
          .map((s) => `<span class="streak-cell" data-s="${escHtml(s)}" title="${escHtml(MOCK.statusLabels[s] || s)}"></span>`)
          .join("");

        return `
          <article class="lg-surface job-card" data-sheen data-job-id="${escHtml(job.id)}" data-status="${escHtml(job.status)}" tabindex="0" aria-label="打开 ${escHtml(job.name)} 详情">
            <div class="job-card-top">
              <div class="job-badges">
                <span class="status-pill" data-status="${escHtml(displayStatus)}">
                  ${icon(statusIconName(displayStatus), 13)}
                  <span>${escHtml(displayLabel)}</span>
                </span>
                <span class="engine-badge">
                  ${icon(job.needsBrowser ? "cpu" : "zap", 12)}
                  <span>${escHtml(engineLabel)}</span>
                </span>
              </div>
              <label class="lg-switch" data-stop-card aria-label="启用或停用 ${escHtml(job.name)}">
                <input type="checkbox" role="switch" data-toggle-job="${escHtml(job.id)}" ${job.enabled ? "checked" : ""}>
                <span class="switch-track"><span class="switch-thumb"></span></span>
              </label>
            </div>

            <div class="job-heading">
              <h2 class="job-name">${escHtml(job.name)}</h2>
              <div class="job-plugin">
                <span>${escHtml(job.pluginName)}</span>
                <span>·</span>
                <span class="mono">${escHtml(job.slotTag)}</span>
              </div>
            </div>

            <p class="job-summary">${escHtml(job.summary)}</p>

            <div class="streak-row">
              <div class="streak-bars" aria-label="近 7 天执行记录">${streakHtml}</div>
              <span class="streak-meta mono" ${job.status === "running" ? `data-running-elapsed="${escHtml(job.id)}"` : ""}>${escHtml(job.lastRunAt)} · ${job.lastDurationSec}s</span>
            </div>

            <div class="job-meta-grid">
              <div class="meta-cell">
                <span class="meta-k">下次调度</span>
                <span class="meta-v mono" title="${escHtml(job.cron)}">${escHtml(job.nextRunAt)}</span>
              </div>
              <div class="meta-cell">
                <span class="meta-k">出口代理</span>
                <span class="meta-v">${escHtml(proxy ? proxy.name : "直连")}</span>
              </div>
              <div class="meta-cell">
                <span class="meta-k">Cron 规则</span>
                <span class="meta-v mono">${escHtml(job.cron)}</span>
              </div>
              <div class="meta-cell">
                <span class="meta-k">通知策略</span>
                <span class="meta-v">${escHtml(notifyLabel)}</span>
              </div>
            </div>

            <div class="job-card-footer" data-stop-card>
              <div class="job-card-actions">
                ${contextualBtn}
                <button
                  type="button"
                  class="lg-btn lg-btn-glass lg-btn-sm"
                  data-run-job="${escHtml(job.id)}"
                  ${canRun ? "" : "disabled"}
                >
                  ${icon("play", 13)}
                  <span>${job.status === "running" ? "执行中" : qPos > 0 ? "排队中" : "立即执行"}</span>
                </button>
              </div>
              <span class="card-detail-cue" data-open-drawer="${escHtml(job.id)}">
                <span>详情</span>
                ${icon("chevronRight", 14)}
              </span>
            </div>
          </article>
        `;
      })
      .join("");
  }

  function renderAllJobSurfaces() {
    renderDynamicIsland();
    renderDockBadges();
    renderStatusFilters();
    renderJobsGrid();
    renderDigestPreview();
    if ($("#job-drawer").open && state.selectedJobId) {
      renderJobDrawer(state.selectedJobId);
    }
  }

  /* ========================================================================
     11. Slide-Over Frosted Glass Job Inspector Drawer
     ======================================================================== */
  function openJobDrawer(jobId) {
    const job = getJobById(jobId);
    if (!job) return;
    state.selectedJobId = jobId;
    renderJobDrawer(jobId);
    openModal($("#job-drawer"));
  }

  function renderJobDrawer(jobId) {
    const job = getJobById(jobId);
    if (!job) return;

    const qPos = getQueuePosition(job.id);
    const displayStatus = qPos > 0 ? "queued" : job.status;
    const displayLabel = qPos > 0 ? `排队 #${qPos}` : MOCK.statusLabels[job.status] || job.status;

    $("#drawer-status-row").innerHTML = `
      <span class="status-pill" data-status="${escHtml(displayStatus)}">
        ${icon(statusIconName(displayStatus), 13)}
        <span>${escHtml(displayLabel)}</span>
      </span>
      <span class="engine-badge mono">${escHtml(job.engine)}</span>
      <span class="engine-badge mono">${escHtml(job.slotTag)}</span>
    `;
    $("#drawer-job-title").textContent = job.name;
    $("#drawer-plugin-sub").textContent = `模板：${job.pluginName} (${job.pluginId})`;

    const proxyOptions = state.proxies
      .map(
        (p) =>
          `<option value="${escHtml(p.id)}" ${p.id === job.proxyId ? "selected" : ""}>${escHtml(p.name)}${p.isDefault ? "（全局默认）" : ""}</option>`
      )
      .join("");

    const policies = Object.entries(MOCK.notifyPolicyLabels)
      .map(
        ([k, label]) => `
          <button type="button" class="policy-opt" role="radio" data-drawer-policy="${k}" aria-checked="${job.notifyPolicy === k ? "true" : "false"}">
            ${escHtml(label)}
          </button>
        `
      )
      .join("");

    const streakHtml = job.streak7d
      .map((s) => `<span class="streak-cell" data-s="${escHtml(s)}" title="${escHtml(MOCK.statusLabels[s] || s)}"></span>`)
      .join("");

    const shotSection = job.screenshot
      ? `
        <div class="drawer-section">
          <div class="drawer-section-head">
            <h2 class="drawer-section-title">最近现场截图</h2>
            <span class="form-hint">点击放大检视</span>
          </div>
          <button type="button" class="shot-preview-btn" data-open-lightbox="${escHtml(job.id)}">
            <img src="${job.screenshot}" alt="${escHtml(job.name)} 执行现场截图">
            <span class="shot-preview-overlay">
              ${icon("eye", 14)}
              <span>放大查看现场</span>
            </span>
          </button>
        </div>
      `
      : "";

    const logsHtml = job.logs
      .map((line) => {
        const cls = line.includes("[ERROR]") ? "error" : line.includes("[WARN]") ? "warn" : "info";
        return `<div class="log-line ${cls}">${escHtml(line)}</div>`;
      })
      .join("");

    $("#drawer-body").innerHTML = `
      <div class="drawer-summary-banner">${escHtml(job.summary)}</div>

      <div class="drawer-kpi-row">
        <div class="drawer-kpi">
          <div class="drawer-kpi-k">上次耗时</div>
          <div class="drawer-kpi-v mono">${job.lastDurationSec}s</div>
        </div>
        <div class="drawer-kpi">
          <div class="drawer-kpi-k">上次执行</div>
          <div class="drawer-kpi-v mono">${escHtml(job.lastRunAt)}</div>
        </div>
        <div class="drawer-kpi">
          <div class="drawer-kpi-k">下次调度</div>
          <div class="drawer-kpi-v mono">${escHtml(job.nextRunAt)}</div>
        </div>
      </div>

      <div class="drawer-section">
        <div class="drawer-section-head">
          <h2 class="drawer-section-title">近 7 天执行记录</h2>
          <div class="streak-bars">${streakHtml}</div>
        </div>
      </div>

      <div class="drawer-section">
        <div class="drawer-section-head">
          <h2 class="drawer-section-title">调度与出口配置</h2>
          <label class="lg-switch" aria-label="切换实例启用状态">
            <input type="checkbox" role="switch" id="drawer-enable-switch" ${job.enabled ? "checked" : ""}>
            <span class="switch-track"><span class="switch-thumb"></span></span>
          </label>
        </div>

        <div class="field-row-2">
          <div class="field-group">
            <label class="field-label" for="drawer-cron-input">Cron 表达式</label>
            <input id="drawer-cron-input" type="text" class="lg-input mono" value="${escHtml(job.cron)}">
          </div>
          <div class="field-group">
            <label class="field-label" for="drawer-jitter-input">随机延迟（秒）</label>
            <input id="drawer-jitter-input" type="number" min="0" max="3600" class="lg-input mono" value="${job.randomDelaySec}">
          </div>
        </div>
        <div class="cron-presets">
          <button type="button" class="preset-chip mono" data-cron-preset="0 6 * * *">06:00</button>
          <button type="button" class="preset-chip mono" data-cron-preset="15 8 * * *">08:15</button>
          <button type="button" class="preset-chip mono" data-cron-preset="0 */6 * * *">每 6 小时</button>
        </div>

        <div class="field-group">
          <label class="field-label" for="drawer-proxy-select">绑定出口代理</label>
          <select id="drawer-proxy-select" class="lg-select">${proxyOptions}</select>
        </div>

        <div class="field-group">
          <span class="field-label">通知策略</span>
          <div class="policy-segmented" role="radiogroup" aria-label="通知策略">
            ${policies}
          </div>
        </div>
      </div>

      ${shotSection}

      <div class="drawer-section">
        <div class="drawer-section-head">
          <h2 class="drawer-section-title">执行日志（实时流 / 最近一次）</h2>
          <button type="button" class="lg-btn lg-btn-glass lg-btn-sm" id="btn-copy-job-logs">
            ${icon("copy", 13)}
            <span>复制日志</span>
          </button>
        </div>
        <div class="log-terminal mono" id="drawer-log-terminal">${logsHtml}</div>
      </div>
    `;

    const terminal = $("#drawer-log-terminal");
    if (terminal) terminal.scrollTop = terminal.scrollHeight;

    $("#drawer-footer").innerHTML = `
      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        <button type="button" class="lg-btn lg-btn-amber lg-btn-sm" id="btn-drawer-rescue">
          ${icon("qr", 14)}
          <span>会话急救</span>
        </button>
        <button type="button" class="lg-btn lg-btn-glass lg-btn-sm" id="btn-drawer-clone">
          ${icon("plus", 14)}
          <span>新建同插件实例</span>
        </button>
      </div>
      <button type="button" class="lg-btn lg-btn-danger-soft lg-btn-sm" id="btn-drawer-delete">
        ${icon("trash", 14)}
        <span>删除实例</span>
      </button>
    `;

    // Bind drawer controls
    $("#drawer-enable-switch")?.addEventListener("change", (e) => {
      toggleJobEnabled(job.id, e.target.checked);
    });

    $("#drawer-cron-input")?.addEventListener("change", (e) => {
      const val = e.target.value.trim();
      if (!val) return;
      job.cron = val;
      if (job.enabled && job.status !== "need_action") {
        job.nextRunAt = `按 ${val}`;
      }
      renderAllJobSurfaces();
      showToast(`已更新「${job.name}」定时规则`, "ok");
    });

    $("#drawer-jitter-input")?.addEventListener("change", (e) => {
      job.randomDelaySec = Math.max(0, Number(e.target.value) || 0);
      showToast(`随机延迟已更新为 ${job.randomDelaySec}s`, "info");
    });

    $$("[data-cron-preset]", $("#drawer-body")).forEach((chip) => {
      chip.addEventListener("click", () => {
        const val = chip.getAttribute("data-cron-preset");
        job.cron = val;
        $("#drawer-cron-input").value = val;
        if (job.enabled && job.status !== "need_action") {
          job.nextRunAt = `按 ${val}`;
        }
        renderAllJobSurfaces();
        showToast(`已应用 Cron：${val}`, "ok");
      });
    });

    $("#drawer-proxy-select")?.addEventListener("change", (e) => {
      job.proxyId = e.target.value;
      const p = getProxyById(job.proxyId);
      renderAllJobSurfaces();
      showToast(`出口代理已切换为「${p ? p.name : job.proxyId}」`, "ok");
    });

    $$("[data-drawer-policy]", $("#drawer-body")).forEach((btn) => {
      btn.addEventListener("click", () => {
        const pol = btn.getAttribute("data-drawer-policy");
        job.notifyPolicy = pol;
        renderAllJobSurfaces();
        showToast(`通知策略已设为「${MOCK.notifyPolicyLabels[pol]}」`, "ok");
      });
    });

    $("#btn-copy-job-logs")?.addEventListener("click", () => {
      copyText(job.logs.join("\n"));
      showToast("日志内容已复制", "ok");
    });

    $("#btn-drawer-rescue")?.addEventListener("click", () => {
      openRescueDialog(job.id);
    });

    $("#btn-drawer-clone")?.addEventListener("click", () => {
      closeTopLayer($("#job-drawer"));
      openNewJobDialog(job.pluginId);
    });

    $("#btn-drawer-delete")?.addEventListener("click", () => {
      openConfirmDialog({
        title: `删除实例「${job.name}」？`,
        desc: "删除后将停止该实例的定时调度并清除其独立会话配置，模板代码不受影响。",
        confirmLabel: "删除实例",
        onConfirm: () => {
          state.jobs = state.jobs.filter((x) => x.id !== job.id);
          state.meta.browserQueue.queuedJobIds = state.meta.browserQueue.queuedJobIds.filter(
            (x) => x !== job.id
          );
          if (state.meta.browserQueue.activeJobId === job.id) {
            state.meta.browserQueue.activeJobId = null;
          }
          state.selectedJobId = null;
          closeTopLayer($("#job-drawer"));
          renderAllJobSurfaces();
          renderPluginList();
          showToast(`已删除任务实例「${job.name}」`, "ok");
        },
      });
    });
  }

  function toggleJobEnabled(jobId, enabled) {
    const job = getJobById(jobId);
    if (!job) return;
    job.enabled = enabled;
    if (!enabled) {
      if (job.status !== "disabled") state.prevJobStatus[job.id] = job.status;
      job.status = "disabled";
      job.nextRunAt = "已停用";
      state.meta.browserQueue.queuedJobIds = state.meta.browserQueue.queuedJobIds.filter(
        (id) => id !== job.id
      );
      showToast(`已停用「${job.name}」`, "info");
    } else {
      const restored = state.prevJobStatus[job.id] || "ok";
      job.status = restored === "running" ? "ok" : restored;
      job.nextRunAt = job.status === "need_action" ? "已暂停（冷却防锁号）" : `按 ${job.cron}`;
      showToast(`已启用「${job.name}」`, "ok");
    }
    renderAllJobSurfaces();
  }

  function openLightbox(jobId) {
    const job = getJobById(jobId);
    if (!job || !job.screenshot) return;
    $("#lightbox-title").textContent = `${job.name} · 现场截图`;
    $("#lightbox-meta").textContent = `${job.lastRunAt} · ${job.engine} · 耗时 ${job.lastDurationSec}s`;
    $("#lightbox-img").src = job.screenshot;
    openModal($("#lightbox-dialog"));
  }

  /* ========================================================================
     12. Session Rescue 3-in-1 Modal (Capability #4)
     ======================================================================== */
  function openRescueDialog(jobId) {
    const job = getJobById(jobId);
    if (!job) return;
    state.rescueJobId = jobId;
    state.rescueTab = "qr";
    state.rescueQrSlot = "tv";

    $("#rescue-title").textContent = `会话急救 · ${job.name}`;
    $("#rescue-subtitle").textContent = job.summary;
    $("#rescue-qr-svg").innerHTML = MOCK.qrSvg;

    resetQrFlow();
    resetOtpFlow();
    resetCookieFlow();
    selectRescueTab("qr");
    openModal($("#rescue-dialog"));
  }

  function selectRescueTab(tab) {
    state.rescueTab = tab;
    $$("[data-rescue-tab]").forEach((btn) => {
      btn.setAttribute("aria-selected", btn.getAttribute("data-rescue-tab") === tab ? "true" : "false");
    });
    $("#rescue-panel-qr").hidden = tab !== "qr";
    $("#rescue-panel-otp").hidden = tab !== "otp";
    $("#rescue-panel-cookie").hidden = tab !== "cookie";
    if (tab === "otp") {
      $(".otp-digit")?.focus();
    } else if (tab === "cookie") {
      $("#cookie-textarea")?.focus();
    }
  }

  function resetQrFlow() {
    const plaque = $("#rescue-qr-plaque");
    const overlay = $("#qr-overlay-state");
    const btn = $("#btn-sim-qr-confirm");
    if (plaque) plaque.dataset.done = "false";
    if (overlay) {
      overlay.hidden = true;
      overlay.innerHTML = "";
    }
    if (btn) btn.disabled = false;
    setQrStep("wait");
    $$("[data-qr-slot]").forEach((chip) => {
      chip.setAttribute(
        "aria-checked",
        chip.getAttribute("data-qr-slot") === state.rescueQrSlot ? "true" : "false"
      );
    });
  }

  function setQrStep(step) {
    const order = ["wait", "scanned", "done"];
    const targetIdx = order.indexOf(step);
    $$(".qr-step").forEach((el) => {
      const idx = order.indexOf(el.getAttribute("data-step"));
      el.dataset.active = idx === targetIdx ? "true" : "false";
      el.dataset.done = idx < targetIdx || (step === "done" && idx === targetIdx) ? "true" : "false";
    });
  }

  function completeSessionRescue(methodLabel, extraSlot) {
    const job = getJobById(state.rescueJobId);
    if (!job) return;
    job.status = "ok";
    job.enabled = true;
    if (extraSlot) job.slotTag = `${extraSlot} · 已恢复`;
    job.lastRunAt = "刚刚";
    job.nextRunAt = `明天 ${job.cron.split(" ").slice(0, 2).reverse().map(pad2).join(":")}`;
    job.summary = `已通过${methodLabel}恢复有效会话，冷却锁自动解除，等待下次调度`;
    job.streak7d = [...job.streak7d.slice(1), "ok"];
    job.logs.push(
      `${formatTimeNow()} [INFO] 管理员通过${methodLabel}完成会话急救，写入加密会话存储`,
      `${formatTimeNow()} [INFO] 已解除防风控冷却态，实例状态恢复正常`
    );
    renderAllJobSurfaces();
    showToast(`「${job.name}」会话已恢复并解除冷却`, "ok");
  }

  function simulateQrConfirm() {
    const btn = $("#btn-sim-qr-confirm");
    const plaque = $("#rescue-qr-plaque");
    const overlay = $("#qr-overlay-state");
    btn.disabled = true;
    setQrStep("scanned");
    overlay.hidden = false;
    overlay.innerHTML = `${icon("checkCircle", 28)}<span>已扫码，等待确认…</span>`;

    setTimeout(() => {
      setQrStep("done");
      plaque.dataset.done = "true";
      overlay.innerHTML = `${icon("checkCircle", 32)}<span>登录成功 · ${escHtml(state.rescueQrSlot)}</span>`;
      completeSessionRescue(`扫码登录 (${state.rescueQrSlot})`, state.rescueQrSlot);
      setTimeout(() => {
        closeTopLayer($("#rescue-dialog"));
      }, 950);
    }, 950);
  }

  function resetOtpFlow() {
    $$(".otp-digit").forEach((inp) => (inp.value = ""));
    $("#otp-error").hidden = true;
  }

  function resetCookieFlow() {
    $("#cookie-textarea").value = "";
    $("#cookie-parse-hint").textContent = "尚未检测到键值对";
    $("#cookie-error").hidden = true;
  }

  function parseCookiePairs(raw) {
    return raw
      .split(";")
      .map((s) => s.trim())
      .filter((s) => /^[A-Za-z0-9_.-]+\s*=\s*\S+/.test(s));
  }

  /* ========================================================================
     13. Create New Job Instance Dialog
     ======================================================================== */
  function openNewJobDialog(preselectPluginId) {
    const pluginSel = $("#nj-plugin");
    const proxySel = $("#nj-proxy");
    pluginSel.innerHTML = state.plugins
      .map((p) => `<option value="${escHtml(p.id)}">${escHtml(p.name)} (${escHtml(p.defaultEngine)})</option>`)
      .join("");
    proxySel.innerHTML = state.proxies
      .map((p) => `<option value="${escHtml(p.id)}" ${p.isDefault ? "selected" : ""}>${escHtml(p.name)}</option>`)
      .join("");

    if (preselectPluginId && getPluginById(preselectPluginId)) {
      pluginSel.value = preselectPluginId;
    }
    syncNewJobDefaults();
    $("#nj-error").hidden = true;
    openModal($("#new-job-dialog"));
  }

  function syncNewJobDefaults() {
    const plugin = getPluginById($("#nj-plugin").value);
    if (!plugin) return;
    const existingCount = state.jobs.filter((j) => j.pluginId === plugin.id).length;
    $("#nj-name").value = `${plugin.name} · 实例 ${existingCount + 1}`;
    $("#nj-cron").value = plugin.defaultCron || "15 8 * * *";
    $("#nj-slot").value = plugin.needsBrowser ? plugin.defaultEngine : "纯 HTTP";
  }

  /* ========================================================================
     14. View 2: Plugin Code Workbench (Capability #5)
     ======================================================================== */
  function getDraftCode(pluginId, fileName) {
    if (state.pluginDrafts[pluginId] && state.pluginDrafts[pluginId][fileName] !== undefined) {
      return state.pluginDrafts[pluginId][fileName];
    }
    const p = getPluginById(pluginId);
    return p && p.files[fileName] ? p.files[fileName] : "";
  }

  function isFileDirty(pluginId, fileName) {
    const p = getPluginById(pluginId);
    if (!p) return false;
    return (
      state.pluginDrafts[pluginId] &&
      state.pluginDrafts[pluginId][fileName] !== undefined &&
      state.pluginDrafts[pluginId][fileName] !== p.files[fileName]
    );
  }

  function renderPluginList() {
    const list = $("#plugin-list");
    if (!list) return;
    $("#plugin-count-badge").textContent = String(state.plugins.length);
    $("#plugins-hero-summary").textContent =
      `${state.plugins.length} 个已注册模板 · 支持多文件在线编辑、静态语法校验与零停机热重载`;

    list.innerHTML = state.plugins
      .map((p) => {
        const active = p.id === state.selectedPluginId;
        const jobCount = state.jobs.filter((j) => j.pluginId === p.id).length;
        const fileNames = Object.keys(p.files);
        const treeHtml = active
          ? `
            <div class="plugin-tree" role="group" aria-label="${escHtml(p.name)} 文件树">
              ${fileNames
                .map((fn) => {
                  const dirty = isFileDirty(p.id, fn);
                  return `
                    <button
                      type="button"
                      class="tree-file-btn mono"
                      data-select-file="${escHtml(fn)}"
                      aria-current="${state.selectedPluginFile === fn ? "true" : "false"}"
                    >
                      ${icon("file", 13)}
                      <span style="flex:1;overflow:hidden;text-overflow:ellipsis;">${escHtml(fn)}</span>
                      ${dirty ? '<span class="dirty-dot" title="未重载的修改"></span>' : ""}
                    </button>
                  `;
                })
                .join("")}
            </div>
          `
          : "";

        return `
          <div class="plugin-item-wrap" data-active="${active ? "true" : "false"}">
            <button type="button" class="plugin-item-btn" data-select-plugin="${escHtml(p.id)}">
              <div class="plugin-item-row">
                <span class="plugin-item-name">${escHtml(p.name)}</span>
                <span class="plugin-ver-pill mono">v${escHtml(p.version)}</span>
              </div>
              <div class="plugin-item-sub">
                <span class="mono">${escHtml(p.defaultEngine)} · ${fileNames.length} 文件</span>
                <span>${jobCount} 个实例</span>
              </div>
            </button>
            ${treeHtml}
          </div>
        `;
      })
      .join("");
  }

  function renderPluginEditor() {
    const plugin = getPluginById(state.selectedPluginId);
    if (!plugin) return;

    const fileNames = Object.keys(plugin.files);
    if (!fileNames.includes(state.selectedPluginFile)) {
      state.selectedPluginFile = fileNames[0];
    }

    const boundCount = state.jobs.filter((j) => j.pluginId === plugin.id).length;
    const deleteBtn = !plugin.isBuiltin
      ? `
        <button type="button" class="lg-btn lg-btn-danger-soft lg-btn-sm" id="btn-delete-plugin">
          ${icon("trash", 14)}
          <span>删除插件</span>
        </button>
      `
      : `
        <button type="button" class="lg-btn lg-btn-glass lg-btn-sm" id="btn-delete-plugin" title="删除自定义或已注册模板">
          ${icon("trash", 14)}
          <span>移除模板</span>
        </button>
      `;

    $("#editor-plugin-header").innerHTML = `
      <div>
        <h2 class="editor-plugin-title">
          <span>${escHtml(plugin.name)}</span>
          <span class="plugin-ver-pill mono">v${escHtml(plugin.version)}</span>
        </h2>
        <p class="editor-plugin-desc">${escHtml(plugin.description)}</p>
        <div class="editor-meta-strip">
          <span class="engine-badge mono">ID: ${escHtml(plugin.id)}</span>
          <span class="engine-badge mono">引擎: ${escHtml(plugin.defaultEngine)}</span>
          <span class="engine-badge mono">已加载: ${escHtml(plugin.updatedAt)}</span>
          <span class="engine-badge">关联实例: ${boundCount}</span>
        </div>
      </div>
      <div>${deleteBtn}</div>
    `;

    $("#plugin-file-tabs").innerHTML = fileNames
      .map((fn) => {
        const dirty = isFileDirty(plugin.id, fn);
        return `
          <button
            type="button"
            class="file-tab mono"
            role="tab"
            data-select-file="${escHtml(fn)}"
            aria-selected="${state.selectedPluginFile === fn ? "true" : "false"}"
          >
            ${icon("file", 13)}
            <span>${escHtml(fn)}</span>
            ${dirty ? '<span class="dirty-dot"></span>' : ""}
          </button>
        `;
      })
      .join("");

    const code = getDraftCode(plugin.id, state.selectedPluginFile);
    const textarea = $("#plugin-code-textarea");
    textarea.value = code;
    renderCodeGutter(code, state.pluginErrorLine);

    $("#btn-delete-plugin")?.addEventListener("click", () => {
      if (state.plugins.length <= 1) {
        showToast("至少保留一个插件模板", "warn");
        return;
      }
      openConfirmDialog({
        title: `删除插件模板「${plugin.name}」？`,
        desc:
          boundCount > 0
            ? `当前有 ${boundCount} 个任务实例引用该模板，删除后这些实例也将被标记为停用。`
            : "删除后将从插件目录移除全部模板文件，且不可恢复。",
        confirmLabel: "确认删除",
        onConfirm: () => {
          state.plugins = state.plugins.filter((x) => x.id !== plugin.id);
          delete state.pluginDrafts[plugin.id];
          state.jobs.forEach((j) => {
            if (j.pluginId === plugin.id) {
              j.enabled = false;
              j.status = "disabled";
              j.nextRunAt = "模板已移除";
            }
          });
          state.selectedPluginId = state.plugins[0].id;
          state.selectedPluginFile = Object.keys(state.plugins[0].files)[0];
          state.pluginErrorLine = null;
          hideEditorDiagnostic();
          renderPluginList();
          renderPluginEditor();
          renderAllJobSurfaces();
          showToast(`已移除插件模板「${plugin.name}」`, "ok");
        },
      });
    });
  }

  function renderCodeGutter(code, errorLine = null) {
    const gutter = $("#code-gutter");
    if (!gutter) return;
    const count = Math.max(1, code.split("\n").length);
    let html = "";
    for (let i = 1; i <= count; i++) {
      html += `<span class="gutter-line${errorLine === i ? " err" : ""}">${i}</span>`;
    }
    gutter.innerHTML = html;
  }

  function showEditorDiagnostic(type, msg) {
    const box = $("#editor-diagnostic");
    box.hidden = false;
    box.dataset.type = type;
    box.innerHTML = `${icon(type === "error" ? "xCircle" : "checkCircle", 16)}<span>${escHtml(msg)}</span>`;
  }

  function hideEditorDiagnostic() {
    const box = $("#editor-diagnostic");
    if (box) box.hidden = true;
  }

  function validateSourceCode(fileName, code) {
    if (!code.trim()) {
      return { ok: false, line: 1, message: `${fileName} 第 1 行：文件内容不能为空` };
    }

    if (fileName.endsWith(".json")) {
      try {
        JSON.parse(code);
        return { ok: true };
      } catch (err) {
        return { ok: false, line: 1, message: `${fileName} JSON 解析失败：${err.message}` };
      }
    }

    // Python static syntax verification (explicitly catches `def (`, missing colons, unmatched delimiters)
    const lines = code.split("\n");
    const stack = [];
    const pairs = { "(": ")", "[": "]", "{": "}" };
    const closing = new Set([")", "]", "}"]);
    let inTripleDouble = false;
    let inTripleSingle = false;

    for (let i = 0; i < lines.length; i++) {
      const lineNo = i + 1;
      const raw = lines[i];
      const trimmed = raw.trim();

      // Track triple-quoted docstrings
      const tdMatches = raw.match(/"""/g);
      if (tdMatches && tdMatches.length % 2 === 1) inTripleDouble = !inTripleDouble;
      const tsMatches = raw.match(/'''/g);
      if (tsMatches && tsMatches.length % 2 === 1) inTripleSingle = !inTripleSingle;
      if (inTripleDouble || inTripleSingle) continue;

      if (!trimmed || trimmed.startsWith("#")) continue;

      // Explicit invalid function definition like `def (` or `def 123(`
      if (/^\s*(?:async\s+)?def\s*\(/.test(raw)) {
        return {
          ok: false,
          line: lineNo,
          message: `${fileName} 第 ${lineNo} 行 SyntaxError：函数定义缺少名称（检测到 "def ("）`,
        };
      }
      if (/^\s*(?:async\s+)?def\s+[^A-Za-z_]/.test(raw)) {
        return {
          ok: false,
          line: lineNo,
          message: `${fileName} 第 ${lineNo} 行 SyntaxError：无效的函数名称`,
        };
      }
      if (/^\s*class\s*\(/.test(raw) || /^\s*class\s*:/.test(raw)) {
        return {
          ok: false,
          line: lineNo,
          message: `${fileName} 第 ${lineNo} 行 SyntaxError：类定义缺少有效名称`,
        };
      }

      // Check single-line def/class/if/for/while missing colon (when parens close on same line)
      const codeNoComment = raw.replace(/#.*$/, "").trimEnd();
      if (
        /^\s*(?:async\s+)?(?:def\s+[A-Za-z_]\w*\s*\([^)]*\)(?:\s*->\s*[^:]+)?|class\s+[A-Za-z_]\w*(?:\([^)]*\))?)\s*$/.test(
          codeNoComment
        ) &&
        !codeNoComment.endsWith(":")
      ) {
        return {
          ok: false,
          line: lineNo,
          message: `${fileName} 第 ${lineNo} 行 SyntaxError：代码块头部缺少冒号 ":"`,
        };
      }

      // Track brackets outside single/double strings
      let quote = null;
      for (let c = 0; c < raw.length; c++) {
        const ch = raw[c];
        if (quote) {
          if (ch === "\\") {
            c++;
            continue;
          }
          if (ch === quote) quote = null;
          continue;
        }
        if (ch === "#") break;
        if (ch === '"' || ch === "'") {
          // Ignore triple quote delimiter already accounted
          if (raw.slice(c, c + 3) === '"""' || raw.slice(c, c + 3) === "'''") {
            c += 2;
            continue;
          }
          quote = ch;
          continue;
        }
        if (pairs[ch]) {
          stack.push({ ch, expected: pairs[ch], lineNo });
        } else if (closing.has(ch)) {
          const top = stack.pop();
          if (!top || top.expected !== ch) {
            return {
              ok: false,
              line: lineNo,
              message: `${fileName} 第 ${lineNo} 行 SyntaxError：多余或不匹配的 "${ch}"`,
            };
          }
        }
      }

      if (quote) {
        return {
          ok: false,
          line: lineNo,
          message: `${fileName} 第 ${lineNo} 行 SyntaxError：字符串引号未闭合`,
        };
      }
    }

    if (stack.length > 0) {
      const unclosed = stack[stack.length - 1];
      return {
        ok: false,
        line: unclosed.lineNo,
        message: `${fileName} 第 ${unclosed.lineNo} 行 SyntaxError："${unclosed.ch}" 未闭合`,
      };
    }

    return { ok: true };
  }

  function bumpPatchVersion(ver) {
    const parts = String(ver).split(".").map((n) => parseInt(n, 10) || 0);
    while (parts.length < 3) parts.push(0);
    parts[2] += 1;
    return parts.join(".");
  }

  function handlePluginValidateAndReload() {
    const plugin = getPluginById(state.selectedPluginId);
    if (!plugin) return;

    const fileNames = Object.keys(plugin.files);
    for (const fn of fileNames) {
      const code = getDraftCode(plugin.id, fn);
      const res = validateSourceCode(fn, code);
      if (!res.ok) {
        state.selectedPluginFile = fn;
        state.pluginErrorLine = res.line;
        renderPluginEditor();
        showEditorDiagnostic("error", res.message);
        appendDryrunLog(`[${formatTimeNow()}] [校验失败] ${res.message}`);
        showToast(`语法校验未通过（第 ${res.line} 行）`, "error");
        return;
      }
    }

    // Commit drafts & hot reload
    fileNames.forEach((fn) => {
      plugin.files[fn] = getDraftCode(plugin.id, fn);
    });
    delete state.pluginDrafts[plugin.id];
    plugin.version = bumpPatchVersion(plugin.version);
    plugin.updatedAt = formatDateTimeNow();
    state.pluginErrorLine = null;

    renderPluginList();
    renderPluginEditor();
    const okMsg = `校验通过 · ${plugin.id} 已热重载至 v${plugin.version}（${plugin.updatedAt}）`;
    showEditorDiagnostic("ok", okMsg);
    appendDryrunLog(`[${formatTimeNow()}] [热重载] ${okMsg}`);
    showToast(`插件 ${plugin.name} 热重载成功 (v${plugin.version})`, "ok");
  }

  function handlePluginDryRun() {
    const plugin = getPluginById(state.selectedPluginId);
    if (!plugin) return;
    const code = getDraftCode(plugin.id, state.selectedPluginFile);
    const res = validateSourceCode(state.selectedPluginFile, code);
    if (!res.ok) {
      state.pluginErrorLine = res.line;
      renderCodeGutter(code, res.line);
      showEditorDiagnostic("error", res.message);
      appendDryrunLog(`[${formatTimeNow()}] [试运行中止] ${res.message}`);
      return;
    }

    hideEditorDiagnostic();
    state.pluginErrorLine = null;
    renderCodeGutter(code, null);
    const out = $("#dryrun-output");
    out.textContent = `[${formatTimeNow()}] [试运行] 加载沙箱上下文 plugin=${plugin.id} (v${plugin.version}, engine=${plugin.defaultEngine})…`;

    setTimeout(() => {
      appendDryrunLog(
        `[${formatTimeNow()}] [INFO] 初始化 TaskContext(proxy=默认出口代理, dry_run=True)`
      );
    }, 350);

    setTimeout(() => {
      const dur = (0.8 + Math.random() * 1.3).toFixed(2);
      appendDryrunLog(
        `[${formatTimeNow()}] [INFO] 调用 run(ctx) -> TaskResult.ok("模拟执行通过 · 校验链路正常") · 耗时 ${dur}s`
      );
      showToast(`「${plugin.name}」试运行通过`, "ok");
    }, 950);
  }

  function appendDryrunLog(line) {
    const out = $("#dryrun-output");
    if (!out) return;
    out.textContent = out.textContent ? `${out.textContent}\n${line}` : line;
    out.scrollTop = out.scrollHeight;
  }

  /* ========================================================================
     15. View 3: Proxies, Notifications & Passkeys (Capability #6)
     ======================================================================== */
  function renderProxyGrid() {
    const grid = $("#proxy-grid");
    if (!grid) return;

    grid.innerHTML = state.proxies
      .map((p) => {
        const latencyClass = p.lastLatencyMs > 90 ? "mid" : "";
        const protoLabel = p.protocol === "direct" ? "直连" : p.protocol.toUpperCase();
        return `
          <div class="lg-subcard proxy-card" data-proxy-id="${escHtml(p.id)}">
            <div class="proxy-head">
              <div style="min-width:0;">
                <div class="proxy-title-row">
                  <span class="proxy-name">${escHtml(p.name)}</span>
                  <span class="engine-badge mono">${escHtml(protoLabel)}</span>
                  ${p.isDefault ? '<span class="default-tag">全局默认</span>' : ""}
                </div>
                <div class="proxy-url mono">${p.builtin ? "本机默认网络直出" : escHtml(p.url)}</div>
              </div>
              <span class="latency-pill mono ${latencyClass}" data-latency-for="${escHtml(p.id)}">${p.lastLatencyMs} ms</span>
            </div>

            <div class="proxy-telemetry">
              <span class="mono">出口 IP：${escHtml(p.lastExitIp)}</span>
              <span>${escHtml(p.lastLocation)} · ${escHtml(p.lastChecked)}</span>
            </div>

            <div class="proxy-actions">
              <button type="button" class="lg-btn lg-btn-glass lg-btn-sm" data-test-proxy="${escHtml(p.id)}">
                ${icon("activity", 13)}
                <span>测速与出口 IP</span>
              </button>
              ${
                p.isDefault
                  ? ""
                  : `<button type="button" class="lg-btn lg-btn-glass lg-btn-sm" data-default-proxy="${escHtml(p.id)}">设为默认</button>`
              }
              ${
                p.builtin
                  ? ""
                  : `
                    <button type="button" class="lg-btn lg-btn-glass lg-btn-sm" data-edit-proxy="${escHtml(p.id)}">编辑</button>
                    <button type="button" class="lg-btn lg-btn-danger-soft lg-btn-sm" data-del-proxy="${escHtml(p.id)}">删除</button>
                  `
              }
            </div>
          </div>
        `;
      })
      .join("");
  }

  function testProxySpeed(proxyId, btn) {
    const p = getProxyById(proxyId);
    if (!p) return;
    if (btn) btn.disabled = true;
    const pill = document.querySelector(`[data-latency-for="${proxyId}"]`);
    if (pill) pill.textContent = "测速中…";

    setTimeout(() => {
      const base = p.builtin ? 14 : p.protocol === "socks5" ? 36 : 58;
      const newLatency = base + Math.floor(Math.random() * 38);
      p.lastLatencyMs = newLatency;
      p.lastChecked = "刚刚";
      if (!p.lastExitIp || p.lastExitIp === "待检测") {
        const samples = [
          { ip: "154.21.88.142", loc: "新加坡" },
          { ip: "203.189.44.71", loc: "日本 · 大阪" },
          { ip: "45.144.225.96", loc: "中国香港" },
        ];
        const pick = samples[Math.floor(Math.random() * samples.length)];
        p.lastExitIp = pick.ip;
        p.lastLocation = pick.loc;
      }
      renderProxyGrid();
      showToast(`「${p.name}」测速完成：${newLatency} ms · ${p.lastLocation} (${p.lastExitIp})`, "ok");
    }, 780);
  }

  function openProxyDialog(editId = null) {
    const form = $("#proxy-form");
    $("#px-error").hidden = true;
    if (editId) {
      const p = getProxyById(editId);
      if (!p || p.builtin) return;
      $("#proxy-dialog-title").textContent = "编辑命名代理";
      $("#px-edit-id").value = p.id;
      $("#px-name").value = p.name;
      $("#px-protocol").value = p.protocol;
      $("#px-url").value = p.url;
      $("#px-submit-btn").textContent = "保存修改";
    } else {
      form.reset();
      $("#proxy-dialog-title").textContent = "新增命名代理";
      $("#px-edit-id").value = "";
      $("#px-protocol").value = "http";
      $("#px-url").value = "";
      $("#px-submit-btn").textContent = "保存代理";
    }
    openModal($("#proxy-dialog"));
  }

  function renderNotificationsPanel() {
    const n = state.notifications;
    $("#tg-enabled-switch").checked = n.telegram.enabled;
    $("#tg-bot-token").value = n.telegram.botMasked;
    $("#tg-chat-id").value = n.telegram.chatId;
    $("#tg-shot-switch").checked = n.telegram.attachScreenshot;

    $("#wh-enabled-switch").checked = n.webhook.enabled;
    $("#wh-method").value = n.webhook.method;
    $("#wh-url").value = n.webhook.url;

    $("#digest-enabled-switch").checked = n.dailyDigest.enabled;
    $("#digest-time").value = n.dailyDigest.time;
    $("#digest-issues-switch").checked = n.dailyDigest.onlyWhenIssues;
    renderDigestPreview();
  }

  function renderDigestPreview() {
    const el = $("#digest-preview");
    if (!el) return;
    const d = state.notifications.dailyDigest;
    if (!d.enabled) {
      el.textContent = "每日合并晨报已关闭，仅按各任务独立策略实时通知。";
      return;
    }
    const mode = d.onlyWhenIssues ? "仅在存在失败或待介入项时发送" : `汇总全部 ${state.jobs.length} 个实例执行结果`;
    el.textContent = `将于每日 ${d.time}（CST）自动推送晨报：${mode}。`;
  }

  function renderPasskeys() {
    const list = $("#passkey-list");
    if (!list) return;
    list.innerHTML = state.passkeys
      .map(
        (pk) => `
          <div class="lg-subcard passkey-item">
            <div class="passkey-info">
              <span class="passkey-icon">${icon("key", 17)}</span>
              <div style="min-width:0;">
                <div class="passkey-label">${escHtml(pk.label)}</div>
                <div class="passkey-meta">${escHtml(pk.device)} · 最近使用：${escHtml(pk.lastUsedAt)}</div>
                <div class="passkey-aaguid mono">绑定于 ${escHtml(pk.createdAt)} · ${escHtml(pk.aaguid.slice(0, 18))}…</div>
              </div>
            </div>
            <button type="button" class="lg-btn lg-btn-danger-soft lg-btn-sm" data-unbind-passkey="${escHtml(pk.id)}">
              解绑
            </button>
          </div>
        `
      )
      .join("");
  }

  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).catch(() => fallbackCopy(text));
    } else {
      fallbackCopy(text);
    }
  }

  function fallbackCopy(text) {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    try {
      document.execCommand("copy");
    } catch {}
    ta.remove();
  }

  /* ========================================================================
     16. Global Event Wiring
     ======================================================================== */
  function bindEvents() {
    // Theme & Motion controls (works in both app shell & lock screen)
    document.addEventListener("click", (e) => {
      const actionBtn = e.target.closest("[data-action]");
      if (!actionBtn) return;
      const act = actionBtn.getAttribute("data-action");
      if (act === "toggle-theme") toggleTheme();
      if (act === "toggle-motion") {
        state.motionPaused = !state.motionPaused;
        updateMotionUi();
        showToast(state.motionPaused ? "已暂停背景流动光效" : "已恢复背景流动光效", "info", { allowOnLock: true });
      }
    });

    // Brand Home
    $("#btn-brand-home")?.addEventListener("click", () => switchView("jobs"));

    // Lock Console & Lock Screen interactions
    $("#btn-lock-console")?.addEventListener("click", () => setLocked(true));
    $("#btn-passkey-login")?.addEventListener("click", handlePasskeyLogin);

    $("#btn-toggle-recovery")?.addEventListener("click", () => {
      const panel = $("#recovery-panel");
      const btn = $("#btn-toggle-recovery");
      const willOpen = panel.hidden;
      panel.hidden = !willOpen;
      btn.setAttribute("aria-expanded", willOpen ? "true" : "false");
      if (willOpen) $("#recovery-code-input")?.focus();
    });

    $("#btn-fill-recovery")?.addEventListener("click", () => {
      $("#recovery-code-input").value = "orb_cli_9f4a82e1";
      $("#recovery-error").hidden = true;
    });

    $("#recovery-panel")?.addEventListener("submit", (e) => {
      e.preventDefault();
      const val = $("#recovery-code-input").value.trim();
      const errEl = $("#recovery-error");
      if (val.length < 6) {
        errEl.textContent = "请输入有效的一次性恢复链接或至少 6 位 CLI 登录码";
        errEl.hidden = false;
        return;
      }
      errEl.hidden = true;
      showToast("一次性登录令牌核验通过", "ok");
      setLocked(false);
    });

    // Dynamic Island Toggle & Outside Click
    $("#island-trigger")?.addEventListener("click", () => {
      setIslandExpanded(!state.islandExpanded);
    });

    document.addEventListener("click", (e) => {
      const inspectBtn = e.target.closest("[data-island-inspect]");
      if (inspectBtn) {
        const jid = inspectBtn.getAttribute("data-island-inspect");
        setIslandExpanded(false);
        if (state.view !== "jobs") switchView("jobs");
        openJobDrawer(jid);
        return;
      }
      if (state.islandExpanded && !e.target.closest("#dynamic-island")) {
        setIslandExpanded(false);
      }
    });

    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && state.islandExpanded) {
        setIslandExpanded(false);
      }
    });

    // Floating Dock Tabs
    $$(".dock-item").forEach((btn) => {
      btn.addEventListener("click", () => {
        switchView(btn.getAttribute("data-nav"));
      });
    });

    window.addEventListener("resize", () => requestAnimationFrame(updateDockIndicator));

    // View 1: Filters & Search
    $("#status-filter-strip")?.addEventListener("click", (e) => {
      const chip = e.target.closest("[data-filter]");
      if (!chip) return;
      state.filterStatus = chip.getAttribute("data-filter");
      renderStatusFilters();
      renderJobsGrid();
    });

    $("#job-search-input")?.addEventListener("input", (e) => {
      state.searchQuery = e.target.value;
      renderJobsGrid();
    });

    $("#job-engine-filter")?.addEventListener("change", (e) => {
      state.filterEngine = e.target.value;
      renderJobsGrid();
    });

    $("#btn-open-new-job")?.addEventListener("click", () => openNewJobDialog());

    // View 1: Jobs Grid Delegation
    $("#jobs-grid")?.addEventListener("click", (e) => {
      if (e.target.closest("#btn-reset-filters")) {
        state.filterStatus = "all";
        state.filterEngine = "all";
        state.searchQuery = "";
        $("#job-search-input").value = "";
        $("#job-engine-filter").value = "all";
        renderStatusFilters();
        renderJobsGrid();
        return;
      }

      const rescueBtn = e.target.closest("[data-card-rescue]");
      if (rescueBtn) {
        e.stopPropagation();
        openRescueDialog(rescueBtn.getAttribute("data-card-rescue"));
        return;
      }

      const shotBtn = e.target.closest("[data-card-shot]");
      if (shotBtn) {
        e.stopPropagation();
        openLightbox(shotBtn.getAttribute("data-card-shot"));
        return;
      }

      const runBtn = e.target.closest("[data-run-job]");
      if (runBtn) {
        e.stopPropagation();
        triggerJobRun(runBtn.getAttribute("data-run-job"));
        return;
      }

      const openCue = e.target.closest("[data-open-drawer]");
      if (openCue) {
        e.stopPropagation();
        openJobDrawer(openCue.getAttribute("data-open-drawer"));
        return;
      }

      if (e.target.closest("[data-stop-card]")) return;

      const card = e.target.closest(".job-card");
      if (card) {
        openJobDrawer(card.getAttribute("data-job-id"));
      }
    });

    $("#jobs-grid")?.addEventListener("change", (e) => {
      const toggle = e.target.closest("[data-toggle-job]");
      if (toggle) {
        toggleJobEnabled(toggle.getAttribute("data-toggle-job"), toggle.checked);
      }
    });

    $("#jobs-grid")?.addEventListener("keydown", (e) => {
      if ((e.key === "Enter" || e.key === " ") && e.target.classList.contains("job-card")) {
        e.preventDefault();
        openJobDrawer(e.target.getAttribute("data-job-id"));
      }
    });

    // Lightbox trigger inside Drawer
    $("#drawer-body")?.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-open-lightbox]");
      if (btn) openLightbox(btn.getAttribute("data-open-lightbox"));
    });

    // Rescue Modal interactions
    $$("[data-rescue-tab]").forEach((btn) => {
      btn.addEventListener("click", () => selectRescueTab(btn.getAttribute("data-rescue-tab")));
    });

    $$("[data-qr-slot]").forEach((chip) => {
      chip.addEventListener("click", () => {
        state.rescueQrSlot = chip.getAttribute("data-qr-slot");
        resetQrFlow();
        showToast(`已切换扫码槽位至 ${state.rescueQrSlot}`, "info");
      });
    });

    $("#btn-refresh-qr")?.addEventListener("click", () => {
      resetQrFlow();
      showToast("二维码令牌已刷新", "info");
    });

    $("#btn-sim-qr-confirm")?.addEventListener("click", simulateQrConfirm);

    // OTP 6-digit inputs
    const otpInputs = $$(".otp-digit");
    otpInputs.forEach((inp, idx) => {
      inp.addEventListener("input", () => {
        const cleaned = inp.value.replace(/\D/g, "");
        inp.value = cleaned.slice(-1);
        if (inp.value && idx < otpInputs.length - 1) {
          otpInputs[idx + 1].focus();
        }
        $("#otp-error").hidden = true;
      });
      inp.addEventListener("keydown", (e) => {
        if (e.key === "Backspace" && !inp.value && idx > 0) {
          otpInputs[idx - 1].focus();
        }
      });
      inp.addEventListener("paste", (e) => {
        e.preventDefault();
        const digits = (e.clipboardData?.getData("text") || "").replace(/\D/g, "").slice(0, 6);
        digits.split("").forEach((d, i) => {
          if (otpInputs[i]) otpInputs[i].value = d;
        });
        const nextIdx = Math.min(digits.length, otpInputs.length - 1);
        otpInputs[nextIdx]?.focus();
      });
    });

    $("#btn-fill-otp")?.addEventListener("click", () => {
      "482916".split("").forEach((d, i) => {
        if (otpInputs[i]) otpInputs[i].value = d;
      });
      $("#otp-error").hidden = true;
    });

    $("#rescue-panel-otp")?.addEventListener("submit", (e) => {
      e.preventDefault();
      const code = otpInputs.map((i) => i.value.trim()).join("");
      if (!/^\d{6}$/.test(code)) {
        $("#otp-error").textContent = "请输入完整的 6 位数字验证码";
        $("#otp-error").hidden = false;
        return;
      }
      $("#otp-error").hidden = true;
      completeSessionRescue("短信 / 2FA 验证码", "2FA");
      closeTopLayer($("#rescue-dialog"));
    });

    // Cookie textarea
    $("#cookie-textarea")?.addEventListener("input", (e) => {
      const pairs = parseCookiePairs(e.target.value);
      $("#cookie-parse-hint").textContent =
        pairs.length > 0 ? `已识别 ${pairs.length} 组有效 Cookie 键值` : "尚未检测到键值对";
      $("#cookie-error").hidden = true;
    });

    $("#btn-fill-cookie")?.addEventListener("click", () => {
      const sample = "UID=34819204_I1_1766216400; CID=9f3a81e2c4d7a012; SEID=72a90e5c8b41";
      $("#cookie-textarea").value = sample;
      $("#cookie-parse-hint").textContent = `已识别 ${parseCookiePairs(sample).length} 组有效 Cookie 键值`;
      $("#cookie-error").hidden = true;
    });

    $("#rescue-panel-cookie")?.addEventListener("submit", (e) => {
      e.preventDefault();
      const pairs = parseCookiePairs($("#cookie-textarea").value);
      if (pairs.length === 0) {
        $("#cookie-error").textContent = "未识别到有效的 key=value 格式 Cookie，请检查后重试";
        $("#cookie-error").hidden = false;
        return;
      }
      $("#cookie-error").hidden = true;
      completeSessionRescue(`导入 Cookie（${pairs.length} 项）`, "Cookie");
      closeTopLayer($("#rescue-dialog"));
    });

    // New Job Instance Form
    $("#nj-plugin")?.addEventListener("change", syncNewJobDefaults);
    $("#new-job-form")?.addEventListener("submit", (e) => {
      e.preventDefault();
      const plugin = getPluginById($("#nj-plugin").value);
      const name = $("#nj-name").value.trim();
      const cron = $("#nj-cron").value.trim();
      if (!plugin || !name || !cron) {
        $("#nj-error").textContent = "请完整填写实例名称与 Cron 表达式";
        $("#nj-error").hidden = false;
        return;
      }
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
        cronHour: 8,
        randomDelaySec: Math.max(0, Number($("#nj-jitter").value) || 0),
        proxyId: $("#nj-proxy").value || "direct",
        notifyPolicy: $("#nj-notify").value || "on_fail",
        slotTag: $("#nj-slot").value.trim() || plugin.defaultEngine,
        lastRunAt: "尚未执行",
        nextRunAt: `按 ${cron}`,
        lastDurationSec: 0,
        summary: "实例已创建并纳入定时调度，可随时点击「立即执行」验证配置",
        streak7d: ["disabled", "disabled", "disabled", "disabled", "disabled", "disabled", "ok"],
        screenshot: null,
        logs: [`${formatTimeNow()} [INFO] 创建新任务实例「${name}」（模板=${plugin.id}）`],
      };
      state.jobs.unshift(newJob);
      closeTopLayer($("#new-job-dialog"));
      renderAllJobSurfaces();
      renderPluginList();
      if (state.view !== "jobs") switchView("jobs");
      showToast(`已创建实例「${name}」`, "ok");
    });

    // View 2: Plugin Workbench events
    $("#plugin-list")?.addEventListener("click", (e) => {
      const fileBtn = e.target.closest("[data-select-file]");
      if (fileBtn) {
        state.selectedPluginFile = fileBtn.getAttribute("data-select-file");
        state.pluginErrorLine = null;
        hideEditorDiagnostic();
        renderPluginList();
        renderPluginEditor();
        return;
      }
      const pluginBtn = e.target.closest("[data-select-plugin]");
      if (pluginBtn) {
        const pid = pluginBtn.getAttribute("data-select-plugin");
        state.selectedPluginId = pid;
        const p = getPluginById(pid);
        state.selectedPluginFile = p ? Object.keys(p.files)[0] : "plugin.py";
        state.pluginErrorLine = null;
        hideEditorDiagnostic();
        renderPluginList();
        renderPluginEditor();
      }
    });

    $("#plugin-file-tabs")?.addEventListener("click", (e) => {
      const tab = e.target.closest("[data-select-file]");
      if (!tab) return;
      state.selectedPluginFile = tab.getAttribute("data-select-file");
      state.pluginErrorLine = null;
      hideEditorDiagnostic();
      renderPluginList();
      renderPluginEditor();
    });

    const textarea = $("#plugin-code-textarea");
    textarea?.addEventListener("input", () => {
      const pid = state.selectedPluginId;
      const fn = state.selectedPluginFile;
      if (!state.pluginDrafts[pid]) state.pluginDrafts[pid] = {};
      state.pluginDrafts[pid][fn] = textarea.value;
      state.pluginErrorLine = null;
      renderCodeGutter(textarea.value, null);
      renderPluginList();
      // Update dirty dot on current tab without stealing focus
      const activeTab = $(`.file-tab[data-select-file="${CSS.escape(fn)}"]`);
      if (activeTab) {
        const dirty = isFileDirty(pid, fn);
        const dot = $(".dirty-dot", activeTab);
        if (dirty && !dot) activeTab.insertAdjacentHTML("beforeend", '<span class="dirty-dot"></span>');
        if (!dirty && dot) dot.remove();
      }
    });

    textarea?.addEventListener("scroll", () => {
      $("#code-gutter").scrollTop = textarea.scrollTop;
    });

    textarea?.addEventListener("keydown", (e) => {
      if (e.key === "Tab") {
        e.preventDefault();
        const start = textarea.selectionStart;
        const end = textarea.selectionEnd;
        textarea.value = textarea.value.slice(0, start) + "    " + textarea.value.slice(end);
        textarea.selectionStart = textarea.selectionEnd = start + 4;
        textarea.dispatchEvent(new Event("input"));
      }
    });

    $("#btn-plugin-reload")?.addEventListener("click", handlePluginValidateAndReload);
    $("#btn-plugin-dryrun")?.addEventListener("click", handlePluginDryRun);
    $("#btn-plugin-new-instance")?.addEventListener("click", () => {
      openNewJobDialog(state.selectedPluginId);
    });
    $("#btn-clear-dryrun")?.addEventListener("click", () => {
      $("#dryrun-output").textContent = "输出已清空。";
    });

    $("#btn-open-new-plugin")?.addEventListener("click", () => {
      $("#new-plugin-form").reset();
      $("#np-cron").value = "20 7 * * *";
      $("#np-error").hidden = true;
      openModal($("#new-plugin-dialog"));
    });

    $("#new-plugin-form")?.addEventListener("submit", (e) => {
      e.preventDefault();
      const id = $("#np-id").value.trim().toLowerCase();
      const name = $("#np-name").value.trim();
      const engine = $("#np-engine").value;
      const cron = $("#np-cron").value.trim() || "20 7 * * *";
      const desc = $("#np-desc").value.trim() || "自定义自动化任务插件模板。";
      const err = $("#np-error");

      if (!/^[a-z][a-z0-9_]{1,32}$/.test(id)) {
        err.textContent = "插件标识需以小写字母开头，仅含小写字母、数字与下划线";
        err.hidden = false;
        return;
      }
      if (getPluginById(id)) {
        err.textContent = `插件标识「${id}」已存在`;
        err.hidden = false;
        return;
      }
      if (!name) {
        err.textContent = "请填写插件显示名称";
        err.hidden = false;
        return;
      }

      const needsBrowser = engine !== "http";
      const starterPy = `"""${name}"""\nfrom orbit_sdk import TaskContext, TaskResult\n\nMETA = {\n    "id": "${id}",\n    "name": "${name}",\n    "needs_browser": ${needsBrowser ? "True" : "False"},\n    "default_engine": "${engine}",\n    "default_cron": "${cron}",\n}\n\n\ndef run(ctx: TaskContext) -> TaskResult:\n    ctx.log.info("开始执行 ${name}")\n    return TaskResult.ok("执行完成")\n`;
      const starterSchema = `{\n  "fields": [\n    { "key": "cookie", "label": "会话凭据", "type": "secret", "required": false }\n  ]\n}\n`;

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
        updatedAt: formatDateTimeNow(),
        isBuiltin: false,
        files: {
          "plugin.py": starterPy,
          "config_schema.json": starterSchema,
        },
      });
      state.selectedPluginId = id;
      state.selectedPluginFile = "plugin.py";
      state.pluginErrorLine = null;
      hideEditorDiagnostic();
      closeTopLayer($("#new-plugin-dialog"));
      renderPluginList();
      renderPluginEditor();
      renderDockBadges();
      showToast(`已创建新插件模板「${name}」`, "ok");
    });

    // View 3: Proxies
    $("#btn-open-new-proxy")?.addEventListener("click", () => openProxyDialog());

    $("#proxy-grid")?.addEventListener("click", (e) => {
      const testBtn = e.target.closest("[data-test-proxy]");
      if (testBtn) {
        testProxySpeed(testBtn.getAttribute("data-test-proxy"), testBtn);
        return;
      }

      const defBtn = e.target.closest("[data-default-proxy]");
      if (defBtn) {
        const pid = defBtn.getAttribute("data-default-proxy");
        state.proxies.forEach((p) => (p.isDefault = p.id === pid));
        const p = getProxyById(pid);
        renderProxyGrid();
        showToast(`已将「${p.name}」设为全局默认出口`, "ok");
        return;
      }

      const editBtn = e.target.closest("[data-edit-proxy]");
      if (editBtn) {
        openProxyDialog(editBtn.getAttribute("data-edit-proxy"));
        return;
      }

      const delBtn = e.target.closest("[data-del-proxy]");
      if (delBtn) {
        const pid = delBtn.getAttribute("data-del-proxy");
        const p = getProxyById(pid);
        if (!p || p.builtin) return;
        openConfirmDialog({
          title: `删除命名代理「${p.name}」？`,
          desc: "删除后，绑定到此代理的任务实例将自动回退至内置「直连」通道。",
          confirmLabel: "删除代理",
          onConfirm: () => {
            const wasDefault = p.isDefault;
            state.proxies = state.proxies.filter((x) => x.id !== pid);
            if (wasDefault && state.proxies[0]) state.proxies[0].isDefault = true;
            state.jobs.forEach((j) => {
              if (j.proxyId === pid) j.proxyId = "direct";
            });
            renderProxyGrid();
            renderAllJobSurfaces();
            showToast(`已删除代理「${p.name}」`, "ok");
          },
        });
      }
    });

    $("#proxy-form")?.addEventListener("submit", (e) => {
      e.preventDefault();
      const editId = $("#px-edit-id").value;
      const name = $("#px-name").value.trim();
      const protocol = $("#px-protocol").value;
      const url = $("#px-url").value.trim();
      const err = $("#px-error");

      if (!name) {
        err.textContent = "请填写代理名称";
        err.hidden = false;
        return;
      }
      if (!/^(https?|socks5h?):\/\/[^\s]+$/i.test(url)) {
        err.textContent = "请输入有效代理地址（以 http:// 或 socks5:// 开头）";
        err.hidden = false;
        return;
      }

      if (editId) {
        const p = getProxyById(editId);
        if (p) {
          p.name = name;
          p.protocol = protocol;
          p.url = url;
        }
        showToast(`已更新代理「${name}」`, "ok");
      } else {
        state.proxies.push({
          id: `proxy-${Date.now()}`,
          name,
          url,
          protocol,
          builtin: false,
          isDefault: false,
          lastLatencyMs: 52,
          lastExitIp: "待检测",
          lastLocation: "待测速",
          lastChecked: "刚添加",
          status: "ok",
        });
        showToast(`已新增命名代理「${name}」`, "ok");
      }
      closeTopLayer($("#proxy-dialog"));
      renderProxyGrid();
      renderAllJobSurfaces();
    });

    // View 3: Notifications
    $("#tg-enabled-switch")?.addEventListener("change", (e) => {
      state.notifications.telegram.enabled = e.target.checked;
      showToast(e.target.checked ? "Telegram 推送已启用" : "Telegram 推送已暂停", "info");
    });
    $("#tg-bot-token")?.addEventListener("change", (e) => {
      state.notifications.telegram.botMasked = e.target.value.trim();
    });
    $("#tg-chat-id")?.addEventListener("change", (e) => {
      state.notifications.telegram.chatId = e.target.value.trim();
    });
    $("#tg-shot-switch")?.addEventListener("change", (e) => {
      state.notifications.telegram.attachScreenshot = e.target.checked;
    });
    $("#btn-test-telegram")?.addEventListener("click", (e) => {
      const btn = e.currentTarget;
      const status = $("#tg-test-status");
      btn.disabled = true;
      status.textContent = "正在发送…";
      setTimeout(() => {
        btn.disabled = false;
        const cid = state.notifications.telegram.chatId || "默认会话";
        status.textContent = `已推送至 ${cid} · 168 ms`;
        showToast(`Telegram 测试消息发送成功 (${cid})`, "ok");
      }, 650);
    });

    $("#wh-enabled-switch")?.addEventListener("change", (e) => {
      state.notifications.webhook.enabled = e.target.checked;
    });
    $("#wh-method")?.addEventListener("change", (e) => {
      state.notifications.webhook.method = e.target.value;
    });
    $("#wh-url")?.addEventListener("change", (e) => {
      state.notifications.webhook.url = e.target.value.trim();
    });
    $("#btn-test-webhook")?.addEventListener("click", () => {
      const url = $("#wh-url").value.trim();
      const status = $("#wh-test-status");
      if (!/^https?:\/\/.+/.test(url)) {
        status.textContent = "请先填写有效的 http(s) 地址";
        showToast("请先填写有效的 Webhook URL", "warn");
        return;
      }
      status.textContent = "200 OK · 94 ms";
      showToast("Webhook 测试回调返回 200 OK", "ok");
    });

    $("#digest-enabled-switch")?.addEventListener("change", (e) => {
      state.notifications.dailyDigest.enabled = e.target.checked;
      renderDigestPreview();
    });
    $("#digest-time")?.addEventListener("change", (e) => {
      state.notifications.dailyDigest.time = e.target.value || "11:05";
      renderDigestPreview();
    });
    $("#digest-issues-switch")?.addEventListener("change", (e) => {
      state.notifications.dailyDigest.onlyWhenIssues = e.target.checked;
      renderDigestPreview();
    });

    // View 3: Passkeys
    $("#btn-open-bind-passkey")?.addEventListener("click", () => {
      const tok = `orb_bind_${Math.random().toString(16).slice(2, 10)}`;
      $("#cli-bind-code").textContent = `orbit passkey bind --token ${tok} --expires 10m`;
      $("#copy-cli-label").textContent = "复制";
      openModal($("#passkey-bind-dialog"));
    });

    $("#btn-copy-cli")?.addEventListener("click", () => {
      copyText($("#cli-bind-code").textContent);
      $("#copy-cli-label").textContent = "已复制";
      showToast("CLI 一次性绑定指令已复制", "ok");
    });

    $("#btn-sim-passkey-bound")?.addEventListener("click", () => {
      const idx = state.passkeys.length + 1;
      state.passkeys.push({
        id: `pk-${Date.now()}`,
        label: `硬件安全密钥 #${idx}`,
        aaguid: `${Math.random().toString(16).slice(2, 10)}-4c1a-89f0-a201d9e4`,
        createdAt: formatDateTimeNow(),
        lastUsedAt: "刚刚",
        device: "FIDO2 平台认证器",
      });
      renderPasskeys();
      closeTopLayer($("#passkey-bind-dialog"));
      showToast("新通行密钥绑定成功", "ok");
    });

    $("#passkey-list")?.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-unbind-passkey]");
      if (!btn) return;
      const pkId = btn.getAttribute("data-unbind-passkey");
      const pk = state.passkeys.find((x) => x.id === pkId);
      if (!pk) return;
      if (state.passkeys.length <= 1) {
        showToast("无法解绑最后一把通行密钥，以免失去控制台访问权限", "warn");
        return;
      }
      openConfirmDialog({
        title: `解绑通行密钥「${pk.label}」？`,
        desc: "解绑后该设备将无法再用于免密登录 Orbit 控制台。",
        confirmLabel: "确认解绑",
        onConfirm: () => {
          state.passkeys = state.passkeys.filter((x) => x.id !== pkId);
          renderPasskeys();
          showToast(`已解绑「${pk.label}」`, "ok");
        },
      });
    });

    // Confirm Dialog buttons
    $("#confirm-cancel-btn")?.addEventListener("click", () => {
      state.confirmHandler = null;
      closeTopLayer($("#confirm-dialog"));
    });
    $("#confirm-ok-btn")?.addEventListener("click", () => {
      const fn = state.confirmHandler;
      state.confirmHandler = null;
      closeTopLayer($("#confirm-dialog"));
      if (typeof fn === "function") fn();
    });
  }

  /* ========================================================================
     17. Bootstrap
     ======================================================================== */
  function init() {
    hydrateIcons(document);
    initDialogs();
    bindEvents();
    updateMotionUi();

    renderAllJobSurfaces();
    renderPluginList();
    renderPluginEditor();
    renderProxyGrid();
    renderNotificationsPanel();
    renderPasskeys();

    requestAnimationFrame(updateDockIndicator);
  }

  init();
})();
