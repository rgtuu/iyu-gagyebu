// 가계부 PWA: 홈(#/), 기록 입력(#/r/<id>, record.js), 직접 입력(#/new), 설정(#/settings), 분석(#/report), 검색(#/search).
// 화면의 모든 글자는 textContent로 넣는다 (사용자 글자와 서버 글자를 HTML로 해석하지 않는다).

import { won, timeLabel, isoKst, memoText, shortWon, monthOf, shiftMonth, monthWeeks, dayLabel, agoLabel } from './format.js';
import {
  SOURCE_LABEL, quickIcon, normalizeQuick, sameQuick, quickSyncPlan, RETRY_CODES, applyQueue, nextPendingId,
  parseRoute, flushQueue, serverHas, isIncoming, topCats, compareLine, pickDay, isSettled,
} from './logic.js';
import { call, isConfigured, getConfig } from './api.js';
import { syncSwConfig, takePendingOpen, refreshPush } from './push.js';
import { queueStore } from './queue.js';
import { loadSavedFont } from './font.js';
import { brandFor } from './brands.js';
import { setupPull } from './pull.js';

const KEY_CATS = 'gb.categories';
// 카테고리 9개 (2026-12-15 결정에 자기계발을 더함, FR-R43). 서버 categories를 받으면 그것으로 바뀐다.
const DEFAULT_CATS = [
  ['food', '식비'], ['cafe', '카페'], ['tobacco', '담배'], ['cvs', '편의점'],
  ['shop', '쇼핑'], ['living', '생활'], ['sub', '구독'], ['self', '자기계발'], ['medical', '의료'], ['other', '기타'],
].map(([id, name], i) => ({ id, name, order: i + 1, hidden: false }));

const state = {
  list: null, // 서버 목록 (메모리에만 둔다)
  listError: null,
  ops: [], // 아직 못 보낸 작업
  cats: loadCats(),
  flushing: false,
  lastFlush: null,
  quickOld: false, // 서버가 quick_set을 모름 (Apps Script를 아직 새 버전으로 올리지 않음)
  redrawQuick: [], // 서버 목록이 늦게 왔을 때 버튼 줄만 다시 그리는 함수들
  homeMonth: null, // 홈에 보이는 달 'YYYY-MM' (null이면 이번 달)
  months: {}, // 지난 달 응답 (메모리에만)
  calOpen: false,
  homeDay: null, // 홈에서 고른 날 { month, day } (null이면 이번 달은 오늘, 지난 달은 마지막 기록 날)
  homeScroll: null, // 홈을 떠날 때 자리 (돌아오면 그 자리로)
  listAt: null, // 지금 목록이 폰 사본이면 그 사본을 받은 때 (NFR-R06)
};

const app = document.getElementById('app');

/* ---------- 작은 DOM 도우미 ---------- */

function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k in el && k !== 'list') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) {
    if (kid === null || kid === undefined || kid === false) continue;
    el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return el;
}

/** 토스페이스 이모지 그림 (img/emoji). 글자가 아니라 장식이라 읽지 않게 둔다. */
function emoji(name) {
  return h('img', { class: 'emo', src: `img/emoji/${name}.png`, alt: '', 'aria-hidden': 'true', draggable: false });
}

function txIcon(t) {
  if (t.kind === 'DEPOSIT' || t.kind === 'REFUND') return 'moneybag';
  if (t.source === 'COUPANG') return 'package';
  if (t.source === 'HANA_BANK') return 'bank';
  if (t.source === 'MANUAL') return 'pencil';
  return 'card';
}

// 가게 앱 아이콘을 못 불러온 가게는 이번 실행 동안 다시 시도하지 않는다.
const brandFailed = new Set();

/** 목록 왼쪽 동그라미: 아는 가게면 그 앱 아이콘, 아니면 이모지. 아이콘을 못 불러오면 이모지로 바꾼다. */
function txAvatar(t) {
  const b = brandFor(t);
  const fallback = () => h('span', { class: 'tx-ic' }, emoji(txIcon(t)));
  if (!b || brandFailed.has(b.id)) return fallback();
  const box = h('span', { class: 'tx-ic brand' });
  box.append(h('img', {
    class: 'brand-ic', alt: '', 'aria-hidden': 'true', loading: 'lazy', decoding: 'async',
    referrerPolicy: 'no-referrer', draggable: false,
    onerror: () => { brandFailed.add(b.id); box.replaceWith(fallback()); },
    src: b.url,
  }));
  return box;
}

/* ---------- 빠른 버튼 (FR-L11, FR-S11) ---------- */
// 목록의 원본은 시트 settings 탭이고, 기기마다 사본(localStorage gb.quick)을 둔다.
// 홈 화면 앱과 단축어가 여는 Safari 화면은 저장 공간이 따로라서 시트를 거쳐 같아진다.
// 사본이 없거나 깨졌으면 담배, 커피. 서버를 새 버전으로 올리기 전에는 사본만 쓴다.
const KEY_QUICK = 'gb.quick';

function loadQuick() {
  try { return normalizeQuick(JSON.parse(localStorage.getItem(KEY_QUICK) || 'null')); } catch (e) { return normalizeQuick(null); }
}

