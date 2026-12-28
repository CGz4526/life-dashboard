/**
 * 个人生活总控台前端逻辑 — 聚焦「今日训练 · 今日记账 · 当前未完成 Todo」（固定 cangyue 账号）
 */
(function () {
  'use strict';

  const APP_VERSION = 'v1.1.3';
  const TOKEN_STORAGE_KEY = 'aura_dash_token_v1';
  const THEME_STORAGE_KEY = 'aura_dash_theme_v1';

  const state = {
    token: localStorage.getItem(TOKEN_STORAGE_KEY) || '',
    theme: localStorage.getItem(THEME_STORAGE_KEY) || 'dark',
    range: '30d',
    chartMode: 'dual', // 'dual' | 'weight' | 'cats'
    activeTab: 'overview', // 'overview' | 'reviews' | 'push'
    user: null,
    snapshot: null,
    reviews: [],
    pushStatus: null,
    swReg: null,
    currentPushSub: null,
  };

  const $ = (id) => document.getElementById(id);

  function renderUserIdentity(user) {
    state.user = user || state.user || { username: 'cangyue', displayName: '香布布', avatar: '', bio: '' };
    const u = state.user;
    const shownName = u.displayName || u.username || '香布布';
    if (window.UnifiedAccountUI) {
      if ($('topbarAvatar')) $('topbarAvatar').innerHTML = window.UnifiedAccountUI.renderAvatarHtml(u, 24);
      if ($('sidebarAvatar')) $('sidebarAvatar').innerHTML = window.UnifiedAccountUI.renderAvatarHtml(u, 38);
    }
    if ($('topbarUserName')) $('topbarUserName').textContent = shownName;
    if ($('sidebarDisplayName')) $('sidebarDisplayName').textContent = shownName;
    if ($('sidebarBio')) $('sidebarBio').textContent = u.bio ? u.bio : `@${u.username || 'cangyue'} · 编辑资料`;
    if ($('heroBio')) {
      if (u.bio) {
        $('heroBio').textContent = u.bio;
        $('heroBio').classList.remove('hidden');
      } else {
        $('heroBio').classList.add('hidden');
      }
    }
    if (state.snapshot && $('heroGreeting')) {
      $('heroGreeting').textContent = `${getTimeGreeting()}，${shownName}`;
    }
  }

  const accountModal = window.UnifiedAccountUI
    ? window.UnifiedAccountUI.createAccountModal({
        currentAppId: 'home',
        getToken: () => state.token,
        setToken: (t) => {
          state.token = t || '';
          if (t) localStorage.setItem(TOKEN_STORAGE_KEY, t);
          else localStorage.removeItem(TOKEN_STORAGE_KEY);
        },
        onUserUpdated: (user) => {
          renderUserIdentity(user);
        },
        onLogout: () => {
          showLockScreen(true);
        },
        onToast: (msg) => showToast(msg),
      })
    : null;

  if ($('topbarProfileBtn')) {
    $('topbarProfileBtn').addEventListener('click', () => accountModal && accountModal.open(state.user));
  }
  if ($('sidebarProfileBtn')) {
    $('sidebarProfileBtn').addEventListener('click', () => accountModal && accountModal.open(state.user));
  }

  window.ReactBits.initMagicBento(document);
  window.ReactBits.initDock($('floatingDock'));
  window.ReactBits.initClickSpark();

  // ---------- 纯色深浅主题切换 ----------
  function applyTheme(theme) {
    state.theme = theme === 'light' ? 'light' : 'dark';
    localStorage.setItem(THEME_STORAGE_KEY, state.theme);
    const isLight = state.theme === 'light';
    document.documentElement.classList.toggle('light', isLight);
    $('themeBtn').textContent = isLight ? '🌙' : '☀️';
    $('metaThemeColor').setAttribute('content', isLight ? '#f2f4f7' : '#0b0d12');
  }
  applyTheme(state.theme);

  $('themeBtn').addEventListener('click', () => {
    applyTheme(state.theme === 'dark' ? 'light' : 'dark');
    if (state.snapshot) renderChart();
  });

  // ---------- 基础工具 ----------
  let toastTimer = null;
  function showToast(msg) {
    const el = $('toastPill');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2500);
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
      if (!line || line === '---') {
        closeLists();
        continue;
      }
      const h4Match = line.match(/^#{4,6}\s+(.+)$/);
      const h3Match = line.match(/^#{1,3}\s+(.+)$/);
      if (h4Match) {
        closeLists();
        html.push(`<h4>${inlineFormat(h4Match[1])}</h4>`);
      } else if (h3Match) {
        closeLists();
        html.push(`<h3><span>✦</span>${inlineFormat(h3Match[1])}</h3>`);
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

  // ---------- API 请求与密码锁 ----------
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

  function showLockScreen(visible) {
    $('lockOverlay').classList.toggle('hidden', !visible);
    if (visible) setTimeout(() => $('lockInput').focus(), 60);
  }

  if ($('lockEyeBtn') && $('lockInput')) {
    $('lockEyeBtn').addEventListener('click', () => {
      const hidden = $('lockInput').type === 'password';
      $('lockInput').type = hidden ? 'text' : 'password';
      $('lockEyeBtn').textContent = hidden ? '隐藏' : '显示';
    });
  }

  $('lockForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    $('lockError').textContent = '';
    const username = $('lockUsername') ? $('lockUsername').value.trim() : 'cangyue';
    const pw = $('lockInput').value.trim();
    try {
      const res = await fetch('/api/account/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ username, password: pw }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        $('lockError').textContent = data.error || '用户名或密码错误';
        return;
      }
      if (data.token) {
        state.token = data.token;
        localStorage.setItem(TOKEN_STORAGE_KEY, data.token);
      }
      if (data.user) renderUserIdentity(data.user);
      $('lockInput').value = '';
      showLockScreen(false);
      await loadDashboard(true);
    } catch (err) {
      $('lockError').textContent = err.message || '网络异常';
    }
  });

  function getTimeGreeting() {
    const h = new Date().getHours();
    if (h < 6) return '夜深了';
    if (h < 11) return '早安';
    if (h < 14) return '午安';
    if (h < 18) return '下午好';
    return '晚上好';
  }

  // ---------- 核心渲染：今日三应用完成与待办详情 ----------
  function renderDashboard(snap) {
    state.snapshot = snap;
    const { workout, finance, todo, links } = snap;

    const weekdays = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
    const [yy, mm, dd] = snap.today.split('-').map(Number);
    const wkDay = weekdays[new Date(yy, mm - 1, dd).getDay()];
    $('todayMeta').textContent = `${yy}年${mm}月${dd}日 · ${wkDay}`;

    const syncPill = $('syncPill');
    if (snap.isAnyMock) {
      syncPill.classList.add('mock');
      $('syncText').textContent = '演示';
    } else {
      syncPill.classList.remove('mock');
      $('syncText').textContent = '已同步';
    }

    if (links) {
      $('jumpWorkoutTop').href = links.workout;
      $('jumpFinanceTop').href = links.finance;
      $('jumpTodoTop').href = links.todo;
      if ($('sideJumpWorkout')) $('sideJumpWorkout').href = links.workout;
      if ($('sideJumpFinance')) $('sideJumpFinance').href = links.finance;
      if ($('sideJumpTodo')) $('sideJumpTodo').href = links.todo;
    }

    if (snap.account) {
      renderUserIdentity(snap.account);
    }

    // 1. 顶部问候与今日一句话速览标签
    const displayName = (snap.account && snap.account.displayName) || workout.user?.display_name || '香布布';
    window.ReactBits.blurText(
      $('heroGreeting'),
      `${getTimeGreeting()}，${displayName}`,
      { by: 'words', delay: 45 }
    );

    const workoutChip =
      workout.todaySessions.length > 0
        ? `<span class="stat-chip">🏋️ 今日已练 <strong class="tabular">${workout.todayMinutes} 分钟</strong></span>`
        : `<span class="stat-chip">🏋️ 今日暂未训练</span>`;
    const financeChip = `<span class="stat-chip">🪙 今日记账 <strong class="tabular">¥${formatMoney(finance.todaySpent)}</strong> (${finance.todayCount}笔)</span>`;
    const todoChip = `<span class="stat-chip">⚡ 未完待办 <strong class="tabular">${todo.pendingCount} 项</strong></span>`;
    const weightChip = workout.latestWeight
      ? `<span class="stat-chip">⚖️ 体重 <strong class="tabular">${workout.latestWeight} kg</strong></span>`
      : '';
    const coupleChip = snap.couple
      ? `<a href="${escapeHtml(snap.couple.url || 'https://us.gtworkout.top')}" target="_blank" rel="noopener" class="stat-chip" style="text-decoration:none">💗 ${escapeHtml(snap.couple.spaceName || '朝夕')}${snap.couple.nextMeetup ? ` · 下次见面 <strong class="tabular">${snap.couple.nextMeetup.daysLeft}天</strong>` : snap.couple.togetherDays ? ` · 第 <strong class="tabular">${snap.couple.togetherDays}</strong> 天` : ''}</a>`
      : '';
    $('todayQuickChips').innerHTML = [workoutChip, financeChip, todoChip, weightChip, coupleChip].filter(Boolean).join('');

    // 2. 今日健身卡片
    renderTodayWorkoutCard(workout);

    // 3. 今日随手记卡片
    renderTodayFinanceCard(finance);

    // 4. 当前未完成念记 Todo 卡片
    renderPendingTodosCard(todo);

    // 5. 近期趋势图、年度打卡日历
    renderChart();
    renderHeatmap(snap.heatmap);
  }

  function renderTodayWorkoutCard(workout) {
    $('todayWorkoutSub').textContent = `本周已练 ${workout.weekSessions} 次 · 本月 ${workout.monthSessions} 次`;

    if (workout.todaySessions && workout.todaySessions.length > 0) {
      $('todayWorkoutHeadline').textContent = `已练 ${workout.todaySessions.length} 场 · ${workout.todayMinutes} 分钟`;
      $('todayWorkoutBody').innerHTML = workout.todaySessions
        .map((s) => {
          const exRows =
            s.exercises && s.exercises.length > 0
              ? s.exercises
                  .map((ex) => {
                    const weightInfo =
                      ex.maxWeightKg > 0
                        ? ` · 最高 ${ex.maxWeightKg}kg`
                        : ex.totalReps > 0
                          ? ` · 共 ${ex.totalReps} 次`
                          : '';
                    return `
                      <div class="workout-ex-row">
                        <span style="font-weight:550;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(ex.name)}</span>
                        <span class="mono" style="font-size:0.76rem;color:var(--ink-2);flex-shrink:0">${ex.sets} 组${escapeHtml(weightInfo)}</span>
                      </div>
                    `;
                  })
                  .join('')
              : s.type === 'AEROBIC' && s.distanceKm > 0
                ? `<div class="workout-ex-row"><span>🏃 有氧距离</span><span class="mono">${s.distanceKm} km</span></div>`
                : '';

          return `
            <div class="workout-session-box">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:8px">
                <strong style="font-size:0.90rem">${escapeHtml(s.templateName)}</strong>
                <span class="kpi-badge badge-fit">${s.minutes} 分钟</span>
              </div>
              ${exRows}
            </div>
          `;
        })
        .join('');
      return;
    }

    // 今天还没练
    $('todayWorkoutHeadline').textContent = '今天暂未训练';
    const last = workout.lastSession;
    const lastDesc = last
      ? `上次训练：${last.date} · ${escapeHtml(last.templateName)}（${last.minutes} 分钟${last.exercises.length > 0 ? ` · ${last.exercises.slice(0, 3).map(escapeHtml).join(' / ')}` : ''}）`
      : '点击右上角「去健身」开始记录今天的训练';

    $('todayWorkoutBody').innerHTML = `
      <div class="empty-today-box">
        <div class="empty-today-title">今日尚无训练打卡</div>
        <div class="empty-today-sub">${lastDesc}</div>
      </div>
    `;
  }

  function renderTodayFinanceCard(finance) {
    window.ReactBits.countUp($('todayFinanceTotal'), finance.todaySpent, {
      prefix: '¥',
      decimals: Number.isInteger(finance.todaySpent) ? 0 : 2,
    });
    $('todayFinanceSub').textContent = `今日 ${finance.todayCount} 笔 · 本月累计 ¥${formatMoney(finance.monthSpent)}`;

    if (finance.todayExpenses && finance.todayExpenses.length > 0) {
      $('todayFinanceBody').innerHTML = `
        <div class="rb-list">
          ${finance.todayExpenses
            .map(
              (e, idx) => `
              <div class="rb-list-item" style="animation-delay:${idx * 30}ms">
                <div style="min-width:0;flex:1">
                  <div style="font-size:0.86rem;font-weight:560;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${e.emoji} ${escapeHtml(e.name)}</div>
                  <div style="font-size:0.73rem;color:var(--ink-3)">${escapeHtml(e.categoryName)}${e.note ? ` · ${escapeHtml(e.note)}` : ''}</div>
                </div>
                <strong class="tabular" style="color:var(--fin);flex-shrink:0">-¥${formatMoney(e.price)}</strong>
              </div>
            `
            )
            .join('')}
        </div>
      `;
      return;
    }

    const latest = finance.recentExpenses && finance.recentExpenses[0];
    const latestHint = latest
      ? `最近一笔：${latest.date} · ${latest.emoji} ${escapeHtml(latest.name)} (-¥${formatMoney(latest.price)})`
      : '点右上角「去记账」随时记录今日花销';

    $('todayFinanceBody').innerHTML = `
      <div class="empty-today-box">
        <div class="empty-today-title">今天还没有记账记录</div>
        <div class="empty-today-sub">${latestHint}</div>
      </div>
    `;
  }

  function renderPendingTodosCard(todo) {
    $('todoCountBadge').textContent = `${todo.pendingCount} 项未完`;
    const overBadge = $('todoOverdueBadge');
    if (todo.overdueCount > 0) {
      overBadge.textContent = `逾期 ${todo.overdueCount} 项`;
      overBadge.classList.remove('hidden');
    } else {
      overBadge.classList.add('hidden');
    }

    const listEl = $('pendingTodoList');
    if (!todo.pendingItems || todo.pendingItems.length === 0) {
      listEl.innerHTML = `
        <div class="empty-today-box" style="grid-column:1/-1">
          <div class="empty-today-title">🎉 当前没有未完成的待办事项</div>
          <div class="empty-today-sub">所有待办均已清空，可点右上角「去念记」记录新想法。</div>
        </div>
      `;
    } else {
      listEl.innerHTML = todo.pendingItems
        .map((item, idx) => {
          let rightPill = `${item.tagEmoji} ${item.tagName}`;
          let pillClass = 'todo-pill';
          if (item.isOverdue) {
            rightPill = `逾期 · ${item.dueDate.slice(5)}`;
            pillClass = 'todo-pill overdue';
          } else if (item.isDueToday) {
            rightPill = '今日截止';
          } else if (item.dueDate) {
            rightPill = `${item.dueDate.slice(5)} 截止`;
          }

          return `
            <div class="rb-list-item" style="animation-delay:${Math.min(idx * 25, 220)}ms">
              <div class="todo-left">
                <span class="todo-ring ${item.isOverdue ? 'overdue' : ''}"></span>
                <div style="min-width:0;flex:1">
                  <div style="font-size:0.86rem;font-weight:560;overflow-wrap:anywhere;line-height:1.4">
                    ${item.pinned ? '<span title="置顶" style="margin-right:4px">📌</span>' : ''}${escapeHtml(item.text)}
                  </div>
                  ${item.note ? `<div style="font-size:0.73rem;color:var(--ink-3);margin-top:2px;overflow-wrap:anywhere">${escapeHtml(item.note)}</div>` : ''}
                </div>
              </div>
              <span class="${pillClass}">${escapeHtml(rightPill)}</span>
            </div>
          `;
        })
        .join('');
    }

    const footParts = [];
    if (todo.todayDoneCount > 0) {
      footParts.push(`<span>✅ 今日已完成 ${todo.todayDoneCount} 项</span>`);
    } else {
      footParts.push(`<span>本周已完成 ${todo.weekDoneCount} 项</span>`);
    }
    footParts.push(`<span>历史累计完成 ${todo.completedCount} 项</span>`);
    $('todoFootNote').innerHTML = footParts.join('');
  }

  // ---------- 1:1 无变形 SVG 趋势与统计图 ----------
  function renderChart() {
    const snap = state.snapshot;
    if (!snap) return;
    const stage = $('chartStage');
    const caption = $('chartCaption');

    const W = Math.max(240, Math.round(stage.clientWidth || 310));
    const H = window.innerWidth >= 1024 ? 236 : 192;

    if (state.chartMode === 'dual') {
      const series = snap.trends || [];
      if (series.length === 0) {
        stage.innerHTML = '';
        return;
      }
      const padL = 38;
      const padR = 14;
      const padT = 14;
      const padB = 24;
      const plotW = Math.max(60, W - padL - padR);
      const plotH = H - padT - padB;

      const maxSpent = Math.max(50, ...series.map((d) => d.spent));
      const maxMin = Math.max(45, ...series.map((d) => d.workoutMinutes));
      const stepX = plotW / Math.max(1, series.length - 1);
      const barW = Math.max(4, Math.min(16, (plotW / series.length) * 0.56));

      const bars = [];
      const pts = [];
      series.forEach((d, idx) => {
        const cx = padL + (series.length === 1 ? plotW / 2 : idx * stepX);
        if (d.workoutMinutes > 0) {
          const bh = Math.max(4, (d.workoutMinutes / maxMin) * plotH * 0.86);
          bars.push(
            `<rect x="${(cx - barW / 2).toFixed(1)}" y="${(padT + plotH - bh).toFixed(1)}" width="${barW.toFixed(1)}" height="${bh.toFixed(1)}" rx="${Math.min(3.5, barW / 2)}" fill="var(--fit)" opacity="0.45"><title>${d.date} 训练 ${d.workoutMinutes} 分钟</title></rect>`
          );
        }
        const sy = padT + plotH - (d.spent / maxSpent) * plotH * 0.88;
        pts.push([cx, sy, d]);
      });

      const linePath = pts
        .map((p, i) => `${i === 0 ? 'M' : 'L'}${p[0].toFixed(1)},${p[1].toFixed(1)}`)
        .join(' ');

      const tickCount = W < 360 ? 4 : 6;
      const labelStep = Math.max(1, Math.floor(series.length / tickCount));
      const xLabels = series
        .map((d, idx) => {
          if (idx !== 0 && idx !== series.length - 1 && idx % labelStep !== 0) return '';
          if (idx !== series.length - 1 && series.length - 1 - idx < Math.ceil(labelStep * 0.6)) return '';
          const cx = padL + idx * stepX;
          const anchor = idx === 0 ? 'start' : idx === series.length - 1 ? 'end' : 'middle';
          return `<text x="${cx.toFixed(1)}" y="${H - 6}" text-anchor="${anchor}" fill="var(--ink-3)" font-size="10.5" class="mono">${d.label}</text>`;
        })
        .join('');

      stage.innerHTML = `
        <svg class="chart-svg" viewBox="0 0 ${W} ${H}">
          <line x1="${padL}" y1="${padT}" x2="${W - padR}" y2="${padT}" stroke="var(--glass-border)" stroke-dasharray="3 3" />
          <line x1="${padL}" y1="${padT + plotH / 2}" x2="${W - padR}" y2="${padT + plotH / 2}" stroke="var(--glass-border)" stroke-dasharray="3 3" />
          <line x1="${padL}" y1="${padT + plotH}" x2="${W - padR}" y2="${padT + plotH}" stroke="var(--glass-border)" />
          <text x="2" y="${padT + 9}" fill="var(--fin)" font-size="10.5" class="mono">¥${Math.round(maxSpent)}</text>
          <text x="2" y="${padT + plotH}" fill="var(--ink-3)" font-size="10.5" class="mono">¥0</text>
          ${bars.join('')}
          <path d="${linePath}" fill="none" stroke="var(--fin)" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" />
          ${xLabels}
        </svg>
      `;
      const rangeSum = series.reduce((s, d) => s + d.spent, 0);
      const rangeWorkoutDays = series.filter((d) => d.workoutMinutes > 0).length;
      caption.innerHTML = `<span>🟡 折线：区间总消费 ¥${formatMoney(rangeSum)}</span><span>🟢 柱状：训练打卡 ${rangeWorkoutDays} 天</span>`;
      return;
    }

    if (state.chartMode === 'weight') {
      const weights = snap.workout.weights || [];
      if (weights.length < 2) {
        stage.innerHTML = `<div style="height:192px;display:flex;align-items:center;justify-content:center;color:var(--ink-2);font-size:0.84rem">暂无足够体重记录</div>`;
        caption.innerHTML = '';
        return;
      }
      const padL = 44;
      const padR = 14;
      const padT = 16;
      const padB = 24;
      const plotW = Math.max(60, W - padL - padR);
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
      const dots = pts
        .filter((_, idx) => idx === 0 || idx === pts.length - 1 || idx % Math.ceil(pts.length / 7) === 0)
        .map(
          (p) =>
            `<circle cx="${p[0].toFixed(1)}" cy="${p[1].toFixed(1)}" r="3.4" fill="var(--todo)" stroke="var(--bg-elevated)" stroke-width="1.5"><title>${p[2].local_date}: ${p[2].weight} kg</title></circle>`
        )
        .join('');

      stage.innerHTML = `
        <svg class="chart-svg" viewBox="0 0 ${W} ${H}">
          <line x1="${padL}" y1="${padT}" x2="${W - padR}" y2="${padT}" stroke="var(--glass-border)" stroke-dasharray="3 3" />
          <line x1="${padL}" y1="${padT + plotH}" x2="${W - padR}" y2="${padT + plotH}" stroke="var(--glass-border)" />
          <text x="2" y="${padT + 8}" fill="var(--ink-2)" font-size="10.5" class="mono">${maxW.toFixed(1)}</text>
          <text x="2" y="${padT + plotH}" fill="var(--ink-3)" font-size="10.5" class="mono">${minW.toFixed(1)}</text>
          <path d="${pathD}" fill="none" stroke="var(--todo)" stroke-width="2.3" stroke-linecap="round" />
          ${dots}
          <text x="${padL}" y="${H - 6}" text-anchor="start" fill="var(--ink-3)" font-size="10.5" class="mono">${weights[0].local_date.slice(5)}</text>
          <text x="${W - padR}" y="${H - 6}" text-anchor="end" fill="var(--ink-3)" font-size="10.5" class="mono">${weights[weights.length - 1].local_date.slice(5)}</text>
        </svg>
      `;
      caption.innerHTML = `<span>记录区间：${weights[0].weight} kg → <strong>${weights[weights.length - 1].weight} kg</strong></span><span class="mono">变化 ${snap.workout.weightDelta > 0 ? '+' : ''}${snap.workout.weightDelta} kg</span>`;
      return;
    }

    const cats = snap.finance.categories || [];
    if (cats.length === 0) {
      stage.innerHTML = `<div style="height:192px;display:flex;align-items:center;justify-content:center;color:var(--ink-2);font-size:0.84rem">本月暂无分类消费数据</div>`;
      caption.innerHTML = '';
      return;
    }
    stage.innerHTML = `
      <div class="cat-bars-stack">
        ${cats
          .slice(0, 5)
          .map(
            (c) => `
          <div>
            <div style="display:flex;justify-content:space-between;gap:8px;font-size:0.80rem;margin-bottom:5px">
              <span style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${c.emoji} ${escapeHtml(c.name)} <span style="color:var(--ink-3)">(${c.count}笔)</span></span>
              <span class="tabular" style="white-space:nowrap;flex-shrink:0"><strong>¥${formatMoney(c.amount)}</strong> · ${c.pct}%</span>
            </div>
            <div class="progress-rail" style="height:6px;margin:0">
              <div class="progress-fill" style="width:${Math.max(3, c.pct)}%;background-color:${c.color}"></div>
            </div>
          </div>
        `
          )
          .join('')}
      </div>
    `;
    caption.innerHTML = `<span>本月合计 ¥${formatMoney(snap.finance.monthSpent)}</span><span>共 ${cats.length} 个分类</span>`;
  }

  // ---------- 年度打卡日历 ----------
  function renderHeatmap(hm) {
    const days = hm?.days || [];
    $('hmSummaryBadge').textContent = `今年活跃记录 ${hm?.activeDaysYear || 0} 天`;
    const grid = $('heatmapGrid');
    if (days.length === 0) {
      grid.innerHTML = '';
      return;
    }

    const [y0, m0, d0] = days[0].date.split('-').map(Number);
    const firstDow = (new Date(y0, m0 - 1, d0).getDay() + 6) % 7;
    const cellsHtml = [];
    for (let pad = 0; pad < firstDow; pad++) {
      cellsHtml.push('<span style="width:12px;height:12px"></span>');
    }
    days.forEach((d, idx) => {
      const cls = d.level > 0 ? `hm-cell hm-l${d.level}` : 'hm-cell';
      cellsHtml.push(`<span class="${cls}" data-hmidx="${idx}"></span>`);
    });
    grid.innerHTML = cellsHtml.join('');

    const scroller = $('heatmapScroll');
    requestAnimationFrame(() => {
      scroller.scrollLeft = scroller.scrollWidth;
    });
  }

  const tooltipEl = $('hmTooltip');
  function showHeatmapTip(cell, clientX, clientY) {
    const days = state.snapshot?.heatmap?.days;
    if (!cell || !days) return;
    const item = days[Number(cell.dataset.hmidx)];
    if (!item) return;

    const lines = [`<div class="mono" style="font-weight:700;margin-bottom:3px">${item.date}</div>`];
    lines.push(
      item.workoutCount > 0
        ? `<div style="color:var(--fit)">🏋️ ${escapeHtml(item.workoutSummary)} (${item.workoutMinutes} 分钟)</div>`
        : `<div style="color:var(--ink-3)">🏋️ 未训练</div>`
    );
    lines.push(
      item.spent > 0
        ? `<div style="color:var(--fin)">🪙 记账 ¥${formatMoney(item.spent)}</div>`
        : `<div style="color:var(--ink-3)">🪙 无记账</div>`
    );
    lines.push(
      item.todosDone > 0
        ? `<div style="color:var(--todo)">⚡ 完成待办 ${item.todosDone} 项</div>`
        : `<div style="color:var(--ink-3)">⚡ 完成待办 0 项</div>`
    );
    tooltipEl.innerHTML = lines.join('');
    tooltipEl.classList.remove('hidden');

    const x = Math.min(window.innerWidth - 235, Math.max(12, clientX - 80));
    const y = Math.max(12, clientY - 104);
    tooltipEl.style.left = `${x}px`;
    tooltipEl.style.top = `${y}px`;
  }

  $('heatmapGrid').addEventListener('pointerover', (e) => {
    const cell = e.target.closest('.hm-cell[data-hmidx]');
    if (cell) showHeatmapTip(cell, e.clientX, e.clientY);
  });
  $('heatmapGrid').addEventListener('pointerdown', (e) => {
    const cell = e.target.closest('.hm-cell[data-hmidx]');
    if (cell) showHeatmapTip(cell, e.clientX, e.clientY);
  });
  $('heatmapGrid').addEventListener('pointerleave', () => tooltipEl.classList.add('hidden'));
  document.addEventListener('scroll', () => tooltipEl.classList.add('hidden'), { passive: true });

  // ---------- 复盘展示（保留空安全函数供复盘生成回调） ----------
  function renderHomeReviewBox() {}

  // ---------- 历史档案抽屉 ----------
  function openDrawer(domain) {
    const snap = state.snapshot;
    if (!snap) return;
    const eyebrow = $('drawerEyebrow');
    const title = $('drawerTitle');
    const jump = $('drawerJumpBtn');
    const body = $('drawerBody');

    if (domain === 'workout') {
      const w = snap.workout;
      eyebrow.textContent = `WORKOUT HISTORY`;
      title.textContent = `历史训练档案（本月 ${w.monthSessions} 次）`;
      jump.href = snap.links.workout;
      jump.textContent = '去健身 ↗';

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
        .slice(0, 14)
        .map(
          (s) => `
          <div class="rb-list-item" style="flex-direction:column;align-items:stretch;gap:5px">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px">
              <strong style="font-size:0.86rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(s.templateName)}</strong>
              <span class="mono" style="font-size:0.73rem;color:var(--fit);flex-shrink:0">${s.date} · ${s.minutes}m</span>
            </div>
            <div style="font-size:0.76rem;color:var(--ink-2)">
              ${s.type === 'AEROBIC' ? `🏃 有氧 ${s.distanceKm > 0 ? `${s.distanceKm} km` : ''}` : `🏋️ ${s.exerciseCount} 动作 · ${s.workingSets} 组 · 容量 ${formatMoney(s.volumeKg)} kg`}
            </div>
            ${s.exercises.length > 0 ? `<div style="font-size:0.73rem;color:var(--ink-3);overflow-wrap:anywhere">${s.exercises.map(escapeHtml).join(' / ')}</div>` : ''}
          </div>
        `
        )
        .join('');

      body.innerHTML = `
        <div style="margin-bottom:18px">
          <div style="font-size:0.78rem;font-weight:700;color:var(--ink-2);margin-bottom:10px">近 90 天训练部位统计</div>
          ${partsHtml}
        </div>
        <div>
          <div style="font-size:0.78rem;font-weight:700;color:var(--ink-2);margin-bottom:10px">近期训练记录</div>
          <div class="rb-list">${sessionsHtml || '<div style="color:var(--ink-3)">暂无训练记录</div>'}</div>
        </div>
      `;
    } else if (domain === 'finance') {
      const f = snap.finance;
      eyebrow.textContent = `SUISHOUJI · ${f.monthPrefix}`;
      title.textContent = `本月累计 ¥${formatMoney(f.monthSpent)}（${f.monthCount} 笔）`;
      jump.href = snap.links.finance;
      jump.textContent = '去随手记 ↗';

      const catsHtml = f.categories
        .map(
          (c) => `
          <div class="rb-list-item">
            <span>${c.emoji} ${escapeHtml(c.name)} <span style="color:var(--ink-3);font-size:0.75rem">(${c.count}笔)</span></span>
            <strong class="tabular" style="white-space:nowrap">¥${formatMoney(c.amount)} <span style="color:var(--ink-2);font-weight:500">(${c.pct}%)</span></strong>
          </div>
        `
        )
        .join('');

      const recentHtml = f.recentExpenses
        .map(
          (e) => `
          <div class="rb-list-item">
            <div style="min-width:0;flex:1">
              <div style="font-size:0.85rem;font-weight:560;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${e.emoji} ${escapeHtml(e.name)}</div>
              <div class="mono" style="font-size:0.72rem;color:var(--ink-3)">${e.date} · ${escapeHtml(e.categoryName)}</div>
            </div>
            <strong class="tabular" style="color:var(--fin);flex-shrink:0">-¥${formatMoney(e.price)}</strong>
          </div>
        `
        )
        .join('');

      body.innerHTML = `
        <div style="margin-bottom:18px">
          <div style="font-size:0.78rem;font-weight:700;color:var(--ink-2);margin-bottom:8px">本月分类明细（日均 ¥${formatMoney(f.dailyAvgMonth)}）</div>
          <div class="rb-list">${catsHtml || '<div style="color:var(--ink-3)">本月暂无账单</div>'}</div>
        </div>
        <div>
          <div style="font-size:0.78rem;font-weight:700;color:var(--ink-2);margin-bottom:8px">最近 20 笔记账流水</div>
          <div class="rb-list">${recentHtml || '<div style="color:var(--ink-3)">暂无记录</div>'}</div>
        </div>
      `;
    } else if (domain === 'todo') {
      const t = snap.todo;
      eyebrow.textContent = `NIANJI TODO`;
      title.textContent = `当前未完成 ${t.pendingCount} 项`;
      jump.href = snap.links.todo;
      jump.textContent = '去念记 ↗';

      const tagsHtml = t.tags
        .map(
          (tg) =>
            `<span class="stat-chip">${tg.emoji} ${escapeHtml(tg.name)} <strong class="tabular">${tg.open} 未完</strong></span>`
        )
        .join('');

      const itemsHtml = t.pendingItems
        .map(
          (i) => `
          <div class="rb-list-item">
            <div style="min-width:0;flex:1">
              <div style="font-size:0.85rem;font-weight:560;overflow-wrap:anywhere">${i.pinned ? '📌 ' : ''}${escapeHtml(i.text)}</div>
              <div style="font-size:0.73rem;color:var(--ink-3)">${i.tagEmoji} ${escapeHtml(i.tagName)}${i.dueDate ? ` · 截止 ${i.dueDate}` : ''}</div>
            </div>
            ${i.isOverdue ? '<span class="todo-pill overdue">逾期</span>' : i.isDueToday ? '<span class="todo-pill">今日</span>' : ''}
          </div>
        `
        )
        .join('');

      body.innerHTML = `
        <div style="margin-bottom:16px">
          <div style="font-size:0.78rem;font-weight:700;color:var(--ink-2);margin-bottom:8px">分类统计</div>
          <div style="display:flex;flex-wrap:wrap;gap:8px">${tagsHtml}</div>
        </div>
        <div>
          <div style="font-size:0.78rem;font-weight:700;color:var(--ink-2);margin-bottom:8px">全部未完成列表</div>
          <div class="rb-list">${itemsHtml || '<div style="color:var(--ink-3)">当前无未完成待办 🎉</div>'}</div>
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
    }, 300);
  }

  $('drawerBackdrop').addEventListener('click', closeDrawer);
  $('drawerCloseBtn').addEventListener('click', closeDrawer);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeDrawer();
    if (
      (e.key === 'r' || e.key === 'R') &&
      !e.ctrlKey &&
      !e.metaKey &&
      !e.altKey &&
      !/INPUT|TEXTAREA|SELECT/.test((document.activeElement && document.activeElement.tagName) || '')
    ) {
      loadDashboard(true);
      showToast('已刷新今日最新数据');
    }
  });

  document.querySelectorAll('[data-drawer]').forEach((el) => {
    el.addEventListener('click', () => openDrawer(el.dataset.drawer));
  });

  document.querySelectorAll('[data-drawer-open]').forEach((btn) => {
    btn.addEventListener('click', () => openDrawer(btn.dataset.drawerOpen));
  });

  // ---------- 底部导航 & 桌面侧边栏切换 ----------
  function switchTab(tab) {
    state.activeTab = tab;
    $('viewOverview').classList.toggle('hidden', tab !== 'overview');
    $('viewReviews').classList.toggle('hidden', tab !== 'reviews');
    $('viewPush').classList.toggle('hidden', tab !== 'push');

    document.querySelectorAll('[data-nav]').forEach((b) => {
      b.classList.toggle('active', b.dataset.nav === tab);
    });

    if (tab === 'overview' && state.snapshot) {
      requestAnimationFrame(() => {
        window.ReactBits.syncPillNav($('rangePillNav'));
        window.ReactBits.syncPillNav($('chartModeNav'));
        renderChart();
      });
    }
    if (tab === 'reviews') loadReviewsList();
    if (tab === 'push') refreshPushUi();
  }

  document.querySelectorAll('[data-nav]').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.nav));
  });

  // ---------- 图表胶囊切换 ----------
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

  let resizeRaf = 0;
  window.addEventListener(
    'resize',
    () => {
      if (resizeRaf) cancelAnimationFrame(resizeRaf);
      resizeRaf = requestAnimationFrame(() => {
        window.ReactBits.syncPillNav($('rangePillNav'));
        window.ReactBits.syncPillNav($('chartModeNav'));
        if (state.snapshot && state.activeTab === 'overview') renderChart();
      });
    },
    { passive: true }
  );

  $('refreshBtn').addEventListener('click', () => {
    loadDashboard(true);
    showToast('已刷新今日最新数据');
  });

  // ---------- 复盘历史与手动生成 ----------
  async function loadReviewsList() {
    try {
      const data = await apiFetch('/api/reviews');
      state.reviews = data.reviews || [];
      const box = $('reviewsTimeline');
      if (state.reviews.length === 0) {
        box.innerHTML = `<div class="rb-bento-card bento-pad" style="text-align:center;color:var(--ink-2)">暂无历史复盘记录，点击上方按钮即可生成第一份报告。</div>`;
        return;
      }
      box.innerHTML = state.reviews
        .map(
          (r) => `
          <article class="rb-bento-card bento-pad">
            <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:10px">
              <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
                <span class="kpi-badge ${r.kind === 'monthly' ? 'badge-fin' : 'badge-todo'}">${r.kind === 'monthly' ? '月报' : '周报'}</span>
                <strong style="font-size:1.0rem">${escapeHtml(r.title)}</strong>
              </div>
              <span class="mono" style="font-size:0.73rem;color:var(--ink-3)">${r.date} · ${escapeHtml(r.engine)}</span>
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
    btnEl.textContent = '⏳ 生成中…';
    try {
      const res = await apiFetch('/api/reviews/generate', {
        method: 'POST',
        body: { kind },
      });
      showToast('✨ 新复盘已生成');
      if (state.snapshot && res.review) {
        state.snapshot.latestReview = res.review;
        renderHomeReviewBox(res.review);
      }
      if (state.activeTab === 'reviews') await loadReviewsList();
    } catch (err) {
      showToast(err.message);
    } finally {
      btnEl.disabled = false;
      btnEl.textContent = origText;
    }
  }

  if ($('quickGenWeeklyBtn')) {
    $('quickGenWeeklyBtn').addEventListener('click', (e) => triggerGenerateReview('weekly', e.currentTarget));
  }
  $('genWeeklyBtn').addEventListener('click', (e) => triggerGenerateReview('weekly', e.currentTarget));
  $('genMonthlyBtn').addEventListener('click', (e) => triggerGenerateReview('monthly', e.currentTarget));

  // ---------- 原生 PWA WebPush ----------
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
        $('pushStatusTitle').textContent = '需先添加到 iPhone 主屏幕';
        $('pushStatusDesc').textContent = '在 Safari 点底部分享 →「添加到主屏幕」，从主屏幕打开即可启用系统弹窗通知。';
        $('togglePushSubBtn').disabled = true;
        return;
      }

      const reg = state.swReg || (await registerServiceWorker());
      const sub = reg ? await reg.pushManager.getSubscription() : null;
      state.currentPushSub = sub;
      $('dockPushDot').classList.toggle('hidden', !sub);

      if (sub) {
        $('pushStatusTitle').textContent = '✅ 本设备已开启弹窗通知';
        $('pushStatusDesc').textContent = '周报生成与每日晚间小结将直接弹出系统通知。';
        $('togglePushSubBtn').textContent = '🔕 关闭本机弹窗通知';
      } else {
        $('pushStatusTitle').textContent = '本设备尚未开启弹窗通知';
        $('pushStatusDesc').textContent = '点击下方按钮授权接收系统弹窗提醒。';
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
        showToast('请在系统设置中允许通知权限');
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
      showToast('🎉 本机弹窗通知已开启');
      await refreshPushUi();
    } catch (err) {
      showToast(err.message || '开启推送失败');
    }
  });

  $('testPushBtn').addEventListener('click', async () => {
    try {
      const res = await apiFetch('/api/push/test', { method: 'POST' });
      if (res.total === 0) {
        showToast('请先开启本机弹窗通知');
      } else {
        showToast(`⚡ 已向 ${res.sent}/${res.total} 台设备发送测试消息`);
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
      showToast('提醒设置已保存');
    } catch (err) {
      showToast(err.message);
    }
  }

  ['prefDailyDigest', 'prefReviewPush', 'prefOverdueAlert', 'prefDailyTime'].forEach((id) => {
    $(id).addEventListener('change', savePushPrefs);
  });

  // ---------- 启动 ----------
  async function loadDashboard(forceRefresh = false) {
    try {
      const qs = new URLSearchParams({
        range: state.range,
        refresh: forceRefresh ? '1' : '0',
      });
      const snap = await apiFetch(`/api/dashboard?${qs.toString()}`);
      renderDashboard(snap);
    } catch (err) {
      if (!err.message.includes('密码')) showToast(err.message);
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
      const auth = await apiFetch('/api/account/me');
      if (auth.user) renderUserIdentity(auth.user);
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

  // ---------- Mobile Soft-Keyboard Viewport Lift ----------
  function syncKeyboardViewport() {
    const vv = window.visualViewport;
    if (!vv) return;
    const layoutH = window.innerHeight || document.documentElement.clientHeight || 0;
    const rawOffset = Math.max(0, Math.round(layoutH - (vv.height + vv.offsetTop)));
    const kbOpen = layoutH - vv.height > 80;
    document.documentElement.style.setProperty('--kb-offset', `${kbOpen ? rawOffset : 0}px`);
    document.documentElement.style.setProperty('--vv-height', `${Math.round(vv.height)}px`);
    document.documentElement.classList.toggle('kb-open', kbOpen);
  }

  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', syncKeyboardViewport);
    window.visualViewport.addEventListener('scroll', syncKeyboardViewport);
  }

  document.addEventListener('focusin', (e) => {
    const t = e.target;
    if (!t || !/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)) return;
    if (['checkbox', 'radio', 'file', 'button', 'submit'].includes(String(t.type || '').toLowerCase())) return;
    syncKeyboardViewport();
    setTimeout(() => {
      syncKeyboardViewport();
      if (window.innerWidth < 960 && document.activeElement === t) {
        try { t.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch (_) {}
      }
    }, 150);
    setTimeout(() => {
      syncKeyboardViewport();
      if (window.innerWidth < 960 && document.activeElement === t) {
        try { t.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch (_) {}
      }
    }, 360);
  });

  document.addEventListener('focusout', () => {
    setTimeout(syncKeyboardViewport, 130);
    setTimeout(syncKeyboardViewport, 320);
  });

  syncKeyboardViewport();
  init();
})();
