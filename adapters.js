/**
 * 个人生活总控台 — 三路只读数据适配器（固定绑定 cangyue 账号）
 *
 * 核心职责：
 *  1. 健身 (PostgreSQL 只读)：查询 cangyue 今日训练动作明细、本周/本月统计、近 90 天部位与体重记录
 *  2. 随手记 (JSON 只读)：查询今日全部记账明细、今日总额、本月总额与分类统计
 *  3. 念记 Todo (JSON 只读)：查询当前全部未完成 Todo 列表（置顶/到期/逾期/标签）
 */
'use strict';

const fs = require('node:fs');
const { execFile } = require('node:child_process');

const TARGET_USERNAME = 'cangyue';

const FINANCE_CATEGORIES = {
  food: { name: '饮食', emoji: '🍽️', color: '#F59E0B' },
  drink: { name: '饮品', emoji: '☕', color: '#D97706' },
  groceries: { name: '买菜', emoji: '🥬', color: '#10B981' },
  shopping: { name: '购物', emoji: '🛍️', color: '#EC4899' },
  transport: { name: '交通', emoji: '🚕', color: '#3B82F6' },
  fun: { name: '娱乐', emoji: '🎮', color: '#8B5CF6' },
  sports: { name: '运动', emoji: '🏃', color: '#14B8A6' },
  digital: { name: '数码', emoji: '📱', color: '#6366F1' },
  housing: { name: '居家', emoji: '🏠', color: '#0EA5E9' },
  daily: { name: '日用', emoji: '🧴', color: '#06B6D4' },
  travel: { name: '旅行', emoji: '✈️', color: '#38BDF8' },
  medical: { name: '医疗', emoji: '💊', color: '#EF4444' },
  gift: { name: '人情', emoji: '🎁', color: '#F43F5E' },
  study: { name: '学习', emoji: '📚', color: '#A855F7' },
  other: { name: '其他', emoji: '✨', color: '#94A3B8' },
};

const TODO_TAGS = {
  inbox: { name: '收集箱', color: '#60A5FA', emoji: '📥' },
  todo: { name: '待办', color: '#38BDF8', emoji: '☑️' },
  work: { name: '工作', color: '#818CF8', emoji: '💼' },
  idea: { name: '灵感', color: '#FBBF24', emoji: '💡' },
  buy: { name: '清单', color: '#34D399', emoji: '🛒' },
  life: { name: '生活', color: '#F472B6', emoji: '🌿' },
};

function pad2(n) {
  return String(n).padStart(2, '0');
}

function toDateStr(d) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function addDays(dateStr, delta) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  dt.setDate(dt.getDate() + delta);
  return toDateStr(dt);
}

function getMondayStr(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  const day = dt.getDay();
  const diff = day === 0 ? -6 : 1 - day;
  dt.setDate(dt.getDate() + diff);
  return toDateStr(dt);
}

function getMonthPrefix(dateStr) {
  return dateStr.slice(0, 7);
}

function tsToDateStr(ts) {
  if (!ts || !Number.isFinite(Number(ts))) return '';
  return toDateStr(new Date(Number(ts)));
}

// ---------- 缓存 ----------
const jsonFileCache = new Map();
let workoutCache = { fetchedAt: 0, todayStr: '', data: null };
const WORKOUT_TTL_MS = 45 * 1000;

function readJsonCached(filePath) {
  try {
    const st = fs.statSync(filePath);
    const cached = jsonFileCache.get(filePath);
    if (cached && cached.mtimeMs === st.mtimeMs) {
      return cached.data;
    }
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    jsonFileCache.set(filePath, { mtimeMs: st.mtimeMs, data: parsed });
    return parsed;
  } catch (_) {
    return null;
  }
}