const KEY_QUICK_DIRTY = 'gb.quick_dirty';

function storeQuick(list) {
  try { localStorage.setItem(KEY_QUICK, JSON.stringify(normalizeQuick(list))); return true; } catch (e) { return false; }
}

const quickDirty = () => localStorage.getItem(KEY_QUICK_DIRTY) || '';
// 아직 못 보낸 빠른 버튼 변경. 예전 서버라 보낼 곳이 없으면 대기로 세지 않는다.
const quickWaiting = () => Boolean(quickDirty()) && !state.quickOld;

/** 설정에서 고친 목록: 이 기기 사본에 쓰고, 보낼 표시를 한 뒤 뒤에서 시트로 보낸다 (FR-S11). */
function saveQuick(list) {
  if (!storeQuick(list)) { toast('저장하지 못했어요'); return; }
  try { localStorage.setItem(KEY_QUICK_DIRTY, Date.now().toString(36) + randomHex()); } catch (e) { /* 다음 저장 때 다시 */ }
  flush();
}

/** 서버 목록을 이 기기 사본으로 쓴다. 바뀌었으면 보이는 버튼 줄만 다시 그린다. */
function adoptQuick(list) {
  const had = localStorage.getItem(KEY_QUICK) !== null;
  if (had && sameQuick(list, loadQuick())) return;
  storeQuick(list);
  state.redrawQuick.forEach((f) => f());
}

/** list 응답의 quick을 받아 정한다 (logic.js quickSyncPlan). */
async function applyServerQuick(server) {
  if (server !== undefined) state.quickOld = false;
  const plan = quickSyncPlan(server, { dirty: Boolean(quickDirty()), hasLocal: localStorage.getItem(KEY_QUICK) !== null });
  if (plan === 'adopt') adoptQuick(server);
  if (plan !== 'migrate') return;
  try {
    const r = await call('quick_set', { quick: loadQuick(), if_empty: true });
    if (!quickDirty()) adoptQuick(r.quick);
  } catch (e) { /* 다음에 목록을 받을 때 다시 */ }
}

/** 못 보낸 빠른 버튼 변경을 보낸다. 마지막 목록 하나만 보내면 된다. */
async function syncQuick() {
  const stamp = quickDirty();
  if (!stamp) return;
  try {
    const r = await call('quick_set', { quick: loadQuick() });
    state.quickOld = false;
    if (quickDirty() === stamp) {
      localStorage.removeItem(KEY_QUICK_DIRTY);
      adoptQuick(r.quick);
    }
  } catch (e) {
    const code = e.code || 'network';
    if (code === 'unknown_action') { // 서버를 새 버전으로 올리면 그때 보낸다
      if (!state.quickOld) { state.quickOld = true; state.redrawQuick.forEach((f) => f()); }
    }
    else if (!RETRY_CODES.has(code) && quickDirty() === stamp) {
      localStorage.removeItem(KEY_QUICK_DIRTY);
      toast(`빠른 버튼을 보내지 못했어요 (${code})`);
    }
  }
}

/** 빠른 버튼 그림 (토스페이스, img/emoji). */
function quickImg(id) {
  const ic = quickIcon(id);
  return ic ? h('img', { class: 'emo', src: `img/emoji/${ic.file}`, alt: '', 'aria-hidden': 'true', draggable: false }) : null;
}

/** 버튼 얼굴: 그림 모드면 그림만, 글자 모드면 이유 글자. */
function quickFace(q) {
  return q.mode === 'icon' && quickIcon(q.icon) ? quickImg(q.icon) : h('span', { text: q.reason });
}

function toast(msg, action) {
  document.querySelectorAll('.toast').forEach((t) => t.remove());
  const t = h('div', { class: 'toast', role: 'status' }, h('span', { text: msg }),
    action ? h('button', { class: 'toast-btn', onclick: () => { t.remove(); action.run(); } }, action.label) : null);
  document.body.append(t);
  setTimeout(() => t.remove(), action ? 4000 : 1800);
}

function go(hash) {
  if (location.hash === hash) render();
  else location.hash = hash;
}

/* ---------- 데이터 ---------- */

function loadCats() {
  try {
    const c = JSON.parse(localStorage.getItem(KEY_CATS) || 'null');
    if (Array.isArray(c) && c.length) return c;
  } catch (e) { /* 캐시가 깨졌으면 기본값 */ }
  return DEFAULT_CATS;
}

function catName(id) {
  if (id === 'none') return '미분류';
  const c = state.cats.find((x) => x.id === id);
  return c ? c.name : '';
}

const activeCats = () => state.cats.filter((c) => !c.hidden).sort((a, b) => (a.order || 0) - (b.order || 0));

function view() {
  return applyQueue(state.list, state.ops, isoKst(Date.now()));
}

function findTx(id) {
  const v = view();
  if (!v) return null;
  const md = monthData();
  const found = state.search && state.search.res ? state.search.res.results : [];
  return [...v.failed, ...v.pending, ...v.recent, ...(md && md.transactions ? monthTxs(md) : []), ...found].find((t) => t.id === id) || null;
}

