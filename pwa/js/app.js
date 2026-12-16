// 가계부 PWA: 홈(#/), 기록 입력(#/r/<id>), 직접 입력(#/new), 설정(#/settings), 주간 보고(#/report).
// 화면의 모든 글자는 textContent로 넣는다 (사용자 글자와 서버 글자를 HTML로 해석하지 않는다).

import { won, timeLabel, isoKst, parseWonInput, memoText } from './format.js';
import {
  SOURCE_LABEL, QUICK_ICONS, QUICK_MAX, QUICK_REASON_MAX, quickIcon, normalizeQuick, moveItem, sameQuick, quickSyncPlan,
  RETRY_CODES, needsAmountCheck, needsAmount, isTopupCandidate,
  applyQueue, nextPendingId, parseRoute, flushQueue, newClientId,
  SETTLE, isSettled, serverHas, transferUndoKind, isIncoming, shortDay, weekLabel, barPercents,
} from './logic.js';
import { call, getConfig, setConfig, isConfigured } from './api.js';
import { pushSupported, isStandalone, syncSwConfig, pushState, fetchPushKey, enablePush, disablePush, testPush, takePendingOpen } from './push.js';
import { queueStore } from './queue.js';
import { loadSavedFont, saveFontFile, removeFont, hasFont } from './font.js';
import { brandFor } from './brands.js';
import { setupPull } from './pull.js';

const KEY_CATS = 'gb.categories';
// 주간 보고 카테고리 8개 (사용자 결정 2026-12-15). 서버 categories를 받으면 그것으로 바뀐다.
const DEFAULT_CATS = [
  ['food', '식비'], ['cafe', '카페'], ['tobacco', '담배'], ['cvs', '편의점'],
  ['shop', '쇼핑'], ['living', '생활'], ['sub', '구독'], ['other', '기타'],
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
  report: null, // { key, data } 마지막으로 받은 보고 화면 (메모리에만)
  reportError: null,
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
  return [...v.failed, ...v.pending, ...v.recent].find((t) => t.id === id) || null;
}

async function refreshOps() {
  try { state.ops = await queueStore.all(); } catch (e) { state.ops = []; }
}

