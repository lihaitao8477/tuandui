/* 县区经理端 PWA 缓存
   策略：
   - 页面(html)与脚本(js/css) 走 network-first：联网时永远拿服务端最新版，断网才回退缓存，避免旧代码/旧数据盖住共享数据
   - 图标与清单 走 cache-first
   - /api/ 一律不拦截
*/
const CACHE_NAME = 'salesman-static-v3';
const SHELL_FILES = [
  './manifest.webmanifest',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './offline.html'
];

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(CACHE_NAME).then(function (cache) {
      // 单项失败不阻断安装（例如 offline.html 暂缺）
      return Promise.all(SHELL_FILES.map(function (f) {
        return cache.add(f).catch(function () { return null; });
      }));
    }).then(function () {
      return self.skipWaiting();
    })
  );
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.map(function (key) {
        if (key !== CACHE_NAME) return caches.delete(key);
        return null;
      }));
    }).then(function () {
      return self.clients.claim();
    })
  );
});

function isShellAsset(pathname) {
  return /\.(js|css|html)$/i.test(pathname) || pathname.endsWith('/');
}

self.addEventListener('fetch', function (event) {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.indexOf('/api/') === 0) return;

  // 页面与脚本：先网后缓存，保证拿到最新版本
  if (request.mode === 'navigate' || isShellAsset(url.pathname)) {
    event.respondWith(
      fetch(request).then(function (response) {
        if (response && response.status === 200) {
          const copy = response.clone();
          caches.open(CACHE_NAME).then(function (cache) { cache.put(request, copy); });
        }
        return response;
      }).catch(function () {
        return caches.match(request).then(function (cached) {
          if (cached) return cached;
          return caches.match('./offline.html');
        });
      })
    );
    return;
  }

  // 图标等静态资源：先缓存后网络
  event.respondWith(
    caches.match(request).then(function (cached) {
      if (cached) return cached;
      return fetch(request).then(function (response) {
        if (response && response.status === 200 && response.type === 'basic') {
          const copy = response.clone();
          caches.open(CACHE_NAME).then(function (cache) { cache.put(request, copy); });
        }
        return response;
      });
    })
  );
});
