/**
 * Aura Sanctuary — 三路只读数据适配器与统一聚合引擎
 *
 * 设计红线：
 *  1. 对 PostgreSQL 强制在同一会话开启 `SET default_transaction_read_only = on;`
 *  2. 对随手记 / 念记 store.json 仅使用 fs.readFileSync / statSync 只读访问，按 mtimeMs 缓存
 *  3. 当本地电脑开发不存在服务器数据路径或 Docker 容器时，自动无感回退至高仿真 Mock 数据集
 */
'use strict';

const fs = require('node:fs');
const { execFile } = require('node:child_process');

// 随手记完整分类元数据（与 suishouji/parser.js 保持 100% 一致）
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

// 念记 Flash-Todo 标签元数据
const TODO_TAGS = {
  inbox: { name: '收集箱', color: '#60A5FA', emoji: '📥' },
  todo: { name: '待办', color: '#38BDF8', emoji: '☑️' },
  work: { name: '工作', color: '#818CF8', emoji: '💼' },
  idea: { name: '灵感', color: '#FBBF24', emoji: '💡' },
  buy: { name: '清单', color: '#34D399', emoji: '🛒' },
  life: { name: '生活', color: '#F472B6', emoji: '🌿' },
};

// ---------- 日期工具 ----------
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
  const day = dt.getDay(); // 0 Sun .. 6 Sat
  const diff = day === 0 ? -6 : 1 - day;
  dt.setDate(dt.getDate() + diff);
  return toDateStr(dt);
}

function getMonthPrefix(dateStr) {
  return dateStr.slice(0, 7);
}

function getPrevMonthPrefix(dateStr) {
  const [y, m] = dateStr.split('-').map(Number);
  const dt = new Date(y, m - 2, 1);
  return `${dt.getFullYear()}-${pad2(dt.getMonth() + 1)}`;
}

function tsToDateStr(ts) {
  if (!ts || !Number.isFinite(Number(ts))) return '';
  return toDateStr(new Date(Number(ts)));
}

// ---------- 缓存容器 ----------
const jsonFileCache = new Map(); // path -> { mtimeMs, data }
const workoutCache = new Map();  // username -> { fetchedAt, data }
const WORKOUT_TTL_MS = 60 * 1000;

function readJsonCached(filePath) {
  try {
    const st = fs.statSync(filePath);
    const cached = jsonFileCache.get(filePath);
    if (cached && cached.mtimeMs === st.mtimeMs) {
      return cached.data;
    }
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw);
    jsonFileCache.set(filePath, { mtimeMs: st.mtimeMs, data: parsed });
    return parsed;
  } catch (_) {
    return null;
  }
}

// ---------- 1. Workout PostgreSQL 只读查询 ----------
function buildWorkoutReadOnlySql(safeUser) {
  // safeUser 已经过严格正则校验 /^[a-z0-9_]{3,32}$/
  return `
SET default_transaction_read_only = on;
WITH users_cte AS (
  SELECT id, normalized_username, COALESCE(NULLIF(display_name, ''), normalized_username) AS display_name, avatar
  FROM public.app_user
  WHERE status = 'ACTIVE'
  ORDER BY CASE WHEN normalized_username = '${safeUser}' THEN 0 ELSE 1 END, created_at ASC
),
target_u AS (
  SELECT id, normalized_username, display_name, avatar
  FROM users_cte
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
recent_18 AS (
  SELECT
    s.id,
    s.type,
    s.local_date::text AS local_date,
    s.duration_seconds,
    COALESCE(s.template_name, '') AS template_name,
    COALESCE(s.diet, '') AS diet,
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
  GROUP BY s.id, s.type, s.local_date, s.duration_seconds, s.template_name, s.diet, s.distance_km, s.occurred_at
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
),
moods_14 AS (
  SELECT
    m.local_date::text AS local_date,
    u.normalized_username AS username,
    COALESCE(NULLIF(u.display_name, ''), u.normalized_username) AS display_name,
    m.mood_emoji,
    COALESCE(m.mood_text, '') AS mood_text
  FROM public.couple_daily_mood m
  JOIN public.app_user u ON u.id = m.user_id
  ORDER BY m.local_date DESC, m.updated_at DESC
  LIMIT 14
)
SELECT json_build_object(
  'users', COALESCE((SELECT json_agg(row_to_json(users_cte)) FROM users_cte), '[]'::json),
  'targetUser', (SELECT row_to_json(target_u) FROM target_u),
  'sessions', COALESCE((SELECT json_agg(row_to_json(sessions_370)) FROM sessions_370), '[]'::json),
  'recentSessions', COALESCE((SELECT json_agg(row_to_json(recent_18)) FROM recent_18), '[]'::json),
  'bodyParts', COALESCE((SELECT json_agg(row_to_json(body_parts_90)) FROM body_parts_90), '[]'::json),
  'weights', COALESCE((SELECT json_agg(row_to_json(weights_30)) FROM weights_30), '[]'::json),
  'moods', COALESCE((SELECT json_agg(row_to_json(moods_14)) FROM moods_14), '[]'::json)
)::text;
`;
}