async function refreshOps() {
  try { state.ops = await queueStore.all(); } catch (e) { state.ops = []; }
}

/* 직전 화면 사본 (NFR-R06): 이번 달과 지난달 응답을 폰에 두고 앱을 열면 먼저 그린다. 토큰은 여기 두지 않는다. */
const KEY_CACHE = 'gb.cache';
function readCache() {
  try {
    const c = JSON.parse(localStorage.getItem(KEY_CACHE) || 'null');
    return c && c.url === getConfig().url ? c : null;
  } catch (e) { return null; }
}
function saveCache() {
  const cur = monthOf(Date.now());
  const prev = shiftMonth(cur, -1);
  const old = readCache() || {};
  const p = state.months[prev];
  const c = {
    url: getConfig().url,
    at: Date.now(),
    list: state.list && state.list.month === cur ? state.list : null,
    prev: p && p.month ? p : old.prev && old.prev.month === prev ? old.prev : null,
  };
  try { localStorage.setItem(KEY_CACHE, JSON.stringify(c)); } catch (e) { /* 자리가 없으면 사본 없이 */ }
}
function useCache() {
  const c = readCache();
  if (!c) return;
  const cur = monthOf(Date.now());
  const prev = shiftMonth(cur, -1);
  for (const d of [c.list, c.prev]) {
    if (!d || !d.month) continue;
    if (d.month === cur && !state.list) { state.list = d; state.listAt = c.at; }
    else if (d.month === prev && !state.months[prev]) state.months[prev] = d;
  }
}
const sameData = (a, b) => !!a && JSON.stringify(a) === JSON.stringify(b);
// 시트가 열려 있으면 다시 그리지 않는다 (고르는 중인 것을 덮지 않음). 저장하면 다시 그린다.
const busy = () => document.documentElement.classList.contains('sheet-open');

/** 서버에서 목록을 받는다. 화면을 다시 그려야 하면 true. */
async function loadList() {
  if (!isConfigured()) return false;
  try {
    let r;
    try { r = await call('month'); } catch (e) { if (e.code !== 'unknown_action') throw e; r = await call('list'); }
    const changed = !sameData(state.list, r);
    state.list = r;
    state.listError = null;
    if (state.listAt) { state.listAt = null; document.querySelectorAll('.ago').forEach((x) => x.remove()); }
    saveCache();
    if (Array.isArray(r.features)) try { localStorage.setItem(KEY_FEATURES, JSON.stringify(r.features)); } catch (e) { /* 다음에 */ }
    applyServerQuick(r.quick);
    return changed;
  } catch (e) {
    state.listError = e.code || 'network';
    return !state.list;
  }
}

async function loadCategories() {
  if (!isConfigured()) return;
  try {
    const r = await call('categories');
    if (Array.isArray(r.categories) && r.categories.length) {
      state.cats = r.categories;
      localStorage.setItem(KEY_CATS, JSON.stringify(r.categories));
    }
  } catch (e) { /* 캐시로 계속 */ }
}

/** 작업을 큐에 넣고 화면에 바로 반영한 뒤 뒤에서 보낸다 (NFR-03, NFR-04). */
async function enqueue(action, body) {
  await queueStore.add({ action, body });
  await refreshOps();
  flush();
}

async function flush() {
  if (state.flushing || !isConfigured()) return;
  state.flushing = true;
  let redraw = true;
  try {
    const before = state.ops.length;
    const r = await flushQueue(queueStore, call);
    state.lastFlush = r;
    if (!r.stopped) await syncQuick();
    if (r.dropped.length) toast(`보내지 못한 작업 ${r.dropped.length}건을 버렸어요 (${r.dropped[0].code})`);
    await refreshOps();
    // 보낼 것이 없었으면 홈을 건드리지 않는다 (NFR-R06).
    redraw = before > 0 || r.dropped.length > 0 || state.ops.length !== before;
    if (r.sent > 0) await loadList();
    if (r.sent > 0 && parseRoute(location.hash).name === 'report') render();
  } finally {
    state.flushing = false;
    if (redraw && parseRoute(location.hash).name === 'home' && !busy()) render();
  }
}

/* ---------- 공통 조각 ---------- */

function topbar(title, left, right) {
  return h('header', { class: 'topbar' }, left || h('span', { class: 'tb-side' }), h('h1', { text: title }), right || h('span', { class: 'tb-side' }));
}

function backBtn(label = '‹ 홈', to = '#/') {
  return h('button', { class: 'tb-side link', onclick: () => go(to) }, label);
}

function queueBadge() {
  const n = state.ops.length + (quickWaiting() ? 1 : 0);
  if (!n) return null;
  return h('div', { class: 'banner wait' }, `전송 대기 ${n}건`);
}

// 서버가 아는 기능. 목록을 받기 전(기록 화면으로 바로 연 때)에는 마지막으로 받은 것을 쓴다 (FR-R29).
const KEY_FEATURES = 'gb.features';
function has(feature) {
  if (state.list) return serverHas(state.list, feature);
  try { return serverHas({ features: JSON.parse(localStorage.getItem(KEY_FEATURES) || '[]') }, feature); } catch (e) { return false; }
}
const hasReport = () => has('report');

