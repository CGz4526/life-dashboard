/**
 * Aura Sanctuary · 个人生活总控台 (home.gtworkout.top)
 * 零依赖 Node.js 18+ 服务端：
 *  1. 托管模块化前端静态资源与 PWA Service Worker
 *  2. HMAC 无状态访问密码锁（支持 HttpOnly Cookie + Bearer Token，重启不掉线）
 *  3. 三路只读数据聚合 API（健身 PostgreSQL + 随手记 JSON + 念记 JSON + 本地自动 Mock）
 *  4. AI 每周/每月自动复盘引擎（智谱 BigModel / OpenAI 兼容接口 + 本地结构化兜底）
 *  5. 原生 PWA WebPush 消息推送（RFC 8291 VAPID 加密，零第三方依赖）
 */
'use strict';

const http = require('node:http');
const https = require('node:https');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');

const { generateVapidKeys, sendWebPush } = require('./webpush');
const { toDateStr, getMondayStr, buildDashboardSnapshot } = require('./adapters');

const ROOT = __dirname;
loadEnvFile(path.join(ROOT, '.env'));

const PORT = Number(process.env.PORT || 3003);
const HOST = process.env.HOST || '127.0.0.1';
const APP_PASSWORD = String(process.env.APP_PASSWORD || '').trim();
const TOKEN_SECRET =
  String(process.env.TOKEN_SECRET || '').trim() ||
  crypto
    .createHash('sha256')
    .update(`aura-dashboard:${APP_PASSWORD || 'local-dev'}`)
    .digest('hex');

const CONFIG = {
  dataMode: String(process.env.DATA_MODE || 'auto').trim().toLowerCase(),
  workoutDbContainer: String(process.env.WORKOUT_DB_CONTAINER || 'workout-prod-db-1').trim(),
  workoutDbUser: String(process.env.WORKOUT_DB_USER || 'workout').trim(),
  workoutDbName: String(process.env.WORKOUT_DB_NAME || 'workout').trim(),
  workoutPrimaryUser: String(process.env.WORKOUT_PRIMARY_USER || 'cangyue').trim(),
  workoutWeeklyGoal: Number(process.env.WORKOUT_WEEKLY_GOAL || 4),
  suishoujiStorePath: String(
    process.env.SUISHOUJI_STORE_PATH || '/var/www/suishouji/data/store.json'
  ).trim(),
  defaultMonthlyBudget: Number(process.env.DEFAULT_MONTHLY_BUDGET || 3500),
  flashtodoStorePath: String(
    process.env.FLASHTODO_STORE_PATH || '/var/www/flash-todo/data/store.json'
  ).trim(),
  workoutAppUrl: String(process.env.WORKOUT_APP_URL || 'https://gtworkout.top').trim(),
  financeAppUrl: String(process.env.FINANCE_APP_URL || 'https://money.gtworkout.top').trim(),
  todoAppUrl: String(process.env.TODO_APP_URL || 'https://todo.gtworkout.top').trim(),
  aiApiKey: String(process.env.AI_API_KEY || process.env.ZHIPU_API_KEY || '').trim(),
  aiModel: String(process.env.AI_MODEL || 'glm-4-flash').trim(),
  aiBaseUrl: String(
    process.env.AI_BASE_URL || 'https://open.bigmodel.cn/api/paas/v4/chat/completions'
  ).trim(),
  vapidSubject: String(process.env.VAPID_SUBJECT || 'mailto:admin@gtworkout.top').trim(),
  defaultDailyPushTime: normalizeTimeStr(process.env.DAILY_PUSH_TIME || '21:30'),
};

const DATA_DIR = path.join(ROOT, 'data');
const BACKUP_DIR = path.join(ROOT, 'backups');
const REVIEWS_FILE = path.join(DATA_DIR, 'reviews.json');
const VAPID_FILE = path.join(DATA_DIR, 'vapid.json');
const PUSH_SUBS_FILE = path.join(DATA_DIR, 'push-subs.json');
const PUSH_STATE_FILE = path.join(DATA_DIR, 'push-state.json');

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(BACKUP_DIR, { recursive: true });