// ---------- 1. PostgreSQL 只读查询（仅 cangyue） ----------
function buildWorkoutReadOnlySql(todayStr) {
  return `
SET default_transaction_read_only = on;
WITH target_u AS (
  SELECT id, normalized_username, COALESCE(NULLIF(display_name, ''), normalized_username) AS display_name
  FROM public.app_user
  WHERE normalized_username = '${TARGET_USERNAME}'
  LIMIT 1
),
sessions_370 AS (
  SELECT
    s.id,
    s.type,
    s.local_date::text AS local_date,
    s.duration_seconds,
    COALESCE(s.template_name, '') AS template_name,
    COALESCE(s.notes, '') AS notes,
    COALESCE(s.diet, '') AS diet,
    COALESCE(s.distance_km, 0)::float8 AS distance_km
  FROM public.live_session s
  JOIN target_u u ON u.id = s.user_id
  WHERE s.archived = false
    AND s.status = 'COMPLETED'
    AND s.local_date >= (CURRENT_DATE - INTERVAL '370 days')
  ORDER BY s.local_date DESC, s.occurred_at DESC
),
today_ex AS (
  SELECT
    se.session_id,
    se.position,
    se.exercise_name,
    COUNT(ls.id) FILTER (WHERE ls.completed = true AND ls.warmup = false)::int AS sets_count,
    COALESCE(MAX(ls.weight_kg) FILTER (WHERE ls.completed = true AND ls.warmup = false), 0)::float8 AS max_weight_kg,
    COALESCE(SUM(ls.reps) FILTER (WHERE ls.completed = true AND ls.warmup = false), 0)::int AS total_reps
  FROM public.live_session s
  JOIN target_u u ON u.id = s.user_id
  JOIN public.live_session_exercise se ON se.user_id = s.user_id AND se.session_id = s.id
  LEFT JOIN public.live_set ls ON ls.user_id = s.user_id AND ls.session_id = s.id AND ls.session_exercise_id = se.id
  WHERE s.archived = false
    AND s.status = 'COMPLETED'
    AND s.local_date = '${todayStr}'::date
  GROUP BY se.session_id, se.position, se.exercise_name
  ORDER BY se.position ASC
),
today_sessions AS (
  SELECT
    s.id,
    s.type,
    s.local_date::text AS local_date,
    s.duration_seconds,
    COALESCE(s.template_name, '') AS template_name,
    COALESCE(s.notes, '') AS notes,
    COALESCE(s.distance_km, 0)::float8 AS distance_km,
    COALESCE(
      (
        SELECT json_agg(
          json_build_object(
            'name', te.exercise_name,
            'sets', te.sets_count,
            'maxWeightKg', te.max_weight_kg,
            'totalReps', te.total_reps
          )
          ORDER BY te.position ASC
        )
        FROM today_ex te
        WHERE te.session_id = s.id
      ),
      '[]'::json
    ) AS exercises
  FROM public.live_session s
  JOIN target_u u ON u.id = s.user_id
  WHERE s.archived = false
    AND s.status = 'COMPLETED'
    AND s.local_date = '${todayStr}'::date
    AND s.type IN ('STRENGTH', 'AEROBIC')
  ORDER BY s.occurred_at DESC
),
recent_18 AS (
  SELECT
    s.id,
    s.type,
    s.local_date::text AS local_date,
    s.duration_seconds,
    COALESCE(s.template_name, '') AS template_name,
    COALESCE(s.distance_km, 0)::float8 AS distance_km,
    COUNT(DISTINCT se.id)::int AS exercise_count,
    COUNT(ls.id) FILTER (WHERE ls.completed = true AND ls.warmup = false)::int AS working_sets,
    COALESCE(ROUND(SUM(CASE WHEN ls.completed = true AND ls.warmup = false THEN COALESCE(ls.weight_kg, 0) * COALESCE(ls.reps, 0) ELSE 0 END), 1), 0)::float8 AS volume_kg,
    COALESCE(
      ARRAY_REMOVE(ARRAY_AGG(DISTINCT se.exercise_name), NULL),
      ARRAY[]::varchar[]
    ) AS exercise_names
  FROM public.live_session s
  JOIN target_u u ON u.id = s.user_id
  LEFT JOIN public.live_session_exercise se ON se.user_id = s.user_id AND se.session_id = s.id
  LEFT JOIN public.live_set ls ON ls.user_id = s.user_id AND ls.session_id = s.id AND ls.session_exercise_id = se.id
  WHERE s.archived = false
    AND s.status = 'COMPLETED'
    AND s.type IN ('STRENGTH', 'AEROBIC')
  GROUP BY s.id, s.type, s.local_date, s.duration_seconds, s.template_name, s.distance_km, s.occurred_at
  ORDER BY s.local_date DESC, s.occurred_at DESC
  LIMIT 18
),
body_parts_90 AS (
  SELECT
    COALESCE(NULLIF(btrim(le.body_part), ''), '综合') AS body_part,
    COUNT(ls.id)::int AS sets_count,
    COALESCE(ROUND(SUM(COALESCE(ls.weight_kg, 0) * COALESCE(ls.reps, 0)), 0), 0)::float8 AS volume_kg
  FROM public.live_session s
  JOIN target_u u ON u.id = s.user_id
  JOIN public.live_session_exercise se ON se.user_id = s.user_id AND se.session_id = s.id
  JOIN public.live_exercise le ON le.user_id = se.user_id AND le.id = se.exercise_id
  JOIN public.live_set ls ON ls.user_id = s.user_id AND ls.session_id = s.id AND ls.session_exercise_id = se.id
  WHERE s.archived = false
    AND s.status = 'COMPLETED'
    AND s.local_date >= (CURRENT_DATE - INTERVAL '90 days')
    AND ls.completed = true
    AND ls.warmup = false
  GROUP BY 1
  ORDER BY sets_count DESC
  LIMIT 8
),
latest_bk AS (
  SELECT b.id
  FROM public.backup_snapshot b
  JOIN target_u u ON u.id = b.user_id
  WHERE b.weight_count > 0
  ORDER BY b.created_at DESC
  LIMIT 1
),
weights_30 AS (
  SELECT local_date::text AS local_date, ROUND(weight::numeric, 2)::float8 AS weight
  FROM (
    SELECT sw.local_date, sw.weight
    FROM public.snapshot_weight sw
    JOIN latest_bk b ON b.id = sw.backup_id
    ORDER BY sw.local_date DESC
    LIMIT 30
  ) w
  ORDER BY local_date ASC
)
SELECT json_build_object(
  'user', (SELECT row_to_json(target_u) FROM target_u),
  'todaySessions', COALESCE((SELECT json_agg(row_to_json(today_sessions)) FROM today_sessions), '[]'::json),
  'sessions', COALESCE((SELECT json_agg(row_to_json(sessions_370)) FROM sessions_370), '[]'::json),
  'recentSessions', COALESCE((SELECT json_agg(row_to_json(recent_18)) FROM recent_18), '[]'::json),
  'bodyParts', COALESCE((SELECT json_agg(row_to_json(body_parts_90)) FROM body_parts_90), '[]'::json),
  'weights', COALESCE((SELECT json_agg(row_to_json(weights_30)) FROM weights_30), '[]'::json)
)::text;
`;
}