/** 보고 화면 코드 (pwa/js/report.js). 처음 쓸 때 받는다. */
let reportMod = null;
function reportModule() {
  if (!reportMod) {
    reportMod = import('./report.js').then((m) => {
      m.setup({ state, app, h, go, topbar, backBtn, queueBadge, catName, activeCats, enqueue, toast, txAvatar, setupNeeded, has, parseRoute, monthData, loadList, loadMonth, monthTxs, homeMonth, loadQuick });
      return m;
    }).catch((e) => { reportMod = null; throw e; });
  }
  return reportMod;
}

/** 설정 화면 코드 (pwa/js/settings.js). 처음 쓸 때 받는다. */
let settingsMod = null;
function settingsModule() {
  if (!settingsMod) {
    settingsMod = import('./settings.js').then((m) => {
      m.setup({ state, KEY_CATS, h, go, loadList, flush, topbar, backBtn, labeled, toast, quickWaiting, reportModule, has, loadQuick, saveQuick, quickFace, quickImg, quickDirty, render });
      return m;
    }).catch((e) => { settingsMod = null; throw e; });
  }
  return settingsMod;
}

/** 검색 화면 코드 (pwa/js/search.js, FR-L17). 처음 쓸 때 받는다. */
let searchMod = null;
function searchModule() {
  if (!searchMod) {
    searchMod = import('./search.js').then((m) => {
      m.setup({ state, h, go, topbar, backBtn, txRow, has, localTxs, withQueue });
      return m;
    }).catch((e) => { searchMod = null; throw e; });
  }
  return searchMod;
}
/** 폰에 있는 이번 달과 지난달 기록 (아직 못 보낸 작업을 얹은 것). */
function localTxs() {
  const prev = state.months[shiftMonth(monthOf(Date.now()), -1)];
  return [state.list, prev].filter((md) => md && md.month && md.transactions).flatMap(monthTxs);
}
/** 서버 결과에 아직 못 보낸 작업(이유 고침 등)을 얹는다. 결과에 없던 기록은 더하지 않는다. */
function withQueue(txs) {
  const ids = new Set(txs.map((t) => t.id));
  return applyQueue({ recent: txs, pending: [], failed: [] }, state.ops, isoKst(Date.now()), Infinity).recent
    .filter((t) => ids.has(t.id)).sort((a, b) => String(b.occurred_at).localeCompare(String(a.occurred_at)));
}

// 홈 위쪽: 왼쪽에 ₩ 표시, 가운데에 달 이동, 오른쪽에 검색 돋보기와 설정 톱니바퀴 (FR-L16, FR-L17, 사용자 결정 2026-12-17).
function homeBar(nav) {
  const right = h('span', { class: 'tb-icons' },
    nav ? h('button', { class: 'gear-btn', 'aria-label': '검색', onclick: () => { state.search = null; state.searchScroll = 0; go('#/search'); } },
      h('img', { class: 'emo', src: 'img/emoji/toss/u1F50D.svg', alt: '', 'aria-hidden': 'true', draggable: false })) : null,
    h('button', { class: 'gear-btn', 'aria-label': '설정', onclick: () => go('#/settings') }, emoji('gear')));
  if (!nav) {
    return h('header', { class: 'topbar home' },
      h('h1', { class: 'home-mark' }, h('img', { class: 'won-mark', src: 'img/won-mark.png', alt: '가계부', width: '41', height: '34' })), right);
  }
  const cur = monthOf(Date.now());
  const m = homeMonth();
  const [y, mo] = m.split('-').map(Number);
  const move = (dm) => { state.homeMonth = shiftMonth(m, dm); state.calOpen = false; state.homeDay = null; render(); loadMonth(state.homeMonth); };
  return h('header', { class: 'topbar home has-nav' },
    h('span', { class: 'home-mark' }, h('img', { class: 'won-mark', src: 'img/won-mark.png', alt: '가계부', width: '41', height: '34' })),
    h('div', { class: 'mnav' },
      h('button', { class: 'mnav-b', 'aria-label': '지난달', onclick: () => move(-1) }, '‹'),
      h('h1', { class: 'mnav-t', text: (String(y) === cur.slice(0, 4) ? '' : String(y).slice(2) + '년 ') + mo + '월' }),
      h('button', { class: 'mnav-b', 'aria-label': '다음 달', disabled: m >= cur, onclick: () => move(1) }, '›')),
    right);
}

function setupNeeded() {
  return h('main', { class: 'page' },
    homeBar(),
    h('section', { class: 'empty' },
      h('button', { class: 'btn primary', onclick: () => go('#/settings') }, '설정 열기')));
}

/* ---------- S2 홈 (FR-L16): 이번 달 합계, 묶음 막대, 달력, 날짜별 내역 ---------- */

const homeMonth = () => state.homeMonth || monthOf(Date.now());

/** 홈에 보일 달의 서버 응답. 이번 달은 list와 같은 응답(month)이다. */
function monthData() {
  const m = homeMonth();
  if (state.list && state.list.month === m) return state.list;
  return state.months[m] || null;
}