// ---------- 基础工具 ----------
function loadEnvFile(filePath) {
  try {
    if (!fs.existsSync(filePath)) return;
    const content = fs.readFileSync(filePath, 'utf8');
    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const eqIdx = line.indexOf('=');
      if (eqIdx <= 0) continue;
      const key = line.slice(0, eqIdx).trim();
      let val = line.slice(eqIdx + 1).trim();
      if (
        (val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))
      ) {
        val = val.slice(1, -1);
      }
      if (!(key in process.env)) {
        process.env[key] = val;
      }
    }
  } catch (_) {
    // ignore
  }
}

function normalizeTimeStr(raw) {
  const m = String(raw || '').trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return '21:30';
  const hh = Math.max(0, Math.min(23, Number(m[1])));
  const mm = Math.max(0, Math.min(59, Number(m[2])));
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

function readJsonSafe(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (_) {
    return fallback;
  }
}

function writeJsonAtomic(filePath, data) {
  const tmp = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, filePath);
}

// ---------- VAPID 与推送状态存储 ----------
function ensureVapidKeys() {
  const existing = readJsonSafe(VAPID_FILE, null);
  if (existing && existing.publicKey && existing.privateKey) return existing;
  const generated = generateVapidKeys();
  writeJsonAtomic(VAPID_FILE, generated);
  return generated;
}

const VAPID_KEYS = ensureVapidKeys();

function loadPushSubs() {
  const data = readJsonSafe(PUSH_SUBS_FILE, { subscriptions: [] });
  return Array.isArray(data.subscriptions) ? data.subscriptions : [];
}

function savePushSubs(subs) {
  writeJsonAtomic(PUSH_SUBS_FILE, { updatedAt: Date.now(), subscriptions: subs });
}

function loadPushState() {
  const defaults = {
    dailyDigestEnabled: true,
    reviewPushEnabled: true,
    overdueAlertEnabled: true,
    dailyTime: CONFIG.defaultDailyPushTime,
    lastDailyPushDate: '',
    lastAutoWeeklyKey: '',
    lastAutoMonthlyKey: '',
  };
  return { ...defaults, ...readJsonSafe(PUSH_STATE_FILE, {}) };
}

function savePushState(state) {
  writeJsonAtomic(PUSH_STATE_FILE, state);
}

async function broadcastWebPush(payload) {
  const subs = loadPushSubs();
  if (subs.length === 0) return { sent: 0, removed: 0, total: 0 };

  const alive = [];
  let sent = 0;
  let removed = 0;

  for (const sub of subs) {
    try {
      const res = await sendWebPush(sub, payload, VAPID_KEYS, {
        subject: CONFIG.vapidSubject,
        urgency: 'high',
      });
      if (res.status === 404 || res.status === 410) {
        removed += 1;
      } else {
        alive.push(sub);
        if (res.ok) sent += 1;
      }
    } catch (_) {
      alive.push(sub);
    }
  }

  if (removed > 0) savePushSubs(alive);
  return { sent, removed, total: alive.length };
}

// ---------- 鉴权与防暴破 ----------
const COOKIE_NAME = 'aura_dash_token';
const loginAttempts = new Map(); // ip -> { count, lockedUntil }

function getClientIp(req) {
  const xff = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return xff || req.socket.remoteAddress || 'unknown';
}

function createAuthToken() {
  const issuedAt = Date.now();
  const payload = `v1.${issuedAt}`;
  const sig = crypto
    .createHmac('sha256', TOKEN_SECRET)
    .update(payload)
    .digest('base64url');
  return `${payload}.${sig}`;
}

function verifyAuthToken(token) {
  if (!APP_PASSWORD) return true;
  if (!token || typeof token !== 'string') return false;
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== 'v1') return false;
  const issuedAt = Number(parts[1]);
  if (!Number.isFinite(issuedAt)) return false;
  // 90 天有效期
  if (Date.now() - issuedAt > 90 * 86400 * 1000) return false;
  const expected = crypto
    .createHmac('sha256', TOKEN_SECRET)
    .update(`${parts[0]}.${parts[1]}`)
    .digest('base64url');
  const a = Buffer.from(parts[2]);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function parseCookies(req) {
  const raw = String(req.headers.cookie || '');
  const out = {};
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx > 0) {
      out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
    }
  }
  return out;
}

