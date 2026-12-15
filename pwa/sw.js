// 서비스 워커: 앱 파일만 저장해 두고 오프라인에서도 화면이 열리게 한다.
// 저장소 API 응답은 저장하지 않는다 (기록의 원본은 언제나 서버).
// 파일을 고치면 VERSION을 올린다.

const VERSION = 'v20';
const CACHE = 'iyu-gagyebu-' + VERSION;
const FILES = [
  './', './index.html', './app.css', './manifest.webmanifest',
  './js/app.js', './js/api.js', './js/queue.js', './js/logic.js', './js/format.js', './js/font.js', './js/brands.js',
  './icons/icon-180.png', './icons/icon-192.png', './icons/icon-512.png',
  './fonts/PretendardVariable.woff2',
  './img/won-mark.png', './img/emoji/bank.png', './img/emoji/card.png', './img/emoji/cigarette.png', './img/emoji/coffee.png', './img/emoji/gear.png', './img/emoji/memo.png', './img/emoji/moneybag.png', './img/emoji/package.png', './img/emoji/pencil.png',
  // 빠른 버튼 그림 (토스페이스 원본, js/logic.js QUICK_ICONS)
  './img/emoji/toss/u1F17F.svg', './img/emoji/toss/u1F354.svg', './img/emoji/toss/u1F355.svg',
  './img/emoji/toss/u1F357.svg', './img/emoji/toss/u1F35A.svg', './img/emoji/toss/u1F35C.svg',
  './img/emoji/toss/u1F36A.svg', './img/emoji/toss/u1F370.svg', './img/emoji/toss/u1F37A.svg',
  './img/emoji/toss/u1F381.svg', './img/emoji/toss/u1F3AC.svg', './img/emoji/toss/u1F3AE.svg',
  './img/emoji/toss/u1F3CB.svg', './img/emoji/toss/u1F3E5.svg', './img/emoji/toss/u1F3EA.svg',
  './img/emoji/toss/u1F455.svg', './img/emoji/toss/u1F487.svg', './img/emoji/toss/u1F48A.svg',
  './img/emoji/toss/u1F4DA.svg', './img/emoji/toss/u1F4F1.svg', './img/emoji/toss/u1F687.svg',
  './img/emoji/toss/u1F68C.svg', './img/emoji/toss/u1F695.svg', './img/emoji/toss/u1F6D2.svg',
  './img/emoji/toss/u1F964.svg', './img/emoji/toss/u1F9CB.svg', './img/emoji/toss/u1F9FE.svg',
  './img/emoji/toss/u26FD.svg',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k.startsWith('iyu-gagyebu-') && k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== self.location.origin) return;
  // 네트워크 먼저, 안 되면 저장본 (배포한 수정이 바로 보이게).
  e.respondWith(fetch(e.request).then((res) => {
    if (res.ok) {
      const copy = res.clone();
      caches.open(CACHE).then((c) => c.put(e.request, copy));
    }
    return res;
  }).catch(() => caches.match(e.request, { ignoreSearch: true }).then((r) => r || caches.match('./index.html'))));
});
