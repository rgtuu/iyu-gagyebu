// 서비스 워커: 앱 파일만 저장해 두고 오프라인에서도 화면이 열리게 한다.
// 저장소 API 응답은 저장하지 않는다 (기록의 원본은 언제나 서버).
// 푸시: 서버가 문구를 암호화해 담아 보내면 바로 띄우고, 내용이 없으면 push_note로 문구와 열 주소를 받아 띄운다.
// 파일을 고치면 VERSION을 올린다.

const VERSION = 'v56';
const CACHE = 'iyu-gagyebu-' + VERSION;
const FILES = [
  './', './index.html', './app.css', './manifest.webmanifest',
  './js/app.js', './js/report.js', './js/api.js', './js/push.js', './js/queue.js', './js/logic.js', './js/format.js', './js/font.js', './js/brands.js', './js/pull.js', './js/face.js', './js/settings.js', './js/search.js', './js/record.js',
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
  './img/emoji/toss/u1F50D.svg', // 홈 검색 돋보기 (FR-L17)
];

// 푸시를 처리하는 중인 이전 워커가 있으면 끝날 때까지(최대 20초) 기다렸다가 넘겨받는다.
// 12-18 11:36 v53으로 바뀌는 순간에 온 시험 알림이 문구만 받아 가고 뜨지 않았다 (이전 워커가 띄우기 전에 바뀐 것으로 봄).
const BUSY_KEY = './__gb_busy__';
const BUSY_MS = 20000;

async function waitPushIdle() {
  const c = await caches.open('gb-config');
  for (let i = 0; i < BUSY_MS / 300; i++) {
    const r = await c.match(BUSY_KEY);
    const v = r ? await r.json().catch(() => null) : null;
    if (!v || !(Date.now() - Number(v.at) < BUSY_MS)) return;
    await new Promise((res) => setTimeout(res, 300));
  }
}

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES))
    .then(() => waitPushIdle().catch(() => null))
    .then(() => self.skipWaiting()));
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

/* ---------- 푸시 (FR-I13~I16) ---------- */

// js/push.js가 넣어 둔 저장소 주소와 쓰기 토큰. 'iyu-gagyebu-'로 시작하지 않아 activate에서 지워지지 않는다.
const CONFIG_CACHE = 'gb-config';
const CONFIG_KEY = './__gb_config__';
// 문구를 못 받아도 알림은 반드시 띄운다 (iPhone은 알림 없는 푸시가 이어지면 구독을 끊는다).
const FALLBACK = { text: '작성이 필요한 지출이 있습니다.', url: '#/' };

async function readConfig() {
  const c = await caches.open(CONFIG_CACHE);
  const r = await c.match(CONFIG_KEY);
  return r ? r.json() : null;
}

// 서버가 오래 쉬었다 깨면 첫 응답이 10초를 넘기도 한다. 서버는 늦게라도 답을 끝내며 그 알림을 「받아 감」으로 표시하므로
// 첫 번째를 중간에 끊고 다시 부르면 손해다 (12-18 아침 묶음 알림이 그래서 기본 문구로 뜸).
// 첫 번째는 마감(NOTE_WAIT_MS)까지 기다리고, 바로 실패했을 때(인터넷 끊김 등)만 남은 시간 안에서 한 번 더 부른다.
async function fetchNote(deadline) {
  const cfg = await readConfig();
  if (!cfg || !cfg.url || !cfg.token) return null;
  for (let n = 0; ; n += 1) {
    const left = deadline - Date.now();
    if (left < 1000) return null;
    try {
      return await fetchNoteOnce(cfg, left);
    } catch (e) {
      if (n >= 1 || (e && e.name === 'AbortError')) throw e;
      await new Promise((r) => setTimeout(r, 500));
    }
  }
}

async function fetchNoteOnce(cfg, waitMs) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), waitMs);
  try {
    const res = await fetch(cfg.url, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ action: 'push_note', token: cfg.token }),
      signal: ctrl.signal, redirect: 'follow', cache: 'no-store',
    });
    const data = await res.json();
    return data && data.ok && data.note ? data.note : null;
  } finally {
    clearTimeout(timer);
  }
}