async function loadMonth(m) {
  if (!isConfigured() || m === monthOf(Date.now())) return;
  const old = state.months[m];
  try {
    state.months[m] = await call('month', { month: m });
    if (m === shiftMonth(monthOf(Date.now()), -1)) saveCache();
  } catch (e) { if (!old || !old.month) state.months[m] = { error: e.code || 'network' }; }
  if (sameData(old, state.months[m])) return;
  if (parseRoute(location.hash).name === 'home' && homeMonth() === m && !busy()) render();
}

/** 그 달 기록에 아직 못 보낸 작업을 얹는다. */
function monthTxs(md) {
  const v = applyQueue({ recent: md.transactions || [], pending: [], failed: [] }, state.ops, isoKst(Date.now()), Infinity);
  return v.recent.filter((t) => String(t.occurred_at).startsWith(md.month));
}

function renderHome() {
  if (!isConfigured()) return setupNeeded();
  const v = view();
  const md = monthData();
  const main = h('main', { class: 'page has-fab' }, homeBar(true));
  if (state.listAt && md === state.list) main.append(h('p', { class: 'ago', text: agoLabel(Date.now() - state.listAt) }));
  const err = md && md.error ? md.error : !md && state.list && !state.list.month ? 'old' : !md && !state.list ? state.listError : null;
  if (!md && !err || md && md.error === undefined && !md.month) {
    main.append(...homeSkeleton());
  } else if (err) {
    main.append(h('p', { class: 'muted center', text: err === 'old' ? '서버를 새 버전으로 올리면 보여요' : `불러오지 못했어요 (${err})` }),
      h('p', { class: 'center' }, h('button', { class: 'btn', onclick: async (ev) => {
        ev.currentTarget.disabled = true;
        state.listError = null;
        delete state.months[homeMonth()];
        render();
        await loadList();
        await loadMonth(homeMonth());
        if (parseRoute(location.hash).name === 'home') render();
      } }, '다시 불러오기')));
  } else {
    const isCur = md.today > 0;
    const c = compareLine(md, isCur);
    const tops = topCats(md.by_category);
    const bar = h('div', { class: 'stack', 'aria-hidden': 'true' }, ...tops.map((t) => {
      const s = h('span', { class: 'stack-p' + (t.color ? '' : ' rest') });
      s.style.width = t.pct + '%';
      if (t.color) s.style.background = t.color;
      return s;
    }));
    const legend = h('div', { class: 'legend' }, ...tops.map((t) => h('span', { class: 'lg' },
      h('i', { class: 'lg-dot' + (t.color ? '' : ' rest'), style: t.color ? `background:${t.color}` : null }), t.name)));
    const summary = h('section', { class: 'summary hm' },
      h('div', { class: 'hm-top' },
        h('div', { class: 'hm-sum' }, h('span', { class: 'sum-l', text: `${Number(md.month.slice(5))}월 쓴 돈` }), h('span', { class: 'hm-total', text: won(md.total) })),
        hasReport() ? h('button', { class: 'hm-an', onclick: () => go('#/report') }, '분석') : null),
      // 「쇼핑에 제일 많이 썼어요」를 누르면 그 카테고리 목록으로 (FR-R32).
      c.text || c.amt ? h('p', { class: 'hm-cmp' + (c.cat && hasReport() ? ' tap' : ''), onclick: c.cat && hasReport() ? () => go('#/report/c/' + c.cat) : null },
        c.pre || '', c.amt ? h('span', { class: 'dep', text: won(c.amt).slice(1) + '원' }) : '', c.text, c.cat && hasReport() ? h('span', { class: 'chev', text: ' ›' }) : '') : null,
      tops.length ? bar : null, tops.length ? legend : null);
    if (isCur && v && v.pending.length) {
      const oldest = nextPendingId(v, null);
      summary.append(h('button', {
        class: 'card pending',
        onclick: () => oldest && go(`#/r/${oldest}?chain=1`),
      }, emoji('memo'), h('span', { class: 'card-title', text: `이유 비어 있음 ${v.pending.length}건` }), h('span', { class: 'card-go', text: '›' })));
    }
    main.append(summary, calendar(md));
  }
  const qb = queueBadge();
  if (qb) main.append(qb);
  if (md && md.month) main.append(dayList(md));
  main.append(h('button', { class: 'fab', onclick: () => go('#/new') }, '+ 직접 입력'));
  return main;
}