function queryWorkoutLive(config, requestedUser, forceRefresh = false) {
  const safeUser = /^[a-z0-9_]{3,32}$/.test(String(requestedUser || ''))
    ? String(requestedUser)
    : config.workoutPrimaryUser;

  const cached = workoutCache.get(safeUser);
  const now = Date.now();
  if (!forceRefresh && cached && now - cached.fetchedAt < WORKOUT_TTL_MS) {
    return Promise.resolve(cached.data);
  }

  const sql = buildWorkoutReadOnlySql(safeUser);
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
          resolve(cached ? cached.data : null);
          return;
        }
        const lines = String(stdout || '')
          .trim()
          .split('\n')
          .map((l) => l.trim())
          .filter((l) => l.startsWith('{'));
        const jsonLine = lines[lines.length - 1];
        if (!jsonLine) {
          resolve(cached ? cached.data : null);
          return;
        }
        try {
          const parsed = JSON.parse(jsonLine);
          workoutCache.set(safeUser, { fetchedAt: Date.now(), data: parsed });
          resolve(parsed);
        } catch (_) {
          resolve(cached ? cached.data : null);
        }
      }
    );
  });
}

// ---------- 本地开发高仿真 Mock 数据生成器（双机协同无服务端依赖时自动激活） ----------
function generateMockRawData(todayStr, requestedUser = 'cangyue') {
  // 确定性伪随机，保证刷新不乱跳
  let seed = 4526;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };

  const templates = [
    { name: '推类 · 胸肩三头强化', type: 'STRENGTH', part: '胸', ex: ['平板杠铃卧推', '上斜哑铃卧推', '绳索夹胸', '哑铃侧平举'] },
    { name: '拉类 · 背部宽度与厚度', type: 'STRENGTH', part: '背', ex: ['引体向上', '高位下拉', '杠铃划船', '面拉'] },
    { name: '下肢 · 深蹲与后链力量', type: 'STRENGTH', part: '腿', ex: ['杠铃深蹲', '罗马尼亚硬拉', '腿举', '坐姿腿弯举'] },
    { name: '肩臂 · 三角肌雕刻', type: 'STRENGTH', part: '肩', ex: ['坐姿哑铃推举', '绳索侧平举', '杠铃弯举', '绳索下压'] },
    { name: '有氧 · 5km 节奏跑', type: 'AEROBIC', part: '有氧', ex: ['户外节奏跑'] },
  ];

  const sessions = [];
  const recentSessions = [];
  for (let i = 180; i >= 0; i--) {
    const d = addDays(todayStr, -i);
    const r = rand();
    if (r < 0.52) {
      const tpl = templates[Math.floor(rand() * templates.length)];
      const isAero = tpl.type === 'AEROBIC';
      const dur = isAero ? 1900 + Math.floor(rand() * 800) : 3200 + Math.floor(rand() * 1800);
      const vol = isAero ? 0 : Math.round(6800 + rand() * 5400);
      const dist = isAero ? Number((4.2 + rand() * 2.6).toFixed(2)) : 0;
      const item = {
        id: `mock_w_${i}`,
        type: tpl.type,
        local_date: d,
        duration_seconds: dur,
        template_name: tpl.name,
        notes: '',
        diet: rand() > 0.35 ? 'CLEAN' : '',
        distance_km: dist,
        exercise_count: tpl.ex.length,
        working_sets: isAero ? 1 : 14 + Math.floor(rand() * 6),
        volume_kg: vol,
        exercise_names: tpl.ex,
      };
      sessions.push(item);
      if (recentSessions.length < 16) recentSessions.push(item);
    } else if (r < 0.78) {
      sessions.push({
        id: `mock_rest_${i}`,
        type: 'REST',
        local_date: d,
        duration_seconds: 0,
        template_name: '主动恢复日',
        notes: '',
        diet: '',
        distance_km: 0,
      });
    }
  }
  sessions.sort((a, b) => b.local_date.localeCompare(a.local_date));
  recentSessions.sort((a, b) => b.local_date.localeCompare(a.local_date));

  const weights = [];
  let w = 73.6;
  for (let i = 24; i >= 0; i--) {
    w = Number((w - 0.05 + (rand() - 0.48) * 0.25).toFixed(2));
    weights.push({ local_date: addDays(todayStr, -i * 3), weight: w });
  }

  const expenses = [];
  const sampleItems = [
    ['牛肉滑蛋饭', 28, 'food'],
    ['瑞幸冰美式', 13.9, 'drink'],
    ['山姆生鲜采购', 168, 'groceries'],
    ['地铁通勤', 8, 'transport'],
    ['蛋白粉补剂', 259, 'sports'],
    ['云服务器与域名续费', 89, 'digital'],
    ['周末双人晚餐', 146, 'food'],
    ['日用纸品补货', 42.5, 'daily'],
    ['电影票两张', 78, 'fun'],
  ];
  for (let i = 65; i >= 0; i--) {
    const d = addDays(todayStr, -i);
    const cnt = Math.floor(rand() * 3);
    for (let k = 0; k < cnt; k++) {
      const pick = sampleItems[Math.floor(rand() * sampleItems.length)];
      const jitter = Number((pick[1] * (0.85 + rand() * 0.3)).toFixed(1));
      expenses.push({
        id: `mock_e_${i}_${k}`,
        name: pick[0],
        price: jitter,
        category: pick[2],
        date: d,
        note: '',
        createdAt: Date.now() - i * 86400000,
      });
    }
  }

  const nowMs = Date.now();
  const todos = [
    { id: 't1', text: '核对本月生活仪表盘预算与订阅账单', tag: 'life', done: false, pinned: true, dueDate: todayStr, createdAt: nowMs - 86400000 },
    { id: 't2', text: '下肢训练日：深蹲冲击 110kg × 5 组', tag: 'todo', done: false, pinned: true, dueDate: todayStr, createdAt: nowMs - 172800000 },
    { id: 't3', text: '整理双机 Git 开发同步脚本与备份检查', tag: 'work', done: false, pinned: false, dueDate: addDays(todayStr, -1), createdAt: nowMs - 250000000 },
    { id: 't4', text: '采购鸡胸肉、蓝莓与无糖酸奶', tag: 'buy', done: false, pinned: false, dueDate: addDays(todayStr, 1), createdAt: nowMs - 60000000 },
    { id: 't5', text: '记录新版训练周期递减组灵感', tag: 'idea', done: false, pinned: false, dueDate: '', createdAt: nowMs - 40000000 },
  ];
  for (let i = 0; i < 24; i++) {
    const doneDayOffset = Math.floor(rand() * 25);
    const doneTs = nowMs - doneDayOffset * 86400000;
    todos.push({
      id: `td_${i}`,
      text: `已完成事项 #${i + 1}`,
      tag: ['inbox', 'work', 'idea', 'buy'][i % 4],
      done: true,
      pinned: false,
      dueDate: addDays(todayStr, -doneDayOffset),
      createdAt: doneTs - 36000000,
      updatedAt: doneTs,
      doneAt: doneTs,
      deleted: false,
    });
  }

  return {
    workout: {
      users: [
        { id: 'u1', normalized_username: 'cangyue', display_name: '香布布', avatar: null },
        { id: 'u2', normalized_username: 'wky0610', display_name: '笨一二', avatar: null },
      ],
      targetUser: requestedUser === 'wky0610'
        ? { id: 'u2', normalized_username: 'wky0610', display_name: '笨一二' }
        : { id: 'u1', normalized_username: 'cangyue', display_name: '香布布' },
      sessions,
      recentSessions: recentSessions.slice(0, 15),
      bodyParts: [
        { body_part: '胸', sets_count: 58, volume_kg: 38200 },
        { body_part: '背', sets_count: 64, volume_kg: 42900 },
        { body_part: '腿', sets_count: 52, volume_kg: 51400 },
        { body_part: '肩', sets_count: 46, volume_kg: 21800 },
        { body_part: '手臂', sets_count: 34, volume_kg: 14600 },
      ],
      weights,
      moods: [
        { local_date: todayStr, username: 'cangyue', display_name: '香布布', mood_emoji: '⚡', mood_text: '状态在线，训练泵感拉满' },
        { local_date: addDays(todayStr, -1), username: 'wky0610', display_name: '笨一二', mood_emoji: '🌿', mood_text: '早睡早起节奏很舒服' },
      ],
    },
    finance: {
      expenses,
      settings: { budget: 3500, theme: 'blue' },
    },
    todo: {
      items: todos,
    },
  };
}

