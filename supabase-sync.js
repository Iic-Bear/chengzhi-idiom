// ============================================================
//  supabase-sync.js  —  成知·成语卡  云端同步模块
//  版本：2026-06-05  稳妥版（数据保护优先）
// ============================================================
//
//  【数据策略】
//  1. 登录/启动 → 先加载云端，再按 ID/字段合并本地数据并上传
//  2. 学习进度取并集；复习日志按次数与时间合并；设置按字段保护性合并
//  3. 云端加载失败 → 禁止自动上传，避免本地残留覆盖云端
//  4. 个人资料、学习进度分别提供专用同步，保存资料不再触发全量覆盖
//  5. 老版本无归属标记的本地数据优先保留并补传，避免升级时丢失
//  6. 明确切换到另一位用户或退出登录时，清空上一位用户的本地数据
//  7. 未登录状态 → 完全不影响本地使用
//
//  【错误处理】
//  - 云端写入失败会向上抛出，不再静默伪装为成功
//  - 资料查询失败与“云端无资料”严格区分，失败时保留本地缓存
// ============================================================

// ---------- Supabase 项目配置 ----------
const SUPABASE_URL = 'https://hycakfuryhapteopgmrk.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable_aRDYTR62mRhi8NmVsj_FKA_vF84zFTO';

// ---------- 本地数据归属 ----------
// 用于区分“老版本遗留的本地数据”和“上一位登录用户的数据”。
const SYNC_OWNER_KEY = 'riZhiLu_syncOwner';
const SYNC_GUARD_KEY = 'riZhiLu_syncGuard';
const USER_LOCAL_KEYS = [
  'riZhiLu_progress',
  'riZhiLu_reviewLog',
  'riZhiLu_plan',
  'riZhiLu_yueli',
  'riZhiLu_favorites',
  'riZhiLu_profile',
  'riZhiLu_daily',
  'riZhiLu_profileReward'
];

function getLocalOwner() {
  return localStorage.getItem(SYNC_OWNER_KEY);
}

function markLocalOwner(userId) {
  localStorage.setItem(SYNC_OWNER_KEY, userId);
}

function clearUserLocalData() {
  USER_LOCAL_KEYS.forEach(key => localStorage.removeItem(key));
}

function readJSON(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch (e) {
    console.warn('[Supabase] 本地数据解析失败：' + key, e);
    return fallback;
  }
}

function writeJSON(key, value) {
  localStorage.setItem(key, JSON.stringify(value));
}

function normalizeIndices(values) {
  const list = Array.isArray(values) ? values : [];
  const normalized = typeof normalizeIdiomIndices === 'function'
    ? normalizeIdiomIndices(list)
    : list.map(Number).filter(Number.isInteger);
  return Array.from(new Set(normalized));
}

function mergeIndices(localValues, cloudValues) {
  return normalizeIndices((normalizeIndices(localValues)).concat(normalizeIndices(cloudValues)));
}

function maxTimestamp(a, b) {
  const av = Number(a) || 0;
  const bv = Number(b) || 0;
  if (!av) return bv;
  if (!bv) return av;
  return Math.max(av, bv);
}

function earliestTimestamp(a, b) {
  const av = Number(a) || 0;
  const bv = Number(b) || 0;
  if (!av) return bv;
  if (!bv) return av;
  return Math.min(av, bv);
}

function mergeReviewLogs(localLog, cloudRows) {
  const merged = Object.assign({}, localLog || {});
  (cloudRows || []).forEach(row => {
    const key = String(row.idiom_id);
    const local = merged[key] || {};
    const cloud = {
      firstLearn: row.first_learn_time ? Date.parse(row.first_learn_time) : null,
      lastReview: row.last_review_time ? Date.parse(row.last_review_time) : null,
      reviewCount: Number(row.review_count) || 0
    };
    merged[key] = Object.assign({}, cloud, local, {
      firstLearn: earliestTimestamp(local.firstLearn, cloud.firstLearn) || null,
      lastReview: maxTimestamp(local.lastReview, cloud.lastReview) || null,
      reviewCount: Math.max(Number(local.reviewCount) || 0, cloud.reviewCount),
      updatedAt: maxTimestamp(local.updatedAt, row.updated_at ? Date.parse(row.updated_at) : null) || null
    });
  });
  return merged;
}