async function loadList() {
  if (!isConfigured()) return;
  try {
    const r = await call('list');
    state.list = r;
    state.listError = null;
    applyServerQuick(r.quick);
  } catch (e) {
    state.listError = e.code || 'network';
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
  try {
    const r = await flushQueue(queueStore, call);
    state.lastFlush = r;
    if (!r.stopped) await syncQuick();
    if (r.dropped.length) toast(`보내지 못한 작업 ${r.dropped.length}건을 버렸어요 (${r.dropped[0].code})`);
    await refreshOps();
    if (r.sent > 0) await loadList();
    if (r.sent > 0 && parseRoute(location.hash).name === 'report') { state.report = null; render(); }
  } finally {
    state.flushing = false;
    if (parseRoute(location.hash).name === 'home') render();
  }
}

/* ---------- 공통 조각 ---------- */

function topbar(title, left, right) {
  return h('header', { class: 'topbar' }, left || h('span', { class: 'tb-side' }), h('h1', { text: title }), right || h('span', { class: 'tb-side' }));
}

function backBtn(label = '‹ 홈') {
  return h('button', { class: 'tb-side link', onclick: () => go('#/') }, label);
}

function queueBadge() {
  const n = state.ops.length + (quickWaiting() ? 1 : 0);
  if (!n) return null;
  return h('div', { class: 'banner wait' }, `전송 대기 ${n}건`);
}

/** 막대 그래프 그림 (보고 화면 버튼). 글자 없이 막대 셋. */
function chartIcon() {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', 'chart-ic');
  svg.setAttribute('aria-hidden', 'true');
  for (const [x, y, hh] of [[3, 12, 9], [10, 4, 17], [17, 8, 13]]) {
    const r = document.createElementNS(NS, 'rect');
    r.setAttribute('x', x); r.setAttribute('y', y); r.setAttribute('width', 4.5); r.setAttribute('height', hh); r.setAttribute('rx', 2);
    svg.append(r);
  }
  return svg;
}

const hasReport = () => serverHas(state.list, 'report');

// 홈 위쪽: 왼쪽에 아이콘과 같은 파란 원화 기호, 오른쪽에 보고 그래프와 설정 톱니바퀴.
function homeBar() {
  return h('header', { class: 'topbar home' },
    h('h1', { class: 'home-mark' }, h('img', { class: 'won-mark', src: 'img/won-mark.png', alt: '가계부', width: '41', height: '34' })),
    h('span', { class: 'tb-icons' },
      hasReport() ? h('button', { class: 'gear-btn chart-btn', 'aria-label': '주간 보고', onclick: () => go('#/report') }, chartIcon()) : null,
      h('button', { class: 'gear-btn', 'aria-label': '설정', onclick: () => go('#/settings') }, emoji('gear'))));
}

function setupNeeded() {
  return h('main', { class: 'page' },
    homeBar(),
    h('section', { class: 'empty' },
      h('button', { class: 'btn primary', onclick: () => go('#/settings') }, '설정 열기')));
}

/* ---------- S2 홈 ---------- */

function renderHome() {
  if (!isConfigured()) return setupNeeded();
  const v = view();
  const now = Date.now();
  const main = h('main', { class: 'page has-fab' }, homeBar());

  if (!v && !state.listError) {
    // 목록이 오기 전: 글자 대신 실제 홈과 같은 모양의 회색 뼈대를 먼저 보인다 (FR 스켈레톤 로딩).
    main.append(...homeSkeleton());
  } else if (!v) {
    main.append(h('p', { class: 'muted center', text: `불러오지 못했어요 (${state.listError})` }),
      h('p', { class: 'center' }, h('button', { class: 'btn', onclick: async (ev) => {
        ev.currentTarget.disabled = true;
        state.listError = null;
        render();
        await loadList();
        if (parseRoute(location.hash).name === 'home') render();
      } }, '다시 불러오기')));
  } else {
    const s = v.summary || { today: 0, week: 0, month: 0 };
    const summary = h('section', { class: 'summary' },
      h('div', { class: 'sum-today' }, h('span', { class: 'sum-l', text: '오늘' }), h('span', { class: 'sum-v', text: won(s.today) })),
      h('div', { class: 'sum-row' }, sumBox('이번 주', s.week), sumBox('이번 달', s.month)));
    if (v.pending.length) {
      const oldest = nextPendingId(v, null);
      summary.append(h('button', {
        class: 'card pending',
        onclick: () => oldest && go(`#/r/${oldest}?chain=1`),
      }, emoji('memo'), h('span', { class: 'card-title', text: `이유 비어 있음 ${v.pending.length}건` }), h('span', { class: 'card-go', text: '›' })));
    }
    main.append(summary);
  }
  const qb = queueBadge();
  if (qb) main.append(qb);

  if (v) {
    const list = h('ul', { class: 'txlist' });
    for (const t of v.failed) list.append(txRow(t, now, true));
    const failedIds = new Set(v.failed.map((t) => t.id));
    for (const t of v.recent) if (!failedIds.has(t.id)) list.append(txRow(t, now, false));
    if (!list.children.length) list.append(h('li', { class: 'muted center pad', text: '아직 기록이 없어요' }));
    main.append(h('section', { class: 'list-card' }, h('h2', { class: 'sec', text: '최근 기록' }), list));
  }
  main.append(h('button', { class: 'fab', onclick: () => go('#/new') }, '+ 직접 입력'));
  return main;
}

/** 홈 뼈대: 합계 카드와 최근 기록 다섯 줄. pwa/index.html의 첫 화면 뼈대와 같은 모양이다. */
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

/** 이번 주, 이번 달 칸. 서버가 보고를 알면 누르면 보고 화면으로 간다. */
function sumBox(label, n) {
  const kids = [h('span', { class: 'sum-l', text: label }), h('span', { class: 'sum-v', text: won(n) })];
  if (!hasReport()) return h('div', { class: 'sum' }, ...kids);
  return h('button', { class: 'sum tap', onclick: () => go('#/report') }, ...kids);
}

function txRow(t, now, failed) {
  const local = String(t.id).startsWith('local:');
  const kindTag = t.kind === 'TOPUP' ? '충전' : t.kind === 'DEPOSIT' ? '입금' : t.kind === 'REFUND' ? '환불' : t.kind === 'TRANSFER' ? '이동' : '';
  const noReason = failed ? '금액을 읽지 못했어요' : t.kind === 'TOPUP' ? '충전' : t.kind === 'DEPOSIT' ? '입금' : t.kind === 'TRANSFER' ? '내 계좌 이동' : ''; // 이유 없는 결제는 빈칸으로 둔다 (사용자 결정 2026-12-14)
  // 쿠팡 주문은 이유 대신 메모(상품명)를 크게 보인다.
  const memo = memoText(t.memo);
  const memoAsReason = !t.reason && t.source === 'COUPANG' && memo;
  const reason = t.reason || memoAsReason ? h('span', { class: 'r', text: t.reason || memo }) : h('span', { class: 'r none', text: noReason });
  const src = SOURCE_LABEL[t.source] || t.source;
  // 목록에는 출처(은행 이름)를 빼고 가맹점만 보인다. 가맹점이 없을 때만 출처를 쓴다 (사용자 결정 2026-12-14).
  // 입금에는 카테고리를 보이지 않는다: 정산인지 아닌지 목록에서 알 수 없게 한다 (사용자 결정 2026-12-15).
  const cat = t.kind === 'DEPOSIT' || t.kind === 'TRANSFER' ? '' : catName(t.category_id);
  const sub = [t.merchant || src, cat, t.reason || memoAsReason ? '' : memo].filter(Boolean).join(' / ');
  // 들어온 돈은 앞에 +, 입금은 금액만 파랑, 들어온 돈을 내 계좌 이동으로 바꾸면 금액만 회색 섞인 파랑.
  // 나간 돈의 내 계좌 이동은 전처럼 흐린 회색 (사용자 결정 2026-12-16).
  const incoming = isIncoming(t);
  const amtText = failed ? '₩?' : (incoming ? '+' : '') + won(Math.abs(t.amount));
  const amtClass = 'amt' + (t.kind === 'DEPOSIT' ? ' dep' : t.kind === 'REFUND' ? ' plus'
    : t.kind === 'TRANSFER' ? (incoming ? ' moved' : ' moved-out') : '');
  return h('li', null, h('button', {
    class: 'tx' + (failed ? ' failed' : '') + (t._queued ? ' queued' : ''),
    onclick: () => (local ? toast('아직 보내는 중이라 고칠 수 없어요') : go(`#/r/${t.id}`)),
  },
  txAvatar(t),
  h('span', { class: 'tx-main' }, reason, h('span', { class: 'sub', text: sub })),
  h('span', { class: 'tx-side' },
    h('span', { class: amtClass, text: amtText }),
    h('span', { class: 'sub', text: [kindTag, t._queued ? '대기' : '', timeLabel(t.occurred_at, now)].filter(Boolean).join(' ') }))));
}

/* ---------- S1 기록 입력 ---------- */

async function renderRecord(route) {
  if (!isConfigured()) return setupNeeded();
  let tx = findTx(route.id);
  if (!tx) {
    app.replaceChildren(h('main', { class: 'page' }, topbar('기록', backBtn()), h('p', { class: 'muted center', text: '불러오는 중…' })));
    try {
      tx = (await call('get', { id: route.id })).transaction;
    } catch (e) {
      return h('main', { class: 'page' }, topbar('기록', backBtn()),
        h('p', { class: 'center', text: e.code === 'not_found' ? '이 기록을 찾을 수 없어요' : `불러오지 못했어요 (${e.code})` }));
    }
    if (parseRoute(location.hash).id !== route.id) return null; // 그사이 다른 화면으로 갔다
  }
  if (route.push && pushFits(tx)) return pushForm(tx, route);
  return recordForm(tx, route);
}

/** 푸시 화면으로 열 수 있는 건: 금액을 읽었고 이유를 받는 결제. 아니면 평소 입력 화면. */
function pushFits(t) {
  return t && t.kind === 'PAYMENT' && t.source !== 'COUPANG' && !needsAmount(t) && !needsAmountCheck(t) && t.amount !== null;
}

/**
 * 결제 푸시를 눌러 연 화면 (FR-I13, 사용자 결정 2026-12-15): 가맹점과 시각, 큰 금액, 빈 이유 칸 하나.
 * 안내 문구, 예시 칩, 버튼은 없다. 이유를 적고 Enter(완료)면 저장. 모양은 폰에서 본 뒤 다듬는다.
 */
function pushForm(t, route) {
  const reasonInput = h('input', {
    class: 'push-reason', maxLength: 200, value: t.reason || '', enterkeyhint: 'done', 'aria-label': '이유',
  });
  const form = h('form', { class: 'push-sheet', autocomplete: 'off' },
    h('div', { class: 'push-head' },
      h('span', { class: 'push-merchant', text: t.merchant || SOURCE_LABEL[t.source] || '' }),
      h('span', { class: 'push-time', text: timeLabel(t.occurred_at, Date.now()) })),
    h('div', { class: 'push-amount', text: won(Math.abs(t.amount)).replace('₩', '') + '원' }),
    reasonInput);
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const reason = reasonInput.value.trim();
    if (!reason) { reasonInput.focus(); return; }
    reasonInput.blur();
    await enqueue('update', { id: t.id, reason });
    saved(route, t.id);
  });
  requestAnimationFrame(() => reasonInput.focus());
  return h('main', { class: 'page' }, topbar('', backBtn()), form);
}

