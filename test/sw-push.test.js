// 서비스 워커 푸시: 문구를 받아 온 뒤 한 번만 띄운다. 못 받으면 기본 문구로 한 번.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const src = fs.readFileSync(path.join(__dirname, '..', 'pwa', 'sw.js'), 'utf8');

function makeSw(noteResponse, opts = {}) {
  const store = new Map();
  const cache = {
    async put(k, res) { store.set(new URL(k, 'https://x.test/app/').href, await res.text()); },
    async match(k) { const v = store.get(new URL(k, 'https://x.test/app/').href); return v == null ? undefined : { json: async () => JSON.parse(v) }; },
    async keys() { return [...store.keys()].map((url) => ({ url })); },
    async delete(u) { return store.delete(new URL(u, 'https://x.test/app/').href); },
    async addAll() {},
  };
  if (opts.failPut) { const put = cache.put; cache.put = async (k, res) => { if (String(k).includes(opts.failPut)) throw new Error('quota'); return put(k, res); }; }
  store.set('https://x.test/app/__gb_config__', JSON.stringify({ url: 'https://srv.test/exec', token: 't' }));
  const shown = []; const closed = []; const listeners = {}; const opened = []; const posted = [];
  let fetchGate = opts.fetchGate || Promise.resolve();
  const calls = { n: 0 };
  const self = {
    location: { origin: 'https://x.test' },
    addEventListener(t, f) { listeners[t] = f; },
    registration: {
      scope: 'https://x.test/app/',
      async showNotification(text, o) { shown.push({ text, tag: o.tag, data: o.data, at: shown.length }); },
      async getNotifications({ tag }) { return shown.filter((n) => n.tag === tag && !n.closed).map((n) => ({ close() { n.closed = true; closed.push(n.text); } })); },
    },
    clients: { async matchAll() { return opts.win ? [{ focus: async () => {}, postMessage: (m) => posted.push(m) }] : []; }, async openWindow(u) { opened.push(u); }, claim() {} },
    skipWaiting() { calls.skipped = (calls.skipped || 0) + 1; },
  };
  const ctx = {
    self, caches: { open: async () => cache, keys: async () => [], delete: async () => true },
    fetch: async (url, init) => {
      const b = JSON.parse(init.body);
      if (b.action === 'push_ack') { (calls.acks = calls.acks || []).push(b); return { json: async () => ({ ok: true }) }; }
      calls.n += 1;
      await fetchGate;
      if (opts.delays) {
        // opts.scale이면 1초를 1ms로 줄여 흉내 낸다. 끊으면(abort) AbortError.
        await new Promise((res, rej) => {
          const t = setTimeout(res, opts.delays[calls.n - 1] || 0);
          init.signal.addEventListener('abort', () => { clearTimeout(t); const e = new Error('aborted'); e.name = 'AbortError'; rej(e); });
        });
      }
      const r = Array.isArray(noteResponse) ? noteResponse[Math.min(calls.n, noteResponse.length) - 1] : noteResponse;
      if (r instanceof Error) throw r;
      return { json: async () => r };
    },
    Response: class { constructor(b) { this.b = b; } async text() { return this.b; } },
    URL, AbortController, setTimeout: opts.fast ? (f, ms) => setTimeout(f, Math.min(ms, 20)) : opts.scale ? (f, ms) => setTimeout(f, ms / opts.scale) : setTimeout, clearTimeout, console, Date, Math, JSON, Promise,
  };
  vm.runInNewContext(src, ctx);
  // 이벤트의 getter(data)를 살려 둔다 (펼쳐 복사하면 그 자리에서 읽혀 버림).
  const fire = async (type, ev) => { let p; const e = Object.create(ev || {}); e.waitUntil = (x) => { p = x; }; listeners[type](e); await p; };
  return { shown, closed, opened, posted, store, fire, calls };
}