function isRequestAuthed(req) {
  if (!APP_PASSWORD) return true;
  const authHeader = String(req.headers.authorization || '');
  if (authHeader.startsWith('Bearer ')) {
    if (verifyAuthToken(authHeader.slice(7).trim())) return true;
  }
  const cookies = parseCookies(req);
  return verifyAuthToken(cookies[COOKIE_NAME]);
}

// ---------- AI 周报 / 月报复盘引擎 ----------
function loadReviewsStore() {
  const store = readJsonSafe(REVIEWS_FILE, { reviews: [] });
  return Array.isArray(store.reviews) ? store.reviews : [];
}

function saveReviewsStore(reviews) {
  const payload = { updatedAt: Date.now(), reviews: reviews.slice(0, 60) };
  writeJsonAtomic(REVIEWS_FILE, payload);
  try {
    const dayBackup = path.join(BACKUP_DIR, `reviews-${toDateStr(new Date())}.json`);
    if (!fs.existsSync(dayBackup)) {
      fs.copyFileSync(REVIEWS_FILE, dayBackup);
    }
  } catch (_) {
    // ignore backup errors
  }
}

function buildLocalStructuredReview(snapshot, kind = 'weekly') {
  const isMonthly = kind === 'monthly';
  const periodLabel = isMonthly ? `${snapshot.finance.monthPrefix} 月度复盘` : `本周生活脉搏复盘`;
  const w = snapshot.workout;
  const f = snapshot.finance;
  const t = snapshot.todo;
  const p = snapshot.pulse;

  const topCatText = f.categories.length > 0
    ? f.categories.slice(0, 3).map((c) => `${c.emoji}${c.name} ¥${c.amount}`).join(' · ')
    : '暂无分类消费记录';

  const topPartsText = w.bodyParts.length > 0
    ? w.bodyParts.slice(0, 3).map((b) => `${b.body_part}(${b.sets_count}组)`).join('、')
    : '全身均衡激活';

  const tone =
    p.score >= 82
      ? '三域同频共振，自律节奏非常稳健。'
      : p.score >= 65
        ? '整体推进平稳，局部留有从容微调的空间。'
        : '近期节奏偏紧或略有断档，适合用最小行动重新找回手感。';

  const alerts = [];
  if (w.weekSessions < Math.ceil(w.weeklyGoal * 0.6)) {
    alerts.push(`本周训练完成 **${w.weekSessions}/${w.weeklyGoal} 次**，距离目标还差 ${Math.max(1, w.weeklyGoal - w.weekSessions)} 次打卡。`);
  }
  if (f.budgetUsedPct > 85) {
    alerts.push(`本月支出已达预算的 **${f.budgetUsedPct}%**（¥${f.monthSpent} / ¥${f.budget}），接下来可适当收敛非刚需开销。`);
  }
  if (t.overdueCount > 0) {
    alerts.push(`念记中仍有 **${t.overdueCount} 项逾期事项** 待清理，建议拆小或重新排期。`);
  }
  if (alerts.length === 0) {
    alerts.push('训练频次、消费水位与待办清空率均处于舒适区间，没有明显异常波动。');
  }

  return [
    `### 一句话定调`,
    `**综合生活脉搏 ${p.score} 分** —— ${tone}`,
    ``,
    `### 三域高光亮点`,
    `- **健身 (${w.currentUser.display_name})**：本周完成 **${w.weekSessions} 次**（${w.weekMinutes} 分钟），本月累计 **${w.monthSessions} 次**（力量 ${w.strengthMonth} / 有氧 ${w.aerobicMonth}），重点覆盖 **${topPartsText}**。`,
    `- **随手记财务**：本月累计支出 **¥${f.monthSpent}**（日均 ¥${f.dailyAvgMonth}，预算使用率 **${f.budgetUsedPct}%**），主要流向：${topCatText}。`,
    `- **念记专注力**：本周已完成 **${t.weekDoneCount} 项**，总完成率 **${t.overallCompletionPct}%**，当前活跃连续自律 **${p.currentStreak} 天**。`,
    ``,
    `### 需要留意的波动`,
    ...alerts.map((a) => `- ${a}`),
    ``,
    `### 下阶段 3 条可执行微调`,
    `1. **训练排期**：${w.daysSinceLastWorkout !== null && w.daysSinceLastWorkout >= 3 ? `距上次训练已过 ${w.daysSinceLastWorkout} 天，今天或明天安排一次 40 分钟核心训练恢复状态。` : `保持每周 ${w.weeklyGoal} 次节奏，下一次可优先补强练得较少的肌群。`}`,
    `2. **消费节律**：日均参考线控制在 **¥${Math.max(40, Math.round((f.budget - f.monthSpent) / Math.max(1, 30 - Number(snapshot.today.slice(8, 10)) + 1)))}/天** 以内，大额支出前先丢进念记「清单」冷静 24 小时。`,
    `3. **待办减负**：优先处理今日焦点队列前 **${Math.min(3, Math.max(1, t.focusQueue.length))} 件事**，把逾期事项清零。`,
  ].join('\n');
}

