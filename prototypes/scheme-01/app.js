/* Orbit · Scheme 01 — 轨道遥测仪交互核心 */
(function () {
  const I = window.ORBIT_ICONS;
  const clone = (obj) => JSON.parse(JSON.stringify(obj));

  const state = {
    locked: false,
    view: "mission",
    sweepPaused: false,
    filter: "all",
    search: "",
    selectedJobId: "job-115-anniv",
    selectedPluginId: "nexusphp_pt",
    selectedFileName: "plugin.py",
    cliPreviewCmd: "",
    data: clone(window.ORBIT_MOCK),
  };

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  function esc(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function nowClock() {
    const d = new Date();
    const pad = (n) => String(n).padStart(2, "0");
    return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  }

  function toast(msg, tone = "info") {
    const shelf = $("#toast-shelf");
    const el = document.createElement("div");
    el.className = "toast";
    const ico = tone === "ok" ? I.checkCircle(16) : tone === "err" ? I.xCircle(16) : tone === "warn" ? I.alert(16) : I.orbit(16);
    const color = tone === "ok" ? "var(--status-ok)" : tone === "err" ? "var(--status-fail)" : tone === "warn" ? "var(--status-warn)" : "var(--accent-cyan)";
    el.innerHTML = `<span style="color:${color};display:inline-flex">${ico}</span><span>${esc(msg)}</span>`;
    shelf.appendChild(el);
    setTimeout(() => {
      el.style.opacity = "0";
      el.style.transition = "opacity 0.2s ease";
      setTimeout(() => el.remove(), 220);
    }, 3200);
  }

  function withViewTransition(fn, focusTarget) {
    const finish = () => {
      if (focusTarget) {
        const el = typeof focusTarget === "string" ? $(focusTarget) : focusTarget;
        if (el) el.focus({ preventScroll: true });
      }
    };
    if (!document.startViewTransition) {
      fn();
      finish();
      return;
    }
    const t = document.startViewTransition(() => fn());
    t.finished.finally(finish);
  }

  /* 严格遵循 modern-web-guidance: dialog closedby 外部点击回退 */
  function installDialogLightDismissFallback() {
    if ("closedBy" in HTMLDialogElement.prototype) return;
    const isOutside = (e, dialog) => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    for (const dialog of $$('dialog[closedby="any"]')) {
      let downOutside = false;
      dialog.addEventListener("pointerdown", (e) => {
        downOutside = isOutside(e, dialog);
      });
      dialog.addEventListener("pointerup", (e) => {
        if (downOutside && isOutside(e, dialog)) dialog.close();
      });
    }
  }

  function bindStaticIcons() {
    $("#lock-emblem").innerHTML = I.orbit(34);
    $("#ico-lock-key").innerHTML = I.key(16);
    $("#brand-mark").innerHTML = I.orbit(18);
    for (const el of $$(".nav-ico[data-icon]")) {
      const name = el.getAttribute("data-icon");
      if (I[name]) el.innerHTML = I[name](15);
    }
    for (const btn of $$("[data-close-dialog]")) {
      btn.innerHTML = I.close(16);
      btn.addEventListener("click", () => {
        const id = btn.getAttribute("data-close-dialog");
        const dlg = document.getElementById(id);
        if (dlg && dlg.open) dlg.close();
      });
    }
  }

  /* ============== 中性 Passkey 登录页 ============== */
  function setLocked(locked) {
    withViewTransition(() => {
      state.locked = locked;
      $("#lock-screen").classList.toggle("hidden", !locked);
      $("#app-shell").classList.toggle("hidden", locked);
      $("#lock-status").textContent = "";
      $("#recovery-form").classList.add("hidden");
    }, locked ? "#btn-passkey-login" : `#view-${state.view}`);
  }

  function initLockScreen() {
    $("#lock-domain").textContent = state.data.meta.domain;
    $("#btn-lock-console").addEventListener("click", () => setLocked(true));

    $("#btn-passkey-login").addEventListener("click", () => {
      const btn = $("#btn-passkey-login");
      const st = $("#lock-status");
      btn.disabled = true;
      st.textContent = "正在调用系统通行密钥验证器（Bitwarden / 生物识别）...";
      setTimeout(() => {
        st.textContent = "通行密钥签名核验通过，正在载入会话...";
        setTimeout(() => {
          btn.disabled = false;
          setLocked(false);
          toast("通行密钥验证成功", "ok");
        }, 420);
      }, 650);
    });

    $("#btn-toggle-recovery").addEventListener("click", () => {
      const form = $("#recovery-form");
      form.classList.toggle("hidden");
      if (!form.classList.contains("hidden")) $("#recovery-input").focus();
    });

    $("#recovery-form").addEventListener("submit", (e) => {
      e.preventDefault();
      const val = $("#recovery-input").value.trim();
      if (val.length < 6) {
        $("#lock-status").textContent = "请输入 CLI 生成的一次性登录码（至少 6 位）";
        return;
      }
      $("#lock-status").textContent = "一次性登录码核验通过，正在进入...";
      setTimeout(() => {
        $("#recovery-input").value = "";
        setLocked(false);
        toast("已通过一次性恢复码登录", "ok");
      }, 450);
    });
  }

  /* ============== 主导航 ============== */
  function switchView(viewName) {
    if (state.view === viewName) return;
    withViewTransition(() => {
      state.view = viewName;
      for (const btn of $$(".nav-btn[data-view]")) {
        const active = btn.getAttribute("data-view") === viewName;
        if (active) btn.setAttribute("aria-current", "page");
        else btn.removeAttribute("aria-current");
      }
      for (const sec of $$(".view-section")) {
        sec.classList.toggle("hidden", sec.id !== `view-${viewName}`);
      }
      renderAll();
    }, `#view-${viewName}`);
  }

  /* ============== 浏览器互斥队列模拟 ============== */
  function getProxyById(id) {
    return state.data.proxies.find((p) => p.id === id) || state.data.proxies[0];
  }

  function triggerJobRun(jobId) {
    const job = state.data.jobs.find((j) => j.id === jobId);
    if (!job) return;
    if (job.status === "running") {
      toast(`「${job.name}」正在执行中`, "info");
      return;
    }
    const q = state.data.meta.browserQueue;
    if (job.needsBrowser && q.activeJobId && q.activeJobId !== job.id) {
      if (!q.queuedJobIds.includes(job.id)) {
        q.queuedJobIds.push(job.id);
        job.logs.push(`${nowClock()} [INFO] 等待全局浏览器互斥锁 (并发上限 1/1，队列位次 #${q.queuedJobIds.length})`);
        toast(`「${job.name}」已加入浏览器互斥队列等待执行`, "info");
        renderMission();
      } else {
        toast(`「${job.name}」已在排队队列中`, "info");
      }
      return;
    }
    startJobExecution(job);
  }

  function startJobExecution(job) {
    const q = state.data.meta.browserQueue;
    if (job.needsBrowser) {
      q.activeJobId = job.id;
      q.activeEngine = job.engine;
      q.queuedJobIds = q.queuedJobIds.filter((id) => id !== job.id);
    }
    job.status = "running";
    job.lastRunAt = "正在执行...";
    const proxy = getProxyById(job.proxyId);
    job.logs.push(`${nowClock()} [INFO] 启动独立子进程执行插件 ${job.pluginId} (出口: ${proxy.name})`);
    if (job.needsBrowser) {
      job.logs.push(`${nowClock()} [INFO] 获得全局浏览器互斥槽 1/1 (engine=${job.engine})`);
    }
    renderAll();

    setTimeout(() => {
      job.logs.push(`${nowClock()} [INFO] ${job.needsBrowser ? "完成页面校验与防盾验证，提交签到请求..." : "发送纯 HTTP 签到请求 -> 200 OK"}`);
      renderMission();
    }, 1100);

    setTimeout(() => {
      job.status = "ok";
      job.lastRunAt = "刚刚";
      job.lastDurationSec = job.needsBrowser ? Number((9 + Math.random() * 7).toFixed(1)) : Number((0.9 + Math.random() * 1.1).toFixed(1));
      job.summary = `手动触发执行成功（出口：${proxy.name}，耗时 ${job.lastDurationSec}s）`;
      job.streak7d = [...job.streak7d.slice(1), "ok"];
      const notifyText = state.data.notifyPolicyLabels[job.notifyPolicy];
      job.logs.push(`${nowClock()} [INFO] 执行完成，释放资源；通知规则=${notifyText}`);
      if (job.needsBrowser && q.activeJobId === job.id) {
        q.activeJobId = null;
        const nextId = q.queuedJobIds.shift();
        if (nextId) {
          const nextJob = state.data.jobs.find((j) => j.id === nextId);
          if (nextJob) setTimeout(() => startJobExecution(nextJob), 350);
        }
      }
      toast(`「${job.name}」执行完成`, "ok");
      renderAll();
    }, 2600);
  }

  /* ============== 视图 1：轨道总览渲染 ============== */
  function statusColor(st) {
    return {
      ok: "#2ee59d",
      running: "#38d6f5",
      need_action: "#f7b731",
      failed: "#ff5c6c",
      disabled: "#6b7d94",
    }[st] || "#8ea3bc";
  }

  function renderQueuePill() {
    const q = state.data.meta.browserQueue;
    const pill = $("#queue-pill");
    const val = $("#queue-pill-val");
    const activeJob = q.activeJobId ? state.data.jobs.find((j) => j.id === q.activeJobId) : null;
    pill.classList.toggle("is-busy", Boolean(activeJob));
    val.textContent = activeJob ? `1/1 · 排队 ${q.queuedJobIds.length}` : "空闲 0/1";
  }

  function renderTelemetryStrip() {
    const jobs = state.data.jobs;
    const okCount = jobs.filter((j) => j.status === "ok").length;
    const issueCount = jobs.filter((j) => j.status === "failed" || j.status === "need_action").length;
    const enabledCount = jobs.filter((j) => j.enabled).length;
    const mem = state.data.meta.hostMemory;
    const q = state.data.meta.browserQueue;
    const activeJob = q.activeJobId ? jobs.find((j) => j.id === q.activeJobId) : null;

    $("#telemetry-strip").innerHTML = `
      <div class="metric-card">
        <div>
          <div class="metric-label">今日任务健康</div>
          <div class="metric-value mono">${okCount}<span style="font-size:14px;color:var(--text-muted)"> / ${jobs.length}</span></div>
          <div class="metric-sub">已启用 ${enabledCount} 个运行实例</div>
        </div>
        <span style="color:var(--status-ok)">${I.checkCircle(24)}</span>
      </div>
      <div class="metric-card ${issueCount > 0 ? "has-alert" : ""}">
        <div>
          <div class="metric-label">需关注异常</div>
          <div class="metric-value mono" style="color:${issueCount > 0 ? "var(--status-warn)" : "var(--status-ok)"}">${issueCount}</div>
          <div class="metric-sub">${issueCount > 0 ? "含待扫码或失败截图待排查" : "全部轨道平稳运行"}</div>
        </div>
        <span style="color:${issueCount > 0 ? "var(--status-warn)" : "var(--text-muted)"}">${I.alert(24)}</span>
      </div>
      <div class="metric-card">
        <div>
          <div class="metric-label">浏览器互斥槽</div>
          <div class="metric-value mono" style="color:var(--accent-cyan)">${activeJob ? "1 / 1" : "0 / 1"}</div>
          <div class="metric-sub">${activeJob ? `${esc(activeJob.name)} (${activeJob.engine})` : "并发上限 1，防止 OOM"}</div>
        </div>
        <span style="color:var(--accent-cyan)">${I.cpu(24)}</span>
      </div>
      <div class="metric-card">
        <div>
          <div class="metric-label">底座内存占用</div>
          <div class="metric-value mono">${mem.orbitMb}<span style="font-size:13px;color:var(--text-muted)"> MB</span></div>
          <div class="metric-sub">宿主机 ${(mem.usedMb / 1024).toFixed(1)}G / ${(mem.totalMb / 1024).toFixed(1)}G</div>
        </div>
        <span style="color:var(--text-secondary)">${I.activity(24)}</span>
      </div>
    `;
  }

  function renderOrbitalRadar() {
    const svg = $("#orbit-svg");
    svg.classList.toggle("motion-paused", state.sweepPaused);

    const cx = 200;
    const cy = 200;
    const rOuter = 166;
    const rHttp = 142;
    const rBrowser = 98;
    const hourNow = 15 + 40 / 60;
    const nowDeg = (hourNow / 24) * 360;

    let ticks = "";
    for (let h = 0; h < 24; h++) {
      const ang = ((h / 24) * 360 - 90) * (Math.PI / 180);
      const isMajor = h % 6 === 0;
      const r1 = rOuter;
      const r2 = isMajor ? rOuter - 12 : rOuter - 6;
      const x1 = cx + r1 * Math.cos(ang);
      const y1 = cy + r1 * Math.sin(ang);
      const x2 = cx + r2 * Math.cos(ang);
      const y2 = cy + r2 * Math.sin(ang);
      ticks += `<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="${isMajor ? "rgba(148,179,214,0.45)" : "rgba(148,179,214,0.18)"}" stroke-width="${isMajor ? 1.5 : 1}"/>`;
      if (isMajor) {
        const lx = cx + (rOuter + 18) * Math.cos(ang);
        const ly = cy + (rOuter + 18) * Math.sin(ang) + 4;
        ticks += `<text x="${lx.toFixed(1)}" y="${ly.toFixed(1)}" text-anchor="middle" fill="#6f85a0" font-family="monospace" font-size="11">${String(h).padStart(2, "0")}:00</text>`;
      }
    }

    // 计算节点坐标（同一小时段自动微调相位防重叠）
    const usedAngles = [];
    const nodesSvg = state.data.jobs
      .map((job) => {
        let deg = ((job.cronHour || 8) / 24) * 360;
        while (usedAngles.some((a) => Math.abs(a - deg) < 12)) {
          deg = (deg + 13) % 360;
        }
        usedAngles.push(deg);
        const rad = (deg - 90) * (Math.PI / 180);
        const r = job.needsBrowser ? rBrowser : rHttp;
        const x = cx + r * Math.cos(rad);
        const y = cy + r * Math.sin(rad);
        const color = statusColor(job.status);
        const selected = job.id === state.selectedJobId;
        const shortName = job.name.length > 8 ? job.name.slice(0, 7) + "…" : job.name;
        const goLeft = x > 225;
        const labelX = x + (goLeft ? -14 : 14);
        const anchor = goLeft ? "end" : "start";
        return `
          <g class="orbit-node ${selected ? "is-selected" : ""}" data-select-job="${job.id}" role="button" tabindex="0" aria-label="${esc(job.name)}">
            <line x1="${cx}" y1="${cy}" x2="${x.toFixed(1)}" y2="${y.toFixed(1)}" stroke="${color}" stroke-opacity="${selected ? 0.42 : 0.08}" stroke-width="1"/>
            <circle class="orbit-node-ring" cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="13" stroke="${color}"/>
            <circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${selected ? 7.5 : 5.5}" fill="${color}"/>
            ${selected ? `<text x="${labelX.toFixed(1)}" y="${(y + 4).toFixed(1)}" text-anchor="${anchor}" fill="#eef4fb" stroke="#06090f" stroke-width="3" paint-order="stroke" font-size="11" font-weight="600">${esc(shortName)}</text>` : ""}
            <title>${esc(job.name)} · ${esc(state.data.statusLabels[job.status])} · ${esc(job.cron)}</title>
          </g>
        `;
      })
      .join("");

    const nowRad = (nowDeg - 90) * (Math.PI / 180);
    const nx = cx + rOuter * Math.cos(nowRad);
    const ny = cy + rOuter * Math.sin(nowRad);
    const sel = state.data.jobs.find((j) => j.id === state.selectedJobId);

    svg.innerHTML = `
      <defs>
        <radialGradient id="radar-core" cx="50%" cy="50%" r="50%">
          <stop offset="0%" stop-color="rgba(56,214,245,0.16)"/>
          <stop offset="100%" stop-color="rgba(56,214,245,0)"/>
        </radialGradient>
        <linearGradient id="sweep-grad" x1="0%" y1="0%" x2="100%" y2="0%">
          <stop offset="0%" stop-color="rgba(56,214,245,0.22)"/>
          <stop offset="100%" stop-color="rgba(56,214,245,0)"/>
        </linearGradient>
      </defs>
      <circle cx="${cx}" cy="${cy}" r="54" fill="url(#radar-core)"/>
      <circle cx="${cx}" cy="${cy}" r="${rOuter}" class="orbit-ring"/>
      <circle cx="${cx}" cy="${cy}" r="${rHttp}" class="orbit-ring orbit-ring-http"/>
      <circle cx="${cx}" cy="${cy}" r="${rBrowser}" class="orbit-ring orbit-ring-browser"/>
      <circle cx="${cx}" cy="${cy}" r="48" class="orbit-ring"/>
      <g class="orbit-sweep">
        <path d="M ${cx} ${cy} L ${cx} ${cy - rOuter} A ${rOuter} ${rOuter} 0 0 1 ${cx + 95} ${cy - 136} Z" fill="url(#sweep-grad)"/>
      </g>
      <line x1="${cx}" y1="${cy}" x2="${nx.toFixed(1)}" y2="${ny.toFixed(1)}" stroke="rgba(56,214,245,0.55)" stroke-width="1.2" stroke-dasharray="3 3"/>
      ${ticks}
      <text x="${cx}" y="${cy - rHttp + 14}" text-anchor="middle" fill="rgba(46,229,157,0.55)" font-family="monospace" font-size="9">HTTP ORBIT</text>
      <text x="${cx}" y="${cy - rBrowser + 14}" text-anchor="middle" fill="rgba(56,214,245,0.65)" font-family="monospace" font-size="9">BROWSER LOCK 1/1</text>
      ${nodesSvg}
      <circle cx="${cx}" cy="${cy}" r="38" fill="#070c14" stroke="rgba(148,179,214,0.24)" stroke-width="1"/>
      <text x="${cx}" y="${cy - 4}" text-anchor="middle" fill="#eef4fb" font-family="monospace" font-size="14" font-weight="700">15:40</text>
      <text x="${cx}" y="${cy + 14}" text-anchor="middle" fill="#6f85a0" font-family="monospace" font-size="9">${sel ? esc(sel.engine.toUpperCase()) : "CST"}</text>
    `;

    for (const node of $$(".orbit-node[data-select-job]", svg)) {
      const select = () => {
        state.selectedJobId = node.getAttribute("data-select-job");
        renderMission();
      };
      node.addEventListener("click", select);
      node.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          select();
        }
      });
    }

    // 互斥队列详情盒
    const q = state.data.meta.browserQueue;
    const activeJob = q.activeJobId ? state.data.jobs.find((j) => j.id === q.activeJobId) : null;
    const queuedNames = q.queuedJobIds
      .map((id) => state.data.jobs.find((j) => j.id === id)?.name)
      .filter(Boolean);

    $("#queue-detail-box").innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center">
        <strong style="color:var(--text-primary)">浏览器互斥队列状态</strong>
        <span class="mono" style="color:var(--accent-cyan)">并发上限 ${q.maxConcurrency}</span>
      </div>
      <div class="queue-row">
        <span style="color:var(--text-secondary)">当前占用</span>
        <span class="mono" style="color:${activeJob ? "var(--accent-cyan)" : "var(--status-ok)"}">${activeJob ? `${esc(activeJob.name)} · ${esc(activeJob.engine)}` : "空闲"}</span>
      </div>
      <div class="queue-row">
        <span style="color:var(--text-secondary)">排队等待</span>
        <span class="mono">${queuedNames.length ? esc(queuedNames.join("、")) : "0 个任务排队"}</span>
      </div>
    `;
  }

  function renderFilterPills() {
    const counts = {
      all: state.data.jobs.length,
      ok: state.data.jobs.filter((j) => j.status === "ok").length,
      issue: state.data.jobs.filter((j) => j.status === "need_action" || j.status === "failed").length,
      running: state.data.jobs.filter((j) => j.status === "running").length,
      disabled: state.data.jobs.filter((j) => !j.enabled).length,
    };
    const items = [
      ["all", `全部 ${counts.all}`],
      ["issue", `异常 ${counts.issue}`],
      ["running", `运行中 ${counts.running}`],
      ["ok", `正常 ${counts.ok}`],
      ["disabled", `停用 ${counts.disabled}`],
    ];
    $("#filter-pills").innerHTML = items
      .map(
        ([k, label]) =>
          `<button type="button" class="filter-pill" data-filter="${k}" aria-pressed="${state.filter === k}">${label}</button>`
      )
      .join("");
    for (const btn of $$(".filter-pill", $("#filter-pills"))) {
      btn.addEventListener("click", () => {
        state.filter = btn.getAttribute("data-filter");
        renderMission();
      });
    }
  }

  function getFilteredJobs() {
    const q = state.search.trim().toLowerCase();
    return state.data.jobs.filter((j) => {
      if (state.filter === "ok" && j.status !== "ok") return false;
      if (state.filter === "running" && j.status !== "running") return false;
      if (state.filter === "disabled" && j.enabled) return false;
      if (state.filter === "issue" && j.status !== "failed" && j.status !== "need_action") return false;
      if (q && !(`${j.name} ${j.pluginName} ${j.summary}`.toLowerCase().includes(q))) return false;
      return true;
    });
  }

  function renderJobsList() {
    const list = getFilteredJobs();
    if (!list.length) {
      $("#jobs-list").innerHTML = `<div style="padding:36px 20px;text-align:center;color:var(--text-muted)">没有匹配的任务实例</div>`;
      return;
    }

    $("#jobs-list").innerHTML = list
      .map((job) => {
        const proxy = getProxyById(job.proxyId);
        const isSel = job.id === state.selectedJobId;
        const statusLabel = state.data.statusLabels[job.status] || job.status;
        const notifyLabel = state.data.notifyPolicyLabels[job.notifyPolicy];
        return `
          <div class="job-row ${isSel ? "is-selected" : ""} ${!job.enabled ? "is-disabled" : ""}" data-job-row="${job.id}">
            <button type="button" class="switch" role="switch" aria-checked="${job.enabled}" aria-label="切换启用 ${esc(job.name)}" data-toggle-job="${job.id}"></button>
            <div style="min-width:0">
              <div class="job-title-line">
                <span class="job-name">${esc(job.name)}</span>
                <span class="badge badge-${job.status}">${esc(statusLabel)}</span>
              </div>
              <div class="job-summary" title="${esc(job.summary)}">${esc(job.summary)}</div>
            </div>
            <div class="job-meta-col">
              <div class="mono">${esc(job.cron)} · ${esc(job.engine)}</div>
              <div>出口: ${esc(proxy.name)} · 通知: ${esc(notifyLabel)}</div>
            </div>
            <div class="job-actions">
              ${
                job.status === "need_action"
                  ? `<button type="button" class="btn btn-warn btn-sm" data-rescue-job="${job.id}">${I.qr(14)}<span>扫码急救</span></button>`
                  : ""
              }
              <button type="button" class="btn btn-sm" data-run-job="${job.id}" ${job.status === "running" ? "disabled" : ""}>
                ${I.play(13)}<span>${job.status === "running" ? "运行中" : "立即执行"}</span>
              </button>
            </div>
          </div>
        `;
      })
      .join("");

    for (const row of $$(".job-row", $("#jobs-list"))) {
      row.addEventListener("click", (e) => {
        if (e.target.closest("button")) return;
        state.selectedJobId = row.getAttribute("data-job-row");
        renderMission();
      });
    }
    for (const sw of $$("[data-toggle-job]", $("#jobs-list"))) {
      sw.addEventListener("click", (e) => {
        e.stopPropagation();
        const job = state.data.jobs.find((j) => j.id === sw.getAttribute("data-toggle-job"));
        if (!job) return;
        job.enabled = !job.enabled;
        job.status = job.enabled ? "ok" : "disabled";
        job.nextRunAt = job.enabled ? "明天按计划执行" : "已停用";
        toast(`已${job.enabled ? "启用" : "停用"}「${job.name}」`, "info");
        renderMission();
      });
    }
    for (const btn of $$("[data-run-job]", $("#jobs-list"))) {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        triggerJobRun(btn.getAttribute("data-run-job"));
      });
    }
    for (const btn of $$("[data-rescue-job]", $("#jobs-list"))) {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        openRescueDialog(btn.getAttribute("data-rescue-job"));
      });
    }
  }

  function renderInspector() {
    const job = state.data.jobs.find((j) => j.id === state.selectedJobId) || state.data.jobs[0];
    if (!job) {
      $("#inspector-panel").innerHTML = "";
      return;
    }
    const panel = $("#inspector-panel");
    const proxyOptions = state.data.proxies
      .map((p) => `<option value="${p.id}" ${p.id === job.proxyId ? "selected" : ""}>${esc(p.name)}${p.isDefault ? "（全局默认）" : ""}</option>`)
      .join("");

    const notifyEntries = Object.entries(state.data.notifyPolicyLabels);

    panel.innerHTML = `
      <div class="panel-head">
        <div>
          <h2 class="panel-title">
            ${I.terminal(16)}
            <span>${esc(job.name)}</span>
            <span class="badge badge-${job.status}">${esc(state.data.statusLabels[job.status])}</span>
          </h2>
          <div style="font-size:12px;color:var(--text-secondary);margin-top:3px">
            模板: <span class="mono">${esc(job.pluginId)}</span> · 槽位/引擎: ${esc(job.slotTag)} · 下次执行: ${esc(job.nextRunAt)}
          </div>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <button type="button" class="btn btn-sm" id="insp-rescue">${I.qr(14)}<span>会话急救</span></button>
          <button type="button" class="btn btn-sm" id="insp-edit-plugin">${I.code(14)}<span>编辑插件</span></button>
          <button type="button" class="btn btn-danger btn-sm" id="insp-delete">${I.trash(14)}<span>删除实例</span></button>
        </div>
      </div>
      <div class="inspector-body">
        <div>
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px">
            <span style="font-size:12px;color:var(--text-secondary)">最近执行日志</span>
            <span class="mono" style="font-size:11px;color:var(--text-muted)">耗时 ${job.lastDurationSec}s · ${esc(job.lastRunAt)}</span>
          </div>
          <div class="log-terminal" id="insp-logs">
            ${job.logs
              .map((line) => {
                const cls = line.includes("[ERROR]") ? "is-err" : line.includes("[WARN]") ? "is-warn" : line.includes("成功") ? "is-ok" : "";
                return `<div class="log-line ${cls}">${esc(line)}</div>`;
              })
              .join("")}
          </div>
          ${
            job.screenshot
              ? `<button type="button" class="shot-preview-btn" id="insp-open-shot">
                   <img class="shot-thumb" src="${job.screenshot}" alt="执行现场截图缩略图" />
                   <div>
                     <div style="font-weight:600;font-size:13px;display:flex;align-items:center;gap:6px">${I.image(14)}<span>查看执行现场截图（点击放大）</span></div>
                     <div style="font-size:12px;color:var(--text-secondary);margin-top:2px">由子进程浏览器自动捕获并归档</div>
                   </div>
                 </button>`
              : `<div style="margin-top:10px;font-size:12px;color:var(--text-muted)">本次运行未产生异常现场截图</div>`
          }
        </div>

        <div class="config-stack">
          <div class="field">
            <label for="insp-cron">定时规则（Cron 表达式）</label>
            <div style="display:flex;gap:8px">
              <input id="insp-cron" class="input mono" type="text" value="${esc(job.cron)}" />
              <button type="button" class="btn btn-sm" id="insp-save-cron">更新</button>
            </div>
          </div>

          <div class="field">
            <label for="insp-proxy">网络出口（命名代理池）</label>
            <select id="insp-proxy" class="select">${proxyOptions}</select>
          </div>

          <div class="field">
            <label>单任务推送策略</label>
            <div class="notify-segmented" role="group" aria-label="单任务通知规则">
              ${notifyEntries
                .map(
                  ([key, label]) =>
                    `<button type="button" class="seg-btn" data-notify-policy="${key}" aria-pressed="${job.notifyPolicy === key}">${esc(label)}</button>`
                )
                .join("")}
            </div>
          </div>
        </div>
      </div>
    `;

    const logsEl = $("#insp-logs", panel);
    if (logsEl) logsEl.scrollTop = logsEl.scrollHeight;

    $("#insp-rescue", panel).addEventListener("click", () => openRescueDialog(job.id));
    $("#insp-edit-plugin", panel).addEventListener("click", () => {
      state.selectedPluginId = job.pluginId;
      const pl = state.data.plugins.find((p) => p.id === job.pluginId);
      state.selectedFileName = pl ? Object.keys(pl.files)[0] : "plugin.py";
      switchView("plugins");
    });
    $("#insp-delete", panel).addEventListener("click", () => openDeleteJobConfirm(job));
    $("#insp-save-cron", panel).addEventListener("click", () => {
      const nextCron = $("#insp-cron", panel).value.trim();
      if (!nextCron || nextCron.split(/\s+/).length < 5) {
        toast("请输入合法的 5 段 Cron 表达式", "err");
        return;
      }
      job.cron = nextCron;
      const parts = nextCron.split(/\s+/);
      const min = Number(parts[0]) || 0;
      const hr = Number(parts[1]) || 8;
      if (!Number.isNaN(hr)) job.cronHour = hr + min / 60;
      toast(`已更新「${job.name}」的定时计划`, "ok");
      renderMission();
    });
    $("#insp-proxy", panel).addEventListener("change", (e) => {
      job.proxyId = e.target.value;
      const px = getProxyById(job.proxyId);
      toast(`「${job.name}」出口已切换至「${px.name}」`, "ok");
      renderMission();
    });
    for (const btn of $$("[data-notify-policy]", panel)) {
      btn.addEventListener("click", () => {
        job.notifyPolicy = btn.getAttribute("data-notify-policy");
        toast(`通知规则已切换为：${state.data.notifyPolicyLabels[job.notifyPolicy]}`, "ok");
        renderMission();
      });
    }
    const shotBtn = $("#insp-open-shot", panel);
    if (shotBtn) {
      shotBtn.addEventListener("click", () => openShotDialog(job));
    }
  }

  function renderMission() {
    renderQueuePill();
    renderTelemetryStrip();
    renderOrbitalRadar();
    renderFilterPills();
    renderJobsList();
    renderInspector();
  }

  /* ============== 会话急救弹窗（扫码 / 2FA / Cookie） ============== */
  function openRescueDialog(jobId) {
    const job = state.data.jobs.find((j) => j.id === jobId);
    if (!job) return;
    let activeTab = "qr";
    let qrSlot = "tv";

    const dlg = $("#rescue-dialog");
    $("#rescue-title").innerHTML = `${I.qr(18)}<span>会话急救 · ${esc(job.name)}</span>`;

    function drawBody() {
      const body = $("#rescue-body");
      body.innerHTML = `
        <div class="dialog-tabs" role="tablist">
          <button type="button" class="seg-btn" data-rtab="qr" aria-pressed="${activeTab === "qr"}">独立端扫码</button>
          <button type="button" class="seg-btn" data-rtab="2fa" aria-pressed="${activeTab === "2fa"}">短信 / 2FA 码</button>
          <button type="button" class="seg-btn" data-rtab="cookie" aria-pressed="${activeTab === "cookie"}">粘贴 Cookie</button>
        </div>
        <div id="rescue-stage"></div>
      `;
      for (const b of $$("[data-rtab]", body)) {
        b.addEventListener("click", () => {
          activeTab = b.getAttribute("data-rtab");
          drawBody();
        });
      }
      const stage = $("#rescue-stage", body);

      if (activeTab === "qr") {
        stage.innerHTML = `
          <div class="field" style="margin-bottom:12px">
            <label for="qr-slot-select">选择独立终端槽位（避开日常设备防止互踢）</label>
            <select id="qr-slot-select" class="select">
              <option value="tv" ${qrSlot === "tv" ? "selected" : ""}>tv（I1 · 电视独立槽，推荐）</option>
              <option value="wechatmini" ${qrSlot === "wechatmini" ? "selected" : ""}>wechatmini（R1 · 微信小程序槽）</option>
              <option value="alipaymini" ${qrSlot === "alipaymini" ? "selected" : ""}>alipaymini（R2 · 支付宝小程序槽）</option>
            </select>
          </div>
          <div class="qr-stage">
            <div class="qr-box">${state.data.qrSvg}</div>
            <div id="qr-poll-msg" style="font-size:12px;color:var(--text-secondary)">请使用 App 扫码并确认授权（槽位: ${esc(qrSlot)}）</div>
            <button type="button" class="btn btn-primary btn-sm" id="btn-sim-scan">模拟手机扫码并确认</button>
          </div>
        `;
        $("#qr-slot-select", stage).addEventListener("change", (e) => {
          qrSlot = e.target.value;
          drawBody();
        });
        $("#btn-sim-scan", stage).addEventListener("click", (e) => {
          e.target.disabled = true;
          $("#qr-poll-msg", stage).textContent = "已扫描二维码，等待手机点击确认...";
          setTimeout(() => {
            job.status = "ok";
            job.enabled = true;
            job.slotTag = `${qrSlot} · 已恢复`;
            job.nextRunAt = "明天按计划执行";
            job.summary = `已通过独立端 (${qrSlot}) 扫码恢复会话并解除防锁号冷却`;
            job.logs.push(`${nowClock()} [INFO] 会话急救成功 (slot=${qrSlot})，已清除冷却标记`);
            toast(`「${job.name}」会话已恢复`, "ok");
            dlg.close();
            renderAll();
          }, 900);
        });
      } else if (activeTab === "2fa") {
        stage.innerHTML = `
          <form id="form-2fa" class="config-stack">
            <div class="field">
              <label for="otp-code-input">输入 6 位短信或动态安全验证码</label>
              <input id="otp-code-input" class="input mono" type="text" maxlength="6" placeholder="例如 492817" autofocus />
            </div>
            <div style="display:flex;justify-content:flex-end;gap:8px">
              <button type="submit" class="btn btn-primary btn-sm">提交并恢复会话</button>
            </div>
          </form>
        `;
        $("#form-2fa", stage).addEventListener("submit", (e) => {
          e.preventDefault();
          const code = $("#otp-code-input", stage).value.trim();
          if (!/^\d{6}$/.test(code)) {
            toast("请输入 6 位数字验证码", "err");
            return;
          }
          job.status = "ok";
          job.summary = "已完成 2FA 二次验证，会话已持久化并解除冷却";
          job.logs.push(`${nowClock()} [INFO] 2FA 验证通过，新会话已加密入库`);
          toast(`「${job.name}」2FA 验证通过`, "ok");
          dlg.close();
          renderAll();
        });
      } else {
        stage.innerHTML = `
          <form id="form-cookie" class="config-stack">
            <div class="field">
              <label for="cookie-paste">粘贴完整 Cookie 字符串（保存后自动加密并校验登录态）</label>
              <textarea id="cookie-paste" class="textarea mono" rows="4" placeholder="UID=...; CID=...; SEID=...; KID=..."></textarea>
            </div>
            <div style="display:flex;justify-content:flex-end;gap:8px">
              <button type="submit" class="btn btn-primary btn-sm">校验并导入</button>
            </div>
          </form>
        `;
        $("#form-cookie", stage).addEventListener("submit", (e) => {
          e.preventDefault();
          const raw = $("#cookie-paste", stage).value.trim();
          if (!raw.includes("=")) {
            toast("Cookie 格式不正确，需包含 key=value", "err");
            return;
          }
          job.status = "ok";
          job.slotTag = "Cookie 导入";
          job.summary = "手动导入 Cookie 校验有效，已解除防锁号冷却";
          job.logs.push(`${nowClock()} [INFO] 已导入新 Cookie 并校验会话有效`);
          toast(`「${job.name}」Cookie 导入成功`, "ok");
          dlg.close();
          renderAll();
        });
      }
    }

    drawBody();
    dlg.showModal();
  }

  /* ============== 截图灯箱弹窗 ============== */
  function openShotDialog(job) {
    const dlg = $("#shot-dialog");
    $("#shot-title").innerHTML = `${I.image(18)}<span>现场截图 · ${esc(job.name)}</span>`;
    $("#shot-body").innerHTML = `
      <img class="lightbox-img" src="${job.screenshot}" alt="${esc(job.name)} 执行截图" />
      <p style="margin:12px 0 0;font-size:12px;color:var(--text-secondary)">${esc(job.summary)}</p>
    `;
    dlg.showModal();
  }

  /* ============== 新建实例 / 删除确认 ============== */
  function openNewJobDialog() {
    const dlg = $("#form-dialog");
    $("#form-title").innerHTML = `${I.plus(18)}<span>新建任务实例</span>`;
    const pluginOpts = state.data.plugins.map((p) => `<option value="${p.id}">${esc(p.name)} (${esc(p.id)})</option>`).join("");
    const proxyOpts = state.data.proxies.map((p) => `<option value="${p.id}" ${p.isDefault ? "selected" : ""}>${esc(p.name)}</option>`).join("");

    $("#form-body").innerHTML = `
      <form id="new-job-form" class="config-stack">
        <div class="field">
          <label for="nj-plugin">选择插件模板（同一模板可建多个小号或站点实例）</label>
          <select id="nj-plugin" class="select">${pluginOpts}</select>
        </div>
        <div class="field">
          <label for="nj-name">实例名称</label>
          <input id="nj-name" class="input" type="text" placeholder="例如：M-Team 保号 / 115 三号" required autofocus />
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
          <div class="field">
            <label for="nj-cron">Cron 表达式</label>
            <input id="nj-cron" class="input mono" type="text" value="30 7 * * *" required />
          </div>
          <div class="field">
            <label for="nj-proxy">出口代理</label>
            <select id="nj-proxy" class="select">${proxyOpts}</select>
          </div>
        </div>
        <div class="field">
          <label for="nj-notify">通知策略</label>
          <select id="nj-notify" class="select">
            <option value="on_fail">仅失败或需介入</option>
            <option value="on_success">仅成功</option>
            <option value="always">成功与失败都推</option>
            <option value="silent">静默</option>
          </select>
        </div>
        <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:6px">
          <button type="button" class="btn btn-sm" id="nj-cancel">取消</button>
          <button type="submit" class="btn btn-primary btn-sm">创建实例</button>
        </div>
      </form>
    `;
    $("#nj-cancel").addEventListener("click", () => dlg.close());
    $("#new-job-form").addEventListener("submit", (e) => {
      e.preventDefault();
      const pluginId = $("#nj-plugin").value;
      const pl = state.data.plugins.find((p) => p.id === pluginId);
      const name = $("#nj-name").value.trim();
      const cron = $("#nj-cron").value.trim();
      const parts = cron.split(/\s+/);
      const hour = (Number(parts[1]) || 7) + (Number(parts[0]) || 0) / 60;
      const newJob = {
        id: `job-${Date.now()}`,
        name,
        pluginId,
        pluginName: pl.name,
        enabled: true,
        status: "ok",
        needsBrowser: pl.needsBrowser,
        engine: pl.defaultEngine,
        cron,
        cronHour: hour,
        randomDelaySec: 300,
        proxyId: $("#nj-proxy").value,
        notifyPolicy: $("#nj-notify").value,
        slotTag: pl.needsBrowser ? pl.defaultEngine : "纯 HTTP",
        lastRunAt: "尚未执行",
        nextRunAt: "明天按计划执行",
        lastDurationSec: 0,
        summary: "实例已创建，点击「立即执行」可立即验证",
        streak7d: ["ok", "ok", "ok", "ok", "ok", "ok", "ok"],
        screenshot: null,
        logs: [`${nowClock()} [INFO] 已基于模板 ${pluginId} 创建新实例「${name}」`],
      };
      state.data.jobs.unshift(newJob);
      state.selectedJobId = newJob.id;
      dlg.close();
      toast(`已创建实例「${name}」`, "ok");
      renderAll();
    });
    dlg.showModal();
  }

  function openDeleteJobConfirm(job) {
    const dlg = $("#form-dialog");
    $("#form-title").innerHTML = `${I.alert(18)}<span>确认删除任务实例</span>`;
    $("#form-body").innerHTML = `
      <p style="margin:0 0 16px;color:var(--text-secondary)">将永久移除实例「<strong style="color:var(--text-primary)">${esc(job.name)}</strong>」及其会话缓存与计划任务，不会影响插件源码文件。</p>
      <div style="display:flex;justify-content:flex-end;gap:8px">
        <button type="button" class="btn btn-sm" id="del-cancel" autofocus>取消</button>
        <button type="button" class="btn btn-danger btn-sm" id="del-confirm">确认删除</button>
      </div>
    `;
    $("#del-cancel").addEventListener("click", () => dlg.close());
    $("#del-confirm").addEventListener("click", () => {
      state.data.jobs = state.data.jobs.filter((j) => j.id !== job.id);
      state.selectedJobId = state.data.jobs[0]?.id || "";
      dlg.close();
      toast(`已删除实例「${job.name}」`, "warn");
      renderAll();
    });
    dlg.showModal();
  }

  /* ============== 视图 2：插件代码工作台 ============== */
  function renderPluginsView() {
    $("#plugin-count").textContent = state.data.plugins.length;
    const pl = state.data.plugins.find((p) => p.id === state.selectedPluginId) || state.data.plugins[0];
    if (!pl) return;
    state.selectedPluginId = pl.id;
    const files = Object.keys(pl.files);
    if (!files.includes(state.selectedFileName)) state.selectedFileName = files[0];

    $("#plugin-sidebar-list").innerHTML = state.data.plugins
      .map((p) => {
        const fCount = Object.keys(p.files).length;
        return `
          <button type="button" class="plugin-item ${p.id === pl.id ? "is-active" : ""}" data-select-plugin="${p.id}">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:6px">
              <strong style="font-size:13px">${esc(p.name)}</strong>
              <span class="badge badge-tag mono">v${esc(p.version)}</span>
            </div>
            <div style="font-size:11px;color:var(--text-muted);margin-top:4px" class="mono">
              ${esc(p.id)} · ${p.defaultEngine} · ${fCount} 个文件
            </div>
          </button>
        `;
      })
      .join("");

    for (const btn of $$("[data-select-plugin]", $("#plugin-sidebar-list"))) {
      btn.addEventListener("click", () => {
        state.selectedPluginId = btn.getAttribute("data-select-plugin");
        const nextPl = state.data.plugins.find((p) => p.id === state.selectedPluginId);
        state.selectedFileName = Object.keys(nextPl.files)[0];
        renderPluginsView();
      });
    }

    $("#editor-plugin-title").textContent = `${pl.name} (${pl.id})`;
    $("#editor-plugin-meta").textContent = `版本 v${pl.version} · 引擎 ${pl.defaultEngine} · 默认计划 ${pl.defaultCron} · 上次热重载 ${pl.updatedAt}`;

    $("#file-tabs").innerHTML = files
      .map(
        (fn) =>
          `<button type="button" class="file-tab ${fn === state.selectedFileName ? "is-active" : ""}" data-select-file="${esc(fn)}">${I.file(13)}<span>${esc(fn)}</span></button>`
      )
      .join("");

    for (const tab of $$("[data-select-file]", $("#file-tabs"))) {
      tab.addEventListener("click", () => {
        state.selectedFileName = tab.getAttribute("data-select-file");
        renderPluginsView();
      });
    }

    const editor = $("#code-editor");
    editor.value = pl.files[state.selectedFileName] || "";
  }

  function validatePythonSyntax(code, fileName) {
    if (fileName.endsWith(".json")) {
      try {
        JSON.parse(code);
        return { ok: true };
      } catch (err) {
        return { ok: false, error: `JSON 语法错误: ${err.message}` };
      }
    }
    const lines = code.split("\n");
    for (let i = 0; i < lines.length; i++) {
      const ln = lines[i];
      if (/^\s*def\s*\(/.test(ln) || /^\s*class\s*\(/.test(ln)) {
        return { ok: false, error: `SyntaxError (${fileName} 第 ${i + 1} 行): 函数或类定义缺少名称 -> ${ln.trim()}` };
      }
      if (/^\s*def\s+\w+\([^)]*$/.test(ln) && !ln.trim().endsWith(",")) {
        return { ok: false, error: `SyntaxError (${fileName} 第 ${i + 1} 行): 括号未闭合` };
      }
    }
    if (fileName === "plugin.py" && !code.includes("def run(")) {
      return { ok: false, error: "契约校验失败：plugin.py 必须定义入口函数 def run(ctx)" };
    }
    return { ok: true };
  }

  function initPluginActions() {
    $("#code-editor").addEventListener("input", (e) => {
      const pl = state.data.plugins.find((p) => p.id === state.selectedPluginId);
      if (pl) pl.files[state.selectedFileName] = e.target.value;
    });

    $("#btn-validate-plugin").addEventListener("click", () => {
      const pl = state.data.plugins.find((p) => p.id === state.selectedPluginId);
      if (!pl) return;
      const code = $("#code-editor").value;
      pl.files[state.selectedFileName] = code;
      const check = validatePythonSyntax(code, state.selectedFileName);
      const out = $("#editor-console");
      if (!check.ok) {
        out.innerHTML = `<span style="color:var(--status-fail)">[校验拦截] ${esc(check.error)}（原版本仍保持运行，未覆盖热加载）</span>`;
        toast("语法校验未通过，已拦截保存", "err");
        return;
      }
      const [ma, mi, pa] = pl.version.split(".").map((n) => Number(n) || 0);
      pl.version = `${ma}.${mi}.${pa + 1}`;
      pl.updatedAt = `今天 ${nowClock().slice(0, 5)}`;
      out.innerHTML = `<span style="color:var(--status-ok)">[热重载成功] 子进程 AST 与 META 校验通过 -> ${esc(pl.id)} v${pl.version} 已生效（无需重启容器）</span>`;
      toast(`插件 ${pl.id} 已热重载至 v${pl.version}`, "ok");
      renderPluginsView();
    });

    $("#btn-dryrun-plugin").addEventListener("click", () => {
      const pl = state.data.plugins.find((p) => p.id === state.selectedPluginId);
      if (!pl) return;
      const out = $("#editor-console");
      out.innerHTML = `<span style="color:var(--accent-cyan)">[试运行中] 拉起隔离子进程加载 tasks/${esc(pl.id)}...</span>`;
      setTimeout(() => {
        out.innerHTML = `<span style="color:var(--status-ok)">[试运行通过] META.id=${esc(pl.id)} · engine=${esc(pl.defaultEngine)} · 耗时 0.8s · 返回 TaskResult(status="ok", summary="模拟干跑验证正常")</span>`;
        toast(`插件「${pl.name}」试运行通过`, "ok");
      }, 850);
    });

    $("#btn-new-plugin").addEventListener("click", () => {
      const dlg = $("#form-dialog");
      $("#form-title").innerHTML = `${I.plus(18)}<span>新建插件模板</span>`;
      $("#form-body").innerHTML = `
        <form id="new-plugin-form" class="config-stack">
          <div class="field">
            <label for="np-id">插件目录标识（小写字母/数字/下划线）</label>
            <input id="np-id" class="input mono" type="text" placeholder="例如 v2ex_daily" required autofocus />
          </div>
          <div class="field">
            <label for="np-name">显示名称</label>
            <input id="np-name" class="input" type="text" placeholder="例如 V2EX 每日签到" required />
          </div>
          <div class="field">
            <label for="np-engine">默认执行引擎</label>
            <select id="np-engine" class="select">
              <option value="http">http（纯接口，免排队）</option>
              <option value="camoufox">camoufox（推荐过 Cloudflare）</option>
              <option value="chromium">chromium（推荐阿里云滑块 / Chrome 站）</option>
            </select>
          </div>
          <div style="display:flex;justify-content:flex-end;gap:8px">
            <button type="button" class="btn btn-sm" id="np-cancel">取消</button>
            <button type="submit" class="btn btn-primary btn-sm">创建模板</button>
          </div>
        </form>
      `;
      $("#np-cancel").addEventListener("click", () => dlg.close());
      $("#new-plugin-form").addEventListener("submit", (e) => {
        e.preventDefault();
        const id = $("#np-id").value.trim().replace(/[^a-z0-9_]/gi, "_").toLowerCase();
        const name = $("#np-name").value.trim();
        const engine = $("#np-engine").value;
        const needsBrowser = engine !== "http";
        const newPl = {
          id,
          name,
          version: "1.0.0",
          description: "新建自定义自动化插件",
          needsBrowser,
          defaultEngine: engine,
          defaultCron: "0 8 * * *",
          interactiveAuth: ["cookie"],
          extraDeps: [],
          updatedAt: `今天 ${nowClock().slice(0, 5)}`,
          files: {
            "plugin.py": `"""${name}"""\nfrom orbit_sdk import TaskContext, TaskResult\n\nMETA = {\n    "id": "${id}",\n    "name": "${name}",\n    "needs_browser": ${needsBrowser ? "True" : "False"},\n    "default_engine": "${engine}",\n    "default_cron": "0 8 * * *",\n}\n\n\ndef run(ctx: TaskContext) -> TaskResult:\n    return TaskResult.ok("${name} 执行成功")\n`,
          },
        };
        state.data.plugins.unshift(newPl);
        state.selectedPluginId = id;
        state.selectedFileName = "plugin.py";
        dlg.close();
        toast(`已创建插件模板 ${id}`, "ok");
        renderPluginsView();
      });
      dlg.showModal();
    });

    $("#btn-delete-plugin").addEventListener("click", () => {
      const pl = state.data.plugins.find((p) => p.id === state.selectedPluginId);
      if (!pl) return;
      const dlg = $("#form-dialog");
      $("#form-title").innerHTML = `${I.alert(18)}<span>确认删除插件模板</span>`;
      $("#form-body").innerHTML = `
        <p style="margin:0 0 16px;color:var(--text-secondary)">确认从 <span class="mono">tasks/${esc(pl.id)}</span> 移除插件「<strong style="color:var(--text-primary)">${esc(pl.name)}</strong>」？关联实例需重新绑定模板。</p>
        <div style="display:flex;justify-content:flex-end;gap:8px">
          <button type="button" class="btn btn-sm" id="dp-cancel" autofocus>取消</button>
          <button type="button" class="btn btn-danger btn-sm" id="dp-confirm">确认删除</button>
        </div>
      `;
      $("#dp-cancel").addEventListener("click", () => dlg.close());
      $("#dp-confirm").addEventListener("click", () => {
        state.data.plugins = state.data.plugins.filter((p) => p.id !== pl.id);
        state.selectedPluginId = state.data.plugins[0]?.id || "";
        dlg.close();
        toast(`已删除插件「${pl.name}」`, "warn");
        renderPluginsView();
      });
      dlg.showModal();
    });
  }

  /* ============== 视图 3：命名代理池、通知与 Passkey ============== */
  function renderSettingsView() {
    // 1. 命名代理池
    $("#proxy-list").innerHTML = state.data.proxies
      .map(
        (px) => `
          <div class="proxy-card">
            <div style="min-width:0">
              <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
                <strong>${esc(px.name)}</strong>
                ${px.isDefault ? `<span class="badge badge-ok">全局默认</span>` : ""}
                <span class="badge badge-tag mono">${esc(px.protocol.toUpperCase())}</span>
              </div>
              <div class="mono" style="font-size:12px;color:var(--text-secondary);margin-top:4px">
                ${px.url ? esc(px.url) : "宿主机直连出口"} · 出口 ${esc(px.lastExitIp)} (${esc(px.lastLocation)}) · ${px.lastLatencyMs}ms
              </div>
            </div>
            <div style="display:flex;gap:6px;flex-wrap:wrap">
              <button type="button" class="btn btn-sm" data-test-proxy="${px.id}">${I.zap(13)}<span>测速</span></button>
              ${!px.isDefault ? `<button type="button" class="btn btn-sm" data-default-proxy="${px.id}">设为默认</button>` : ""}
              ${!px.builtin ? `<button type="button" class="btn btn-danger btn-sm" data-del-proxy="${px.id}">${I.trash(13)}</button>` : ""}
            </div>
          </div>
        `
      )
      .join("");

    for (const btn of $$("[data-test-proxy]", $("#proxy-list"))) {
      btn.addEventListener("click", () => {
        const px = state.data.proxies.find((p) => p.id === btn.getAttribute("data-test-proxy"));
        if (!px) return;
        btn.disabled = true;
        btn.textContent = "检测中...";
        setTimeout(() => {
          px.lastLatencyMs = Math.round(28 + Math.random() * 75);
          px.lastChecked = "刚刚";
          toast(`「${px.name}」连通正常 · 出口 ${px.lastExitIp} · ${px.lastLatencyMs}ms`, "ok");
          renderSettingsView();
        }, 650);
      });
    }
    for (const btn of $$("[data-default-proxy]", $("#proxy-list"))) {
      btn.addEventListener("click", () => {
        const id = btn.getAttribute("data-default-proxy");
        state.data.proxies.forEach((p) => (p.isDefault = p.id === id));
        toast("已切换全局默认出口代理", "ok");
        renderSettingsView();
      });
    }
    for (const btn of $$("[data-del-proxy]", $("#proxy-list"))) {
      btn.addEventListener("click", () => {
        const id = btn.getAttribute("data-del-proxy");
        state.data.proxies = state.data.proxies.filter((p) => p.id !== id);
        toast("已移除命名代理", "warn");
        renderSettingsView();
      });
    }

    // 2. 通知中心
    const n = state.data.notifications;
    $("#notify-settings").innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center">
        <div>
          <strong>Telegram Bot</strong>
          <div class="mono" style="font-size:12px;color:var(--text-secondary)">Chat ID: ${esc(n.telegram.chatId)} · Token: ${esc(n.telegram.botMasked)}</div>
        </div>
        <button type="button" class="switch" role="switch" aria-checked="${n.telegram.enabled}" id="sw-tg" aria-label="启用 Telegram 通知"></button>
      </div>
      <div style="display:flex;justify-content:space-between;align-items:center;padding-top:10px;border-top:1px solid var(--border-subtle)">
        <div>
          <strong>失败附带现场截图</strong>
          <div style="font-size:12px;color:var(--text-secondary)">异常告警时直接附带页面截图</div>
        </div>
        <button type="button" class="switch" role="switch" aria-checked="${n.telegram.attachScreenshot}" id="sw-shot" aria-label="告警附带截图"></button>
      </div>
      <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;padding-top:10px;border-top:1px solid var(--border-subtle);flex-wrap:wrap">
        <div>
          <strong>每日合并汇总晨报</strong>
          <div style="font-size:12px;color:var(--text-secondary)">按时发送一条全任务精简汇总（单任务规则可在总览单独覆盖）</div>
        </div>
        <div style="display:flex;align-items:center;gap:8px">
          <input id="digest-time" class="input mono" type="time" value="${esc(n.dailyDigest.time)}" style="width:108px" />
          <button type="button" class="switch" role="switch" aria-checked="${n.dailyDigest.enabled}" id="sw-digest" aria-label="启用每日汇总"></button>
        </div>
      </div>
      <div style="padding-top:10px;border-top:1px solid var(--border-subtle)">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px">
          <strong>通用 Webhook（可选扩展）</strong>
          <button type="button" class="switch" role="switch" aria-checked="${n.webhook.enabled}" id="sw-webhook" aria-label="启用通用 Webhook"></button>
        </div>
        <input id="webhook-url" class="input mono" type="url" value="${esc(n.webhook.url)}" placeholder="https://example.com/hook" style="width:100%" />
      </div>
    `;

    $("#sw-tg").addEventListener("click", () => {
      n.telegram.enabled = !n.telegram.enabled;
      renderSettingsView();
    });
    $("#sw-shot").addEventListener("click", () => {
      n.telegram.attachScreenshot = !n.telegram.attachScreenshot;
      renderSettingsView();
    });
    $("#sw-digest").addEventListener("click", () => {
      n.dailyDigest.enabled = !n.dailyDigest.enabled;
      renderSettingsView();
    });
    $("#digest-time").addEventListener("change", (e) => {
      n.dailyDigest.time = e.target.value;
      toast(`每日汇总时间已设为 ${n.dailyDigest.time}`, "ok");
    });
    $("#sw-webhook").addEventListener("click", () => {
      n.webhook.enabled = !n.webhook.enabled;
      renderSettingsView();
    });
    $("#webhook-url").addEventListener("change", (e) => {
      n.webhook.url = e.target.value.trim();
    });

    // 3. Passkey 管理
    $("#passkey-settings").innerHTML = `
      ${state.data.passkeys
        .map(
          (pk) => `
          <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;padding:10px 12px;border-radius:var(--radius-sm);background:var(--bg-code);border:1px solid var(--border-subtle)">
            <div>
              <div style="font-weight:600;font-size:13px">${esc(pk.label)}</div>
              <div style="font-size:11px;color:var(--text-secondary)">${esc(pk.device)} · 最近使用：${esc(pk.lastUsedAt)}</div>
            </div>
            <button type="button" class="btn btn-danger btn-sm" data-del-pk="${pk.id}" ${state.data.passkeys.length <= 1 ? "disabled" : ""}>解绑</button>
          </div>
        `
        )
        .join("")}
      ${
        state.cliPreviewCmd
          ? `<div class="cli-box">
               <span>${esc(state.cliPreviewCmd)}</span>
               <button type="button" class="btn btn-sm" id="btn-copy-cli">${I.copy(13)}<span>复制</span></button>
             </div>`
          : ""
      }
    `;

    for (const btn of $$("[data-del-pk]", $("#passkey-settings"))) {
      btn.addEventListener("click", () => {
        const id = btn.getAttribute("data-del-pk");
        state.data.passkeys = state.data.passkeys.filter((p) => p.id !== id);
        toast("已解绑通行密钥", "warn");
        renderSettingsView();
      });
    }
    const copyBtn = $("#btn-copy-cli");
    if (copyBtn) {
      copyBtn.addEventListener("click", () => {
        navigator.clipboard?.writeText(state.cliPreviewCmd).catch(() => {});
        toast("已复制服务器 CLI 绑定命令", "ok");
      });
    }
  }

  function initSettingsActions() {
    $("#btn-new-proxy").addEventListener("click", () => {
      const dlg = $("#form-dialog");
      $("#form-title").innerHTML = `${I.plus(18)}<span>添加命名代理</span>`;
      $("#form-body").innerHTML = `
        <form id="new-proxy-form" class="config-stack">
          <div class="field">
            <label for="px-name">代理名称</label>
            <input id="px-name" class="input" type="text" placeholder="例如 新加坡节点" required autofocus />
          </div>
          <div class="field">
            <label for="px-url">代理地址（支持 http / https / socks5）</label>
            <input id="px-url" class="input mono" type="text" placeholder="socks5://127.0.0.1:1080" required />
          </div>
          <div style="display:flex;justify-content:flex-end;gap:8px">
            <button type="button" class="btn btn-sm" id="px-cancel">取消</button>
            <button type="submit" class="btn btn-primary btn-sm">保存代理</button>
          </div>
        </form>
      `;
      $("#px-cancel").addEventListener("click", () => dlg.close());
      $("#new-proxy-form").addEventListener("submit", (e) => {
        e.preventDefault();
        const url = $("#px-url").value.trim();
        const proto = url.startsWith("socks5") ? "socks5" : "http";
        state.data.proxies.push({
          id: `proxy-${Date.now()}`,
          name: $("#px-name").value.trim(),
          url,
          protocol: proto,
          builtin: false,
          isDefault: false,
          lastLatencyMs: 55,
          lastExitIp: "185.199.110.42",
          lastLocation: "待测速",
          lastChecked: "刚刚添加",
          status: "ok",
        });
        dlg.close();
        toast("已添加新代理节点", "ok");
        renderSettingsView();
      });
      dlg.showModal();
    });

    $("#btn-test-tg").addEventListener("click", () => {
      toast("已向 Telegram 发送测试消息（含 Orbit 控制台连通确认）", "ok");
    });

    $("#btn-gen-cli").addEventListener("click", () => {
      state.cliPreviewCmd = "docker exec -it orbit orbit-cli admin passkey-link --ttl 600";
      toast("已生成 10 分钟一次性通行密钥注册命令", "info");
      renderSettingsView();
    });
  }

  function renderAll() {
    renderMission();
    renderPluginsView();
    renderSettingsView();
  }

  function init() {
    bindStaticIcons();
    installDialogLightDismissFallback();
    initLockScreen();
    initPluginActions();
    initSettingsActions();

    for (const btn of $$(".nav-btn[data-view]")) {
      btn.addEventListener("click", () => switchView(btn.getAttribute("data-view")));
    }

    $("#job-search").addEventListener("input", (e) => {
      state.search = e.target.value;
      renderJobsList();
    });

    $("#btn-new-job").addEventListener("click", openNewJobDialog);

    $("#btn-toggle-sweep").addEventListener("click", () => {
      state.sweepPaused = !state.sweepPaused;
      $("#btn-toggle-sweep").textContent = state.sweepPaused ? "恢复扫描" : "暂停扫描";
      $("#orbit-svg").classList.toggle("motion-paused", state.sweepPaused);
    });

    renderAll();

    // 模拟当前正在运行的浏览器任务在 9 秒后自然结束，释放槽位给排队中的憨憨 PT
    setTimeout(() => {
      const running = state.data.jobs.find((j) => j.id === "job-dian115-alt" && j.status === "running");
      if (running) {
        running.status = "ok";
        running.lastRunAt = "刚刚";
        running.lastDurationSec = 18.6;
        running.summary = "Turnstile 校验通过，签到 +15 积分（累计 1,120 分）";
        running.streak7d = [...running.streak7d.slice(1), "ok"];
        running.logs.push(`${nowClock()} [INFO] Turnstile 验证通过，签到完成并释放浏览器互斥槽`);
        const q = state.data.meta.browserQueue;
        if (q.activeJobId === running.id) {
          q.activeJobId = null;
          const nextId = q.queuedJobIds.shift();
          if (nextId) {
            const nextJob = state.data.jobs.find((j) => j.id === nextId);
            if (nextJob) setTimeout(() => startJobExecution(nextJob), 500);
          }
        }
        renderAll();
      }
    }, 9000);
  }

  init();
})();