/**
 * 기록 입력. 원칙: 입력할 때 귀찮게 하지 않는다 (사용자 결정 2026-12-14).
 * 남기는 것은 금액(고칠 때만), 출처와 가맹점과 시각, 이유 칸 하나, 저장 버튼이다.
 * 카테고리는 묻지 않는다 (주간 보고 때 Claude가 묶는다).
 */
function recordForm(tx, route) {
  const isNew = !tx;
  const t = tx || { source: 'MANUAL', kind: 'PAYMENT', amount: null, merchant: '', reason: '', memo: '', status: 'PENDING_REASON' };
  const amountCheck = !isNew && needsAmountCheck(t);
  const amountMissing = !isNew && needsAmount(t);
  const amountOpen = isNew || amountCheck || amountMissing;
  // 쿠팡 주문은 이유 칸을 두지 않는다 (사용자 결정 2026-12-14).
  const askReason = isNew || t.source !== 'COUPANG';

  const form = h('form', { class: 'record', autocomplete: 'off' });

  // 금액: 평소에는 큰 글씨, 탭하면 숫자 키패드로 고친다 (R-UI-06).
  const amountInput = h('input', {
    class: 'amount-input', inputmode: 'numeric', enterkeyhint: 'next', 'aria-label': '금액',
    placeholder: '₩0', value: amountMissing || t.amount === null ? '' : won(Math.abs(t.amount)),
    oninput: () => {
      const n = parseWonInput(amountInput.value);
      amountInput.value = n === null ? '' : won(n);
    },
  });
  const amountShow = h('button', { type: 'button', class: 'amount-show', 'aria-label': '금액 고치기', text: won(Math.abs(t.amount)) });
  const amountBox = h('div', { class: 'amount-box' + (amountOpen ? ' editing' : '') }, amountShow, amountInput);
  amountShow.addEventListener('click', () => {
    amountBox.classList.add('editing');
    amountInput.focus();
    amountInput.select();
  });
  const bubble = h('div', { class: 'bubble' }, h('div', { class: 'amount-row' }, emoji(isNew ? 'pencil' : txIcon(t)), amountBox));
  form.append(bubble);
  // 카카오페이 1만 원 확인과 금액 없음은 금액 칸을 먼저 열어 두는 것으로만 알린다 (설명 문구 없음).

  if (!isNew) {
    const kindTag = t.kind === 'TOPUP' ? ' 충전' : t.kind === 'DEPOSIT' ? ' 입금' : t.kind === 'REFUND' ? ' 환불' : '';
    bubble.append(h('dl', { class: 'meta' },
      h('div', null, h('dt', { text: '출처' }), h('dd', { text: (SOURCE_LABEL[t.source] || t.source) + kindTag })),
      h('div', null, h('dt', { text: '가맹점' }), h('dd', { text: t.merchant || '–' })),
      h('div', null, h('dt', { text: '시각' }), h('dd', { text: timeLabel(t.occurred_at, Date.now()) }))));
    // 쿠팡 메일처럼 메모가 미리 채워진 건은 보여만 준다.
    if (memoText(t.memo)) bubble.append(h('p', { class: 'memo-line', text: memoText(t.memo) }));
  }

  // 이유 칸 하나 (안내 문구 없음)
  const reasonInput = askReason ? h('input', {
    class: 'field reason', maxLength: 200, value: t.reason || '', enterkeyhint: 'done', 'aria-label': '이유',
  }) : null;
  // 입금과 내 계좌 이동에는 빠른 버튼(담배, 커피)을 두지 않는다.
  const quickFits = isNew || (t.kind !== 'DEPOSIT' && t.kind !== 'TRANSFER');
  if (reasonInput) {
    form.append(labeled('이유', reasonInput));
    // 고정 버튼: 누르면 이유가 들어가고 바로 저장된다.
    // 빠른 버튼: 누르면 이유가 들어가고 바로 저장된다. 목록은 설정에서 고친다.
    // 서버 목록이 늦게 오면 이 줄만 다시 그린다 (이유 칸 키보드가 닫히지 않게).
    const quickRow = h('div', { class: 'quick' });
    const fillQuick = () => {
      const quick = loadQuick();
      quickRow.hidden = !quick.length;
      quickRow.replaceChildren(...quick.map((q) => h('button', {
        type: 'button', class: 'btn quick-btn',
        onclick: () => { reasonInput.value = q.reason; form.requestSubmit(); },
        'aria-label': q.reason,
      }, quickFace(q))));
    };
    if (quickFits) {
      fillQuick();
      form.append(quickRow);
      state.redrawQuick.push(fillQuick);
    }
  }

  // 입금: 「정산」 버튼. 누르면 이유 칸 글자와 함께 정산으로 표시하고, 다시 누르면 푼다 (사용자 결정 2026-12-15).
  // 목록에는 정산 표시가 보이지 않는다. 적은 이유는 일요일 보고 때 Claude가 정산을 맞추는 단서가 된다.
  if (!isNew && t.kind === 'DEPOSIT' && serverHas(state.list, 'settle')) {
    const on = isSettled(t);
    form.append(h('button', {
      type: 'button', class: 'btn settle' + (on ? ' on' : ''), 'aria-pressed': on ? 'true' : 'false',
      onclick: async () => {
        const body = { id: t.id, category_id: on ? '' : SETTLE };
        if (reasonInput) body.reason = reasonInput.value.trim();
        await enqueue('update', body);
        toast(on ? '정산을 풀었어요' : '정산으로 표시했어요');
        leave(route, t.id);
      },
    }, on ? '정산 ✓' : '정산'));
  }

  form.append(h('div', { class: 'actions sticky one' }, h('button', { type: 'submit', class: 'btn primary' }, '저장')));

  // 내 계좌 사이 이동은 합계에서 뺀다 (TRANSFER). 하나은행 문자는 카드인지 이체인지 알 수 없어 사람이 표시한다.
  if (!isNew && t.kind !== 'TOPUP' && serverHas(state.list, 'transfer')) {
    const moved = t.kind === 'TRANSFER';
    form.append(h('button', {
      type: 'button', class: 'btn ghost',
      onclick: async () => {
        await enqueue('update', { id: t.id, kind: moved ? transferUndoKind(t) : 'TRANSFER' });
        toast(moved ? '되돌렸어요' : '내 계좌 이동으로 바꿨어요');
        leave(route, t.id);
      },
    }, moved ? '내 계좌 이동 취소' : '내 계좌 이동'));
  }

  if (!isNew && isTopupCandidate(t)) {
    form.append(h('button', {
      type: 'button', class: 'btn ghost',
      onclick: async () => {
        await enqueue('update', { id: t.id, kind: 'TOPUP' });
        toast('충전으로 바꿨어요');
        leave(route, t.id);
      },
    }, '쿠페이 충전이라 건너뛰기'));
  }
  if (!isNew) {
    form.append(h('button', {
      type: 'button', class: 'btn danger',
      onclick: async () => {
        if (!confirm('이 기록을 지울까요?')) return;
        await enqueue('delete', { id: t.id });
        toast('지웠어요');
        leave(route, t.id);
      },
    }, '삭제'));
  }

  // 금액 칸의 Enter는 이유 칸으로, 이유 칸의 Enter는 저장 (R-UI-05)
  amountInput.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter' && !ev.isComposing) { ev.preventDefault(); if (reasonInput) reasonInput.focus(); else form.requestSubmit(); }
  });

  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const amount = amountBox.classList.contains('editing') ? parseWonInput(amountInput.value) : null;
    if ((isNew || amountMissing) && amount === null) {
      amountBox.classList.add('editing', 'error');
      amountInput.focus();
      return;
    }
    const body = reasonInput ? { reason: reasonInput.value.trim() } : {};
    if (isNew) {
      Object.assign(body, { client_id: newClientId(Date.now(), randomHex()), amount, occurred_at: isoKst(Date.now()) });
      await enqueue('create', body);
    } else {
      body.id = t.id;
      if (amount !== null && (amount !== Math.abs(t.amount) || amountMissing)) body.amount = t.kind === 'REFUND' ? -amount : amount;
      await enqueue('update', body);
    }
    saved(route, isNew ? null : t.id);
  });

  const title = isNew ? '직접 입력' : '기록';
  // 이어서 적는 중에는 오른쪽 위 「다음」으로 이 건을 건너뛴다.
  const right = route.chain && !isNew ? h('button', { class: 'tb-side link', onclick: () => leave(route, t.id) }, '다음 ›') : null;
  const page = h('main', { class: 'page' }, topbar(title, backBtn(route.chain ? '‹ 그만' : '‹ 홈'), right), form);

  // 포커스 (R-UI-02, R-UI-07, R-UI-09). iOS가 키보드를 막으면 입력란을 한 번 탭하면 된다.
  requestAnimationFrame(() => {
    const target = amountOpen ? amountInput : reasonInput;
    if (target) target.focus();
    if (amountCheck) amountInput.select();
  });
  return page;
}