function queryWorkoutLive(config, todayStr, forceRefresh = false) {
  const now = Date.now();
  if (
    !forceRefresh &&
    workoutCache.data &&
    workoutCache.todayStr === todayStr &&
    now - workoutCache.fetchedAt < WORKOUT_TTL_MS
  ) {
    return Promise.resolve(workoutCache.data);
  }

  const sql = buildWorkoutReadOnlySql(todayStr);
  return new Promise((resolve) => {
    execFile(
      'docker',
      [
        'exec',
        config.workoutDbContainer,
        'psql',
        '-U',
        config.workoutDbUser,
        '-d',
        config.workoutDbName,
        '-t',
        '-A',
        '-q',
        '-c',
        sql,
      ],
      { timeout: 6000, maxBuffer: 4 * 1024 * 1024 },
      (err, stdout) => {
        if (err) {
          resolve(workoutCache.data);
          return;
        }
        const lines = String(stdout || '')
          .trim()
          .split('\n')
          .map((l) => l.trim())
          .filter((l) => l.startsWith('{'));
        const jsonLine = lines[lines.length - 1];
        if (!jsonLine) {
          resolve(workoutCache.data);
          return;
        }
        try {
          const parsed = JSON.parse(jsonLine);
          workoutCache = { fetchedAt: Date.now(), todayStr, data: parsed };
          resolve(parsed);
        } catch (_) {
          resolve(workoutCache.data);
        }
      }
    );
  });
}