function mergePlan(localPlan, cloudPlan) {
  const local = localPlan && typeof localPlan === 'object' ? localPlan : {};
  const cloud = cloudPlan && typeof cloudPlan === 'object' ? cloudPlan : {};
  const merged = Object.assign({}, cloud, local);
  if (Array.isArray(local.selectedPacks) || Array.isArray(cloud.selectedPacks)) {
    merged.selectedPacks = Array.from(new Set((Array.isArray(local.selectedPacks) ? local.selectedPacks : [])
      .concat(Array.isArray(cloud.selectedPacks) ? cloud.selectedPacks : [])));
  }
  if (Array.isArray(local.ignoredIndices) || Array.isArray(cloud.ignoredIndices)) {
    merged.ignoredIndices = mergeIndices(local.ignoredIndices, cloud.ignoredIndices);
  }
  const localMemory = local.reviewMemory && typeof local.reviewMemory === 'object' ? local.reviewMemory : {};
  const cloudMemory = cloud.reviewMemory && typeof cloud.reviewMemory === 'object' ? cloud.reviewMemory : {};
  const memory = Object.assign({}, cloudMemory);
  Object.keys(localMemory).forEach(key => {
    const l = localMemory[key] || {};
    const c = memory[key] || {};
    memory[key] = (Number(l.updatedAt) || 0) >= (Number(c.updatedAt) || 0)
      ? Object.assign({}, c, l)
      : Object.assign({}, l, c);
  });
  if (Object.keys(memory).length) merged.reviewMemory = memory;
  return merged;
}

function mergeFavorites(localValues, cloudValues) {
  return Array.from(new Set((Array.isArray(localValues) ? localValues : [])
    .concat(Array.isArray(cloudValues) ? cloudValues : [])));
}

function mergeDaily(localDaily, cloudDaily) {
  const merged = Object.assign({}, cloudDaily && typeof cloudDaily === 'object' ? cloudDaily : {});
  const local = localDaily && typeof localDaily === 'object' ? localDaily : {};
  Object.keys(local).forEach(date => {
    const l = local[date] || {};
    const c = merged[date] || {};
    const learnedIndices = mergeIndices(l.learnedIndices, c.learnedIndices);
    const reviewedIndices = mergeIndices(l.reviewedIndices, c.reviewedIndices);
    merged[date] = Object.assign({}, c, l, {
      learnedIndices,
      reviewedIndices,
      learned: Math.max(Number(l.learned) || 0, Number(c.learned) || 0, learnedIndices.length),
      reviewed: Math.max(Number(l.reviewed) || 0, Number(c.reviewed) || 0, reviewedIndices.length),
      learnRewardGiven: !!(l.learnRewardGiven || c.learnRewardGiven),
      reviewRewardGiven: !!(l.reviewRewardGiven || c.reviewRewardGiven)
    });
  });
  return merged;
}

function setSyncBlocked(userId, blocked) {
  if (blocked) localStorage.setItem(SYNC_GUARD_KEY, userId);
  else if (localStorage.getItem(SYNC_GUARD_KEY) === userId) localStorage.removeItem(SYNC_GUARD_KEY);
}

function assertCanUpload(userId) {
  if (_loadingCloudFor === userId) {
    throw new Error('云端恢复进行中，已暂停上传以保护数据');
  }
  const owner = getLocalOwner();
  if (owner && owner !== userId) {
    throw new Error('本地数据属于其他账号，请先完成云端恢复');
  }
  if (localStorage.getItem(SYNC_GUARD_KEY) === userId) {
    throw new Error('云端恢复尚未成功，已暂停上传以保护数据');
  }
}

// 新注册账号：保留游客本地数据；若明确来自另一位账号则先清空。
function prepareNewAccount(userId) {
  const previousOwner = getLocalOwner();
  if (previousOwner && previousOwner !== userId) clearUserLocalData();
  localStorage.removeItem(SYNC_OWNER_KEY);
  localStorage.removeItem(SYNC_GUARD_KEY);
}