function labeled(label, input) {
  return h('label', { class: 'lab' }, h('span', { class: 'label', text: label }), input);
}

function randomHex() {
  const a = new Uint8Array(6);
  crypto.getRandomValues(a);
  return Array.from(a, (b) => b.toString(16).padStart(2, '0')).join('');
}

function saved(route, id) {
  const v = view();
  const next = nextPendingId(v, id);
  app.append(h('div', { class: 'saved', role: 'status' }, h('span', { class: 'check', text: '✓' }), h('span', { text: '저장했어요' })));
  setTimeout(() => {
    if (route.chain && next) go(`#/r/${next}?chain=1`);
    else {
      go('#/');
      if (next) toast(`이유 비어 있음 ${v.pending.length}건`, { label: '다음 미입력 건', run: () => go(`#/r/${next}?chain=1`) });
    }
  }, 500);
}

function leave(route, id) {
  const next = route.chain ? nextAfter(id) : null;
  go(next ? `#/r/${next}?chain=1` : '#/');
}

/** 연이어 적는 중 「나중에 적기」: 지금 것보다 새로운 다음 미입력 건으로 넘어간다. */
function nextAfter(id) {
  const v = view();
  if (!v) return null;
  const asc = [...v.pending].filter((t) => !String(t.id).startsWith('local:')).sort((a, b) => Date.parse(a.occurred_at) - Date.parse(b.occurred_at));
  const i = asc.findIndex((t) => t.id === id);
  return i >= 0 && asc[i + 1] ? asc[i + 1].id : (i < 0 ? nextPendingId(v, id) : null);
}

/* ---------- S4 주간 보고 (FR-R01~R20) ---------- */
// 합계는 서버가 기록에서 계산한다. Claude 보고 글이 없는 주도 숫자와 막대는 보인다.