/** 앱 안의 주소(#/...)만 연다. */
function safeUrl(u) {
  return typeof u === 'string' && /^#\/[0-9A-Za-z/_?=&.-]{0,120}$/.test(u) ? u : '#/';
}

const NOTE_KEY = (id) => './__gb_note__/' + id;
const OPEN_KEY = './__gb_open__';

async function putNoteUrl(id, url) {
  const c = await caches.open(CONFIG_CACHE);
  await c.put(NOTE_KEY(id), new Response(JSON.stringify({ url })));
  // 최근 20개만 남긴다 (id 앞부분이 시각이라 글자 순서가 곧 시간 순서)
  const keys = (await c.keys()).map((r) => r.url).filter((u) => u.includes('/__gb_note__/')).sort();
  await Promise.all(keys.slice(0, -20).map((u) => c.delete(u)));
}

async function takeNoteUrl(id) {
  const c = await caches.open(CONFIG_CACHE);
  const r = await c.match(NOTE_KEY(id));
  if (!r) return null;
  const v = await r.json().catch(() => null);
  return v && typeof v.url === 'string' ? v.url : null;
}

function showNote(text, id, url) {
  // 잠금 화면에는 한 줄만 (가맹점과 금액은 숨김)
  return self.registration.showNotification(text, {
    icon: './icons/icon-192.png',
    tag: 'gb-' + id,
    data: url ? { id, url } : { id },
  });
}

/** 서버가 암호화해 담아 보낸 내용 (브라우저가 풀어 준다). 형식이 다르면 null이고 예전처럼 되묻는다. */
/** 푸시 내용을 글자로. push 이벤트 안에서 기다리기 전에 바로 부른다 (기다린 뒤에는 내용이 비는 브라우저가 있어서). */
function readPushText(e) {
  try { return e && e.data ? e.data.text() : null; } catch (err) { return null; }
}

function pushData(raw) {
  try {
    const d = raw ? JSON.parse(raw) : null;
    return d && d.v === 1 && typeof d.t === 'string' && d.t && typeof d.u === 'string' ? d : null;
  } catch (err) { return null; }
}

const TX_KEY = (id) => './__gb_tx__/' + id;

/** 결제 알림에 담긴 기록 사본을 둔다. 알림을 눌러 연 기록 화면이 서버를 다시 부르지 않게 (NFR-R01). 최근 20개. */
async function putPushTx(tx) {
  if (!tx || typeof tx.id !== 'string' || !/^[0-9A-Za-z_-]{1,40}$/.test(tx.id)) return;
  const c = await caches.open(CONFIG_CACHE);
  await c.put(TX_KEY(tx.id), new Response(JSON.stringify(tx)));
  const keys = (await c.keys()).map((r) => r.url).filter((u) => u.includes('/__gb_tx__/')).sort();
  await Promise.all(keys.slice(0, -20).map((u) => c.delete(u)));
}

// 문구를 받아 온 뒤 한 번만 띄운다 (12-17). iPhone은 띄운 알림을 닫거나 같은 tag로 바꿔 주지 않아서,
// 기본 문구를 먼저 띄우고 바꾸면 알림이 두 건 남는다. 15초 안에 못 받으면 기본 문구로 띄운다.
const NOTE_WAIT_MS = 15000;

