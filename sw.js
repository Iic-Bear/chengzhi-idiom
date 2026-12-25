const CACHE_NAME = 'rizhi-v26';
const ASSETS = [
  './index.html',
  './manifest.json',
  './detail-serif.css',
  './supabase-sync.js',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './chengyu-data-1.js',
  './chengyu-data-2.js',
  './chengyu-data-3.js',
  './chengyu-data-4.js',
  './chengyu-data-5.js',
  './chengyu-data-6.js',
  './chengyu-data-7.js',
  './chengyu-data-8.js',
  './chengyu-data-9.js',
  './chengyu-data-10.js'
  // 音效不参与首屏预缓存：首次使用或空闲时按需下载并写入缓存。
];

// Install: 代码与数据必须取最新版；只复用体积大且稳定的音效缓存。
self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    const oldCaches = (await caches.keys()).filter(key => key !== CACHE_NAME);

    // 音效文件不随页面逻辑变化，迁移旧缓存可保持更新后即时播放。
    await Promise.all(oldCaches.map(async key => {
      const oldCache = await caches.open(key);
      const audioKeys = await oldCache.keys();
      await Promise.all(audioKeys
        .filter(request => new URL(request.url).pathname.includes('/sfx/'))
        .map(async request => {
          const cached = await oldCache.match(request);
          if (cached) await cache.put(request, cached);
        }));
    }));

    // HTML、同步脚本和成语数据重新获取，避免把旧版本内容复制进新缓存。
    await Promise.all(ASSETS.map(async asset => {
      const url = new URL(asset, self.location.href).href;
      const response = await fetch(url);
      if (response.ok) await cache.put(url, response);
    }));
  })());
  self.skipWaiting();
});

// Activate: clean old caches
self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(keys =>
      Promise.all(keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k)))
    )
  );
  self.clients.claim();
});

// Fetch: network-first for HTML (always get latest), network-first for fonts, cache-first for other assets
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);

  // Google Fonts: network-first
  if (url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com') {
    event.respondWith(
      fetch(event.request).catch(() => caches.match(event.request))
    );
    return;
  }

  // HTML：根路径、index.html 和带参数刷新共用同一个缓存键。
  // 先尝试最新版；350ms 内没有网络结果就使用缓存，避免刷新被慢网拖住。
  if (event.request.destination === 'document' || url.pathname.endsWith('.html')) {
    event.respondWith((async () => {
      const isAppIndex = url.pathname === '/' || url.pathname.endsWith('/index.html');
      const cacheKey = isAppIndex ? new URL('./index.html', self.location.href).href : event.request.url;
      const cached = isAppIndex
        ? await caches.match(cacheKey)
        : await caches.match(event.request, { ignoreSearch: true });
      const network = fetch(event.request).then(response => {
        if (response.ok) {
          const clone = response.clone();
          caches.open(CACHE_NAME).then(cache => cache.put(cacheKey, clone));
        }
        return response;
      });
      if (!cached) return network;
      return Promise.race([
        network,
        new Promise(resolve => setTimeout(() => resolve(cached), 350))
      ]).catch(() => cached);
    })());
    return;
  }

  // Other local assets: cache-first
  event.respondWith(
    caches.match(event.request).then(cached => {
      if (cached) return cached;
      return fetch(event.request).then(response => {
        if (response.ok && (url.protocol === 'http:' || url.protocol === 'https:')) {
          const clone = response.clone();
          caches.open(CACHE_NAME).then(cache => cache.put(event.request, clone));
        }
        return response;
      });
    })
  );
});