// ---------- 本地开发自动 Mock 数据 ----------
function generateMockRawData(todayStr) {
  return {
    workout: {
      user: { id: 'u1', normalized_username: 'cangyue', display_name: '香布布' },
      todaySessions: [
        {
          id: 'mock_today_1',
          type: 'STRENGTH',
          local_date: todayStr,
          duration_seconds: 3120,
          template_name: '推类 · 胸肩三头训练',
          notes: '',
          distance_km: 0,
          exercises: [
            { name: '平板杠铃卧推', sets: 4, maxWeightKg: 85, totalReps: 32 },
            { name: '上斜哑铃卧推', sets: 4, maxWeightKg: 30, totalReps: 38 },
            { name: '哑铃侧平举', sets: 4, maxWeightKg: 12.5, totalReps: 56 },
            { name: '绳索下压', sets: 3, maxWeightKg: 25, totalReps: 36 },
          ],
        },
      ],
      sessions: [
        { id: 'mock_today_1', type: 'STRENGTH', local_date: todayStr, duration_seconds: 3120, template_name: '推类 · 胸肩三头训练', distance_km: 0 },
        { id: 'mock_2', type: 'STRENGTH', local_date: addDays(todayStr, -2), duration_seconds: 3300, template_name: '拉类 · 背部强化', distance_km: 0 },
        { id: 'mock_3', type: 'AEROBIC', local_date: addDays(todayStr, -4), duration_seconds: 1860, template_name: '5km 节奏跑', distance_km: 5.2 },
      ],
      recentSessions: [
        {
          id: 'mock_today_1',
          type: 'STRENGTH',
          local_date: todayStr,
          duration_seconds: 3120,
          template_name: '推类 · 胸肩三头训练',
          distance_km: 0,
          exercise_count: 4,
          working_sets: 15,
          volume_kg: 6840,
          exercise_names: ['平板杠铃卧推', '上斜哑铃卧推', '哑铃侧平举', '绳索下压'],
        },
      ],
      bodyParts: [
        { body_part: '胸', sets_count: 48, volume_kg: 32400 },
        { body_part: '背', sets_count: 52, volume_kg: 36800 },
        { body_part: '腿', sets_count: 42, volume_kg: 44100 },
        { body_part: '肩', sets_count: 38, volume_kg: 16200 },
      ],
      weights: [
        { local_date: addDays(todayStr, -14), weight: 89.8 },
        { local_date: addDays(todayStr, -7), weight: 90.2 },
        { local_date: todayStr, weight: 90.8 },
      ],
    },
    finance: {
      expenses: [
        { id: 'e1', name: '午饭 · 牛肉拌饭', price: 28, category: 'food', date: todayStr, note: '', createdAt: Date.now() - 7200000 },
        { id: 'e2', name: '冰美式', price: 13.9, category: 'drink', date: todayStr, note: '', createdAt: Date.now() - 14400000 },
        { id: 'e3', name: '超市买菜与牛奶', price: 64.5, category: 'groceries', date: addDays(todayStr, -1), note: '', createdAt: Date.now() - 86400000 },
      ],
      settings: { budget: 3500, theme: 'blue' },
    },
    todo: {
      items: [
        { id: 't1', text: '元旦打球确认', tag: 'inbox', done: false, pinned: true, dueDate: addDays(todayStr, 2), createdAt: Date.now() - 86400000 },
        { id: 't2', text: '整理双机开发同步代码', tag: 'work', done: false, pinned: false, dueDate: todayStr, createdAt: Date.now() - 50000000 },
        { id: 't3', text: '补充蛋白粉与燕麦', tag: 'buy', done: false, pinned: false, dueDate: '', createdAt: Date.now() - 30000000 },
      ],
    },
  };
}