// ---------- 统一聚合与指标计算 ----------
async function buildDashboardSnapshot(config, options = {}) {
  const todayStr = toDateStr(new Date());
  const mondayStr = getMondayStr(todayStr);
  const monthPrefix = getMonthPrefix(todayStr);
  const prevMonthPrefix = getPrevMonthPrefix(todayStr);
  const rangeDays = options.range === '7d' ? 7 : options.range === '90d' ? 90 : 30;
  const rangeStartStr = addDays(todayStr, -(rangeDays - 1));
  const requestedUser = options.user || config.workoutPrimaryUser || 'cangyue';

  let workoutRaw = null;
  let financeRaw = null;
  let todoRaw = null;

  if (config.dataMode !== 'mock') {
    [workoutRaw, financeRaw, todoRaw] = await Promise.all([
      queryWorkoutLive(config, requestedUser, Boolean(options.forceRefresh)),
      Promise.resolve(readJsonCached(config.suishoujiStorePath)),
      Promise.resolve(readJsonCached(config.flashtodoStorePath)),
    ]);
  }

  const mockFallback = (!workoutRaw || !financeRaw || !todoRaw)
    ? generateMockRawData(todayStr, requestedUser)
    : null;

  const sources = {
    workout: workoutRaw ? 'live' : 'mock',
    finance: financeRaw ? 'live' : 'mock',
    todo: todoRaw ? 'live' : 'mock',
  };

  const wData = workoutRaw || mockFallback.workout;
  const fData = financeRaw || mockFallback.finance;
  const tData = todoRaw || mockFallback.todo;

  // ==================== 1. 健身聚合 ====================
  const allSessions = Array.isArray(wData.sessions) ? wData.sessions : [];
  const activeSessions = allSessions.filter((s) => s.type === 'STRENGTH' || s.type === 'AEROBIC');
  const workoutByDate = new Map();
  for (const s of activeSessions) {
    const d = s.local_date;
    if (!d) continue;
    const prev = workoutByDate.get(d) || { count: 0, seconds: 0, types: new Set(), names: [] };
    prev.count += 1;
    prev.seconds += Number(s.duration_seconds) || 0;
    prev.types.add(s.type);
    if (s.template_name) prev.names.push(s.template_name);
    workoutByDate.set(d, prev);
  }

  const weekSessions = activeSessions.filter((s) => s.local_date >= mondayStr && s.local_date <= todayStr);
  const monthSessions = activeSessions.filter((s) => s.local_date.startsWith(monthPrefix));
  const rangeSessions = activeSessions.filter((s) => s.local_date >= rangeStartStr && s.local_date <= todayStr);

  const weekMinutes = Math.round(weekSessions.reduce((acc, s) => acc + (Number(s.duration_seconds) || 0), 0) / 60);
  const monthMinutes = Math.round(monthSessions.reduce((acc, s) => acc + (Number(s.duration_seconds) || 0), 0) / 60);
  const strengthMonth = monthSessions.filter((s) => s.type === 'STRENGTH').length;
  const aerobicMonth = monthSessions.filter((s) => s.type === 'AEROBIC').length;
  const distanceMonthKm = Number(
    monthSessions.reduce((acc, s) => acc + (Number(s.distance_km) || 0), 0).toFixed(1)
  );

  // 计算连续训练周/活跃间隔与最近一次训练距今
  const sortedWorkoutDates = Array.from(workoutByDate.keys()).sort((a, b) => b.localeCompare(a));
  const lastWorkoutDate = sortedWorkoutDates[0] || null;
  let daysSinceLastWorkout = null;
  if (lastWorkoutDate) {
    const [y1, m1, d1] = todayStr.split('-').map(Number);
    const [y2, m2, d2] = lastWorkoutDate.split('-').map(Number);
    daysSinceLastWorkout = Math.max(
      0,
      Math.round((new Date(y1, m1 - 1, d1) - new Date(y2, m2 - 1, d2)) / 86400000)
    );
  }

  const weeklyGoal = Math.max(1, Number(config.workoutWeeklyGoal) || 4);
  const distinctWeekWorkoutDays = new Set(weekSessions.map((s) => s.local_date)).size;
  const workoutRingPct = Math.min(100, Math.round((weekSessions.length / weeklyGoal) * 100));

  const weights = Array.isArray(wData.weights) ? wData.weights : [];
  const latestWeight = weights.length > 0 ? weights[weights.length - 1] : null;
  const firstWeight = weights.length > 1 ? weights[0] : null;
  const weightDelta = latestWeight && firstWeight
    ? Number((latestWeight.weight - firstWeight.weight).toFixed(2))
    : 0;

  // ==================== 2. 财务聚合 ====================
  const rawExpenses = Array.isArray(fData.expenses) ? fData.expenses : [];
  const expenses = rawExpenses
    .filter((e) => e && e.date && Number.isFinite(Number(e.price)))
    .map((e) => ({
      id: String(e.id || ''),
      name: String(e.name || '未命名消费'),
      price: Number(e.price) || 0,
      category: String(e.category || 'other'),
      date: String(e.date).slice(0, 10),
      note: String(e.note || ''),
      createdAt: Number(e.createdAt) || 0,
    }))
    .sort((a, b) => b.date.localeCompare(a.date) || b.createdAt - a.createdAt);

  const spendByDate = new Map();
  for (const e of expenses) {
    spendByDate.set(e.date, Number(((spendByDate.get(e.date) || 0) + e.price).toFixed(2)));
  }

  const monthExpenses = expenses.filter((e) => e.date.startsWith(monthPrefix));
  const prevMonthExpenses = expenses.filter((e) => e.date.startsWith(prevMonthPrefix));
  const weekExpenses = expenses.filter((e) => e.date >= mondayStr && e.date <= todayStr);

  const monthSpent = Number(monthExpenses.reduce((s, e) => s + e.price, 0).toFixed(2));
  const prevMonthSpent = Number(prevMonthExpenses.reduce((s, e) => s + e.price, 0).toFixed(2));
  const weekSpent = Number(weekExpenses.reduce((s, e) => s + e.price, 0).toFixed(2));
  const todaySpent = Number((spendByDate.get(todayStr) || 0).toFixed(2));

  const dayOfMonth = Math.max(1, Number(todayStr.slice(8, 10)));
  const dailyAvgMonth = Number((monthSpent / dayOfMonth).toFixed(2));

  const configuredBudget = Number(fData?.settings?.budget) || 0;
  const effectiveBudget = configuredBudget > 0 ? configuredBudget : (Number(config.defaultMonthlyBudget) || 3500);
  const hasExplicitBudget = configuredBudget > 0;
  const budgetUsedPct = effectiveBudget > 0 ? Math.round((monthSpent / effectiveBudget) * 100) : 0;
  // 财务健康环：预算控制在合理进度内越高分
  const expectedMonthPct = Math.round((dayOfMonth / 30) * 100);
  const financeHealthPct = budgetUsedPct <= 100
    ? Math.max(25, Math.min(100, Math.round(100 - Math.max(0, budgetUsedPct - expectedMonthPct) * 0.8)))
    : Math.max(10, 100 - (budgetUsedPct - 100));

  const momDeltaPct = prevMonthSpent > 0
    ? Number((((monthSpent - prevMonthSpent) / prevMonthSpent) * 100).toFixed(1))
    : null;

  // 分类分布（按当前选定 range 或本月，这里提供本月 + 选定周期）
  const rangeExpenses = expenses.filter((e) => e.date >= rangeStartStr && e.date <= todayStr);
  const catTargetList = monthExpenses.length > 0 ? monthExpenses : rangeExpenses;
  const catTotal = catTargetList.reduce((s, e) => s + e.price, 0) || 1;
  const catMap = new Map();
  for (const e of catTargetList) {
    const key = FINANCE_CATEGORIES[e.category] ? e.category : 'other';
    const cur = catMap.get(key) || { id: key, amount: 0, count: 0 };
    cur.amount += e.price;
    cur.count += 1;
    catMap.set(key, cur);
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

  // ==================== 3. 待办聚合 ====================
  const rawTodos = Array.isArray(tData.items) ? tData.items : [];
  const activeTodosAll = rawTodos.filter((i) => i && !i.deleted);
  const pendingTodos = activeTodosAll.filter((i) => !i.done);
  const completedTodos = activeTodosAll.filter((i) => Boolean(i.done));

  const todoDoneByDate = new Map();
  for (const item of completedTodos) {
    const dStr = tsToDateStr(item.doneAt || item.updatedAt || item.createdAt);
    if (dStr) {
      todoDoneByDate.set(dStr, (todoDoneByDate.get(dStr) || 0) + 1);
    }
  }

  const overdueTodos = pendingTodos.filter((i) => i.dueDate && i.dueDate < todayStr);
  const dueTodayTodos = pendingTodos.filter((i) => i.dueDate === todayStr);
  const pinnedTodos = pendingTodos.filter((i) => Boolean(i.pinned));

  // 今日焦点队列（去重排序：逾期 -> 今日到期 -> 置顶 -> 最新未完成）
  const focusQueue = [...pendingTodos]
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
    .slice(0, 10)
    .map((i) => {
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
        dueDate: String(i.dueDate || ''),
        isOverdue: Boolean(i.dueDate && i.dueDate < todayStr),
        isDueToday: i.dueDate === todayStr,
      };
    });

  let weekDoneCount = 0;
  for (let d = mondayStr; d <= todayStr; d = addDays(d, 1)) {
    weekDoneCount += todoDoneByDate.get(d) || 0;
  }
  const todayDoneCount = todoDoneByDate.get(todayStr) || 0;
  const overallCompletionPct = activeTodosAll.length > 0
    ? Math.round((completedTodos.length / activeTodosAll.length) * 100)
    : 100;

  // 专注环百分比：结合整体完成率 + 无逾期奖励
  const overduePenalty = Math.min(35, overdueTodos.length * 10);
  const todoRingPct = Math.max(15, Math.min(100, overallCompletionPct - overduePenalty + (todayDoneCount > 0 ? 10 : 0)));

  const tagBreakdown = Object.entries(TODO_TAGS)
    .map(([id, meta]) => {
      const total = activeTodosAll.filter((i) => (i.tag || 'inbox') === id).length;
      const open = pendingTodos.filter((i) => (i.tag || 'inbox') === id).length;
      return { id, name: meta.name, emoji: meta.emoji, color: meta.color, total, open };
    })
    .filter((t) => t.total > 0);

  // ==================== 4. 近 N 天双轨趋势序列 ====================
  const dailyBudgetThreshold = effectiveBudget / 30;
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

  // ==================== 5. 365 天三域合一「生活脉搏热力图」 ====================
  const heatmapDays = [];
  let activePulseDays = 0;
  let currentStreak = 0;
  let bestStreak = 0;
  let runningStreak = 0;

  for (let i = 363; i >= 0; i--) {
    const d = addDays(todayStr, -i);
    const wInfo = workoutByDate.get(d);
    const spent = spendByDate.get(d) || 0;
    const tDone = todoDoneByDate.get(d) || 0;
    const hasExpenseRecord = spendByDate.has(d);

    let pts = 0;
    if (wInfo && wInfo.count > 0) pts += 2;
    if (tDone > 0) pts += 1;
    if (hasExpenseRecord && spent <= dailyBudgetThreshold * 1.35) pts += 1;

    const level = Math.min(4, pts);
    if (level > 0) {
      activePulseDays += 1;
      runningStreak += 1;
      if (runningStreak > bestStreak) bestStreak = runningStreak;
    } else {
      runningStreak = 0;
    }

    heatmapDays.push({
      date: d,
      level,
      workoutCount: wInfo ? wInfo.count : 0,
      workoutMinutes: wInfo ? Math.round(wInfo.seconds / 60) : 0,
      workoutSummary: wInfo && wInfo.names.length > 0 ? wInfo.names[0] : (wInfo ? '训练打卡' : ''),
      spent: Number(spent.toFixed(2)),
      todosDone: tDone,
    });
  }

  // 计算截至今天/昨天的连续活跃天数
  for (let idx = heatmapDays.length - 1; idx >= 0; idx--) {
    if (heatmapDays[idx].level > 0) {
      currentStreak += 1;
    } else if (idx === heatmapDays.length - 1) {
      // 今天还没结束，若昨天活跃仍延续连胜
      continue;
    } else {
      break;
    }
  }

  // 综合生活脉搏总分 (0 - 100)
  const pulseScore = Math.round(
    workoutRingPct * 0.40 + financeHealthPct * 0.30 + todoRingPct * 0.30
  );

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
    },
    pulse: {
      score: pulseScore,
      rings: {
        workout: workoutRingPct,
        finance: financeHealthPct,
        todo: todoRingPct,
      },
      activeDaysYear: activePulseDays,
      currentStreak,
      bestStreak,
    },
    workout: {
      users: Array.isArray(wData.users) ? wData.users : [],
      currentUser: wData.targetUser || { normalized_username: requestedUser, display_name: requestedUser },
      weeklyGoal,
      weekSessions: weekSessions.length,
      weekDistinctDays: distinctWeekWorkoutDays,
      weekMinutes,
      monthSessions: monthSessions.length,
      monthMinutes,
      strengthMonth,
      aerobicMonth,
      distanceMonthKm,
      rangeSessionsCount: rangeSessions.length,
      lastWorkoutDate,
      daysSinceLastWorkout,
      latestWeight: latestWeight ? latestWeight.weight : null,
      weightDelta,
      weights,
      bodyParts: Array.isArray(wData.bodyParts) ? wData.bodyParts : [],
      recentSessions: (Array.isArray(wData.recentSessions) ? wData.recentSessions : []).map((s) => ({
        id: s.id,
        type: s.type,
        date: s.local_date,
        minutes: Math.max(1, Math.round((Number(s.duration_seconds) || 0) / 60)),
        templateName: s.template_name || (s.type === 'AEROBIC' ? '有氧训练' : '力量训练'),
        diet: s.diet || '',
        distanceKm: Number(s.distance_km) || 0,
        exerciseCount: Number(s.exercise_count) || 0,
        workingSets: Number(s.working_sets) || 0,
        volumeKg: Number(s.volume_kg) || 0,
        exercises: Array.isArray(s.exercise_names) ? s.exercise_names.slice(0, 5) : [],
      })),
      moods: Array.isArray(wData.moods) ? wData.moods.slice(0, 8) : [],
    },
    finance: {
      monthPrefix,
      monthSpent,
      prevMonthSpent,
      momDeltaPct,
      weekSpent,
      todaySpent,
      dailyAvgMonth,
      monthCount: monthExpenses.length,
      budget: effectiveBudget,
      hasExplicitBudget,
      budgetUsedPct,
      categories,
      recentExpenses: expenses.slice(0, 15).map((e) => {
        const meta = FINANCE_CATEGORIES[e.category] || FINANCE_CATEGORIES.other;
        return {
          ...e,
          categoryName: meta.name,
          emoji: meta.emoji,
          color: meta.color,
        };
      }),
    },
    todo: {
      totalActive: activeTodosAll.length,
      pendingCount: pendingTodos.length,
      completedCount: completedTodos.length,
      overallCompletionPct,
      overdueCount: overdueTodos.length,
      dueTodayCount: dueTodayTodos.length,
      pinnedCount: pinnedTodos.length,
      weekDoneCount,
      todayDoneCount,
      focusQueue,
      tags: tagBreakdown,
    },
    trends: trendSeries,
    heatmap: heatmapDays,
  };
}

module.exports = {
  FINANCE_CATEGORIES,
  TODO_TAGS,
  toDateStr,
  addDays,
  getMondayStr,
  buildDashboardSnapshot,
};
