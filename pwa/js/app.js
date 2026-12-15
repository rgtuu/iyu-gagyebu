// 가계부 PWA: 홈(#/), 기록 입력(#/r/<id>), 직접 입력(#/new), 설정(#/settings).
// 화면의 모든 글자는 textContent로 넣는다 (사용자 글자와 서버 글자를 HTML로 해석하지 않는다).

import { won, timeLabel, isoKst, parseWonInput, memoText } from './format.js';
import {
  SOURCE_LABEL, QUICK_ICONS, QUICK_MAX, QUICK_REASON_MAX, quickIcon, normalizeQuick, moveItem, sameQuick, quickSyncPlan,
  RETRY_CODES, needsAmountCheck, needsAmount, isTopupCandidate,
  applyQueue, nextPendingId, parseRoute, flushQueue, newClientId,
} from './logic.js';
import { call, getConfig, setConfig, isConfigured } from './api.js';
import { queueStore } from './queue.js';
import { loadSavedFont, saveFontFile, removeFont, hasFont } from './font.js';
import { brandFor } from './brands.js';

const KEY_CATS = 'gb.categories';
const DEFAULT_CATS = [
  ['meal', '식당'], ['delivery', '배달'], ['cafe_snack', '카페 간식'], ['grocery', '장보기 생필품'],
  ['transport', '교통'], ['shopping', '쇼핑'], ['subscription', '구독 통신'], ['leisure', '문화 여가'],
  ['health', '건강 의료'], ['gift', '경조사 선물'], ['etc', '기타'],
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
  const c = state.cats.find((x) => x.id === id);
  return c ? c.name : '';
}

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

// 홈 위쪽: 왼쪽에 아이콘과 같은 파란 원화 기호, 오른쪽에 설정 톱니바퀴.
function homeBar() {
  return h('header', { class: 'topbar home' },
    h('h1', { class: 'home-mark' }, h('img', { class: 'won-mark', src: 'img/won-mark.png', alt: '가계부', width: '41', height: '34' })),
    h('button', { class: 'gear-btn', 'aria-label': '설정', onclick: () => go('#/settings') }, emoji('gear')));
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
    main.append(h('p', { class: 'muted center', text: `불러오지 못했어요 (${state.listError})` }));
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

function sumBox(label, n) {
  return h('div', { class: 'sum' }, h('span', { class: 'sum-l', text: label }), h('span', { class: 'sum-v', text: won(n) }));
}

function txRow(t, now, failed) {
  const local = String(t.id).startsWith('local:');
  const kindTag = t.kind === 'TOPUP' ? '충전' : t.kind === 'DEPOSIT' ? '입금' : t.kind === 'REFUND' ? '환불' : '';
  const noReason = failed ? '금액을 읽지 못했어요' : t.kind === 'TOPUP' ? '충전' : t.kind === 'DEPOSIT' ? '입금' : ''; // 이유 없는 결제는 빈칸으로 둔다 (사용자 결정 2026-12-14)
  // 쿠팡 주문은 이유 대신 메모(상품명)를 크게 보인다.
  const memo = memoText(t.memo);
  const memoAsReason = !t.reason && t.source === 'COUPANG' && memo;
  const reason = t.reason || memoAsReason ? h('span', { class: 'r', text: t.reason || memo }) : h('span', { class: 'r none', text: noReason });
  const src = SOURCE_LABEL[t.source] || t.source;
  // 목록에는 출처(은행 이름)를 빼고 가맹점만 보인다. 가맹점이 없을 때만 출처를 쓴다 (사용자 결정 2026-12-14).
  const sub = [t.merchant || src, catName(t.category_id), t.reason || memoAsReason ? '' : memo].filter(Boolean).join(' / ');
  return h('li', null, h('button', {
    class: 'tx' + (failed ? ' failed' : '') + (t._queued ? ' queued' : ''),
    onclick: () => (local ? toast('아직 보내는 중이라 고칠 수 없어요') : go(`#/r/${t.id}`)),
  },
  txAvatar(t),
  h('span', { class: 'tx-main' }, reason, h('span', { class: 'sub', text: sub })),
  h('span', { class: 'tx-side' },
    h('span', { class: 'amt' + (t.kind === 'DEPOSIT' || t.kind === 'REFUND' ? ' plus' : ''), text: failed ? '₩?' : won(Math.abs(t.amount)) }),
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
  return recordForm(tx, route);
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
    fillQuick();
    form.append(quickRow);
    state.redrawQuick.push(fillQuick);
  }

  form.append(h('div', { class: 'actions sticky one' }, h('button', { type: 'submit', class: 'btn primary' }, '저장')));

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
        h('button', { class: 'btn', onclick: () => { setConfig({ url: urlIn.value, token: tokIn.value }); toast('저장했어요'); } }, '저장'),
        h('button', { class: 'btn primary', onclick: () => { setConfig({ url: urlIn.value, token: tokIn.value }); check(); } }, '연결 점검')),
      result),
    quickBox(),
    h('section', { class: 'box' },
      h('h2', { class: 'sec', text: '단축어가 여는 주소' }),
      h('code', { class: 'code', text: `${host}#/r/<id>` })),
    fontBox(),
    h('section', { class: 'box' },
      h('h2', { class: 'sec', text: '전송 대기' }),
      h('p', { text: (() => { const n = state.ops.length + (quickWaiting() ? 1 : 0); return n ? `${n}건 대기 중` : '대기 중인 작업 없음'; })() }),
      h('button', { class: 'btn', onclick: () => { flush(); toast('보내는 중이에요'); } }, '지금 보내기')));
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
    box.replaceChildren(h('h2', { class: 'sec', text: '빠른 버튼' }), ul,
      list.length < QUICK_MAX
        ? h('button', { type: 'button', class: 'add', onclick: () => quickSheet(-1, draw) }, h('span', { class: 'plus', 'aria-hidden': 'true', text: '+' }), '추가')
        : null,
      state.quickOld && quickDirty()
        ? h('p', { class: 'qhint', text: '아직 이 기기에만 있어요. 서버 코드를 새 버전으로 올리면 단축어 화면에도 보여요.' })
        : null);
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
async function render() {
  const seq = ++renderSeq;
  const route = parseRoute(location.hash);
  state.redrawQuick = [];
  document.querySelectorAll('.saved').forEach((x) => x.remove());
  document.querySelectorAll('.sheet-wrap').forEach((x) => x.remove());
  document.documentElement.classList.remove('sheet-open');
  let node;
  if (route.name === 'home') node = renderHome();
  else if (route.name === 'settings') node = renderSettings();
  else if (route.name === 'new') node = isConfigured() ? recordForm(null, route) : setupNeeded();
  else node = await renderRecord(route);
  if (node && seq === renderSeq) {
    app.replaceChildren(node);
    window.scrollTo(0, 0);
  }
}

async function boot() {
  loadSavedFont();
  await refreshOps();
  window.addEventListener('hashchange', render);
  window.addEventListener('online', flush);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') { flush(); loadList().then(() => parseRoute(location.hash).name === 'home' && render()); }
  });
  setInterval(() => { if (state.ops.length || quickWaiting()) flush(); }, 30000);
  render();
  await Promise.all([loadList(), loadCategories()]);
  if (parseRoute(location.hash).name === 'home') render();
  flush();
  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('./sw.js').catch(() => {});
}

boot();