async function loadReport(week) {
  const key = week || 'now';
  if (state.report && state.report.key === key) return state.report.data;
  const r = await call('report_get', week ? { weeks: 5, week } : { weeks: 5 });
  if (Array.isArray(r.categories) && r.categories.length) {
    // 보고 화면의 카테고리 이름을 이 기기 사본에도 반영한다 (숨긴 옛 카테고리 이름은 그대로 둔다).
    const known = new Map(state.cats.map((c) => [c.id, c]));
    r.categories.forEach((c, i) => known.set(c.id, { ...known.get(c.id), id: c.id, name: c.name, order: i + 1, hidden: false }));
    state.cats = [...known.values()];
  }
  state.report = { key, data: r };
  return r;
}

async function renderReport(route) {
  if (!isConfigured()) return setupNeeded();
  const title = route.cat ? catName(route.cat) || '카테고리' : '주간 보고';
  const shell = (...kids) => h('main', { class: 'page' }, topbar(title, route.cat
    ? h('button', { class: 'tb-side link', onclick: () => go(`#/report/${route.week}`) }, '‹ 보고')
    : backBtn()), ...kids);
  let data = state.report && state.report.key === (route.week || 'now') ? state.report.data : null;
  if (!data) {
    app.replaceChildren(shell(h('p', { class: 'muted center', text: '불러오는 중…' })));
    try {
      data = await loadReport(route.week);
    } catch (e) {
      const code = e.code || 'network';
      return shell(h('p', { class: 'muted center', text: code === 'unknown_action' ? '서버를 새 버전으로 올리면 보여요' : `불러오지 못했어요 (${code})` }));
    }
    const now = parseRoute(location.hash);
    if (now.name !== 'report' || now.week !== route.week || now.cat !== route.cat) return null;
  }
  return route.cat ? reportCategory(data, route, shell) : reportMain(data, shell);
}

function reportMain(data, shell) {
  const d = data.detail;
  // 최근 5주: 세로 막대. 고른 주는 진한 파랑. 누르면 그 주로 바뀐다.
  const heights = barPercents(data.weeks.map((w) => w.total));
  const weeks = h('div', { class: 'wbars' }, ...data.weeks.map((w, i) => h('button', {
    class: 'wbar' + (w.week === d.week ? ' sel' : ''), 'aria-label': `${weekLabel(w)} ${won(w.total)}`,
    onclick: () => go(i === data.weeks.length - 1 ? '#/report' : `#/report/${w.week}`),
  },
  h('span', { class: 'wbar-v', text: manWon(w.total) }),
  h('span', { class: 'wbar-track' }, (() => { const f = h('span', { class: 'wbar-fill' }); f.style.height = heights[i] + '%'; return f; })()),
  h('span', { class: 'wbar-l', text: shortDay(w.week) }))));

  // 고른 주: 합계와 카테고리 가로 막대. 가장 큰 카테고리만 진한 색.
  const cats = d.by_category.filter((c) => c.amount !== 0);
  const widths = barPercents(cats.map((c) => c.amount));
  const top = cats.length && cats[0].amount > 0 ? cats[0].id : null;
  const bars = h('ul', { class: 'cbars' }, ...cats.map((c, i) => {
    const fill = h('span', { class: 'cbar-fill' });
    fill.style.width = widths[i] + '%';
    return h('li', null, h('button', {
      class: 'cbar' + (c.id === top ? ' top' : '') + (c.id === 'none' ? ' none' : ''),
      onclick: () => go(`#/report/${d.week}/${c.id}`),
    },
    h('span', { class: 'cbar-head' }, h('span', { class: 'cbar-name', text: c.name }), h('span', { class: 'cbar-amt', text: won(c.amount) })),
    h('span', { class: 'cbar-track' }, fill)));
  }));
  // 들어온 돈과 정산은 금액 글자만 입금처럼 파랑 (사용자 결정 2026-12-16).
  const extra = [];
  if (d.settled) extra.push(['정산 ', `-${won(d.settled)}`]);
  if (d.income) extra.push(['들어온 돈 ', `+${won(d.income)}`]);

  const week = h('section', { class: 'box rp-week' },
    h('p', { class: 'rp-range', text: weekLabel(d) }),
    h('p', { class: 'rp-total', text: won(d.total) }),
    extra.length ? h('p', { class: 'rp-extra' }, ...extra.flatMap(([label, amt], i) => [
      i ? '   ' : '', label, h('span', { class: 'dep', text: amt })]).filter((x) => x !== '')) : null,
    cats.length ? bars : h('p', { class: 'muted', text: '이 주에는 쓴 돈이 없어요' }));

  const kids = [h('section', { class: 'box rp-weeks' }, h('h2', { class: 'sec', text: '최근 5주' }), weeks), week];
  if (d.report) {
    const rp = h('section', { class: 'box rp-text' }, h('h2', { class: 'sec', text: '보고' }), h('p', { class: 'rp-body', text: d.report.text || '' }));
    if (d.report.check_items && d.report.check_items.length) {
      rp.append(h('h3', { class: 'rp-sub', text: '확인할 것' }), h('ul', { class: 'rp-checks' }, ...d.report.check_items.map((x) => h('li', { text: x }))));
    }
    kids.push(rp);
  }
  const qb = queueBadge();
  if (qb) kids.unshift(qb);
  return shell(...kids);
}

/** 「19.5만」처럼 짧게. 만 원 밑은 그대로. */
function manWon(n) {
  const v = Number(n) || 0;
  if (Math.abs(v) < 10000) return v ? String(v).replace(/\B(?=(\d{3})+(?!\d))/g, ',') : '0';
  const m = Math.round(v / 1000) / 10;
  return (Number.isInteger(m) ? String(m) : m.toFixed(1)) + '만';
}

/** 카테고리 하나의 기록 목록. 줄을 누르면 카테고리를 고르고, 그 가게를 기억한다. */
function reportCategory(data, route, shell) {
  const rows = data.detail.transactions.filter((t) => t.cat === route.cat);
  const now = Date.now();
  const list = h('ul', { class: 'txlist' }, ...rows.map((t) => h('li', null, h('button', {
    class: 'tx', onclick: () => categorySheet(t),
  },
  txAvatar(t),
  h('span', { class: 'tx-main' },
    h('span', { class: 'r' + (t.reason || memoText(t.memo) ? '' : ' none'), text: t.reason || memoText(t.memo) || t.merchant || '' }),
    h('span', { class: 'sub', text: t.merchant || SOURCE_LABEL[t.source] || '' })),
  h('span', { class: 'tx-side' },
    h('span', { class: 'amt' + (t.kind === 'REFUND' ? ' plus' : ''), text: won(Math.abs(t.amount)) }),
    h('span', { class: 'sub', text: timeLabel(t.occurred_at, now) }))))));
  if (!rows.length) list.append(h('li', { class: 'muted center pad', text: '기록이 없어요' }));
  const qb = queueBadge();
  return shell(qb, h('section', { class: 'list-card' }, list));
}