/** 달력: 기본은 한 주 띠, ⌄로 월 전체 (FR-L16, FR-R35). */
function calendar(md) {
  const weeks = monthWeeks(md.month);
  const today = md.today;
  // 접힌 띠는 고른 날이 든 주 (FR-L16)
  const sel = pickDay(md, state.homeDay);
  const pick = weeks.find((w) => w.includes(sel)) || weeks[0];
  const shown = state.calOpen ? weeks : [pick];
  const cell = (d) => {
    if (!d) return h('span', { class: 'cd empty' });
    const x = md.days[d - 1] || {};
    return h('button', {
      class: 'cd' + (d === today ? ' today' : '') + (d === sel ? ' sel' : '') + (today && d > today ? ' fut' : ''),
      'aria-label': `${d}일`, 'aria-pressed': d === sel ? 'true' : 'false', disabled: today && d > today,
      onclick: () => { state.homeDay = { month: md.month, day: d }; render(); },
    },
    h('i', { class: 'cd-dot' + (x.pending ? ' on' : '') }),
    h('span', { class: 'cd-n', text: d }),
    // 금액은 숫자로 다 쓴다. 안 들어가면 fitCal이 그 칸만 줄인다 (사용자 결정 2026-12-17).
    // 1,000원보다 작으면 「+1원」처럼 원을 붙인다 (「+1」은 뜻이 안 읽힘, 2026-12-18).
    x.in ? h('span', { class: 'cd-in', text: '+' + calWon(x.in), 'data-short': '+' + calShort(x.in) }) : null,
    x.out ? h('span', { class: 'cd-out' + (x.big ? ' big' : ''), text: '-' + calWon(x.out), 'data-short': '-' + calShort(x.out) }) : null);
  };
  return h('section', { class: 'cal' },
    h('div', { class: 'cal-wd', 'aria-hidden': 'true' }, ...['일', '월', '화', '수', '목', '금', '토'].map((w) => h('span', { text: w }))),
    ...shown.map((w) => h('div', { class: 'cal-w' }, ...w.map(cell))),
    h('button', { class: 'cal-tg', 'aria-label': state.calOpen ? '달력 접기' : '달력 펼치기', onclick: () => { state.calOpen = !state.calOpen; render(); } },
      state.calOpen ? '⌃' : '⌄'));
}

/** 달력 칸 금액: 쉼표 숫자, 1,000원보다 작으면 뒤에 원 (FR-L16). */
const calWon = (v) => won(v).slice(1) + (Math.abs(v) < 1000 ? '원' : '');
const calShort = (v) => shortWon(v) + (Math.abs(v) < 1000 ? '원' : '');

/** 달력 칸에 안 들어가는 금액은 글씨를 8px까지 줄이고 그래도 넘치면 만 단위로. 말줄임은 쓰지 않는다. */
function fitCal(root) {
  for (const el of root.querySelectorAll('.cd-in, .cd-out')) {
    el.dataset.full = el.dataset.full || el.textContent;
    el.textContent = el.dataset.full;
    el.style.fontSize = '';
    const box = el.parentElement.clientWidth - 2;
    let size = 10.5;
    while (el.offsetWidth > box && size > 8) { size -= 0.5; el.style.fontSize = size + 'px'; }
    if (el.offsetWidth > box) { el.textContent = el.dataset.short; el.style.fontSize = ''; }
  }
}

/** 고른 날 하루의 내역 (사용자 결정 2026-12-17). 머리글 오른쪽에 그날 나간 돈과 들어온 돈. */
function dayList(md) {
  const now = Date.now();
  const d = pickDay(md, state.homeDay);
  const prefix = md.month + '-' + String(d).padStart(2, '0');
  const txs = monthTxs(md).filter((t) => String(t.occurred_at).startsWith(prefix));
  const x = md.days[d - 1] || {};
  const box = h('section', { class: 'list-card days' },
    h('div', { class: 'day-hd' },
      h('h2', { class: 'day-h', text: dayLabel(md.month, d) }),
      h('span', { class: 'day-sum' },
        x.in ? h('span', { class: 'cd-in', text: '+' + won(x.in).slice(1) + '원' }) : null,
        x.out ? h('span', { text: '-' + won(x.out).slice(1) + '원' }) : null)));
  if (txs.length) box.append(h('ul', { class: 'txlist' }, ...txs.map((t) => txRow(t, now, t.status === 'PARSE_FAILED'))));
  else box.append(h('p', { class: 'muted center pad', text: '이 날은 기록이 없어요' }));
  return box;
}

/** 홈 뼈대: 합계 카드와 기록 다섯 줄. pwa/index.html의 첫 화면 뼈대와 같은 모양이다. */
function homeSkeleton() {
  const bar = (cls) => h('span', { class: 'sk ' + cls });
  const rows = h('ul', { class: 'txlist' });
  for (let i = 0; i < 5; i++) {
    rows.append(h('li', { class: 'tx sk-row' },
      h('span', { class: 'sk sk-ic' }),
      h('span', { class: 'tx-main' }, bar('sk-r'), bar('sk-sub')),
      h('span', { class: 'tx-side' }, bar('sk-amt'), bar('sk-time'))));
  }
  return [
    h('section', { class: 'summary skeleton', 'aria-busy': 'true' },
      h('span', { class: 'sr-only', text: '불러오는 중' }),
      h('div', { class: 'sum-today', 'aria-hidden': 'true' }, bar('sk-label'), bar('sk-today')),
      h('div', { class: 'sum-row', 'aria-hidden': 'true' },
        h('div', { class: 'sum' }, bar('sk-small'), bar('sk-mid')),
        h('div', { class: 'sum' }, bar('sk-small'), bar('sk-mid')))),
    h('section', { class: 'list-card skeleton', 'aria-hidden': 'true' }, bar('sk-sec'), rows),
  ];
}

