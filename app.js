/**
 * Aura Sanctuary · 个人生活总控台前端主控逻辑
 * 连接三路只读聚合 API、驱动 React Bits 视觉组件、SVG 趋势图表、下钻玻璃抽屉与原生 PWA WebPush
 */
(function () {
  'use strict';

  const TOKEN_STORAGE_KEY = 'aura_dash_token_v1';
  const THEME_STORAGE_KEY = 'aura_dash_theme_v1';
  const USER_STORAGE_KEY = 'aura_dash_user_v1';

  const state = {
    token: localStorage.getItem(TOKEN_STORAGE_KEY) || '',
    theme: localStorage.getItem(THEME_STORAGE_KEY) || 'dark',
    user: localStorage.getItem(USER_STORAGE_KEY) || 'cangyue',
    range: '30d',
    chartMode: 'dual', // 'dual' | 'weight' | 'cats'
    activeTab: 'overview', // 'overview' | 'reviews' | 'push'
    snapshot: null,
    reviews: [],
    pushStatus: null,
    swReg: null,
    currentPushSub: null,
  };

  const $ = (id) => document.getElementById(id);

  // ---------- React Bits Background Instances ----------
  const auroraBg = window.ReactBits.initAurora($('auroraCanvas'));
  const dotGridBg = window.ReactBits.initDotGrid($('dotGridCanvas'));
  window.ReactBits.initMagicBento(document);
  window.ReactBits.bindTiltedCards(document);
  window.ReactBits.initDock($('floatingDock'));
  window.ReactBits.initClickSpark();

  // ---------- Theme Handling ----------
  function applyTheme(theme) {
    state.theme = theme === 'light' ? 'light' : 'dark';
    localStorage.setItem(THEME_STORAGE_KEY, state.theme);
    const isLight = state.theme === 'light';
    document.documentElement.classList.toggle('light', isLight);
    $('themeBtn').textContent = isLight ? '🌙' : '☀️';
    $('metaThemeColor').setAttribute('content', isLight ? '#f3f5fa' : '#070a11');
    auroraBg.setActive(!isLight);
    dotGridBg.setActive(isLight);
  }
  applyTheme(state.theme);

  $('themeBtn').addEventListener('click', () => {
    applyTheme(state.theme === 'dark' ? 'light' : 'dark');
    if (state.snapshot) renderChart();
  });

  // ---------- Toast & Helpers ----------
  let toastTimer = null;
  function showToast(msg) {
    const el = $('toastPill');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2800);
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatMoney(n) {
    const v = Number(n) || 0;
    return Number.isInteger(v)
      ? v.toLocaleString('zh-CN')
      : v.toLocaleString('zh-CN', { minimumFractionDigits: 1, maximumFractionDigits: 2 });
  }

  function renderMarkdownLite(md) {
    const lines = String(md || '').split(/\r?\n/);
    const html = [];
    let inUl = false;
    let inOl = false;

    const closeLists = () => {
      if (inUl) { html.push('</ul>'); inUl = false; }
      if (inOl) { html.push('</ol>'); inOl = false; }
    };

    const inlineFormat = (s) =>
      escapeHtml(s)
        .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
        .replace(/`([^`]+)`/g, '<code class="mono">$1</code>');

    for (const raw of lines) {
      const line = raw.trim();
      if (!line) {
        closeLists();
        continue;
      }
      if (line.startsWith('### ')) {
        closeLists();
        html.push(`<h3><span>✦</span>${inlineFormat(line.slice(4))}</h3>`);
      } else if (line.startsWith('## ')) {
        closeLists();
        html.push(`<h3>${inlineFormat(line.slice(3))}</h3>`);
      } else if (line.startsWith('- ') || line.startsWith('* ')) {
        if (inOl) { html.push('</ol>'); inOl = false; }
        if (!inUl) { html.push('<ul>'); inUl = true; }
        html.push(`<li>${inlineFormat(line.slice(2))}</li>`);
      } else if (/^\d+\.\s+/.test(line)) {
        if (inUl) { html.push('</ul>'); inUl = false; }
        if (!inOl) { html.push('<ol>'); inOl = true; }
        html.push(`<li>${inlineFormat(line.replace(/^\d+\.\s+/, ''))}</li>`);
      } else {
        closeLists();
        html.push(`<p>${inlineFormat(line)}</p>`);
      }
    }
    closeLists();
    return html.join('');
  }

  // ---------- API Fetch Wrapper ----------
  async function apiFetch(url, options = {}) {
    const headers = { ...(options.headers || {}) };
    if (state.token) {
      headers.Authorization = `Bearer ${state.token}`;
    }
    if (options.body && typeof options.body === 'object') {
      headers['Content-Type'] = 'application/json';
      options.body = JSON.stringify(options.body);
    }
    const res = await fetch(url, { ...options, headers, credentials: 'same-origin' });
    if (res.status === 401) {
      showLockScreen(true);
      throw new Error('需要解锁访问密码');
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || `请求失败 (${res.status})`);
    }
    return data;
  }

  // ---------- Lock Screen ----------
  function showLockScreen(visible) {
    $('lockOverlay').classList.toggle('hidden', !visible);
    if (visible) {
      setTimeout(() => $('lockInput').focus(), 60);
    }
  }

  $('lockForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    $('lockError').textContent = '';
    const pw = $('lockInput').value.trim();
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ password: pw }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        $('lockError').textContent = data.error || '密码错误';
        return;
      }
      if (data.token) {
        state.token = data.token;
        localStorage.setItem(TOKEN_STORAGE_KEY, data.token);
      }
      $('lockInput').value = '';
      showLockScreen(false);
      await loadDashboard(true);
    } catch (err) {
      $('lockError').textContent = err.message || '网络异常';
    }
  });

  // ---------- Ring Setter ----------
  function setRingProgress(circleEl, circumference, pct) {
    const clamped = Math.max(0, Math.min(100, Number(pct) || 0));
    const offset = circumference * (1 - clamped / 100);
    circleEl.style.strokeDashoffset = offset.toFixed(2);
  }

  // ---------- Greeting Helper ----------
  function getTimeGreeting() {
    const h = new Date().getHours();
    if (h < 6) return '夜深了';
    if (h < 11) return '早安';
    if (h < 14) return '午安';
    if (h < 18) return '下午好';
    return '晚上好';
  }

  function getIsoWeek(dateStr) {
    const [y, m, d] = dateStr.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d));
    const dayNum = dt.getUTCDay() || 7;
    dt.setUTCDate(dt.getUTCDate() + 4 - dayNum);
    const yearStart = new Date(Date.UTC(dt.getUTCFullYear(), 0, 1));
    return Math.ceil(((dt - yearStart) / 86400000 + 1) / 7);
  }

  // ---------- Render User PillNav ----------
  function renderUserPillNav(users, currentUsername) {
    const nav = $('userPillNav');
    if (!Array.isArray(users) || users.length <= 1) {
      nav.classList.add('hidden');
      return;
    }
    nav.classList.remove('hidden');
    const existingBtns = Array.from(nav.querySelectorAll('.rb-pill-btn'));
    const keySig = users.map((u) => u.normalized_username).join(',');
    if (nav.dataset.sig !== keySig) {
      nav.dataset.sig = keySig;
      nav.innerHTML = '<div class="rb-pill-indicator"></div>';
      users.forEach((u) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'rb-pill-btn';
        btn.dataset.user = u.normalized_username;
        btn.textContent = u.display_name || u.normalized_username;
        btn.addEventListener('click', () => {
          if (state.user === u.normalized_username) return;
          state.user = u.normalized_username;
          localStorage.setItem(USER_STORAGE_KEY, state.user);
          loadDashboard(false);
        });
        nav.appendChild(btn);
      });
    }
    Array.from(nav.querySelectorAll('.rb-pill-btn')).forEach((b) => {
      b.classList.toggle('active', b.dataset.user === currentUsername);
    });
    requestAnimationFrame(() => window.ReactBits.syncPillNav(nav));
  }

  // ---------- Main Overview Renderer ----------
  function renderDashboard(snap) {
    state.snapshot = snap;
    const { pulse, workout, finance, todo, links } = snap;

    // Topbar sync badge & date
    const weekdays = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
    const [yy, mm, dd] = snap.today.split('-').map(Number);
    const wkDay = weekdays[new Date(yy, mm - 1, dd).getDay()];
    $('todayMeta').textContent = `${snap.today.replace(/-/g, '.')} · ${wkDay} · WK${getIsoWeek(snap.today)}`;

    const syncPill = $('syncPill');
    if (snap.isAnyMock) {
      syncPill.classList.add('mock');
      $('syncText').textContent = 'LOCAL MOCK 演示';
    } else {
      syncPill.classList.remove('mock');
      $('syncText').textContent = 'LIVE 三源实时';
    }

    // External links
    if (links) {
      $('portalWorkout').href = links.workout;
      $('portalFinance').href = links.finance;
      $('portalTodo').href = links.todo;
      $('todoJumpMini').href = links.todo;
    }

    renderUserPillNav(workout.users, workout.currentUser.normalized_username);

    // Hero BlurText Greeting + Narrative
    const displayName = workout.currentUser.display_name || workout.currentUser.normalized_username;
    const pulseMood =
      pulse.score >= 82
        ? '三域节律高度同频'
        : pulse.score >= 65
          ? '生活正在稳步向前'
          : '蓄力调整，随时重启节奏';
    window.ReactBits.blurText(
      $('heroGreeting'),
      `${getTimeGreeting()}，${displayName} · ${pulseMood}`,
      { by: 'words', delay: 65 }
    );

    const narrativeParts = [
      `本周已完成 ${workout.weekSessions}/${workout.weeklyGoal} 次训练（${workout.weekMinutes} 分钟）`,
      `本月随手记累计 ¥${formatMoney(finance.monthSpent)}（预算水位 ${finance.budgetUsedPct}%）`,
      todo.overdueCount > 0
        ? `念记有 ${todo.overdueCount} 项逾期与 ${todo.pendingCount} 项待办等待收尾。`
        : `念记保持零逾期，剩余 ${todo.pendingCount} 项待办从容推进。`,
    ];
    $('heroNarrative').textContent = narrativeParts.join('，');

    // Hero Stat Chips
    const chips = [
      `<span class="stat-chip">🔥 连续自律 <strong class="tabular">${pulse.currentStreak} 天</strong></span>`,
      `<span class="stat-chip">📅 年度活跃 <strong class="tabular">${pulse.activeDaysYear} 天</strong></span>`,
    ];
    if (workout.latestWeight) {
      const sign = workout.weightDelta > 0 ? `+${workout.weightDelta}` : `${workout.weightDelta}`;
      chips.push(
        `<span class="stat-chip">⚖️ 最近体重 <strong class="tabular">${workout.latestWeight} kg</strong> (${sign})</span>`
      );
    }
    if (workout.moods && workout.moods.length > 0) {
      const m = workout.moods[0];
      chips.push(
        `<span class="stat-chip">${escapeHtml(m.mood_emoji)} ${escapeHtml(m.display_name)}${m.mood_text ? `：<strong>${escapeHtml(m.mood_text)}</strong>` : ''}</span>`
      );
    }
    $('heroChips').innerHTML = chips.join('');

    // Aura Trinity Rings & CountUp Pulse Score
    setRingProgress($('ringFit'), 464.96, pulse.rings.workout);
    setRingProgress($('ringFin'), 358.14, pulse.rings.finance);
    setRingProgress($('ringTodo'), 251.33, pulse.rings.todo);
    window.ReactBits.countUp($('pulseScoreNum'), pulse.score, { decimals: 0 });
    window.ReactBits.countUp($('legendFitPct'), pulse.rings.workout, { suffix: '%', decimals: 0 });
    window.ReactBits.countUp($('legendFinPct'), pulse.rings.finance, { suffix: '%', decimals: 0 });
    window.ReactBits.countUp($('legendTodoPct'), pulse.rings.todo, { suffix: '%', decimals: 0 });

    // KPI 1: Workout
    $('fitUserLabel').textContent = displayName;
    window.ReactBits.countUp($('kpiFitWeek'), workout.weekSessions, { decimals: 0 });
    $('kpiFitGoal').textContent = workout.weeklyGoal;
    $('kpiFitBadge').textContent =
      workout.daysSinceLastWorkout === 0
        ? '今日已练 ✓'
        : workout.daysSinceLastWorkout !== null
          ? `距上次 ${workout.daysSinceLastWorkout} 天`
          : '准备开练';
    $('kpiFitSub').textContent = `本周累计 ${workout.weekMinutes} 分钟 · 本月 ${workout.monthSessions} 次 (${workout.monthMinutes} min)`;
    $('barFit').style.width = `${Math.min(100, Math.round((workout.weekSessions / workout.weeklyGoal) * 100))}%`;
    $('kpiFitFootLeft').textContent = `本月力量 ${workout.strengthMonth} · 有氧 ${workout.aerobicMonth}`;
    $('kpiFitFootRight').textContent =
      workout.distanceMonthKm > 0 ? `${workout.distanceMonthKm} km` : `${snap.range} ${workout.rangeSessionsCount}练`;

    // KPI 2: Finance
    window.ReactBits.countUp($('kpiFinMonth'), finance.monthSpent, {
      prefix: '¥',
      decimals: Number.isInteger(finance.monthSpent) ? 0 : 1,
    });
    const finBadge = $('kpiFinBadge');
    finBadge.textContent = `预算 ${finance.budgetUsedPct}%`;
    finBadge.className = `kpi-badge ${finance.budgetUsedPct > 95 ? 'badge-danger' : 'badge-fin'}`;
    const momStr =
      finance.momDeltaPct !== null
        ? ` · 环比 ${finance.momDeltaPct > 0 ? '+' : ''}${finance.momDeltaPct}%`
        : '';
    $('kpiFinSub').textContent = `今日 ¥${formatMoney(finance.todaySpent)} · 日均 ¥${formatMoney(finance.dailyAvgMonth)}${momStr}`;
    $('barFin').style.width = `${Math.min(100, finance.budgetUsedPct)}%`;
    $('kpiFinFootLeft').textContent = `${finance.hasExplicitBudget ? '月度预算' : '参考预算'} ¥${formatMoney(finance.budget)}`;
    $('kpiFinFootRight').textContent = `本月 ${finance.monthCount} 笔`;

    // KPI 3: Todo
    window.ReactBits.countUp($('kpiTodoOpen'), todo.pendingCount, { decimals: 0 });
    const todoBadge = $('kpiTodoBadge');
    if (todo.overdueCount > 0) {
      todoBadge.textContent = `逾期 ${todo.overdueCount} 项`;
      todoBadge.className = 'kpi-badge badge-danger';
    } else {
      todoBadge.textContent = `完成率 ${todo.overallCompletionPct}%`;
      todoBadge.className = 'kpi-badge badge-todo';
    }
    $('kpiTodoSub').textContent = `本周已完成 ${todo.weekDoneCount} 项 · 置顶焦点 ${todo.pinnedCount} 项`;
    $('barTodo').style.width = `${Math.min(100, todo.overallCompletionPct)}%`;
    $('kpiTodoFootLeft').textContent = `今日到期 ${todo.dueTodayCount} 项`;
    $('kpiTodoFootRight').textContent = `已归档 ${todo.completedCount} 项`;

    // 365-Day Heatmap
    renderHeatmap(snap.heatmap, pulse);

    // Focus Queue (AnimatedList)
    renderFocusQueue(todo.focusQueue);

    // Multi-mode SVG Chart
    renderChart();

    // Latest AI Review Box
    renderHomeReviewBox(snap.latestReview);
  }

  // ---------- 365-Day Heatmap ----------
  function renderHeatmap(days, pulse) {
    $('hmSummaryBadge').textContent = `年度活跃 ${pulse.activeDaysYear} 天 · 最长连胜 ${pulse.bestStreak} 天`;
    const grid = $('heatmapGrid');
    if (!Array.isArray(days) || days.length === 0) {
      grid.innerHTML = '';
      return;
    }

    // Align first day to Monday row (0..6)
    const [y0, m0, d0] = days[0].date.split('-').map(Number);
    const firstDow = (new Date(y0, m0 - 1, d0).getDay() + 6) % 7; // Mon=0 .. Sun=6
    const cellsHtml = [];
    for (let pad = 0; pad < firstDow; pad++) {
      cellsHtml.push('<span style="width:12px;height:12px"></span>');
    }
    days.forEach((d, idx) => {
      const cls = d.level > 0 ? `hm-cell hm-l${d.level}` : 'hm-cell';
      cellsHtml.push(`<span class="${cls}" data-hmidx="${idx}"></span>`);
    });
    grid.innerHTML = cellsHtml.join('');

    // Auto-scroll to latest weeks on mobile/narrow viewports
    const scroller = $('heatmapScroll');
    requestAnimationFrame(() => {
      scroller.scrollLeft = scroller.scrollWidth;
    });
  }

  // Heatmap Tooltip Delegation
  const tooltipEl = $('hmTooltip');
  $('heatmapGrid').addEventListener('pointerover', (e) => {
    const cell = e.target.closest('.hm-cell[data-hmidx]');
    if (!cell || !state.snapshot) return;
    const item = state.snapshot.heatmap[Number(cell.dataset.hmidx)];
    if (!item) return;

    const lines = [`<div class="mono" style="font-weight:700;margin-bottom:3px">${item.date} · 活力 Lv.${item.level}</div>`];
    lines.push(
      item.workoutCount > 0
        ? `<div style="color:var(--fit)">🏋️ ${escapeHtml(item.workoutSummary)} (${item.workoutMinutes} min)</div>`
        : `<div style="color:var(--ink-3)">🏋️ 当日休息</div>`
    );
    lines.push(
      item.spent > 0
        ? `<div style="color:var(--fin)">🪙 支出 ¥${formatMoney(item.spent)}</div>`
        : `<div style="color:var(--ink-3)">🪙 无消费记录</div>`
    );
    lines.push(
      item.todosDone > 0
        ? `<div style="color:var(--todo)">⚡ 完成待办 ${item.todosDone} 项</div>`
        : `<div style="color:var(--ink-3)">⚡ 完成待办 0 项</div>`
    );
    tooltipEl.innerHTML = lines.join('');
    tooltipEl.classList.remove('hidden');
  });

  $('heatmapGrid').addEventListener('pointermove', (e) => {
    if (tooltipEl.classList.contains('hidden')) return;
    const x = Math.min(window.innerWidth - 250, Math.max(12, e.clientX + 14));
    const y = Math.max(12, e.clientY - 96);
    tooltipEl.style.left = `${x}px`;
    tooltipEl.style.top = `${y}px`;
  });

  $('heatmapGrid').addEventListener('pointerleave', () => {
    tooltipEl.classList.add('hidden');
  });

  // ---------- Focus Queue (React Bits AnimatedList) ----------
  function renderFocusQueue(queue) {
    const box = $('focusList');
    if (!Array.isArray(queue) || queue.length === 0) {
      box.innerHTML = `<div style="padding:26px 12px;text-align:center;color:var(--ink-2);font-size:0.84rem">🎉 待办全部清空，享受当下轻盈时刻</div>`;
      return;
    }
    box.innerHTML = queue
      .slice(0, 6)
      .map((item, idx) => {
        const badgeText = item.isOverdue
          ? `逾期 · ${item.dueDate.slice(5)}`
          : item.isDueToday
            ? '今日到期'
            : item.pinned
              ? '📌 置顶'
              : `${item.tagEmoji} ${item.tagName}`;
        return `
          <div class="rb-list-item" style="animation-delay:${idx * 45}ms">
            <div class="todo-left">
              <span class="todo-ring ${item.isOverdue ? 'overdue' : ''}"></span>
              <span class="todo-text" title="${escapeHtml(item.text)}">${escapeHtml(item.text)}</span>
            </div>
            <span class="todo-pill ${item.isOverdue ? 'overdue' : ''}">${escapeHtml(badgeText)}</span>
          </div>
        `;
      })
      .join('');
  }

  // ---------- Multi-Mode SVG Chart Studio ----------
  function renderChart() {
    const snap = state.snapshot;
    if (!snap) return;
    const stage = $('chartStage');
    const caption = $('chartCaption');

    if (state.chartMode === 'dual') {
      const series = snap.trends || [];
      if (series.length === 0) {
        stage.innerHTML = '';
        return;
      }
      const W = 620;
      const H = 195;
      const padL = 36;
      const padR = 16;
      const padT = 16;
      const padB = 26;
      const plotW = W - padL - padR;
      const plotH = H - padT - padB;

      const maxSpent = Math.max(50, ...series.map((d) => d.spent));
      const maxMin = Math.max(45, ...series.map((d) => d.workoutMinutes));
      const stepX = plotW / Math.max(1, series.length - 1);
      const barW = Math.max(4, Math.min(16, (plotW / series.length) * 0.56));

      // Workout bars + Finance smooth polyline
      const bars = [];
      const pts = [];
      series.forEach((d, idx) => {
        const cx = padL + (series.length === 1 ? plotW / 2 : idx * stepX);
        if (d.workoutMinutes > 0) {
          const bh = Math.max(5, (d.workoutMinutes / maxMin) * plotH * 0.88);
          bars.push(
            `<rect x="${(cx - barW / 2).toFixed(1)}" y="${(padT + plotH - bh).toFixed(1)}" width="${barW.toFixed(1)}" height="${bh.toFixed(1)}" rx="${Math.min(4, barW / 2)}" fill="url(#barFitGrad)" opacity="0.78"><title>${d.date} 训练 ${d.workoutMinutes} 分钟</title></rect>`
          );
        }
        const sy = padT + plotH - (d.spent / maxSpent) * plotH * 0.9;
        pts.push([cx, sy, d]);
      });

      const linePath = pts
        .map((p, i) => `${i === 0 ? 'M' : 'L'}${p[0].toFixed(1)},${p[1].toFixed(1)}`)
        .join(' ');
      const areaPath = `${linePath} L${pts[pts.length - 1][0].toFixed(1)},${padT + plotH} L${pts[0][0].toFixed(1)},${padT + plotH} Z`;

      // X-axis sparse labels
      const labelStep = Math.max(1, Math.floor(series.length / 6));
      const xLabels = series
        .map((d, idx) => {
          if (idx !== series.length - 1 && idx % labelStep !== 0) return '';
          const cx = padL + idx * stepX;
          return `<text x="${cx.toFixed(1)}" y="${H - 6}" text-anchor="middle" fill="var(--ink-3)" font-size="10.5" class="mono">${d.label}</text>`;
        })
        .join('');

      stage.innerHTML = `
        <svg class="chart-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">
          <defs>
            <linearGradient id="barFitGrad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color="var(--fit)" stop-opacity="0.9" />
              <stop offset="100%" stop-color="var(--fit-2)" stop-opacity="0.22" />
            </linearGradient>
            <linearGradient id="areaFinGrad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color="var(--fin)" stop-opacity="0.34" />
              <stop offset="100%" stop-color="var(--fin)" stop-opacity="0.0" />
            </linearGradient>
          </defs>
          <line x1="${padL}" y1="${padT}" x2="${W - padR}" y2="${padT}" stroke="var(--glass-border)" stroke-dasharray="3 3" />
          <line x1="${padL}" y1="${padT + plotH / 2}" x2="${W - padR}" y2="${padT + plotH / 2}" stroke="var(--glass-border)" stroke-dasharray="3 3" />
          <line x1="${padL}" y1="${padT + plotH}" x2="${W - padR}" y2="${padT + plotH}" stroke="var(--glass-border)" />
          <text x="2" y="${padT + 9}" fill="var(--fin)" font-size="10" class="mono">¥${Math.round(maxSpent)}</text>
          <text x="2" y="${padT + plotH}" fill="var(--ink-3)" font-size="10" class="mono">¥0</text>
          ${bars.join('')}
          <path d="${areaPath}" fill="url(#areaFinGrad)" />
          <path d="${linePath}" fill="none" stroke="var(--fin)" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" />
          ${xLabels}
        </svg>
      `;
      const rangeSum = series.reduce((s, d) => s + d.spent, 0);
      const rangeWorkoutDays = series.filter((d) => d.workoutMinutes > 0).length;
      caption.innerHTML = `<span>🟡 折线：日消费（区间合计 ¥${formatMoney(rangeSum)}）</span><span>🟢 柱体：训练时长（区间打卡 ${rangeWorkoutDays} 天）</span>`;
      return;
    }

    if (state.chartMode === 'weight') {
      const weights = snap.workout.weights || [];
      if (weights.length < 2) {
        stage.innerHTML = `<div style="height:100%;display:flex;align-items:center;justify-content:center;color:var(--ink-2);font-size:0.85rem">暂无足够体重快照曲线数据</div>`;
        caption.innerHTML = '';
        return;
      }
      const W = 620;
      const H = 195;
      const padL = 42;
      const padR = 18;
      const padT = 18;
      const padB = 26;
      const plotW = W - padL - padR;
      const plotH = H - padT - padB;
      const vals = weights.map((w) => w.weight);
      const minW = Math.min(...vals) - 0.6;
      const maxW = Math.max(...vals) + 0.6;
      const span = Math.max(1, maxW - minW);
      const stepX = plotW / (weights.length - 1);

      const pts = weights.map((w, idx) => [
        padL + idx * stepX,
        padT + plotH - ((w.weight - minW) / span) * plotH,
        w,
      ]);
      const pathD = pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ');
      const areaD = `${pathD} L${pts[pts.length - 1][0].toFixed(1)},${padT + plotH} L${pts[0][0].toFixed(1)},${padT + plotH} Z`;

      const dots = pts
        .filter((_, idx) => idx === 0 || idx === pts.length - 1 || idx % Math.ceil(pts.length / 8) === 0)
        .map(
          (p) =>
            `<circle cx="${p[0].toFixed(1)}" cy="${p[1].toFixed(1)}" r="3.6" fill="var(--todo)" stroke="var(--bg-base)" stroke-width="1.5"><title>${p[2].local_date}: ${p[2].weight} kg</title></circle>`
        )
        .join('');

      stage.innerHTML = `
        <svg class="chart-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">
          <defs>
            <linearGradient id="areaWeightGrad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color="var(--todo)" stop-opacity="0.34" />
              <stop offset="100%" stop-color="var(--todo)" stop-opacity="0.0" />
            </linearGradient>
          </defs>
          <line x1="${padL}" y1="${padT}" x2="${W - padR}" y2="${padT}" stroke="var(--glass-border)" stroke-dasharray="3 3" />
          <line x1="${padL}" y1="${padT + plotH}" x2="${W - padR}" y2="${padT + plotH}" stroke="var(--glass-border)" />
          <text x="2" y="${padT + 8}" fill="var(--ink-2)" font-size="10" class="mono">${maxW.toFixed(1)}kg</text>
          <text x="2" y="${padT + plotH}" fill="var(--ink-3)" font-size="10" class="mono">${minW.toFixed(1)}kg</text>
          <path d="${areaD}" fill="url(#areaWeightGrad)" />
          <path d="${pathD}" fill="none" stroke="var(--todo)" stroke-width="2.5" stroke-linecap="round" />
          ${dots}
          <text x="${padL}" y="${H - 6}" fill="var(--ink-3)" font-size="10.5" class="mono">${weights[0].local_date.slice(5)}</text>
          <text x="${W - padR}" y="${H - 6}" text-anchor="end" fill="var(--ink-3)" font-size="10.5" class="mono">${weights[weights.length - 1].local_date.slice(5)}</text>
        </svg>
      `;
      caption.innerHTML = `<span>起点 ${weights[0].weight} kg → 最新 <strong>${weights[weights.length - 1].weight} kg</strong></span><span class="mono">Δ ${snap.workout.weightDelta > 0 ? '+' : ''}${snap.workout.weightDelta} kg</span>`;
      return;
    }

    // Category bars view
    const cats = snap.finance.categories || [];
    if (cats.length === 0) {
      stage.innerHTML = `<div style="height:100%;display:flex;align-items:center;justify-content:center;color:var(--ink-2);font-size:0.85rem">本月暂无分类消费数据</div>`;
      caption.innerHTML = '';
      return;
    }
    stage.innerHTML = `
      <div style="display:flex;flex-direction:column;gap:10px;justify-content:center;height:100%;padding:4px 0">
        ${cats
          .slice(0, 5)
          .map(
            (c) => `
          <div>
            <div style="display:flex;justify-content:space-between;font-size:0.80rem;margin-bottom:4px">
              <span>${c.emoji} ${escapeHtml(c.name)} <span style="color:var(--ink-3)">(${c.count}笔)</span></span>
              <span class="tabular"><strong>¥${formatMoney(c.amount)}</strong> · ${c.pct}%</span>
            </div>
            <div class="progress-rail" style="height:6px;margin:0">
              <div class="progress-fill" style="width:${Math.max(3, c.pct)}%;background:${c.color}"></div>
            </div>
          </div>
        `
          )
          .join('')}
      </div>
    `;
    caption.innerHTML = `<span>本月共覆盖 ${cats.length} 个消费分类</span><span>点击上方「随手记」卡片查看完整流水</span>`;
  }

  // ---------- Home Review Preview ----------
  function renderHomeReviewBox(review) {
    const box = $('homeReviewBox');
    const meta = $('homeReviewMeta');
    if (!review) {
      box.innerHTML = `
        <p style="color:var(--ink-2);margin-top:6px">
          尚未生成首份周期复盘。点击右下角 <strong>「✨ 立即生成本周复盘」</strong>，系统将自动聚合健身、随手记与念记三域指标输出高光亮点与下周微调建议。
        </p>
      `;
      meta.textContent = '每周日 21:00 / 每月 1 日 09:00 自动归档';
      return;
    }
    box.innerHTML = renderMarkdownLite(review.markdown);
    meta.textContent = `${review.date} · ${review.engine}`;
  }

  // ---------- Frosted Glass Drill-Down Drawer ----------
  function openDrawer(domain) {
    const snap = state.snapshot;
    if (!snap) return;
    const eyebrow = $('drawerEyebrow');
    const title = $('drawerTitle');
    const jump = $('drawerJumpBtn');
    const body = $('drawerBody');

    if (domain === 'workout') {
      const w = snap.workout;
      eyebrow.textContent = `FITNESS SANCTUARY · ${w.currentUser.normalized_username}`;
      title.textContent = `${w.currentUser.display_name} 的训练档案`;
      jump.href = snap.links.workout;
      jump.textContent = '去健身记录 ↗';

      const maxSets = Math.max(1, ...(w.bodyParts || []).map((b) => b.sets_count));
      const partsHtml =
        w.bodyParts && w.bodyParts.length > 0
          ? w.bodyParts
              .map(
                (b) => `
            <div style="margin-bottom:9px">
              <div style="display:flex;justify-content:space-between;font-size:0.79rem;margin-bottom:3px">
                <span>${escapeHtml(b.body_part)}</span>
                <span class="mono" style="color:var(--ink-2)">${b.sets_count} 组 · ${formatMoney(b.volume_kg)} kg</span>
              </div>
              <div class="progress-rail" style="height:6px;margin:0"><div class="progress-fill fill-fit" style="width:${Math.round((b.sets_count / maxSets) * 100)}%"></div></div>
            </div>
          `
              )
              .join('')
          : '<div style="font-size:0.82rem;color:var(--ink-3)">近 90 天暂无部位统计</div>';

      const sessionsHtml = (w.recentSessions || [])
        .slice(0, 12)
        .map(
          (s) => `
          <div class="rb-list-item" style="flex-direction:column;align-items:stretch;gap:5px">
            <div style="display:flex;justify-content:space-between;align-items:center">
              <strong style="font-size:0.87rem">${escapeHtml(s.templateName)}</strong>
              <span class="mono" style="font-size:0.74rem;color:var(--fit)">${s.date} · ${s.minutes}m</span>
            </div>
            <div style="font-size:0.76rem;color:var(--ink-2)">
              ${s.type === 'AEROBIC' ? `🏃 有氧 ${s.distanceKm > 0 ? `${s.distanceKm} km` : ''}` : `🏋️ ${s.exerciseCount} 动作 · ${s.workingSets} 正式组 · 容量 ${formatMoney(s.volumeKg)} kg`}
            </div>
            ${s.exercises.length > 0 ? `<div style="font-size:0.73rem;color:var(--ink-3)">${s.exercises.map(escapeHtml).join(' / ')}</div>` : ''}
          </div>
        `
        )
        .join('');

      body.innerHTML = `
        <div style="margin-bottom:18px">
          <div style="font-size:0.78rem;font-weight:700;color:var(--ink-2);margin-bottom:10px">近 90 天肌群刺激分布</div>
          ${partsHtml}
        </div>
        <div>
          <div style="font-size:0.78rem;font-weight:700;color:var(--ink-2);margin-bottom:10px">最近完成训练 (${w.recentSessions.length})</div>
          <div class="rb-list">${sessionsHtml || '<div style="color:var(--ink-3)">暂无训练记录</div>'}</div>
        </div>
      `;
    } else if (domain === 'finance') {
      const f = snap.finance;
      eyebrow.textContent = `SUISHOUJI LEDGER · ${f.monthPrefix}`;
      title.textContent = `本月消费 ¥${formatMoney(f.monthSpent)}`;
      jump.href = snap.links.finance;
      jump.textContent = '去随手记 ↗';

      const catsHtml = f.categories
        .map(
          (c) => `
          <div class="rb-list-item">
            <span>${c.emoji} ${escapeHtml(c.name)} <span style="color:var(--ink-3);font-size:0.75rem">(${c.count}笔)</span></span>
            <strong class="tabular">¥${formatMoney(c.amount)} <span style="color:var(--ink-2);font-weight:500">(${c.pct}%)</span></strong>
          </div>
        `
        )
        .join('');

      const recentHtml = f.recentExpenses
        .map(
          (e) => `
          <div class="rb-list-item">
            <div style="min-width:0">
              <div style="font-size:0.86rem;font-weight:560">${e.emoji} ${escapeHtml(e.name)}</div>
              <div class="mono" style="font-size:0.72rem;color:var(--ink-3)">${e.date} · ${escapeHtml(e.categoryName)}</div>
            </div>
            <strong class="tabular" style="color:var(--fin)">-¥${formatMoney(e.price)}</strong>
          </div>
        `
        )
        .join('');

      body.innerHTML = `
        <div style="margin-bottom:18px">
          <div style="font-size:0.78rem;font-weight:700;color:var(--ink-2);margin-bottom:8px">本月分类占比</div>
          <div class="rb-list">${catsHtml || '<div style="color:var(--ink-3)">本月暂无账单</div>'}</div>
        </div>
        <div>
          <div style="font-size:0.78rem;font-weight:700;color:var(--ink-2);margin-bottom:8px">最近账单流水</div>
          <div class="rb-list">${recentHtml || '<div style="color:var(--ink-3)">暂无记录</div>'}</div>
        </div>
      `;
    } else if (domain === 'todo') {
      const t = snap.todo;
      eyebrow.textContent = `NIANJI FOCUS QUEUE`;
      title.textContent = `待处理 ${t.pendingCount} 项 · 完成率 ${t.overallCompletionPct}%`;
      jump.href = snap.links.todo;
      jump.textContent = '去念记操作 ↗';

      const tagsHtml = t.tags
        .map(
          (tg) =>
            `<span class="stat-chip">${tg.emoji} ${escapeHtml(tg.name)} <strong class="tabular">${tg.open}/${tg.total}</strong></span>`
        )
        .join('');

      const itemsHtml = t.focusQueue
        .map(
          (i) => `
          <div class="rb-list-item">
            <div style="min-width:0">
              <div style="font-size:0.86rem;font-weight:560">${i.pinned ? '📌 ' : ''}${escapeHtml(i.text)}</div>
              <div style="font-size:0.73rem;color:var(--ink-3)">${i.tagEmoji} ${escapeHtml(i.tagName)}${i.dueDate ? ` · 截止 ${i.dueDate}` : ''}</div>
            </div>
            ${i.isOverdue ? '<span class="todo-pill overdue">逾期</span>' : i.isDueToday ? '<span class="todo-pill">今日</span>' : ''}
          </div>
        `
        )
        .join('');

      body.innerHTML = `
        <div style="margin-bottom:16px">
          <div style="font-size:0.78rem;font-weight:700;color:var(--ink-2);margin-bottom:8px">标签分布（未完成/总数）</div>
          <div style="display:flex;flex-wrap:wrap;gap:8px">${tagsHtml}</div>
        </div>
        <div>
          <div style="font-size:0.78rem;font-weight:700;color:var(--ink-2);margin-bottom:8px">优先执行队列</div>
          <div class="rb-list">${itemsHtml || '<div style="color:var(--ink-3)">当前无待办积压 🎉</div>'}</div>
        </div>
      `;
    }

    $('drawerBackdrop').classList.remove('hidden');
    $('drawerSheet').classList.remove('hidden');
    requestAnimationFrame(() => {
      $('drawerBackdrop').classList.add('open');
      $('drawerSheet').classList.add('open');
    });
  }

  function closeDrawer() {
    $('drawerBackdrop').classList.remove('open');
    $('drawerSheet').classList.remove('open');
    setTimeout(() => {
      $('drawerBackdrop').classList.add('hidden');
      $('drawerSheet').classList.add('hidden');
    }, 320);
  }

  $('drawerBackdrop').addEventListener('click', closeDrawer);
  $('drawerCloseBtn').addEventListener('click', closeDrawer);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeDrawer();
  });

  document.querySelectorAll('[data-drawer]').forEach((el) => {
    el.addEventListener('click', (e) => {
      if (e.target.closest('a')) return;
      openDrawer(el.dataset.drawer);
    });
  });

  document.querySelectorAll('[data-drawer-open]').forEach((btn) => {
    btn.addEventListener('click', () => openDrawer(btn.dataset.drawerOpen));
  });

  // ---------- Tab Navigation (Overview / Reviews / WebPush) ----------
  function switchTab(tab) {
    state.activeTab = tab;
    $('viewOverview').classList.toggle('hidden', tab !== 'overview');
    $('viewReviews').classList.toggle('hidden', tab !== 'reviews');
    $('viewPush').classList.toggle('hidden', tab !== 'push');

    document.querySelectorAll('#floatingDock .rb-dock-item[data-nav]').forEach((b) => {
      b.classList.toggle('active', b.dataset.nav === tab);
    });

    if (tab === 'reviews') loadReviewsList();
    if (tab === 'push') refreshPushUi();
  }

  document.querySelectorAll('#floatingDock .rb-dock-item[data-nav]').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.nav));
  });

  $('openReviewsTabBtn').addEventListener('click', () => switchTab('reviews'));

  // ---------- Range & Chart Mode PillNavs ----------
  document.querySelectorAll('#rangePillNav .rb-pill-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (state.range === btn.dataset.range) return;
      state.range = btn.dataset.range;
      document.querySelectorAll('#rangePillNav .rb-pill-btn').forEach((b) =>
        b.classList.toggle('active', b === btn)
      );
      window.ReactBits.syncPillNav($('rangePillNav'));
      loadDashboard(false);
    });
  });

  document.querySelectorAll('#chartModeNav .rb-pill-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.chartMode = btn.dataset.cmode;
      document.querySelectorAll('#chartModeNav .rb-pill-btn').forEach((b) =>
        b.classList.toggle('active', b === btn)
      );
      window.ReactBits.syncPillNav($('chartModeNav'));
      renderChart();
    });
  });

  window.addEventListener('resize', () => {
    window.ReactBits.syncPillNav($('rangePillNav'));
    window.ReactBits.syncPillNav($('chartModeNav'));
    window.ReactBits.syncPillNav($('userPillNav'));
  });

  $('refreshBtn').addEventListener('click', () => {
    loadDashboard(true);
    showToast('已重新同步三源最新状态');
  });

  // ---------- AI Reviews Archive & Trigger ----------
  async function loadReviewsList() {
    try {
      const data = await apiFetch('/api/reviews');
      state.reviews = data.reviews || [];
      const box = $('reviewsTimeline');
      if (state.reviews.length === 0) {
        box.innerHTML = `<div class="rb-bento-card bento-pad" style="text-align:center;color:var(--ink-2)">暂无历史复盘记录，点击上方按钮即可立即生成第一份周期报告。</div>`;
        return;
      }
      box.innerHTML = state.reviews
        .map(
          (r) => `
          <article class="rb-bento-card bento-pad">
            <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;margin-bottom:10px">
              <div>
                <span class="kpi-badge ${r.kind === 'monthly' ? 'badge-fin' : 'badge-todo'}" style="margin-right:8px">${r.kind === 'monthly' ? '月报' : '周报'}</span>
                <strong style="font-size:1.05rem">${escapeHtml(r.title)}</strong>
              </div>
              <span class="mono" style="font-size:0.74rem;color:var(--ink-3)">脉搏 ${r.pulseScore} 分 · ${escapeHtml(r.engine)}</span>
            </div>
            <div class="review-prose">${renderMarkdownLite(r.markdown)}</div>
          </article>
        `
        )
        .join('');
    } catch (err) {
      showToast(err.message);
    }
  }

  async function triggerGenerateReview(kind, btnEl) {
    const origText = btnEl.textContent;
    btnEl.disabled = true;
    btnEl.textContent = '⏳ 正在汇总三源数据生成…';
    try {
      const res = await apiFetch('/api/reviews/generate', {
        method: 'POST',
        body: { kind, user: state.user },
      });
      showToast('✨ 新复盘报告已生成并归档');
      if (state.snapshot && res.review) {
        state.snapshot.latestReview = res.review;
        renderHomeReviewBox(res.review);
      }
      if (state.activeTab === 'reviews') {
        await loadReviewsList();
      }
    } catch (err) {
      showToast(err.message);
    } finally {
      btnEl.disabled = false;
      btnEl.textContent = origText;
    }
  }

  $('quickGenWeeklyBtn').addEventListener('click', (e) => triggerGenerateReview('weekly', e.currentTarget));
  $('genWeeklyBtn').addEventListener('click', (e) => triggerGenerateReview('weekly', e.currentTarget));
  $('genMonthlyBtn').addEventListener('click', (e) => triggerGenerateReview('monthly', e.currentTarget));

  // ---------- Native PWA WebPush Subscription & Controls ----------
  function urlBase64ToUint8Array(base64String) {
    const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
    const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
    const rawData = window.atob(base64);
    const outputArray = new Uint8Array(rawData.length);
    for (let i = 0; i < rawData.length; ++i) {
      outputArray[i] = rawData.charCodeAt(i);
    }
    return outputArray;
  }

  async function registerServiceWorker() {
    if (!('serviceWorker' in navigator)) return null;
    try {
      const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
      state.swReg = reg;
      navigator.serviceWorker.addEventListener('message', (event) => {
        if (event.data?.type === 'AURA_NAVIGATE' && event.data.url.includes('tab=reviews')) {
          switchTab('reviews');
        }
      });
      return reg;
    } catch (_) {
      return null;
    }
  }

  async function refreshPushUi() {
    try {
      const status = await apiFetch('/api/push/status');
      state.pushStatus = status;
      $('pushSubCountBadge').textContent = `${status.subscriberCount} 台已订阅`;

      $('prefDailyDigest').checked = status.prefs.dailyDigestEnabled;
      $('prefReviewPush').checked = status.prefs.reviewPushEnabled;
      $('prefOverdueAlert').checked = status.prefs.overdueAlertEnabled;
      $('prefDailyTime').value = status.prefs.dailyTime || '21:30';

      const supported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
      if (!supported) {
        $('pushStatusTitle').textContent = '当前浏览器环境不支持 WebPush';
        $('pushStatusDesc').textContent = '在 iPhone 上请先用 Safari「分享 → 添加到主屏幕」，从主屏幕图标打开即可启用原生系统通知。';
        $('togglePushSubBtn').disabled = true;
        return;
      }

      const reg = state.swReg || (await registerServiceWorker());
      const sub = reg ? await reg.pushManager.getSubscription() : null;
      state.currentPushSub = sub;
      $('dockPushDot').classList.toggle('hidden', !sub);

      if (sub) {
        $('pushStatusTitle').textContent = '✅ 本设备已开启原生弹窗通知';
        $('pushStatusDesc').textContent = '无需第三方通道，周报出炉与晚间脉搏小结将直接弹出系统消息。';
        $('togglePushSubBtn').textContent = '🔕 关闭本机弹窗通知';
      } else {
        $('pushStatusTitle').textContent = '本设备尚未开启弹窗通知';
        $('pushStatusDesc').textContent = '点击下方按钮授权浏览器/主屏幕 App 接收原生推送。';
        $('togglePushSubBtn').textContent = '🔔 开启本机弹窗通知';
      }
    } catch (err) {
      showToast(err.message);
    }
  }

  $('togglePushSubBtn').addEventListener('click', async () => {
    try {
      const reg = state.swReg || (await registerServiceWorker());
      if (!reg) {
        showToast('Service Worker 未就绪');
        return;
      }

      if (state.currentPushSub) {
        const endpoint = state.currentPushSub.endpoint;
        await state.currentPushSub.unsubscribe();
        await apiFetch('/api/push/unsubscribe', { method: 'POST', body: { endpoint } });
        showToast('已关闭本机弹窗通知');
        await refreshPushUi();
        return;
      }

      const perm = await Notification.requestPermission();
      if (perm !== 'granted') {
        showToast('需要在系统/浏览器设置中允许通知权限');
        return;
      }

      const status = state.pushStatus || (await apiFetch('/api/push/status'));
      const sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(status.publicKey),
      });
      await apiFetch('/api/push/subscribe', {
        method: 'POST',
        body: { subscription: sub.toJSON() },
      });
      showToast('🎉 本机弹窗通知已激活！');
      await refreshPushUi();
    } catch (err) {
      showToast(err.message || '开启推送失败');
    }
  });

  $('testPushBtn').addEventListener('click', async () => {
    try {
      const res = await apiFetch('/api/push/test', { method: 'POST' });
      if (res.total === 0) {
        showToast('请先点击左侧「开启本机弹窗通知」');
      } else {
        showToast(`⚡ 已向 ${res.sent}/${res.total} 台订阅设备发出弹窗通知`);
      }
    } catch (err) {
      showToast(err.message);
    }
  });

  async function savePushPrefs() {
    try {
      await apiFetch('/api/push/prefs', {
        method: 'POST',
        body: {
          dailyDigestEnabled: $('prefDailyDigest').checked,
          reviewPushEnabled: $('prefReviewPush').checked,
          overdueAlertEnabled: $('prefOverdueAlert').checked,
          dailyTime: $('prefDailyTime').value,
        },
      });
      showToast('推送偏好已保存');
    } catch (err) {
      showToast(err.message);
    }
  }

  ['prefDailyDigest', 'prefReviewPush', 'prefOverdueAlert', 'prefDailyTime'].forEach((id) => {
    $(id).addEventListener('change', savePushPrefs);
  });

  // ---------- Bootstrap ----------
  async function loadDashboard(forceRefresh = false) {
    try {
      const qs = new URLSearchParams({
        user: state.user,
        range: state.range,
        refresh: forceRefresh ? '1' : '0',
      });
      const snap = await apiFetch(`/api/dashboard?${qs.toString()}`);
      renderDashboard(snap);
    } catch (err) {
      if (!err.message.includes('密码')) {
        showToast(err.message);
      }
    }
  }

  async function init() {
    requestAnimationFrame(() => {
      window.ReactBits.syncPillNav($('rangePillNav'));
      window.ReactBits.syncPillNav($('chartModeNav'));
    });

    registerServiceWorker();

    if (window.location.search.includes('tab=reviews')) {
      switchTab('reviews');
    }

    try {
      const auth = await apiFetch('/api/auth/status');
      if (auth.passwordRequired && !auth.authenticated) {
        showLockScreen(true);
        return;
      }
      await loadDashboard(false);
      refreshPushUi();
    } catch (_) {
      showLockScreen(true);
    }
  }

  init();
})();
