// 웹 푸시 켜기와 끄기 (FR-I13~I16).
// 서버(Apps Script)는 내용 없는 푸시만 보낸다. 서비스 워커가 깨어나 push_note로 한 줄 문구와 열 주소를 받아 보여 준다.
// 그래서 서비스 워커가 쓸 저장소 주소와 쓰기 토큰을 이 기기의 Cache Storage(gb-config)에 둔다 (앱과 같은 출처, 밖으로 나가지 않음).

import { call, getConfig } from './api.js';

const CONFIG_CACHE = 'gb-config';
const CONFIG_KEY = './__gb_config__';
const OPEN_KEY = './__gb_open__';

/** iPhone은 홈 화면에 추가한 앱에서만 푸시가 된다 (iOS 16.4 이상). */
export function pushSupported() {
  return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window && location.protocol === 'https:';
}

export function isStandalone() {
  return navigator.standalone === true || (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches);
}

/** 서비스 워커가 읽을 설정을 맞춘다. 설정이 비면 지운다. */
export async function syncSwConfig() {
  if (!('caches' in window)) return;
  try {
    const c = await caches.open(CONFIG_CACHE);
    const { url, token } = getConfig();
    if (!url || !token) { await c.delete(CONFIG_KEY); return; }
    await c.put(CONFIG_KEY, new Response(JSON.stringify({ url, token }), { headers: { 'Content-Type': 'application/json' } }));
  } catch (e) { /* 사생활 보호 모드 등: 푸시만 문구 없이 뜬다 */ }
}

/**
 * 알림을 눌렀을 때 서비스 워커가 남긴 열 주소 (1분 안의 것만). 읽으면 지운다.
 * iPhone은 알림으로 앱을 열 때 주소를 무시하거나 메시지를 잃기도 해서 앱이 직접 읽어 간다.
 */
export async function takePendingOpen(now = Date.now()) {
  if (!('caches' in window)) return null;
  try {
    const c = await caches.open(CONFIG_CACHE);
    const r = await c.match(OPEN_KEY);
    if (!r) return null;
    await c.delete(OPEN_KEY);
    const v = await r.json();
    const ok = v && typeof v.url === 'string' && /^#\/[0-9A-Za-z/_?=&.-]{0,120}$/.test(v.url) && now - Number(v.at) < 60000 && now - Number(v.at) > -5000;
    return ok ? v.url : null;
  } catch (e) { return null; }
}

export function b64urlToBytes(s) {
  const b64 = String(s).replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((String(s).length + 3) % 4);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function sameKey(a, b) {
  if (!a || !b) return false;
  const x = new Uint8Array(a);
  if (x.length !== b.length) return false;
  return x.every((v, i) => v === b[i]);
}

async function registration() {
  return navigator.serviceWorker.ready;
}

/** 'on' | 'off' | 'denied' */
export async function pushState() {
  if (!pushSupported()) return 'off';
  if (Notification.permission === 'denied') return 'denied';
  const sub = await (await registration()).pushManager.getSubscription();
  return sub && Notification.permission === 'granted' ? 'on' : 'off';
}

/** 서버 공개키. 누르기 전에 미리 받아 둔다 (iPhone은 누른 순간에 이어서 구독해야 한다). */
export async function fetchPushKey() {
  return (await call('push_key', {}, 15000)).key;
}

class PushError extends Error {
  constructor(code) { super(code); this.code = code; }
}

/** 버튼을 누른 순간 바로 부른다. keyB64는 fetchPushKey로 받아 둔 값. */
export async function enablePush(keyB64) {
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') throw new PushError('denied');
  if (!keyB64) throw new PushError('no_key');
  const key = b64urlToBytes(keyB64);
  const reg = await registration();
  let sub = await reg.pushManager.getSubscription();
  if (sub && !sameKey(sub.options && sub.options.applicationServerKey, key)) {
    await sub.unsubscribe();
    sub = null;
  }
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  await syncSwConfig();
  await call('push_subscribe', { endpoint: sub.endpoint }, 15000);
}

const SYNC_KEY = 'gb-push-sync';
const SYNC_EVERY_MS = 12 * 60 * 60 * 1000;

/**
 * 앱이 켜질 때: 폰에 구독이 살아 있으면 12시간에 한 번 그 주소를 서버에 다시 올린다 (FR-I13, 2026-12-17).
 * 서버가 404나 410을 받아 지웠거나 아이폰이 주소를 바꿨어도 이렇게 되살아난다. 서버는 같은 주소를 한 번만 둔다.
 */
export async function refreshPush(now = Date.now()) {
  if (!pushSupported() || Notification.permission !== 'granted') return false;
  let last = 0;
  try { last = Number(localStorage.getItem(SYNC_KEY) || 0); } catch (e) { /* 저장 못 하면 매번 올린다 */ }
  if (now - last < SYNC_EVERY_MS && now >= last) return false;
  const sub = await (await registration()).pushManager.getSubscription();
  if (!sub) return false;
  await syncSwConfig();
  await call('push_subscribe', { endpoint: sub.endpoint }, 15000);
  try { localStorage.setItem(SYNC_KEY, String(now)); } catch (e) { /* 다음에 다시 올린다 */ }
  return true;
}

export async function disablePush() {
  const sub = await (await registration()).pushManager.getSubscription();
  if (!sub) return;
  try { await call('push_unsubscribe', { endpoint: sub.endpoint }, 15000); } catch (e) { /* 서버에서는 410으로 곧 지워진다 */ }
  await sub.unsubscribe();
}

/** 시험 알림. 푸시 서비스가 돌려준 상태 코드를 그대로 준다 (201이면 보냄). */
export async function testPush() {
  const r = await call('push_test', {}, 30000);
  return r.results || [];
}