function txRow(t, now, failed, to) {
  const local = String(t.id).startsWith('local:');
  const kindTag = t.kind === 'TOPUP' ? '충전' : t.kind === 'DEPOSIT' ? '입금' : t.kind === 'REFUND' ? '환불' : t.kind === 'TRANSFER' ? '이동' : '';
  const noReason = failed ? '금액을 읽지 못했어요' : t.kind === 'TOPUP' ? '충전' : t.kind === 'DEPOSIT' ? '입금' : t.kind === 'TRANSFER' ? '내 계좌 이동' : ''; // 이유 없는 결제는 빈칸으로 둔다 (사용자 결정 2026-12-14)
  // 쿠팡 주문은 이유 대신 메모(상품명)를 크게 보인다.
  const memo = memoText(t.memo);
  const memoAsReason = !t.reason && t.source === 'COUPANG' && memo;
  // 제목은 검정, 내 계좌 이동만 회색 (사용자 결정 2026-12-16).
  const reason = h('span', { class: 'r' + (t.kind === 'TRANSFER' || failed && !t.reason ? ' none' : ''), text: t.reason || memoAsReason || noReason });
  const src = SOURCE_LABEL[t.source] || t.source;
  // 목록에는 출처(은행 이름)를 빼고 가맹점만 보인다. 가맹점이 없을 때만 출처를 쓴다 (사용자 결정 2026-12-14).
  // 입금에는 카테고리를 보이지 않는다: 정산인지 아닌지 목록에서 알 수 없게 한다 (사용자 결정 2026-12-15).
  // 담배를 나눈 결제는 「담배 4,800 / 식비 3,700」처럼 나눈 금액으로 (FR-R25, 2026-12-17).
  // 정산된 지출은 카테고리 대신 「정산됨」이고 금액은 흐리게 (FR-R45, 사용자 요청 2026-12-18).
  // 돌려받은 돈을 빼고 남은 차액은 지출로 세고 「정산됨 / 차액 7,400」처럼 쓴다 (「차액은 지출로 둠」).
  const settled = isSettled(t) && t.kind === 'PAYMENT';
  const cat = t.kind === 'DEPOSIT' || t.kind === 'TRANSFER' ? ''
    : settled ? '정산됨' + (t.settle_rest > 0 ? ' / 차액 ' + won(t.settle_rest).slice(1) : '')
    : Array.isArray(t.split) && t.split.length > 1 ? t.split.map((p) => catName(p.cat) + ' ' + won(p.amount).slice(1)).join(' / ')
      : catName(t.category_id && t.cat && t.cat !== 'none' ? t.cat : t.category_id); // 저장 칸이 있으면 서버가 정한 화면 카테고리 (편의점 커피는 카페)
  const sub = [t.merchant || src, cat, t.reason || memoAsReason ? '' : memo].filter(Boolean).join(' / ');
  // 들어온 돈은 +. 색은 app.css (사용자 결정 2026-12-16). 충전은 합계에 넣지 않아 흐리게 (2026-12-17).
  const incoming = isIncoming(t);
  const amtText = failed ? '₩?' : (incoming ? '+' : '') + won(Math.abs(t.amount));
  const amtClass = 'amt' + (t.kind === 'DEPOSIT' ? ' dep' : t.kind === 'REFUND' ? ' plus'
    : t.kind === 'TRANSFER' ? (incoming ? ' moved' : ' moved-out') : t.kind === 'TOPUP' || settled ? ' moved-out' : '');
  return h('li', null, h('button', {
    class: 'tx' + (failed ? ' failed' : '') + (t._queued ? ' queued' : '') + (settled ? ' settled' : ''),
    onclick: () => (local ? toast('아직 보내는 중이라 고칠 수 없어요') : go(to || `#/r/${t.id}`)),
  },
  txAvatar(t),
  h('span', { class: 'tx-main' }, reason, h('span', { class: 'sub', text: sub })),
  h('span', { class: 'tx-side' },
    h('span', { class: amtClass, text: amtText }),
    h('span', { class: 'sub', text: [kindTag, t._queued ? '대기' : '', timeLabel(t.occurred_at, now)].filter(Boolean).join(' ') }))));
}

/** 기록 화면 코드 (pwa/js/record.js). 처음 쓸 때 받고 앱이 켜진 뒤 미리 받아 둔다 (NFR-C02). */
let recordMod = null;
function recordModule() {
  if (!recordMod) {
    recordMod = import('./record.js').then((m) => {
      m.setup({ state, app, h, emoji, txIcon, go, topbar, backBtn, enqueue, toast, has, findTx, view, setupNeeded, labeled, loadQuick, quickFace });
      return m;
    }).catch((e) => { recordMod = null; throw e; });
  }
  return recordMod;
}
const recordFail = () => h('main', { class: 'page' }, topbar('기록', backBtn()), h('p', { class: 'muted center', text: '기록 화면을 열지 못했어요' }));

function labeled(label, input) {
  return h('label', { class: 'lab' }, h('span', { class: 'label', text: label }), input);
}

/* ---------- 라우터 ---------- */

