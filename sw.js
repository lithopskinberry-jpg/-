// ネットワーク優先（HTML/JS/manifest）＋キャッシュ優先（画像/アイコン）
// 開くたびに最新版を取りに行き、オフライン時はキャッシュで起動する。
// そのため、更新のたびにキャッシュ名を上げる必要は基本的にない
// （キャッシュの掃除をしたいときだけ上げる）。
const CACHE_NAME = 'dcg-v13';

// ネットワーク優先にするファイル（更新がすぐ反映されてほしいもの）
const NETWORK_FIRST = [
  './dcg.html',
  './manifest.json',
  './cards.js',
  './core.js',
  './effects.js',
  './ai.js',
  './ui.js',
  './tutorial.js',
  './online.js',
  './game_sync.js',
];

const ICONS = [
  './icon-192.png',
  './icon-512.png',
  './icon-maskable-512.png',
  './icon-180.png',
];

// カード画像 c1〜c146（存在しないものは無視）
const CARD_IMAGES = Array.from({length: 146}, (_, i) => `./card/c${i + 1}.jpg`);

// トークン画像とタイトル絵（オフラインでも欠けないように事前キャッシュ）
const TOKEN_IMAGES = [
  'tok_c7', 'tok_c9', 'tok_c16', 'tok_c43',
  'tok_c46_1', 'tok_c46_2', 'tok_c46_3',
  'tok_c51', 'tok_c78', 'tok_c94', 'tok_c102', 'tok_mid', 'tok_coin',
].map(id => `./card/${id}.jpg`);
const EXTRA_IMAGES = ['./title.jpg'];

// インストール時：HTMLは確実に、JS・アイコン・画像は失敗を無視してキャッシュ
self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(async cache => {
      await cache.add('./dcg.html');
      await Promise.allSettled(
        [...NETWORK_FIRST, ...ICONS, ...CARD_IMAGES, ...TOKEN_IMAGES, ...EXTRA_IMAGES].map(url =>
          fetch(url).then(res => {
            if (res.ok) return cache.put(url, res);
          }).catch(() => {})
        )
      );
    })
  );
  self.skipWaiting();
});

// 古いキャッシュを削除
self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(keys =>
      Promise.all(keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k)))
    )
  );
  self.clients.claim();
});

function isNetworkFirst(url, request) {
  if (request.mode === 'navigate') return true;
  const path = url.pathname;
  return NETWORK_FIRST.some(p => path.endsWith(p.slice(1)));
}

// リクエスト時：
// - HTML/JS/manifest はネットワーク優先（取れたらキャッシュも更新、失敗時はキャッシュ）
// - 画像・アイコン等はキャッシュを即返しつつ裏で更新（stale-while-revalidate）。
//   絵を差し替えた場合も、次回表示から新しい絵になる
self.addEventListener('fetch', event => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return; // 外部（Firebase等）は素通し

  if (isNetworkFirst(url, request)) {
    event.respondWith(
      fetch(request).then(res => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE_NAME).then(cache => cache.put(request, copy));
        }
        return res;
      }).catch(async () => {
        const cached = await caches.match(request, { ignoreSearch: true });
        if (cached) return cached;
        if (request.mode === 'navigate') return caches.match('./dcg.html');
        throw new Error('offline and not cached: ' + request.url);
      })
    );
  } else {
    const networkUpdate = fetch(request).then(res => {
      if (res.ok) {
        const copy = res.clone();
        caches.open(CACHE_NAME).then(cache => cache.put(request, copy));
      }
      return res;
    });
    event.waitUntil(networkUpdate.catch(() => {}));
    event.respondWith(
      caches.match(request).then(cached => cached || networkUpdate)
    );
  }
});