function callChatCompletionApi(promptSummaryJson, kind) {
  if (!CONFIG.aiApiKey) return Promise.resolve(null);

  const systemPrompt = [
    '你是一位克制、敏锐、懂健身与个人财务管理的私人生活总控顾问。',
    '请根据用户提供的脱敏聚合统计 JSON，输出一份精炼美观的中文 Markdown 复盘报告。',
    '严格包含以下 4 个三级标题（###）：',
    '### 一句话定调',
    '### 三域高光亮点',
    '### 需要留意的波动',
    '### 下阶段 3 条可执行微调',
    '要求：直接引用真实数字、语气温暖干练、不写空话套话，总字数控制在 350～550 字。',
  ].join('\n');

  const bodyStr = JSON.stringify({
    model: CONFIG.aiModel,
    temperature: 0.55,
    max_tokens: 900,
    messages: [
      { role: 'system', content: systemPrompt },
      {
        role: 'user',
        content: `复盘类型：${kind === 'monthly' ? '月度复盘' : '每周复盘'}\n统计快照：\n${JSON.stringify(promptSummaryJson, null, 2)}`,
      },
    ],
  });

  return new Promise((resolve) => {
    try {
      const u = new URL(CONFIG.aiBaseUrl);
      const transport = u.protocol === 'http:' ? http : https;
      const req = transport.request(
        u,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${CONFIG.aiApiKey}`,
            'Content-Length': Buffer.byteLength(bodyStr),
          },
          timeout: 22000,
        },
        (res) => {
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => {
            try {
              const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
              const content = parsed?.choices?.[0]?.message?.content;
              resolve(content ? String(content).trim() : null);
            } catch (_) {
              resolve(null);
            }
          });
        }
      );
      req.on('timeout', () => {
        req.destroy();
        resolve(null);
      });
      req.on('error', () => resolve(null));
      req.write(bodyStr);
      req.end();
    } catch (_) {
      resolve(null);
    }
  });
}

async function generateReview({ kind = 'weekly', user = CONFIG.workoutPrimaryUser, trigger = 'manual' } = {}) {
  const snapshot = await buildDashboardSnapshot(CONFIG, { user, range: kind === 'monthly' ? '30d' : '7d', forceRefresh: true });
  const summaryPayload = {
    date: snapshot.today,
    pulseScore: snapshot.pulse.score,
    currentStreakDays: snapshot.pulse.currentStreak,
    workout: {
      user: snapshot.workout.currentUser.display_name,
      weeklyGoal: snapshot.workout.weeklyGoal,
      weekSessions: snapshot.workout.weekSessions,
      weekMinutes: snapshot.workout.weekMinutes,
      monthSessions: snapshot.workout.monthSessions,
      monthMinutes: snapshot.workout.monthMinutes,
      strengthMonth: snapshot.workout.strengthMonth,
      aerobicMonth: snapshot.workout.aerobicMonth,
      daysSinceLastWorkout: snapshot.workout.daysSinceLastWorkout,
      latestWeight: snapshot.workout.latestWeight,
      weightDelta: snapshot.workout.weightDelta,
      topBodyParts: snapshot.workout.bodyParts.slice(0, 4),
    },
    finance: {
      monthSpent: snapshot.finance.monthSpent,
      weekSpent: snapshot.finance.weekSpent,
      dailyAvgMonth: snapshot.finance.dailyAvgMonth,
      budget: snapshot.finance.budget,
      budgetUsedPct: snapshot.finance.budgetUsedPct,
      momDeltaPct: snapshot.finance.momDeltaPct,
      topCategories: snapshot.finance.categories.slice(0, 4),
    },
    todo: {
      pendingCount: snapshot.todo.pendingCount,
      overdueCount: snapshot.todo.overdueCount,
      dueTodayCount: snapshot.todo.dueTodayCount,
      weekDoneCount: snapshot.todo.weekDoneCount,
      overallCompletionPct: snapshot.todo.overallCompletionPct,
    },
  };

  const aiMarkdown = await callChatCompletionApi(summaryPayload, kind);
  const markdown = aiMarkdown || buildLocalStructuredReview(snapshot, kind);
  const engine = aiMarkdown ? `AI · ${CONFIG.aiModel}` : 'Aura 本地结构化引擎';

  const reviewItem = {
    id: `rev_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    kind: kind === 'monthly' ? 'monthly' : 'weekly',
    title:
      kind === 'monthly'
        ? `${snapshot.finance.monthPrefix} 月度全域复盘`
        : `${getMondayStr(snapshot.today)} ~ ${snapshot.today} 周度复盘`,
    createdAt: Date.now(),
    date: snapshot.today,
    user: snapshot.workout.currentUser.display_name,
    pulseScore: snapshot.pulse.score,
    engine,
    trigger,
    metrics: {
      weekSessions: snapshot.workout.weekSessions,
      monthSpent: snapshot.finance.monthSpent,
      weekDoneCount: snapshot.todo.weekDoneCount,
      streak: snapshot.pulse.currentStreak,
    },
    markdown,
  };

  const reviews = loadReviewsStore();
  reviews.unshift(reviewItem);
  saveReviewsStore(reviews);

  const pushState = loadPushState();
  if (pushState.reviewPushEnabled) {
    await broadcastWebPush({
      title: `✨ ${reviewItem.title}已生成`,
      body: `生活脉搏 ${reviewItem.pulseScore} 分 · 本周训练 ${snapshot.workout.weekSessions} 次 · 本月支出 ¥${snapshot.finance.monthSpent}`,
      url: '/?tab=reviews',
      tag: `aura-review-${reviewItem.kind}`,
    });
  }

  return reviewItem;
}

// ---------- 后台定时调度（周报 / 月报 / 每日晚间原生 WebPush） ----------
async function runBackgroundTick() {
  try {
    const now = new Date();
    const todayStr = toDateStr(now);
    const hhmm = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    const state = loadPushState();
    let dirty = false;

    // 1. 每周日 21:00 自动生成周报
    const weekKey = `${getMondayStr(todayStr)}`;
    if (now.getDay() === 0 && hhmm >= '21:00' && state.lastAutoWeeklyKey !== weekKey) {
      state.lastAutoWeeklyKey = weekKey;
      savePushState(state);
      await generateReview({ kind: 'weekly', trigger: 'auto-cron' });
    }

    // 2. 每月 1 号 09:00 自动生成月报
    const monthKey = todayStr.slice(0, 7);
    if (now.getDate() === 1 && hhmm >= '09:00' && state.lastAutoMonthlyKey !== monthKey) {
      state.lastAutoMonthlyKey = monthKey;
      savePushState(state);
      await generateReview({ kind: 'monthly', trigger: 'auto-cron' });
    }

    // 3. 每日晚间生活脉搏与逾期提醒 WebPush
    if (
      state.dailyDigestEnabled &&
      hhmm === normalizeTimeStr(state.dailyTime) &&
      state.lastDailyPushDate !== todayStr
    ) {
      state.lastDailyPushDate = todayStr;
      dirty = true;
      savePushState(state);

      const subs = loadPushSubs();
      if (subs.length > 0) {
        const snap = await buildDashboardSnapshot(CONFIG, {
          user: CONFIG.workoutPrimaryUser,
          range: '7d',
        });
        const overduePart =
          state.overdueAlertEnabled && snap.todo.overdueCount > 0
            ? ` · ⚠️ ${snap.todo.overdueCount} 项待办逾期`
            : ` · 待办待处理 ${snap.todo.pendingCount} 项`;
        await broadcastWebPush({
          title: `🌌 今日生活脉搏 ${snap.pulse.score} 分`,
          body: `本周已练 ${snap.workout.weekSessions}/${snap.workout.weeklyGoal} 次 · 今日消费 ¥${snap.finance.todaySpent}${overduePart}`,
          url: '/',
          tag: `aura-daily-${todayStr}`,
        });
      }
    }

    if (dirty) savePushState(state);
  } catch (_) {
    // keep scheduler resilient
  }
}

setInterval(runBackgroundTick, 45 * 1000).unref();

// ---------- HTTP 工具与静态文件服务 ----------
const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

const STATIC_ALLOWLIST = new Set([
  '/index.html',
  '/styles.css',
  '/reactbits.js',
  '/app.js',
  '/sw.js',
  '/manifest.webmanifest',
]);

function sendJson(req, res, statusCode, payload, extraHeaders = {}) {
  const raw = Buffer.from(JSON.stringify(payload), 'utf8');
  const acceptEncoding = String(req.headers['accept-encoding'] || '');
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders,
  };
  if (raw.length > 1024 && acceptEncoding.includes('gzip')) {
    const gz = zlib.gzipSync(raw);
    headers['Content-Encoding'] = 'gzip';
    headers['Content-Length'] = gz.length;
    res.writeHead(statusCode, headers);
    res.end(gz);
    return;
  }
  headers['Content-Length'] = raw.length;
  res.writeHead(statusCode, headers);
  res.end(raw);
}

function readBodyJson(req, maxBytes = 256 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new Error('Payload too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch (e) {
        reject(new Error('Invalid JSON'));
      }
    });
    req.on('error', reject);
  });
}