let renderSeq = 0;
let lastHash = null;
async function render() {
  const seq = ++renderSeq;
  const route = parseRoute(location.hash);
  // 같은 화면을 다시 그리면 자리를 지키고, 홈을 떠날 때 자리를 남겨 돌아오면 그 자리로 (FR-L16).
  const same = location.hash === lastHash;
  // 검색 결과도 기록을 열었다 돌아오면 그 자리로 (FR-L17).
  const kept = (n) => n === 'home' || n === 'search';
  const from = parseRoute(lastHash).name;
  if (!same && kept(from)) state[from + 'Scroll'] = window.scrollY;
  const keepY = same ? window.scrollY : kept(route.name) ? state[route.name + 'Scroll'] || 0 : 0;
  lastHash = location.hash;
  state.redrawQuick = [];
  document.querySelectorAll('.saved').forEach((x) => x.remove());
  document.querySelectorAll('.sheet-wrap').forEach((x) => x.remove());
  document.documentElement.classList.remove('sheet-open');
  let node;
  if (route.name === 'home') node = renderHome();
  else if (route.name === 'settings') {
    try { node = (await settingsModule()).renderSettings(); }
    catch (e) { node = h('main', { class: 'page' }, topbar('설정', backBtn()), h('p', { class: 'muted center', text: '설정 화면을 열지 못했어요' })); }
  }
  else if (route.name === 'search') {
    try { node = isConfigured() ? (await searchModule()).renderSearch() : setupNeeded(); }
    catch (e) { node = h('main', { class: 'page' }, topbar('검색', backBtn()), h('p', { class: 'muted center', text: '검색 화면을 열지 못했어요' })); }
  }
  else if (route.name === 'new') {
    try { node = isConfigured() ? (await recordModule()).recordForm(null, route) : setupNeeded(); } catch (e) { node = recordFail(); }
  }
  else if (route.name === 'report') {
    try {
      node = await (await reportModule()).renderReport(route);
    } catch (e) {
      node = h('main', { class: 'page' }, topbar('분석', backBtn()), h('p', { class: 'muted center', text: '분석 화면을 열지 못했어요' }));
    }
  }
  else {
    try { node = await (await recordModule()).renderRecord(route); } catch (e) { node = recordFail(); }
  }
  if (node && seq === renderSeq) {
    app.replaceChildren(node);
    if (route.name === 'home') fitCal(node);
    window.scrollTo(0, keepY);
  }
}

/** 알림을 눌러 들어왔으면 그 화면으로 간다 (서비스 워커가 남긴 주소). */
async function openPending() {
  const u = await takePendingOpen();
  if (u && u !== location.hash) go(u);
  return !!u;
}

async function boot() {
  loadSavedFont();
  // 알림을 눌러 앱이 새로 켜졌으면 첫 화면을 그리기 전에 주소부터 바꾼다.
  const first = await takePendingOpen();
  if (first) history.replaceState(null, '', first);
  await refreshOps();
  window.addEventListener('hashchange', render);
  // 글꼴을 받거나 화면 폭이 바뀌면 달력 금액을 다시 잰다 (받기 전 글꼴은 폭이 달라서).
  const refit = () => { if (parseRoute(location.hash).name === 'home' && app.firstElementChild) fitCal(app.firstElementChild); };
  if (document.fonts) document.fonts.addEventListener('loadingdone', refit);
  window.addEventListener('resize', refit);
  window.addEventListener('online', flush);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') { openPending(); flush(); loadList().then((ch) => ch && parseRoute(location.hash).name === 'home' && !busy() && render()); }
  });
  setInterval(() => { if (state.ops.length || quickWaiting()) flush(); }, 30000);
  // 당겨서 새로고침 (FR-L15): 홈에서 시트가 닫혀 있을 때만.
  setupPull({
    target: app,
    enabled: () => isConfigured() && parseRoute(location.hash).name === 'home' && !document.documentElement.classList.contains('sheet-open'),
    onRefresh: async () => {
      flush();
      await Promise.all([loadList(), loadCategories(), refreshOps(), loadMonth(homeMonth())]);
      if (parseRoute(location.hash).name === 'home') render();
    },
  });
  if (isConfigured()) useCache();
  render();
  const [ch] = await Promise.all([loadList(), loadCategories()]);
  if (ch && parseRoute(location.hash).name === 'home' && !busy()) render();
  flush();
  recordModule().catch(() => {});
  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
    // 알림을 누르면 서비스 워커가 열 주소를 보낸다 (앱이 이미 열려 있을 때).
    navigator.serviceWorker.addEventListener('message', (ev) => {
      const d = ev.data;
      if (!d || d.type !== 'open' || typeof d.url !== 'string') return;
      const u = new URL(d.url, location.href);
      if (u.origin === location.origin && u.pathname === location.pathname && u.hash.startsWith('#/')) {
        takePendingOpen();
        if (u.hash !== location.hash) go(u.hash);
      }
    });
    syncSwConfig();
    // 서버에서 구독이 지워졌거나 주소가 바뀌었어도 앱을 열면 되살린다 (FR-I13, 2026-12-17).
    if (isConfigured() && has('push')) refreshPush().catch(() => {});
  }
}

boot();