/** 아래에서 올라오는 카테고리 고르기 판. 고르면 그 기록을 바꾸고 같은 가게를 기억한다. */
function categorySheet(t) {
  let wrap;
  const close = () => {
    wrap.classList.add('closing');
    wrap.classList.remove('open');
    document.documentElement.classList.remove('sheet-open');
    setTimeout(() => wrap.remove(), 250);
  };
  const pick = async (id) => {
    close();
    await enqueue('update', { id: t.id, category_id: id, remember_merchant: true });
    toast(t.merchant ? `${t.merchant}: 앞으로 ${catName(id)}` : catName(id));
  };
  const chips = h('div', { class: 'cat-chips' }, ...activeCats().map((c) => h('button', {
    type: 'button', class: 'cat-chip' + (c.id === t.cat ? ' on' : ''), onclick: () => pick(c.id),
  }, c.name)));
  const sheet = h('div', { class: 'sheet', role: 'dialog', 'aria-label': '카테고리' },
    h('div', { class: 'grab', 'aria-hidden': 'true' }),
    h('p', { class: 'cs-title', text: [t.merchant, won(Math.abs(t.amount))].filter(Boolean).join('  ') }),
    chips);
  wrap = h('div', { class: 'sheet-wrap' }, h('div', { class: 'sheet-bg', onclick: close }), sheet);
  document.body.append(wrap);
  document.documentElement.classList.add('sheet-open');
  requestAnimationFrame(() => requestAnimationFrame(() => { if (!wrap.classList.contains('closing')) wrap.classList.add('open'); }));
}

/* ---------- S3 설정 ---------- */

function renderSettings() {
  const cfg = getConfig();
  const urlIn = h('input', { class: 'field', type: 'url', value: cfg.url, autocapitalize: 'off', spellcheck: false });
  const tokIn = h('input', { class: 'field', type: 'password', value: cfg.token, autocapitalize: 'off', spellcheck: false, autocomplete: 'off' });
  const result = h('p', { class: 'hint', 'aria-live': 'polite' });
  const host = location.origin + location.pathname;

  const check = async () => {
    result.textContent = '확인 중…';
    const t0 = performance.now();
    try {
      const r = await call('categories');
      result.textContent = `연결됐어요 (${Math.round(performance.now() - t0)}ms, 카테고리 ${r.categories.length}개)`;
      state.cats = r.categories;
      localStorage.setItem(KEY_CATS, JSON.stringify(r.categories));
      loadList();
      flush();
    } catch (e) {
      result.textContent = `연결 실패: ${e.code}`;
    }
  };

  return h('main', { class: 'page' },
    topbar('설정', backBtn()),
    h('section', { class: 'box' },
      labeled('저장소 주소', urlIn),
      labeled('쓰기 토큰', tokIn),
      h('div', { class: 'actions' },
        h('button', { class: 'btn', onclick: () => { setConfig({ url: urlIn.value, token: tokIn.value }); syncSwConfig(); toast('저장했어요'); } }, '저장'),
        h('button', { class: 'btn primary', onclick: () => { setConfig({ url: urlIn.value, token: tokIn.value }); syncSwConfig(); check(); } }, '연결 점검')),
      result),
    quickBox(),
    notifyBox(),
    reportTokenBox(),
    h('section', { class: 'box' },
      h('h2', { class: 'sec', text: '단축어가 여는 주소' }),
      h('code', { class: 'code', text: `${host}#/r/<id>` })),
    fontBox(),
    h('section', { class: 'box' },
      h('h2', { class: 'sec', text: '전송 대기' }),
      h('p', { text: (() => { const n = state.ops.length + (quickWaiting() ? 1 : 0); return n ? `${n}건 대기 중` : '대기 중인 작업 없음'; })() }),
      h('button', { class: 'btn', onclick: () => { flush(); toast('보내는 중이에요'); } }, '지금 보내기')));
}

/**
 * 설정 > 보고 토큰: 일요일 보고 예약 작업이 쓰는 토큰을 만들어 복사한다 (보고만 할 수 있는 토큰).
 * 값은 화면에 보이지 않는다. 예전 서버면 이 칸을 숨긴다.
 */
function reportTokenBox() {
  if (!isConfigured() || !hasReport()) return null;
  const msg = h('p', { class: 'hint', 'aria-live': 'polite' });
  // iOS Safari는 요청을 기다린 뒤의 복사를 막는다. 그래서 누른 순간 ClipboardItem에 「곧 올 글자」를 넘긴다.
  const copy = async () => {
    msg.textContent = '만드는 중…';
    const fetchToken = () => call('report_token', {}, 10000).then((r) => r.token);
    try {
      if (window.ClipboardItem && navigator.clipboard && navigator.clipboard.write) {
        const blob = fetchToken().then((t) => new Blob([t], { type: 'text/plain' }));
        await navigator.clipboard.write([new ClipboardItem({ 'text/plain': blob })]);
      } else {
        await navigator.clipboard.writeText(await fetchToken());
      }
      msg.textContent = '복사했어요';
    } catch (e) {
      msg.textContent = `복사하지 못했어요 (${e.code || 'clipboard'})`;
    }
  };
  return h('section', { class: 'box' },
    h('h2', { class: 'sec', text: '보고 토큰' }),
    h('div', { class: 'actions one' }, h('button', { class: 'btn', onclick: copy }, '복사')),
    msg);
}

/**
 * 설정 > 알림 (FR-I13~I16): 켜기, 끄기, 시험 알림. 서버가 푸시를 모르면 숨긴다.
 * iPhone은 홈 화면에 추가한 앱에서만 켤 수 있다.
 */