// ---------- 加载 Supabase JS SDK ----------
// 使用 CDN 加载，确保每次都能拿到最新稳定版
function loadSupabaseSDK() {
  return new Promise((resolve, reject) => {
    if (window.supabase) { resolve(window.supabase); return; }
    const script = document.createElement('script');
    script.src = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2';
    script.onload = () => resolve(window.supabase);
    script.onerror = () => reject(new Error('Supabase SDK 加载失败'));
    document.head.appendChild(script);
  });
}

// ---------- 初始化 ----------
let _sbClient = null;
let _sbReady = null;   // Promise，外部等待这个
let _loadingCloudFor = null; // 云端恢复进行中时暂停上传，避免旧本地数据覆盖云端

function initSupabase() {
  if (_sbReady) return _sbReady;
  _sbReady = loadSupabaseSDK().then(supabase => {
    _sbClient = supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
    console.log('[Supabase] 初始化完成');
    return _sbClient;
  }).catch(err => {
    console.error('[Supabase] 初始化失败', err);
    _sbReady = null;   // 允许重试
    throw err;
  });
  return _sbReady;
}

function getClient() {
  if (!_sbClient) throw new Error('Supabase 未初始化，请先调用 initSupabase()');
  return _sbClient;
}

// ---------- Session 管理 ----------
async function getSession() {
  await initSupabase();
  const { data: { session }, error } = await _sbClient.auth.getSession();
  if (error) console.warn('[Supabase] getSession 错误', error);
  return session;
}

async function getUser() {
  const session = await getSession();
  return session ? session.user : null;
}

// ---------- 注册 ----------
async function signUp(email, password) {
  await initSupabase();
  const { data, error } = await _sbClient.auth.signUp({ 
    email, 
    password,
    options: {
      emailRedirectTo: 'https://iic-bear.github.io/chengzhi-idiom/index.html'
    }
  });
  if (error) throw error;
  return data;
}

// ---------- 登录 ----------
async function signIn(email, password) {
  await initSupabase();
  const { data, error } = await _sbClient.auth.signInWithPassword({ email, password });
  if (error) throw error;
  return data;
}

// ---------- 重新发送确认邮件 ----------
//  使用 Supabase Auth REST API（不依赖 CDN SDK 版本的 resend 方法）
async function resendConfirmation(email) {
  // 优先尝试 SDK 方法（较新版本支持）
  try {
    await initSupabase();
    if (typeof _sbClient.auth.resend === 'function') {
      const { error } = await _sbClient.auth.resend({
        type: 'signup',
        email,
        options: {
          emailRedirectTo: 'https://iic-bear.github.io/chengzhi-idiom/index.html'
        }
      });
      if (!error) { console.log('[Supabase] resend SDK OK'); return true; }
      console.warn('[Supabase] SDK resend 返回错误，尝试 REST API', error);
    } else {
      console.log('[Supabase] SDK 无 resend 方法，使用 REST API');
    }
  } catch(e) {
    console.warn('[Supabase] SDK resend 失败，使用 REST API', e);
  }

  // 回退：直接用 Supabase Auth REST API（gotrue /resend 端点）
  const url = SUPABASE_URL + '/auth/v1/resend';
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'apikey': SUPABASE_ANON_KEY
    },
    body: JSON.stringify({
      type: 'signup',
      email: email,
      email_redirect_to: 'https://iic-bear.github.io/chengzhi-idiom/index.html'
    })
  });

  if (!res.ok) {
    const body = await res.text();
    console.error('[Supabase] REST resend 失败 HTTP', res.status, body);
    throw new Error('HTTP ' + res.status + (body ? ': ' + body.substring(0, 100) : ''));
  }

  console.log('[Supabase] REST resend 成功');
  return true;
}

// ---------- 登出 ----------
async function signOut() {
  await initSupabase();
  // 退出前先完整备份；若失败则保持登录，避免清掉尚未上传的学习数据。
  await saveCloudData();
  const { error } = await _sbClient.auth.signOut();
  if (error) throw new Error(error.message || '退出登录失败');
  clearUserLocalData();
  localStorage.removeItem(SYNC_OWNER_KEY);
  localStorage.removeItem(SYNC_GUARD_KEY);
  if (typeof state !== 'undefined' && state) state.done = [];
  if (typeof updateProgress === 'function') updateProgress();
  console.log('[Supabase] 已退出登录并清理本机账号数据');
}