// ---------- 统一聚合 ----------
async function buildDashboardSnapshot(config, options = {}) {
  const todayStr = toDateStr(new Date());
  const mondayStr = getMondayStr(todayStr);
  const monthPrefix = getMonthPrefix(todayStr);
  const rangeDays = options.range === '7d' ? 7 : options.range === '90d' ? 90 : 30;
  const rangeStartStr = addDays(todayStr, -(rangeDays - 1));

  let workoutRaw = null;
  let financeRaw = null;
  let todoRaw = null;

  if (config.dataMode !== 'mock') {
    [workoutRaw, financeRaw, todoRaw] = await Promise.all([
      queryWorkoutLive(config, todayStr, Boolean(options.forceRefresh)),
      Promise.resolve(readJsonCached(config.suishoujiStorePath)),
      Promise.resolve(readJsonCached(config.flashtodoStorePath)),
    ]);
  }

  const mockFallback =
    !workoutRaw || !financeRaw || !todoRaw ? generateMockRawData(todayStr) : null;

  const sources = {
    workout: workoutRaw ? 'live' : 'mock',
    finance: financeRaw ? 'live' : 'mock',
    todo: todoRaw ? 'live' : 'mock',
  };

  const wData = workoutRaw || mockFallback.workout;
  const fData = financeRaw || mockFallback.finance;
  const tData = todoRaw || mockFallback.todo;

  // ==================== 1. 健身（cangyue 今日训练 + 历史） ====================
  const allSessions = Array.isArray(wData.sessions) ? wData.sessions : [];
  const activeSessions = allSessions.filter((s) => s.type === 'STRENGTH' || s.type === 'AEROBIC');

  const workoutByDate = new Map();
  for (const s of activeSessions) {
    const d = s.local_date;
    if (!d) continue;
    const prev = workoutByDate.get(d) || { count: 0, seconds: 0, names: [] };
    prev.count += 1;
    prev.seconds += Number(s.duration_seconds) || 0;
    if (s.template_name) prev.names.push(s.template_name);
    workoutByDate.set(d, prev);
  }

  const todaySessions = (Array.isArray(wData.todaySessions) ? wData.todaySessions : []).map((s) => ({
    id: s.id,
    type: s.type,
    date: s.local_date,
    minutes: Math.max(1, Math.round((Number(s.duration_seconds) || 0) / 60)),
    templateName: s.template_name || (s.type === 'AEROBIC' ? '有氧训练' : '力量训练'),
    distanceKm: Number(s.distance_km) || 0,
    notes: s.notes || '',
    exercises: Array.isArray(s.exercises) ? s.exercises : [],
  }));

  const todayMinutes = todaySessions.reduce((acc, s) => acc + s.minutes, 0);
  const weekSessions = activeSessions.filter((s) => s.local_date >= mondayStr && s.local_date <= todayStr);
  const monthSessions = activeSessions.filter((s) => s.local_date.startsWith(monthPrefix));
  const weekMinutes = Math.round(weekSessions.reduce((acc, s) => acc + (Number(s.duration_seconds) || 0), 0) / 60);
  const monthMinutes = Math.round(monthSessions.reduce((acc, s) => acc + (Number(s.duration_seconds) || 0), 0) / 60);

  const recentSessions = (Array.isArray(wData.recentSessions) ? wData.recentSessions : []).map((s) => ({
    id: s.id,
    type: s.type,
    date: s.local_date,
    minutes: Math.max(1, Math.round((Number(s.duration_seconds) || 0) / 60)),
    templateName: s.template_name || (s.type === 'AEROBIC' ? '有氧训练' : '力量训练'),
    distanceKm: Number(s.distance_km) || 0,
    exerciseCount: Number(s.exercise_count) || 0,
    workingSets: Number(s.working_sets) || 0,
    volumeKg: Number(s.volume_kg) || 0,
    exercises: Array.isArray(s.exercise_names) ? s.exercise_names.slice(0, 6) : [],
  }));

  const lastSession = recentSessions[0] || null;
  const weights = Array.isArray(wData.weights) ? wData.weights : [];
  const latestWeight = weights.length > 0 ? weights[weights.length - 1].weight : null;
  const weightDelta =
    weights.length > 1
      ? Number((weights[weights.length - 1].weight - weights[0].weight).toFixed(2))
      : 0;

  // ==================== 2. 随手记（今日记账明细 + 本月汇总） ====================
  const rawExpenses = Array.isArray(fData.expenses) ? fData.expenses : [];
  const expenses = rawExpenses
    .filter((e) => e && e.date && Number.isFinite(Number(e.price)))
    .map((e) => {
      const catKey = FINANCE_CATEGORIES[e.category] ? e.category : 'other';
      const meta = FINANCE_CATEGORIES[catKey];
      return {
        id: String(e.id || ''),
        name: String(e.name || '未命名消费'),
        price: Number(e.price) || 0,
        category: catKey,
        categoryName: meta.name,
        emoji: meta.emoji,
        color: meta.color,
        date: String(e.date).slice(0, 10),
        note: String(e.note || ''),
        createdAt: Number(e.createdAt) || 0,
      };
    })
    .sort((a, b) => b.date.localeCompare(a.date) || b.createdAt - a.createdAt);

  const spendByDate = new Map();
  for (const e of expenses) {
    spendByDate.set(e.date, Number(((spendByDate.get(e.date) || 0) + e.price).toFixed(2)));
  }

  const todayExpenses = expenses.filter((e) => e.date === todayStr);
  const monthExpenses = expenses.filter((e) => e.date.startsWith(monthPrefix));
  const weekExpenses = expenses.filter((e) => e.date >= mondayStr && e.date <= todayStr);

  const todaySpent = Number(todayExpenses.reduce((s, e) => s + e.price, 0).toFixed(2));
  const monthSpent = Number(monthExpenses.reduce((s, e) => s + e.price, 0).toFixed(2));
  const weekSpent = Number(weekExpenses.reduce((s, e) => s + e.price, 0).toFixed(2));
  const dayOfMonth = Math.max(1, Number(todayStr.slice(8, 10)));
  const dailyAvgMonth = Number((monthSpent / dayOfMonth).toFixed(2));

  const catTotal = monthExpenses.reduce((s, e) => s + e.price, 0) || 1;
  const catMap = new Map();
  for (const e of monthExpenses) {
    const cur = catMap.get(e.category) || { id: e.category, amount: 0, count: 0 };
    cur.amount += e.price;
    cur.count += 1;
    catMap.set(e.category, cur);
  }
  const categories = Array.from(catMap.values())
    .map((c) => {
      const meta = FINANCE_CATEGORIES[c.id] || FINANCE_CATEGORIES.other;
      return {
        id: c.id,
        name: meta.name,
        emoji: meta.emoji,
        color: meta.color,
        amount: Number(c.amount.toFixed(2)),
        count: c.count,
        pct: Number(((c.amount / catTotal) * 100).toFixed(1)),
      };
    })
    .sort((a, b) => b.amount - a.amount);

  // ==================== 3. 念记 Todo（当前全部未完成 + 今日已完成） ====================
  const rawTodos = Array.isArray(tData.items) ? tData.items : [];
  const activeTodosAll = rawTodos.filter((i) => i && !i.deleted);
  const pendingRaw = activeTodosAll.filter((i) => !i.done);
  const completedRaw = activeTodosAll.filter((i) => Boolean(i.done));

  const todoDoneByDate = new Map();
  for (const item of completedRaw) {
    const dStr = tsToDateStr(item.doneAt || item.updatedAt || item.createdAt);
    if (dStr) {
      todoDoneByDate.set(dStr, (todoDoneByDate.get(dStr) || 0) + 1);
    }
  }

  const formatTodoItem = (i) => {
    const tagKey = TODO_TAGS[i.tag] ? i.tag : 'inbox';
    const tagMeta = TODO_TAGS[tagKey];
    return {
      id: String(i.id || ''),
      text: String(i.text || ''),
      note: String(i.note || ''),
      tag: tagKey,
      tagName: tagMeta.name,
      tagColor: tagMeta.color,
      tagEmoji: tagMeta.emoji,
      pinned: Boolean(i.pinned),
      done: Boolean(i.done),
      dueDate: String(i.dueDate || ''),
      isOverdue: Boolean(!i.done && i.dueDate && i.dueDate < todayStr),
      isDueToday: Boolean(!i.done && i.dueDate === todayStr),
    };
  };

  const pendingItems = [...pendingRaw]
    .sort((a, b) => {
      const aOver = a.dueDate && a.dueDate < todayStr ? 1 : 0;
      const bOver = b.dueDate && b.dueDate < todayStr ? 1 : 0;
      if (aOver !== bOver) return bOver - aOver;
      const aToday = a.dueDate === todayStr ? 1 : 0;
      const bToday = b.dueDate === todayStr ? 1 : 0;
      if (aToday !== bToday) return bToday - aToday;
      if (Boolean(a.pinned) !== Boolean(b.pinned)) return a.pinned ? -1 : 1;
      return (Number(b.updatedAt || b.createdAt) || 0) - (Number(a.updatedAt || a.createdAt) || 0);
    })
    .map(formatTodoItem);

  const todayCompletedItems = completedRaw
    .filter((i) => tsToDateStr(i.doneAt || i.updatedAt) === todayStr)
    .map(formatTodoItem);

  const overdueCount = pendingItems.filter((i) => i.isOverdue).length;
  const dueTodayCount = pendingItems.filter((i) => i.isDueToday).length;
  const pinnedCount = pendingItems.filter((i) => i.pinned).length;

  let weekDoneCount = 0;
  for (let d = mondayStr; d <= todayStr; d = addDays(d, 1)) {
    weekDoneCount += todoDoneByDate.get(d) || 0;
  }

  const tagBreakdown = Object.entries(TODO_TAGS)
    .map(([id, meta]) => {
      const total = activeTodosAll.filter((i) => (i.tag || 'inbox') === id).length;
      const open = pendingRaw.filter((i) => (i.tag || 'inbox') === id).length;
      return { id, name: meta.name, emoji: meta.emoji, color: meta.color, total, open };
    })
    .filter((t) => t.total > 0);

  // ==================== 4. 趋势序列与打卡日历 ====================
  const trendSeries = [];
  for (let i = rangeDays - 1; i >= 0; i--) {
    const d = addDays(todayStr, -i);
    const wInfo = workoutByDate.get(d);
    trendSeries.push({
      date: d,
      label: d.slice(5),
      spent: Number((spendByDate.get(d) || 0).toFixed(2)),
      workoutMinutes: wInfo ? Math.round(wInfo.seconds / 60) : 0,
      workoutCount: wInfo ? wInfo.count : 0,
      todosDone: todoDoneByDate.get(d) || 0,
    });
  }

  const heatmapDays = [];
  let activeDaysYear = 0;
  for (let i = 363; i >= 0; i--) {
    const d = addDays(todayStr, -i);
    const wInfo = workoutByDate.get(d);
    const spent = spendByDate.get(d) || 0;
    const tDone = todoDoneByDate.get(d) || 0;

    let level = 0;
    if (wInfo && wInfo.count > 0) level += 2;
    if (tDone > 0) level += 1;
    if (spendByDate.has(d)) level += 1;
    level = Math.min(4, level);
    if (level > 0) activeDaysYear += 1;

    heatmapDays.push({
      date: d,
      level,
      workoutCount: wInfo ? wInfo.count : 0,
      workoutMinutes: wInfo ? Math.round(wInfo.seconds / 60) : 0,
      workoutSummary: wInfo && wInfo.names.length > 0 ? wInfo.names[0] : wInfo ? '训练打卡' : '',
      spent: Number(spent.toFixed(2)),
      todosDone: tDone,
    });
  }

  return {
    generatedAt: new Date().toISOString(),
    today: todayStr,
    range: `${rangeDays}d`,
    sources,
    isAnyMock: sources.workout === 'mock' || sources.finance === 'mock' || sources.todo === 'mock',
    links: {
      workout: config.workoutAppUrl,
      finance: config.financeAppUrl,
      todo: config.todoAppUrl,
      couple: 'https://us.gtworkout.top',
    },
    couple: readCoupleSummary(),
    workout: {
      user: wData.user || { normalized_username: TARGET_USERNAME, display_name: '香布布' },
      todaySessions,
      todayMinutes,
      weekSessions: weekSessions.length,
      weekMinutes,
      monthSessions: monthSessions.length,
      monthMinutes,
      lastSession,
      latestWeight,
      weightDelta,
      weights,
      bodyParts: Array.isArray(wData.bodyParts) ? wData.bodyParts : [],
      recentSessions,
    },
    finance: {
      monthPrefix,
      todaySpent,
      todayCount: todayExpenses.length,
      todayExpenses,
      weekSpent,
      monthSpent,
      monthCount: monthExpenses.length,
      dailyAvgMonth,
      categories,
      recentExpenses: expenses.slice(0, 20),
    },
    todo: {
      pendingCount: pendingItems.length,
      completedCount: completedRaw.length,
      overdueCount,
      dueTodayCount,
      pinnedCount,
      todayDoneCount: todayCompletedItems.length,
      weekDoneCount,
      pendingItems,
      todayCompletedItems,
      tags: tagBreakdown,
    },
    trends: trendSeries,
    heatmap: {
      activeDaysYear,
      days: heatmapDays,
    },
  };
}