function notifyBox() {
  if (!isConfigured() || !serverHas(state.list, 'push')) return null;
  const box = h('section', { class: 'box' }, h('h2', { class: 'sec', text: '알림' }));
  const msg = h('p', { class: 'hint', 'aria-live': 'polite' });
  if (!pushSupported() || !isStandalone()) {
    box.append(h('p', { class: 'hint', text: '홈 화면에 추가한 앱에서 켤 수 있어요' }));
    return box;
  }
  const row = h('div', { class: 'actions' });
  let key = null;
  const keyReady = fetchPushKey().then((k) => { key = k; }).catch(() => {});
  const fail = (e) => {
    const code = (e && e.code) || (e && e.name) || 'error';
    msg.textContent = code === 'denied' ? '아이폰 설정 > 알림에서 이 앱을 허용해 주세요' : `안 됐어요 (${code})`;
  };
  const draw = async () => {
    const st = await pushState().catch(() => 'off');
    if (st === 'on') {
      row.replaceChildren(
        h('button', { class: 'btn', onclick: async () => { try { await disablePush(); msg.textContent = '껐어요'; draw(); } catch (e) { fail(e); } } }, '끄기'),
        h('button', { class: 'btn primary', onclick: async () => {
          msg.textContent = '보내는 중…';
          try {
            const r = await testPush();
            const ok = r.some((x) => x.status >= 200 && x.status < 300);
            msg.textContent = ok ? '보냈어요' : `보내지 못했어요 (${r.map((x) => x.status).join(', ') || '없음'})`;
          } catch (e) { fail(e); }
        } }, '시험 알림'));
    } else {
      row.replaceChildren(h('button', { class: 'btn primary', onclick: async () => {
        // 누른 순간 바로 권한을 묻는다 (iPhone). 키를 아직 못 받았으면 기다린다.
        try {
          if (!key) await keyReady;
          await enablePush(key);
          msg.textContent = '켰어요';
          draw();
        } catch (e) { fail(e); }
      } }, '켜기'));
      row.className = 'actions one';
      return;
    }
    row.className = 'actions';
  };
  draw();
  box.append(row, msg);
  return box;
}

/** 설정 > 빠른 버튼: 줄을 누르면 고치기 판, ≡를 끌면 순서, + 추가. */
function quickBox() {
  const box = h('section', { class: 'box qbox' });
  const draw = () => {
    const list = loadQuick();
    const ul = h('ul', { class: 'ql' });
    list.forEach((q, i) => {
      const li = h('li', { class: 'qr' });
      const handle = h('button', { type: 'button', class: 'handle', 'aria-label': `${q.reason} 순서 옮기기`, text: '≡' });
      handle.addEventListener('pointerdown', (e) => dragRow(e, li, ul, i, (to) => { saveQuick(moveItem(loadQuick(), i, to)); draw(); }));
      li.append(
        h('button', { type: 'button', class: 'qr-main', onclick: () => quickSheet(i, draw) },
          h('span', { class: 'chipv' + (q.mode === 'icon' && quickIcon(q.icon) ? '' : ' txt') }, quickFace(q)),
          h('span', { class: 'qr-name', text: q.reason })),
        handle);
      ul.append(li);
    });
    // replaceChildren는 null을 글자 "null"로 넣으므로 빈 칸은 걸러 낸다
    box.replaceChildren(...[h('h2', { class: 'sec', text: '빠른 버튼' }), ul,
      list.length < QUICK_MAX
        ? h('button', { type: 'button', class: 'add', onclick: () => quickSheet(-1, draw) }, h('span', { class: 'plus', 'aria-hidden': 'true', text: '+' }), '추가')
        : null,
      state.quickOld && quickDirty()
        ? h('p', { class: 'qhint', text: '아직 이 기기에만 있어요. 서버 코드를 새 버전으로 올리면 단축어 화면에도 보여요.' })
        : null].filter(Boolean));
  };
  draw();
  // 서버 목록이 늦게 오면 목록만 다시 그린다. 고치기 판이 열려 있으면 건드리지 않는다.
  state.redrawQuick.push(() => { if (!document.querySelector('.sheet-wrap:not(.closing)')) draw(); });
  return box;
}

/** 줄 끌기: 손가락을 따라 줄이 움직이고, 놓은 자리로 순서를 바꾼다. */
function dragRow(e, li, ul, from, done) {
  e.preventDefault();
  const rows = [...ul.children];
  const rowH = li.offsetHeight || 60;
  const y0 = e.clientY;
  let to = from;
  li.classList.add('drag');
  const move = (ev) => {
    const dy = ev.clientY - y0;
    li.style.transform = `translateY(${dy}px)`;
    to = Math.max(0, Math.min(rows.length - 1, from + Math.round(dy / rowH)));
    rows.forEach((r, i) => {
      if (r === li) return;
      const shift = from < to && i > from && i <= to ? -rowH : from > to && i < from && i >= to ? rowH : 0;
      r.style.transform = shift ? `translateY(${shift}px)` : '';
    });
  };
  const end = () => {
    removeEventListener('pointermove', move);
    removeEventListener('pointerup', end);
    removeEventListener('pointercancel', end);
    if (to !== from) done(to);
    else { li.classList.remove('drag'); li.style.transform = ''; }
  };
  addEventListener('pointermove', move);
  addEventListener('pointerup', end);
  addEventListener('pointercancel', end);
}