// ---------- 专用同步：个人资料 ----------
//  只上传 profile，避免保存资料时触发全量数据覆盖。
async function saveProfileCloud(profile) {
  await initSupabase();
  const user = await getUser();
  if (!user) throw new Error('未登录，无法同步个人资料');
  assertCanUpload(user.id);

  const { error } = await _sbClient
    .from('user_settings')
    .upsert({
      user_id: user.id,
      setting_key: 'profile',
      setting_value: JSON.stringify(profile),
      updated_at: new Date().toISOString()
    }, { onConflict: ['user_id', 'setting_key'] });

  if (error) throw new Error(error.message || '个人资料保存失败');
  return true;
}

// ---------- 专用同步：学习进度 ----------
//  学会新词后调用；未登录时安静跳过，不影响本地学习。
async function syncProgressCloud() {
  await initSupabase();
  const user = await getUser();
  if (!user) return false;
  assertCanUpload(user.id);

  const progress = normalizeIndices(readJSON('riZhiLu_progress', []));
  if (!progress.length) return true;

  const rows = progress.map(idiomId => ({
    user_id: user.id,
    idiom_id: idiomId,
    updated_at: new Date().toISOString()
  }));

  const { error } = await _sbClient
    .from('user_progress')
    .upsert(rows, { onConflict: ['user_id', 'idiom_id'] });

  if (error) throw new Error(error.message || '学习进度同步失败');
  return true;
}