test('결제 알림: 바로 기본 문구, 다시 띄우지 않음, 누르면 기록으로', async () => {
  const sw = makeSw({ ok: true, note: { text: '작성이 필요한 지출이 있습니다.', url: '#/r/AB12?push=1' } });
  await sw.fire('push', {});
  assert.equal(sw.shown.length, 1);
  assert.equal(sw.shown[0].text, '작성이 필요한 지출이 있습니다.');
  const n = sw.shown[0];
  await sw.fire('notificationclick', { notification: { close() {}, data: n.data } });
  assert.deepEqual(sw.opened, ['https://x.test/app/#/r/AB12?push=1']);
});

test('문구를 받은 뒤 한 번만 띄운다 (iPhone에 두 건 남지 않게)', async () => {
  let open; const gate = new Promise((r) => { open = r; });
  const sw = makeSw({ ok: true, note: { text: '밤사이 작성이 필요한 지출이 1건 있습니다.', url: '#/r/AB12?chain=1' } }, { fetchGate: gate });
  const done = sw.fire('push', {});
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(sw.shown.length, 0, '서버 응답 전에는 띄우지 않는다');
  open(); await done;
  assert.equal(sw.shown.length, 1);
  assert.equal(sw.shown[0].text, '밤사이 작성이 필요한 지출이 1건 있습니다.');
  assert.deepEqual(sw.closed, []);
});

test('서버가 오래 답이 없으면 기본 문구로 한 번 띄운다', async () => {
  const sw = makeSw({ ok: true, note: { text: '이번 주 보고가 도착했습니다.', url: '#/report' } }, { fetchGate: new Promise(() => {}), fast: true });
  await sw.fire('push', {});
  assert.equal(sw.shown.length, 1);
  assert.equal(sw.shown[0].text, '작성이 필요한 지출이 있습니다.');
});

test('주간 보고 알림: 문구를 바꿔 띄우고 누르면 보고 화면, 열린 창이 있으면 그 창으로', async () => {
  const sw = makeSw({ ok: true, note: { text: '이번 주 보고가 도착했습니다.', url: '#/report' } }, { win: true });
  await sw.fire('push', {});
  assert.equal(sw.shown.at(-1).text, '이번 주 보고가 도착했습니다.');
  await sw.fire('notificationclick', { notification: { close() {}, data: sw.shown.at(-1).data } });
  assert.equal(JSON.stringify(sw.posted), JSON.stringify([{ type: 'open', url: 'https://x.test/app/#/report' }]));
});

test('서버를 못 불러도 알림은 한 번 뜨고, 누르면 첫 화면', async () => {
  const sw = makeSw(new Error('offline'));
  await sw.fire('push', {});
  assert.equal(sw.shown.length, 1);
  await sw.fire('notificationclick', { notification: { close() {}, data: sw.shown[0].data } });
  assert.deepEqual(sw.opened, ['https://x.test/app/#/']);
});

test('이상한 주소는 열지 않는다, 저장 주소는 20개까지만', async () => {
  const sw = makeSw({ ok: true, note: { text: '작성이 필요한 지출이 있습니다.', url: 'https://evil.test/' } });
  for (let i = 0; i < 23; i++) await sw.fire('push', {});
  const notes = [...sw.store.keys()].filter((k) => k.includes('__gb_note__'));
  assert.equal(notes.length, 20);
  await sw.fire('notificationclick', { notification: { close() {}, data: sw.shown.at(-1).data } });
  assert.deepEqual(sw.opened, ['https://x.test/app/#/']);
});

test('알림을 누르면 열 주소를 남겨 둔다 (iPhone이 주소를 무시할 때 앱이 읽어 감)', async () => {
  const sw = makeSw({ ok: true, note: { text: '작성이 필요한 지출이 있습니다.', url: '#/r/AB12?push=1' } });
  await sw.fire('push', {});
  await sw.fire('notificationclick', { notification: { close() {}, data: sw.shown[0].data } });
  const saved = JSON.parse(sw.store.get('https://x.test/app/__gb_open__'));
  assert.equal(saved.url, '#/r/AB12?push=1');
  assert.ok(Math.abs(Date.now() - saved.at) < 5000);
});