function serveStaticFile(req, res, pathname) {
  const target = pathname === '/' ? '/index.html' : pathname;
  const isIcon = target.startsWith('/icons/') && /^\/icons\/[a-zA-Z0-9_.-]+$/.test(target);
  if (!STATIC_ALLOWLIST.has(target) && !isIcon) {
    sendJson(req, res, 404, { error: 'Not found' });
    return;
  }

  const absPath = path.join(ROOT, target.slice(1));
  if (!absPath.startsWith(ROOT) || !fs.existsSync(absPath)) {
    sendJson(req, res, 404, { error: 'Asset not found' });
    return;
  }

  const stat = fs.statSync(absPath);
  const etag = `W/"${stat.size}-${Math.floor(stat.mtimeMs)}"`;
  if (req.headers['if-none-match'] === etag) {
    res.writeHead(304);
    res.end();
    return;
  }

  const ext = path.extname(absPath).toLowerCase();
  const headers = {
    'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
    ETag: etag,
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control':
      target === '/sw.js' || target === '/index.html'
        ? 'no-cache'
        : isIcon
          ? 'public, max-age=604800'
          : 'public, max-age=60',
  };
  if (target === '/sw.js') {
    headers['Service-Worker-Allowed'] = '/';
  }

  const buf = fs.readFileSync(absPath);
  const acceptEncoding = String(req.headers['accept-encoding'] || '');
  const compressible = ['.html', '.css', '.js', '.mjs', '.json', '.webmanifest', '.svg'].includes(ext);
  if (compressible && buf.length > 1024 && acceptEncoding.includes('gzip')) {
    const gz = zlib.gzipSync(buf);
    headers['Content-Encoding'] = 'gzip';
    headers['Content-Length'] = gz.length;
    res.writeHead(200, headers);
    res.end(gz);
    return;
  }

  headers['Content-Length'] = buf.length;
  res.writeHead(200, headers);
  res.end(buf);
}