// ---------- 上传本地数据到云端 ----------
//  调用时机：登录成功、注册成功、用户手动"备份到云端"
//  行为：读取 localStorage → upsert 到 Supabase
async function saveCloudData() {
  await initSupabase();
  const user = await getUser();
  if (!user) throw new Error('未登录，无法同步');

  const userId = user.id;
  assertCanUpload(userId);
  const errors = [];

  // 1. 学习进度  riZhiLu_progress  →  table: user_progress
  const progress = normalizeIndices(readJSON('riZhiLu_progress', []));
  if (progress.length > 0) {
    const rows = progress.map(idiomId => ({
      user_id: userId,
      idiom_id: idiomId,
      updated_at: new Date().toISOString()
    }));
    const { error } = await _sbClient
      .from('user_progress')
      .upsert(rows, { onConflict: ['user_id', 'idiom_id'] });
    if (error) errors.push('学习进度：' + error.message);
    else console.log(`[Supabase] 上传进度：${rows.length} 条`);
  }

  // 2. 复习日志  riZhiLu_reviewLog  →  table: user_review_log
  const reviewLog = readJSON('riZhiLu_reviewLog', {});
  const logEntries = Object.entries(reviewLog).map(([idiomId, log]) => {
    // 读取本地真实字段名 firstLearn/lastReview（毫秒时间戳），兼容旧字段名 firstLearnTime/lastReviewTime
    const fl = (log.firstLearn != null) ? log.firstLearn : log.firstLearnTime;
    const lr = (log.lastReview != null) ? log.lastReview : log.lastReviewTime;
    const flMs = (fl != null && !isNaN(new Date(fl).getTime())) ? new Date(fl).getTime() : null;
    const lrMs = (lr != null && !isNaN(new Date(lr).getTime())) ? new Date(lr).getTime() : null;
    return {
      user_id: userId,
      idiom_id: parseInt(idiomId),
      first_learn_time: flMs != null ? new Date(flMs).toISOString() : new Date().toISOString(),
      last_review_time: lrMs != null ? new Date(lrMs).toISOString() : null,
      review_count: log.reviewCount || 0,
      updated_at: new Date().toISOString()
    };
  });
  if (logEntries.length > 0) {
    const { error } = await _sbClient
      .from('user_review_log')
      .upsert(logEntries, { onConflict: ['user_id', 'idiom_id'] });
    if (error) errors.push('复习日志：' + error.message);
    else console.log(`[Supabase] 上传复习日志：${logEntries.length} 条`);
  }

  // 3. 计划设置  riZhiLu_plan
  const plan = localStorage.getItem('riZhiLu_plan');
  if (plan) {
    const { error } = await _sbClient
      .from('user_settings')
      .upsert({
        user_id: userId,
        setting_key: 'plan',
        setting_value: plan,
        updated_at: new Date().toISOString()
      }, { onConflict: ['user_id', 'setting_key'] });
    if (error) errors.push('计划设置：' + error.message);
  }

  // 4. 成知余额  riZhiLu_yueli
  const yueli = localStorage.getItem('riZhiLu_yueli');
  if (yueli) {
    const { error } = await _sbClient
      .from('user_settings')
      .upsert({
        user_id: userId,
        setting_key: 'yueli',
        setting_value: yueli,
        updated_at: new Date().toISOString()
      }, { onConflict: ['user_id', 'setting_key'] });
    if (error) errors.push('成知余额：' + error.message);
  }

  // 5. 收藏  riZhiLu_favorites
  const favorites = localStorage.getItem('riZhiLu_favorites');
  if (favorites) {
    const { error } = await _sbClient
      .from('user_settings')
      .upsert({
        user_id: userId,
        setting_key: 'favorites',
        setting_value: favorites,
        updated_at: new Date().toISOString()
      }, { onConflict: ['user_id', 'setting_key'] });
    if (error) errors.push('收藏：' + error.message);
  }

  // 6. 个人资料  riZhiLu_profile
  const profile = localStorage.getItem('riZhiLu_profile');
  if (profile) {
    const { error } = await _sbClient
      .from('user_settings')
      .upsert({
        user_id: userId,
        setting_key: 'profile',
        setting_value: profile,
        updated_at: new Date().toISOString()
      }, { onConflict: ['user_id', 'setting_key'] });
    if (error) errors.push('个人资料：' + error.message);
    else console.log('[Supabase] 上传个人资料完成');
  }

  // 7. 每日学习统计  riZhiLu_daily（按日期合并，避免跨设备丢失）
  const daily = localStorage.getItem('riZhiLu_daily');
  if (daily) {
    const { error } = await _sbClient
      .from('user_settings')
      .upsert({
        user_id: userId,
        setting_key: 'daily',
        setting_value: daily,
        updated_at: new Date().toISOString()
      }, { onConflict: ['user_id', 'setting_key'] });
    if (error) errors.push('每日统计：' + error.message);
  }

  // 8. 资料奖励标记  riZhiLu_profileReward
  const profileReward = localStorage.getItem('riZhiLu_profileReward');
  if (profileReward) {
    const { error } = await _sbClient
      .from('user_settings')
      .upsert({
        user_id: userId,
        setting_key: 'profileReward',
        setting_value: JSON.stringify(true),
        updated_at: new Date().toISOString()
      }, { onConflict: ['user_id', 'setting_key'] });
    if (error) errors.push('资料奖励标记：' + error.message);
  }

  if (errors.length) {
    throw new Error('云端同步失败：' + errors.join('；'));
  }
  markLocalOwner(userId);
  localStorage.removeItem(SYNC_GUARD_KEY);
  console.log('[Supabase] 云端备份完成');
}