test('서버가 한 번 실패하면 한 번 더 불러 문구를 바꾼다 (두 번까지만)', async () => {
  const sw = makeSw([new Error('offline'), { ok: true, note: { text: '이번 주 보고가 도착했습니다.', url: '#/report' } }]);
  await sw.fire('push', {});
  assert.equal(sw.calls.n, 2);
  assert.equal(sw.shown.at(-1).text, '이번 주 보고가 도착했습니다.');

  const sw2 = makeSw(new Error('offline'));
  await sw2.fire('push', {});
  assert.equal(sw2.calls.n, 2, '세 번은 부르지 않는다');
  assert.equal(sw2.shown.length, 1);
});

test('첫 응답이 10초를 넘겨도 15초 안이면 끊지 않고 받은 문구로 띄운다 (12-18 아침 묶음 알림)', async () => {
  const night = { ok: true, note: { text: '밤사이 작성이 필요한 지출이 1건 있습니다.', url: '#/r/AB?chain=1' } };
  // 1초를 1ms로: 첫 응답이 12초 걸림
  const sw = makeSw(night, { scale: 1000, delays: [12] });
  await sw.fire('push', {});
  assert.equal(sw.calls.n, 1, '중간에 끊고 다시 부르지 않는다');
  assert.equal(sw.shown.length, 1);
  assert.equal(sw.shown[0].text, '밤사이 작성이 필요한 지출이 1건 있습니다.');
});

test('15초 안에 답이 없으면 끊고 다시 부르지 않고 기본 문구로 한 번', async () => {
  const sw = makeSw({ ok: true, note: { text: '밤사이 작성이 필요한 지출이 1건 있습니다.', url: '#/' } }, { scale: 1000, delays: [30, 30] });
  await sw.fire('push', {});
  assert.equal(sw.calls.n, 1);
  assert.equal(sw.shown.length, 1);
  assert.equal(sw.shown[0].text, '작성이 필요한 지출이 있습니다.');
});

test('내용이 담겨 온 푸시: 서버에 묻지 않고 바로 띄우고 기록 사본을 둔다 (2026-12-18)', async () => {
  const sw = makeSw({ ok: true, note: { text: '되묻기 문구', url: '#/' } });
  const data = { v: 1, id: 'N1', k: 'payment', t: '작성이 필요한 지출이 있습니다.', u: '#/r/AB12?push=1', tx: { id: 'AB12', kind: 'PAYMENT', amount: -4500 } };
  await sw.fire('push', { data: { text: () => JSON.stringify(data) } });
  assert.equal(sw.calls.n, 0, '되묻지 않는다');
  assert.equal(sw.shown.length, 1);
  assert.equal(sw.shown[0].text, '작성이 필요한 지출이 있습니다.');
  assert.equal(JSON.parse(sw.store.get('https://x.test/app/__gb_tx__/AB12')).amount, -4500);
  await sw.fire('notificationclick', { notification: { close() {}, data: sw.shown[0].data } });
  assert.deepEqual(sw.opened, ['https://x.test/app/#/r/AB12?push=1']);
});

test('내용이 깨졌거나 형식이 다르면 예전처럼 서버에 묻는다', async () => {
  for (const ev of [{ data: { text: () => { throw new Error('bad'); } } }, { data: { text: () => 'not json' } }, { data: { text: () => JSON.stringify({ t: 'x' }) } }, { data: null }]) {
    const sw = makeSw({ ok: true, note: { text: '밤사이 작성이 필요한 지출이 1건 있습니다.', url: '#/r/AB12?chain=1' } });
    await sw.fire('push', ev);
    assert.equal(sw.calls.n, 1);
    assert.equal(sw.shown[0].text, '밤사이 작성이 필요한 지출이 1건 있습니다.');
  }
});

