// ============================================================
//  supabase-sync.js  —  成知·成语卡  云端同步模块
//  版本：2026-06-05  稳妥版（数据保护优先）
// ============================================================
//
//  【数据策略】
//  1. 登录/启动 → 先加载云端，再上传本地奖励与新增数据
//  2. 云端加载失败 → 禁止自动上传，避免本地残留覆盖云端
//  3. 个人资料、学习进度分别提供专用同步，保存资料不再触发全量覆盖
//  4. 老版本无归属标记的本地数据优先保留并补传，避免升级时丢失
//  5. 明确切换到另一位用户时，先清空上一位用户的本地数据
//  6. 未登录状态 → 完全不影响本地使用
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

// 新注册账号：保留游客本地进度，但清除上一位已登录用户的数据。
function prepareNewAccount(userId) {
  const previousOwner = getLocalOwner();
  if (previousOwner && previousOwner !== userId) clearUserLocalData();
  localStorage.removeItem('riZhiLu_profile');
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
  const { error } = await _sbClient.auth.signOut();
  if (error) console.warn('[Supabase] signOut 错误', error);
}

// ---------- 专用同步：个人资料 ----------
//  只上传 profile，避免保存资料时触发全量数据覆盖。
async function saveProfileCloud(profile) {
  await initSupabase();
  const user = await getUser();
  if (!user) throw new Error('未登录，无法同步个人资料');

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

  const progress = JSON.parse(localStorage.getItem('riZhiLu_progress') || '[]');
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
  const errors = [];

  // 1. 学习进度  riZhiLu_progress  →  table: user_progress
  const progress = JSON.parse(localStorage.getItem('riZhiLu_progress') || '[]');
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
  const reviewLog = JSON.parse(localStorage.getItem('riZhiLu_reviewLog') || '{}');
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

  if (errors.length) {
    throw new Error('云端同步失败：' + errors.join('；'));
  }
  markLocalOwner(userId);
  console.log('[Supabase] 云端备份完成');
}

// ---------- 从云端下载数据（保护型覆写）----------
//  调用时机：登录成功、应用启动、用户手动“从云端恢复”
//  保护逻辑：
//    - 无归属标记：视为老版本遗留数据，云端缺失项也保留，随后自动补传
//    - 明确切换用户：清空上一位用户数据，只使用当前账号云端数据
//    - 同一用户：学习进度/复习日志合并保护，设置项以云端为准
async function loadCloudData() {
  await initSupabase();
  const user = await getUser();
  if (!user) throw new Error('未登录，无法恢复');

  const userId = user.id;
  const previousOwner = getLocalOwner();
  const switchedUser = !!previousOwner && previousOwner !== userId;
  let loadedCount = 0;

  // 先完成全部查询，再修改本地；任何一步失败都不破坏现有数据。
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

  // 只有确认切换到另一位用户时，才清空本地残留。
  if (switchedUser) clearUserLocalData();

  // 1. 学习进度
  if (progressData && progressData.length > 0) {
    const cloudIds = progressData.map(r => r.idiom_id);
    const localProgress = switchedUser ? [] : JSON.parse(localStorage.getItem('riZhiLu_progress') || '[]');
    const normalizedCloud = typeof normalizeIdiomIndices === 'function' ? normalizeIdiomIndices(cloudIds) : cloudIds;
    const normalizedLocal = switchedUser ? [] : (typeof normalizeIdiomIndices === 'function' ? normalizeIdiomIndices(localProgress) : localProgress);
    if (switchedUser || normalizedCloud.length >= normalizedLocal.length) {
      localStorage.setItem('riZhiLu_progress', JSON.stringify(normalizedCloud));
      if (typeof state !== 'undefined') state.done = normalizedCloud.slice();
      loadedCount += normalizedCloud.length;
      console.log(`[Supabase] 恢复进度：${normalizedCloud.length} 条（本地 ${normalizedLocal.length} 条）`);
    } else {
      console.log('[Supabase] 跳过进度恢复：云端 ' + normalizedCloud.length + ' 条 < 本地 ' + normalizedLocal.length + ' 条');
    }
  }

  // 2. 复习日志（同一用户合并保护；切换用户时只使用云端）
  if (reviewData && reviewData.length > 0) {
    const cloudLog = {};
    reviewData.forEach(r => {
      cloudLog[r.idiom_id] = {
        firstLearn: r.first_learn_time ? Date.parse(r.first_learn_time) : Date.now(),
        lastReview: r.last_review_time ? Date.parse(r.last_review_time) : null,
        reviewCount: r.review_count || 0
      };
    });
    const localLog = switchedUser ? {} : JSON.parse(localStorage.getItem('riZhiLu_reviewLog') || '{}');
    Object.keys(localLog).forEach(k => {
      const l = localLog[k];
      if (!l) return;
      const c = cloudLog[k];
      if (!c) cloudLog[k] = l;
      else if ((l.reviewCount || 0) > (c.reviewCount || 0)) cloudLog[k] = l;
    });
    localStorage.setItem('riZhiLu_reviewLog', JSON.stringify(cloudLog));
    loadedCount += Object.keys(cloudLog).length;
    console.log('[Supabase] 恢复复习日志（含合并保护）：' + Object.keys(cloudLog).length + ' 条');
  }

  // 3. 设置项
  const USER_SETTING_MAP = {
    plan:    'riZhiLu_plan',
    yueli:   'riZhiLu_yueli',
    favorites: 'riZhiLu_favorites',
    profile: 'riZhiLu_profile'
  };
  const foundKeys = {};
  if (settingsData && settingsData.length > 0) {
    settingsData.forEach(row => {
      const localKey = USER_SETTING_MAP[row.setting_key];
      if (localKey) {
        localStorage.setItem(localKey, row.setting_value);
        foundKeys[row.setting_key] = true;
      }
    });
    console.log('[Supabase] 恢复设置：' + settingsData.length + ' 项');
  }

  // 云端缺失项保留本地，稍后由 saveCloudData 补传；切换用户时已在上面清空。
  // 老版本无归属标记时不写 owner，必须等全量上传成功后再确认归属。
  if (previousOwner) markLocalOwner(userId);
  if (typeof migrateDuplicateIdiomRecords === 'function') migrateDuplicateIdiomRecords();
  if (typeof updateProgress === 'function') updateProgress();
  console.log('[Supabase] 云端恢复完成，共恢复 ' + loadedCount + ' 条数据');
  return loadedCount;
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