// ---------- 从云端下载并与本地数据合并 ----------
//  调用时机：登录成功、应用启动、用户手动“从云端恢复”
//  策略：
//    - 明确切换用户：清空上一位用户数据，只使用当前账号云端数据
//    - 游客/同一账号：学习进度取并集，复习日志按次数与时间合并
//    - 设置：保留游客期间的有效本地修改，收藏/每日统计取并集
async function loadCloudData() {
  await initSupabase();
  const user = await getUser();
  if (!user) throw new Error('未登录，无法恢复');

  const userId = user.id;
  const previousOwner = getLocalOwner();
  const switchedUser = !!previousOwner && previousOwner !== userId;
  let loadedCount = 0;

  // 先完成全部查询，再修改本地；任何一步失败都不破坏现有数据，并暂停后续上传。
  _loadingCloudFor = userId;
  try {
    const { data: progressData, error: pErr } = await _sbClient
      .from('user_progress')
      .select('idiom_id')
      .eq('user_id', userId);
    if (pErr) throw new Error(pErr.message || '学习进度加载失败');

    const { data: reviewData, error: rErr } = await _sbClient
      .from('user_review_log')
      .select('*')
      .eq('user_id', userId);
    if (rErr) throw new Error(rErr.message || '复习日志加载失败');

    const { data: settingsData, error: sErr } = await _sbClient
      .from('user_settings')
      .select('*')
      .eq('user_id', userId);
    if (sErr) throw new Error(sErr.message || '设置加载失败');

    if (switchedUser) clearUserLocalData();

    // 1. 学习进度：始终按 ID 取并集，不再比较数量。
    const cloudProgress = normalizeIndices((progressData || []).map(r => r.idiom_id));
    const localProgress = switchedUser ? [] : normalizeIndices(readJSON('riZhiLu_progress', []));
    const mergedProgress = switchedUser ? cloudProgress : mergeIndices(localProgress, cloudProgress);
    writeJSON('riZhiLu_progress', mergedProgress);
    if (typeof state !== 'undefined' && state) state.done = mergedProgress.slice();
    loadedCount += mergedProgress.length;
    console.log(`[Supabase] 合并进度：本地 ${localProgress.length} + 云端 ${cloudProgress.length} → ${mergedProgress.length} 条`);

    // 2. 复习日志：保留最早学习时间、最近复习时间、最大复习次数及本地自适应字段。
    const localLog = switchedUser ? {} : readJSON('riZhiLu_reviewLog', {});
    const mergedLog = mergeReviewLogs(localLog, reviewData || []);
    writeJSON('riZhiLu_reviewLog', mergedLog);
    loadedCount += Object.keys(mergedLog).length;

    // 3. 设置项：先解析，再按类型合并。
    const settings = {};
    (settingsData || []).forEach(row => { settings[row.setting_key] = row.setting_value; });
    const parseSetting = (key, fallback) => {
      if (settings[key] == null) return fallback;
      try { return JSON.parse(settings[key]); } catch (e) { return fallback; }
    };

    const localPlan = switchedUser ? null : readJSON('riZhiLu_plan', null);
    const cloudPlan = parseSetting('plan', null);
    if (localPlan || cloudPlan) writeJSON('riZhiLu_plan', mergePlan(localPlan, cloudPlan));

    const localFavoritesValue = switchedUser ? [] : readJSON('riZhiLu_favorites', []);
    const cloudFavoritesValue = parseSetting('favorites', []);
    const localFavorites = Array.isArray(localFavoritesValue) ? localFavoritesValue : [];
    const cloudFavorites = Array.isArray(cloudFavoritesValue) ? cloudFavoritesValue : [];
    if (localFavorites.length || cloudFavorites.length || settings.favorites != null) {
      writeJSON('riZhiLu_favorites', mergeFavorites(localFavorites, cloudFavorites));
    }

    const localYueliValue = switchedUser ? null : readJSON('riZhiLu_yueli', null);
    const cloudYueliValue = parseSetting('yueli', null);
    const localYueli = localYueliValue && typeof localYueliValue === 'object' ? localYueliValue : null;
    const cloudYueli = cloudYueliValue && typeof cloudYueliValue === 'object' ? cloudYueliValue : null;
    if (localYueli || cloudYueli) {
      const mergedYueli = Object.assign({}, cloudYueli || {}, localYueli || {});
      // 余额取较大值，避免游客奖励或另一台设备的未同步奖励被直接抹掉。
      const balanceKeys = ['balance', 'exp', 'total', 'amount', 'streakDay'];
      balanceKeys.forEach(key => {
        if (localYueli && cloudYueli && key in localYueli && key in cloudYueli) {
          mergedYueli[key] = Math.max(Number(localYueli[key]) || 0, Number(cloudYueli[key]) || 0);
        }
      });
      mergedYueli.lastLoginDate = String(localYueli && localYueli.lastLoginDate || '')
        .localeCompare(String(cloudYueli && cloudYueli.lastLoginDate || '')) >= 0
        ? (localYueli && localYueli.lastLoginDate || '')
        : (cloudYueli && cloudYueli.lastLoginDate || '');
      mergedYueli.weekDays = Array.from(new Set((Array.isArray(localYueli && localYueli.weekDays) ? localYueli.weekDays : [])
        .concat(Array.isArray(cloudYueli && cloudYueli.weekDays) ? cloudYueli.weekDays : []))).sort();
      writeJSON('riZhiLu_yueli', mergedYueli);
    }

    const localProfile = switchedUser ? null : readJSON('riZhiLu_profile', null);
    const cloudProfile = parseSetting('profile', null);
    if (localProfile || cloudProfile) {
      const mergedProfile = Object.assign({}, cloudProfile || {});
      // 仅游客/同账号的本地非空字段覆盖云端，空字段不抹掉已有资料。
      if (localProfile && typeof localProfile === 'object') {
        Object.keys(localProfile).forEach(key => {
          if (localProfile[key] !== '' && localProfile[key] != null) mergedProfile[key] = localProfile[key];
        });
      }
      writeJSON('riZhiLu_profile', mergedProfile);
    }

    const localDailyValue = switchedUser ? {} : readJSON('riZhiLu_daily', {});
    const cloudDailyValue = parseSetting('daily', {});
    const localDaily = localDailyValue && typeof localDailyValue === 'object' ? localDailyValue : {};
    const cloudDaily = cloudDailyValue && typeof cloudDailyValue === 'object' ? cloudDailyValue : {};
    if (Object.keys(localDaily).length || Object.keys(cloudDaily).length || settings.daily != null) {
      writeJSON('riZhiLu_daily', mergeDaily(localDaily, cloudDaily));
    }

    if (settings.profileReward != null || (!switchedUser && localStorage.getItem('riZhiLu_profileReward'))) {
      localStorage.setItem('riZhiLu_profileReward', '1');
    }

    localStorage.removeItem(SYNC_GUARD_KEY);
    if (previousOwner) markLocalOwner(userId);
    if (typeof migrateDuplicateIdiomRecords === 'function') migrateDuplicateIdiomRecords();
    if (typeof updateProgress === 'function') updateProgress();
    if (typeof refreshYueliUI === 'function') refreshYueliUI();
    if (typeof refreshLevelUI === 'function') refreshLevelUI();
    console.log('[Supabase] 云端恢复与本地合并完成，共 ' + loadedCount + ' 条数据');
    return loadedCount;
  } catch (error) {
    setSyncBlocked(userId, true);
    throw error;
  } finally {
    if (_loadingCloudFor === userId) _loadingCloudFor = null;
  }
}