async function onPush(raw) {
  const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const d = pushData(raw);
  if (d) {
    // 내용이 담겨 왔으면 되묻지 않고 바로 띄운다 (2026-12-18).
    await showNote(d.t.slice(0, 80), id, safeUrl(d.u));
    try { await putPushTx(d.tx); } catch (err) { /* 사본이 없으면 기록 화면이 서버에서 받는다 */ }
    return { path: 'enc', note: typeof d.id === 'string' ? d.id : '' };
  }
  let timer;
  const note = await Promise.race([
    fetchNote(Date.now() + NOTE_WAIT_MS - 300).catch(() => null),
    new Promise((r) => { timer = setTimeout(() => r(null), NOTE_WAIT_MS); }),
  ]);
  clearTimeout(timer);
  const ok = note && typeof note.text === 'string' && note.text;
  const url = safeUrl(ok ? note.url : FALLBACK.url);
  // 주소는 알림 데이터에도 담는다. 저장이 실패해도 알림은 띄운다.
  await putNoteUrl(id, url).catch(() => null);
  await showNote(ok ? note.text : FALLBACK.text, id, url);
  return { path: ok ? 'fetch' : 'fallback', note: ok && typeof note.id === 'string' ? note.id : '' };
}

/** 알림을 띄운 뒤 무엇을 띄웠는지 서버 push_log에 알린다 (2026-12-18, 폰에서 멈춘 곳을 가리려고). 실패해도 그만. */
async function sendAck(body) {
  const cfg = await readConfig();
  if (!cfg || !cfg.url || !cfg.token) return;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 8000);
  try {
    await fetch(cfg.url, {
      method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ ...body, action: 'push_ack', token: cfg.token, ver: VERSION }),
      signal: ctrl.signal, redirect: 'follow', cache: 'no-store',
    });
  } finally { clearTimeout(timer); }
}

async function setBusy(on) {
  try {
    const c = await caches.open(CONFIG_CACHE);
    if (on) await c.put(BUSY_KEY, new Response(JSON.stringify({ at: Date.now() })));
    else await c.delete(BUSY_KEY);
  } catch (err) { /* 표시를 못 해도 알림은 띄운다 */ }
}

// 푸시를 받으면 무슨 일이 있어도 알림 하나는 띄운다 (iPhone은 띄우지 않은 푸시가 이어지면 구독을 끊는다).
async function handlePush(raw) {
  const t0 = Date.now();
  let ack;
  await setBusy(true);
  try {
    const r = await onPush(raw);
    ack = { path: r.path, note_id: r.note, ms: Date.now() - t0, len: raw ? raw.length : 0 };
  } catch (err) {
    const id = 'x' + Date.now().toString(36);
    await self.registration.showNotification(FALLBACK.text, { icon: './icons/icon-192.png', tag: 'gb-' + id, data: { id, url: FALLBACK.url } }).catch(() => null);
    ack = { path: 'error', ms: Date.now() - t0, len: raw ? raw.length : 0, err: String(err && err.message || err).slice(0, 80) };
  } finally {
    await setBusy(false);
  }
  await sendAck(ack).catch(() => null);
}

self.addEventListener('push', (e) => {
  const raw = readPushText(e); // 기다리기 전에 읽는다
  e.waitUntil(handlePush(raw));
});

/** 누른 알림의 주소. 주소를 받아 오기 전에 눌렀으면 잠깐 기다린다. */
async function clickUrl(data) {
  if (data && typeof data.url === 'string') return safeUrl(data.url);
  const id = data && data.id;
  if (!id) return '#/';
  for (let i = 0; i < 20; i++) {
    const u = await takeNoteUrl(id);
    if (u) return safeUrl(u);
    await new Promise((r) => setTimeout(r, 300));
  }
  return '#/';
}

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil(clickUrl(e.notification.data).then(async (u) => {
    const url = new URL(u, self.registration.scope).href;
    // iPhone은 openWindow가 주소를 무시하고 첫 화면을 열거나, 잠든 창에 보낸 메시지를 잃기도 한다.
    // 그래서 열 주소를 남겨 두고, 앱이 켜지거나 앞으로 나올 때 직접 읽어 간다.
    try {
      const c = await caches.open(CONFIG_CACHE);
      await c.put(OPEN_KEY, new Response(JSON.stringify({ url: u, at: Date.now() })));
    } catch (err) { /* 저장 못 해도 아래 방법으로 연다 */ }
    return self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      const win = list.find((c) => 'focus' in c);
      if (win) {
        win.postMessage({ type: 'open', url });
        return win.focus();
      }
      return self.clients.openWindow(url);
    });
  }));
});