/** 아래에서 올라오는 고치기 판. index -1이면 새 버튼. */
function quickSheet(index, onDone) {
  const list = loadQuick();
  const cur = index >= 0 ? list[index] : null;
  let mode = cur ? cur.mode : 'icon';
  let icon = cur ? cur.icon : null;

  const reasonIn = h('input', { class: 'field', maxLength: QUICK_REASON_MAX, value: cur ? cur.reason : '', enterkeyhint: 'done', 'aria-label': '이유' });
  const prev = h('div', { class: 'qs-prev' });
  const showPrev = () => {
    const q = { mode, icon, reason: reasonIn.value.trim() || '이유' };
    prev.replaceChildren(h('span', { class: 'chipv big' + (q.mode === 'icon' && quickIcon(icon) ? '' : ' txt') }, quickFace(q)));
  };
  const tiles = [];
  const pickBox = h('div', { class: 'pick' },
    [...new Set(QUICK_ICONS.map((i) => i.group))].flatMap((g) => [
      h('p', { class: 'pg', text: g }),
      h('div', { class: 'pgrid' }, QUICK_ICONS.filter((i) => i.group === g).map((ic) => {
        const b = h('button', {
          type: 'button', class: 'pi', 'aria-label': ic.name,
          onclick: () => { icon = ic.id; if (!reasonIn.value.trim()) reasonIn.value = ic.name; mark(); showPrev(); },
        }, quickImg(ic.id));
        b.dataset.id = ic.id;
        tiles.push(b);
        return b;
      })),
    ]));
  const pickLab = h('div', { class: 'lab' }, h('span', { class: 'label', text: '그림' }), pickBox);
  const mark = () => tiles.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.id === icon)));
  const segBtns = [['icon', '그림'], ['text', '글자']].map(([m, label]) => h('button', {
    type: 'button', onclick: () => { mode = m; setMode(); },
  }, label));
  const setMode = () => {
    segBtns.forEach((b, i) => b.setAttribute('aria-pressed', String((i === 0 ? 'icon' : 'text') === mode)));
    pickLab.hidden = mode !== 'icon';
    showPrev();
  };
  reasonIn.addEventListener('input', showPrev);

  const close = () => {
    wrap.classList.add('closing');
    wrap.classList.remove('open');
    document.documentElement.classList.remove('sheet-open');
    setTimeout(() => wrap.remove(), 220);
  };
  const save = () => {
    const reason = reasonIn.value.trim();
    if (!reason) { reasonIn.focus(); return; }
    const q = { mode: mode === 'icon' && !quickIcon(icon) ? 'text' : mode, icon, reason };
    const next = loadQuick();
    const dup = next.findIndex((x, i) => x.reason === reason && i !== index);
    if (dup >= 0) { toast('같은 이유의 버튼이 있어요'); return; }
    if (index >= 0) next[index] = q; else next.push(q);
    saveQuick(next);
    close();
    onDone();
  };
  reasonIn.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' && !ev.isComposing) { ev.preventDefault(); save(); } });

  const sheet = h('div', { class: 'sheet', role: 'dialog', 'aria-modal': 'true', 'aria-label': cur ? '빠른 버튼 고치기' : '빠른 버튼 추가' },
    h('div', { class: 'grab', 'aria-hidden': 'true' }),
    prev,
    h('div', { class: 'seg' }, segBtns),
    pickLab,
    h('div', { class: 'lab' }, h('span', { class: 'label', text: '이유' }), reasonIn),
    h('div', { class: 'qs-acts' },
      h('button', { type: 'button', class: 'btn primary', onclick: save }, '저장'),
      cur ? h('button', {
        type: 'button', class: 'btn danger',
        onclick: () => {
          if (!confirm(`「${cur.reason}」 버튼을 지울까요?`)) return;
          saveQuick(loadQuick().filter((_, i) => i !== index));
          close();
          onDone();
        },
      }, '삭제') : null));
  const wrap = h('div', { class: 'sheet-wrap' }, h('div', { class: 'sheet-bg', onclick: close }), sheet);
  mark();
  setMode();
  document.body.append(wrap);
  document.documentElement.classList.add('sheet-open');
  requestAnimationFrame(() => requestAnimationFrame(() => { if (!wrap.classList.contains('closing')) wrap.classList.add('open'); }));
}

/** 글꼴: 머니그라피 파일을 이 기기에만 넣는다 (js/font.js). */
function fontBox() {
  const has = hasFont();
  const input = h('input', {
    type: 'file', 'aria-label': '글꼴 파일',
    onchange: async () => {
      const f = input.files && input.files[0];
      input.value = '';
      if (!f) return;
      try {
        await saveFontFile(f);
        toast('글꼴을 넣었어요');
      } catch (e) {
        toast('글꼴 파일이 아니에요');
      }
      render();
    },
  });
  return h('section', { class: 'box' },
    h('h2', { class: 'sec', text: '글꼴' }),
    h('p', { text: has ? '머니그라피' : '기본 글꼴' }),
    h('div', { class: 'actions' + (has ? '' : ' one') },
      h('label', { class: 'btn file-pick' }, has ? '다른 파일로 바꾸기' : '글꼴 파일 넣기', input),
      has ? h('button', { class: 'btn', onclick: async () => { await removeFont(); toast('글꼴을 뺐어요'); render(); } }, '빼기') : null));
}

/* ---------- 라우터 ---------- */

let renderSeq = 0;
let lastRouteName = null;
async function render() {
  const seq = ++renderSeq;
  const route = parseRoute(location.hash);
  // 다른 화면에서 보고 화면으로 들어올 때마다 새로 받는다 (그사이 들어온 기록과 고친 카테고리 반영).
  if (route.name === 'report' && lastRouteName !== 'report') state.report = null;
  lastRouteName = route.name;
  state.redrawQuick = [];
  document.querySelectorAll('.saved').forEach((x) => x.remove());
  document.querySelectorAll('.sheet-wrap').forEach((x) => x.remove());
  document.documentElement.classList.remove('sheet-open');
  let node;
  if (route.name === 'home') node = renderHome();
  else if (route.name === 'settings') node = renderSettings();
  else if (route.name === 'new') node = isConfigured() ? recordForm(null, route) : setupNeeded();
  else if (route.name === 'report') node = await renderReport(route);
  else node = await renderRecord(route);
  if (node && seq === renderSeq) {
    app.replaceChildren(node);
    window.scrollTo(0, 0);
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
  window.addEventListener('online', flush);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') { openPending(); flush(); loadList().then(() => parseRoute(location.hash).name === 'home' && render()); }
  });
  setInterval(() => { if (state.ops.length || quickWaiting()) flush(); }, 30000);
  // 당겨서 새로고침 (FR-L15): 홈에서 시트가 닫혀 있을 때만.
  setupPull({
    target: app,
    enabled: () => isConfigured() && parseRoute(location.hash).name === 'home' && !document.documentElement.classList.contains('sheet-open'),
    onRefresh: async () => {
      flush();
      await Promise.all([loadList(), loadCategories(), refreshOps()]);
      if (parseRoute(location.hash).name === 'home') render();
    },
  });
  render();
  await Promise.all([loadList(), loadCategories()]);
  if (parseRoute(location.hash).name === 'home') render();
  flush();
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
  }
}

boot();