function readCoupleSummary() {
  try {
    const p = process.env.US_SPACE_STORE || '/var/www/us-space/data/store.json';
    if (!fs.existsSync(p)) return null;
    const raw = JSON.parse(fs.readFileSync(p, 'utf8'));
    const meta = raw.meta || {};
    const todayStr = toDateStr(new Date());
    const [ty, tm, td] = todayStr.split('-').map(Number);
    const todayMs = Date.UTC(ty, tm - 1, td);
    let togetherDays = null;
    if (meta.togetherSince && /^\d{4}-\d{2}-\d{2}$/.test(meta.togetherSince)) {
      const [sy, sm, sd] = meta.togetherSince.split('-').map(Number);
      togetherDays = Math.max(1, Math.round((todayMs - Date.UTC(sy, sm - 1, sd)) / 86400000) + 1);
    }
    let nextMeetup = null;
    if (meta.nextMeetupDate && meta.nextMeetupDate >= todayStr) {
      const [my, mm, md] = meta.nextMeetupDate.split('-').map(Number);
      nextMeetup = { date: meta.nextMeetupDate, city: meta.nextMeetupCity || '', daysLeft: Math.round((Date.UTC(my, mm - 1, md) - todayMs) / 86400000) };
    }
    return {
      spaceName: meta.spaceName || '朝夕',
      togetherDays,
      nextMeetup,
      url: 'https://us.gtworkout.top',
    };
  } catch (_) {
    return null;
  }
}

module.exports = {
  FINANCE_CATEGORIES,
  TODO_TAGS,
  TARGET_USERNAME,
  toDateStr,
  addDays,
  getMondayStr,
  buildDashboardSnapshot,
  readCoupleSummary,
};