test('담겨 온 열 주소가 앱 밖이면 첫 화면을 연다', async () => {
  const sw = makeSw(null);
  await sw.fire('push', { data: { text: () => JSON.stringify({ v: 1, t: '작성이 필요한 지출이 있습니다.', u: 'https://evil.test/' }) } });
  await sw.fire('notificationclick', { notification: { close() {}, data: sw.shown[0].data } });
  assert.deepEqual(sw.opened, ['https://x.test/app/#/']);
});

test('알림 주소 저장이 실패해도 알림은 띄운다', async () => {
  const sw = makeSw({ ok: true, note: { text: '밤사이 작성이 필요한 지출이 1건 있습니다.', url: '#/r/AB12?chain=1' } }, { failPut: '__gb_note__' });
  await sw.fire('push', {});
  assert.equal(sw.shown.length, 1);
  assert.equal(sw.shown[0].text, '밤사이 작성이 필요한 지출이 1건 있습니다.');
  await sw.fire('notificationclick', { notification: { close() {}, data: sw.shown[0].data } });
  assert.deepEqual(sw.opened, ['https://x.test/app/#/r/AB12?chain=1']);
});

test('푸시를 처리하는 동안 표시를 남기고, 끝나면 지운다', async () => {
  let open; const gate = new Promise((r) => { open = r; });
  const sw = makeSw({ ok: true, note: { text: '알림이 켜졌습니다.', url: '#/' } }, { fetchGate: gate });
  const done = sw.fire('push', {});
  await new Promise((r) => setTimeout(r, 10));
  assert.ok(sw.store.has('https://x.test/app/__gb_busy__'), '처리 중');
  open(); await done;
  assert.equal(sw.store.has('https://x.test/app/__gb_busy__'), false);
  assert.equal(sw.shown.length, 1);
});

test('새 워커는 이전 워커가 푸시를 처리하는 동안 넘겨받지 않는다 (12-18 11:36 시험 알림)', async () => {
  const sw = makeSw(null);
  sw.store.set('https://x.test/app/__gb_busy__', JSON.stringify({ at: Date.now() }));
  const done = sw.fire('install', {});
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(sw.calls.skipped, undefined, '처리 중에는 기다림');
  sw.store.delete('https://x.test/app/__gb_busy__');
  await done;
  assert.equal(sw.calls.skipped, 1);
  // 오래된 표시(20초 넘음)는 무시
  const sw2 = makeSw(null);
  sw2.store.set('https://x.test/app/__gb_busy__', JSON.stringify({ at: Date.now() - 60000 }));
  await sw2.fire('install', {});
  assert.equal(sw2.calls.skipped, 1);
});

test('내용은 push 이벤트 안에서 바로 읽는다 (기다린 뒤 내용이 비는 브라우저 대비)', async () => {
  const sw = makeSw({ ok: true, note: null });
  const data = { v: 1, id: 'N9', k: 'test', t: '알림이 켜졌습니다.', u: '#/' };
  let alive = true;
  const ev = { get data() { return alive ? { text: () => JSON.stringify(data), json: () => data } : null; } };
  queueMicrotask(() => { alive = false; });
  await sw.fire('push', ev);
  assert.equal(sw.calls.n, 0, '되묻지 않음');
  assert.equal(sw.shown[0].text, '알림이 켜졌습니다.');
});

test('띄운 뒤 서버에 무엇을 띄웠는지 알린다 (push_ack)', async () => {
  const sw = makeSw({ ok: true, note: { id: 'N2', text: '밤사이 작성이 필요한 지출이 1건 있습니다.', url: '#/r/AB12?chain=1' } });
  await sw.fire('push', { data: { text: () => JSON.stringify({ v: 1, id: 'N1', t: '알림이 켜졌습니다.', u: '#/' }) } });
  await sw.fire('push', {});
  assert.deepEqual(sw.calls.acks.map((a) => [a.path, a.note_id, a.ver, a.token]), [['enc', 'N1', 'v57', 't'], ['fetch', 'N2', 'v57', 't']]);
  assert.equal(sw.shown.length, 2);
});