// ---------- 主路由 ----------
const server = http.createServer(async (req, res) => {
  try {
    const urlObj = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const pathname = urlObj.pathname;
    const method = req.method || 'GET';

    // 健康检查（供 systemd / Nginx 探活，不暴露隐私数据）
    if (pathname === '/api/health' && method === 'GET') {
      sendJson(req, res, 200, { ok: true, service: 'life-dashboard', time: Date.now() });
      return;
    }

    // 鉴权状态
    if (pathname === '/api/auth/status' && method === 'GET') {
      sendJson(req, res, 200, {
        passwordRequired: Boolean(APP_PASSWORD),
        authenticated: isRequestAuthed(req),
      });
      return;
    }

    // 登录解锁
    if (pathname === '/api/auth/login' && method === 'POST') {
      const ip = getClientIp(req);
      const rec = loginAttempts.get(ip) || { count: 0, lockedUntil: 0 };
      if (rec.lockedUntil > Date.now()) {
        const waitSec = Math.ceil((rec.lockedUntil - Date.now()) / 1000);
        sendJson(req, res, 429, { error: `尝试过多，请 ${waitSec} 秒后再试` });
        return;
      }

      const body = await readBodyJson(req);
      const inputPw = String(body.password || '').trim();
      if (!APP_PASSWORD || inputPw === APP_PASSWORD) {
        loginAttempts.delete(ip);
        const token = createAuthToken();
        const isSecure =
          req.headers['x-forwarded-proto'] === 'https' ||
          String(req.headers.host || '').endsWith('.gtworkout.top');
        const cookieStr = `${COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; Max-Age=${90 * 86400}; HttpOnly; SameSite=Lax${isSecure ? '; Secure' : ''}`;
        sendJson(req, res, 200, { ok: true, token }, { 'Set-Cookie': cookieStr });
        return;
      }

      rec.count += 1;
      if (rec.count >= 6) {
        rec.lockedUntil = Date.now() + 60 * 1000;
        rec.count = 0;
      }
      loginAttempts.set(ip, rec);
      sendJson(req, res, 401, { error: '访问密码不正确' });
      return;
    }

    // 退出登录
    if (pathname === '/api/auth/logout' && method === 'POST') {
      const clearCookie = `${COOKIE_NAME}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax`;
      sendJson(req, res, 200, { ok: true }, { 'Set-Cookie': clearCookie });
      return;
    }

    // 受保护的 API 统一鉴权
    if (pathname.startsWith('/api/')) {
      if (!isRequestAuthed(req)) {
        sendJson(req, res, 401, { error: 'Unauthorized', passwordRequired: true });
        return;
      }

      // 1. 核心总览快照
      if (pathname === '/api/dashboard' && method === 'GET') {
        const user = urlObj.searchParams.get('user') || CONFIG.workoutPrimaryUser;
        const range = urlObj.searchParams.get('range') || '30d';
        const forceRefresh = urlObj.searchParams.get('refresh') === '1';
        const snapshot = await buildDashboardSnapshot(CONFIG, { user, range, forceRefresh });
        const reviews = loadReviewsStore();
        sendJson(req, res, 200, {
          ...snapshot,
          latestReview: reviews[0] || null,
          reviewsCount: reviews.length,
          aiConfigured: Boolean(CONFIG.aiApiKey),
        });
        return;
      }

      // 2. 复盘列表
      if (pathname === '/api/reviews' && method === 'GET') {
        const reviews = loadReviewsStore();
        sendJson(req, res, 200, {
          aiConfigured: Boolean(CONFIG.aiApiKey),
          aiModel: CONFIG.aiModel,
          reviews,
        });
        return;
      }

      // 3. 手动生成周报 / 月报
      if (pathname === '/api/reviews/generate' && method === 'POST') {
        const body = await readBodyJson(req);
        const kind = body.kind === 'monthly' ? 'monthly' : 'weekly';
        const user = body.user || CONFIG.workoutPrimaryUser;
        const review = await generateReview({ kind, user, trigger: 'manual' });
        sendJson(req, res, 200, { ok: true, review });
        return;
      }

      // 4. WebPush 状态与公钥
      if (pathname === '/api/push/status' && method === 'GET') {
        const subs = loadPushSubs();
        const state = loadPushState();
        sendJson(req, res, 200, {
          publicKey: VAPID_KEYS.publicKey,
          subscriberCount: subs.length,
          prefs: {
            dailyDigestEnabled: Boolean(state.dailyDigestEnabled),
            reviewPushEnabled: Boolean(state.reviewPushEnabled),
            overdueAlertEnabled: Boolean(state.overdueAlertEnabled),
            dailyTime: normalizeTimeStr(state.dailyTime),
          },
        });
        return;
      }

      // 5. WebPush 订阅注册
      if (pathname === '/api/push/subscribe' && method === 'POST') {
        const body = await readBodyJson(req);
        const sub = body.subscription;
        if (!sub || !sub.endpoint || !sub.keys?.p256dh || !sub.keys?.auth) {
          sendJson(req, res, 400, { error: '无效的浏览器推送订阅参数' });
          return;
        }
        const subs = loadPushSubs().filter((s) => s.endpoint !== sub.endpoint);
        subs.push({
          endpoint: sub.endpoint,
          keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth },
          userAgent: String(req.headers['user-agent'] || '').slice(0, 160),
          createdAt: Date.now(),
        });
        savePushSubs(subs);
        sendJson(req, res, 200, { ok: true, subscriberCount: subs.length });
        return;
      }

      // 6. WebPush 取消订阅
      if (pathname === '/api/push/unsubscribe' && method === 'POST') {
        const body = await readBodyJson(req);
        const endpoint = String(body.endpoint || '');
        const subs = loadPushSubs().filter((s) => s.endpoint !== endpoint);
        savePushSubs(subs);
        sendJson(req, res, 200, { ok: true, subscriberCount: subs.length });
        return;
      }

      // 7. WebPush 偏好更新
      if (pathname === '/api/push/prefs' && method === 'POST') {
        const body = await readBodyJson(req);
        const state = loadPushState();
        if (typeof body.dailyDigestEnabled === 'boolean') {
          state.dailyDigestEnabled = body.dailyDigestEnabled;
        }
        if (typeof body.reviewPushEnabled === 'boolean') {
          state.reviewPushEnabled = body.reviewPushEnabled;
        }
        if (typeof body.overdueAlertEnabled === 'boolean') {
          state.overdueAlertEnabled = body.overdueAlertEnabled;
        }
        if (body.dailyTime) {
          state.dailyTime = normalizeTimeStr(body.dailyTime);
        }
        savePushState(state);
        sendJson(req, res, 200, { ok: true, prefs: state });
        return;
      }

      // 8. 一键发送原生测试弹窗通知
      if (pathname === '/api/push/test' && method === 'POST') {
        const snap = await buildDashboardSnapshot(CONFIG, {
          user: CONFIG.workoutPrimaryUser,
          range: '7d',
        });
        const result = await broadcastWebPush({
          title: '🌌 Aura 生活总控台 · 推送已就绪',
          body: `当前生活脉搏 ${snap.pulse.score} 分 · 本周已练 ${snap.workout.weekSessions} 次 · 本月支出 ¥${snap.finance.monthSpent}`,
          url: '/',
          tag: 'aura-test-notification',
        });
        sendJson(req, res, 200, { ok: true, ...result });
        return;
      }

      sendJson(req, res, 404, { error: 'Unknown API endpoint' });
      return;
    }

    // 静态资源
    if (method === 'GET' || method === 'HEAD') {
      serveStaticFile(req, res, pathname);
      return;
    }

    sendJson(req, res, 405, { error: 'Method not allowed' });
  } catch (err) {
    sendJson(req, res, 500, { error: err.message || 'Internal Server Error' });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`[Aura Sanctuary] Life Dashboard running at http://${HOST}:${PORT}`);
});