// ---------- 轻量级：只拉取当前用户的个人资料 ----------
//  调用时机：打开个人资料面板时（不需要下载全部数据）
async function loadProfileOnly() {
  await initSupabase();
  const user = await getUser();
  if (!user) return null;

  const { data, error } = await _sbClient
    .from('user_settings')
    .select('setting_value')
    .eq('user_id', user.id)
    .eq('setting_key', 'profile')
    .maybeSingle();

  if (error) throw new Error(error.message || '个人资料加载失败');
  if (!data) return null;
  try {
    return JSON.parse(data.setting_value);
  } catch(e) {
    throw new Error('云端个人资料格式无效');
  }
}

// ---------- 监听认证状态变化 ----------
function setupAuthListener(callback) {
  initSupabase().then(client => {
    client.auth.onAuthStateChange((event, session) => {
      console.log('[Supabase] auth 状态变化：', event);
      callback(event, session);
    });
  });
}

// ---------- 暴露到全局（供 index.html 调用）----------
//  使用 window.SupabaseSync 命名空间，避免污染全局
window.SupabaseSync = {
  init: initSupabase,
  getSession,
  getUser,
  signUp,
  signIn,
  signOut,
  resendConfirmation,
  saveCloudData,
  saveProfileCloud,
  syncProgressCloud,
  loadCloudData,
  loadProfileOnly,
  getLocalOwner,
  prepareNewAccount,
  setupAuthListener
};

console.log('[SupabaseSync] 模块加载完成');