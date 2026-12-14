// 이유 가계부 PWA: 홈(#/), 기록 입력(#/r/<id>), 직접 입력(#/new), 설정(#/settings).
// 화면의 모든 글자는 textContent로 넣는다 (사용자 글자와 서버 글자를 HTML로 해석하지 않는다).

import { won, timeLabel, isoKst, parseWonInput } from './format.js';
import {
  SOURCE_LABEL, QUICK_REASONS, needsAmountCheck, needsAmount, isTopupCandidate,
  applyQueue, nextPendingId, parseRoute, flushQueue, newClientId,
} from './logic.js';
import { call, getConfig, setConfig, isConfigured } from './api.js';
import { queueStore } from './queue.js';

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
  const n = state.ops.length;
  if (!n) return null;
  return h('div', { class: 'banner wait' }, `전송 대기 ${n}건`, h('small', { text: navigator.onLine ? ' 보내는 중이에요' : ' 연결되면 자동으로 보내요' }));
}

function setupNeeded() {
  return h('main', { class: 'page' },
    topbar('이유 가계부'),
    h('section', { class: 'empty' },
      h('p', { class: 'big', text: '처음 한 번 연결이 필요해요' }),
      h('p', { text: '설정에서 저장소 주소와 쓰기 토큰을 붙여 넣어 주세요.' }),
      h('button', { class: 'btn primary', onclick: () => go('#/settings') }, '설정 열기')));
}

/* ---------- S2 홈 ---------- */

function renderHome() {
  if (!isConfigured()) return setupNeeded();
  const v = view();
  const now = Date.now();
  const main = h('main', { class: 'page has-fab' },
    topbar('이유 가계부', null, h('button', { class: 'tb-side link', 'aria-label': '설정', onclick: () => go('#/settings') }, '설정')));

  if (!v) {
    main.append(h('p', { class: 'muted center', text: state.listError ? `불러오지 못했어요 (${state.listError})` : '불러오는 중…' }));
  } else {
    const s = v.summary || { today: 0, week: 0, month: 0 };
    main.append(h('section', { class: 'sums' },
      sumBox('오늘', s.today), sumBox('이번 주', s.week), sumBox('이번 달', s.month)));
  }
  const qb = queueBadge();
  if (qb) main.append(qb);

  if (v) {
    if (v.pending.length) {
      const oldest = nextPendingId(v, null);
      main.append(h('button', {
        class: 'card pending',
        onclick: () => oldest && go(`#/r/${oldest}?chain=1`),
      }, h('span', { class: 'card-title', text: `이유 비어 있음 ${v.pending.length}건` }), h('span', { class: 'card-go', text: '오래된 것부터 적기 ›' })));
    }
    const list = h('ul', { class: 'txlist' });
    for (const t of v.failed) list.append(txRow(t, now, true));
    const failedIds = new Set(v.failed.map((t) => t.id));
    for (const t of v.recent) if (!failedIds.has(t.id)) list.append(txRow(t, now, false));
    if (!list.children.length) list.append(h('li', { class: 'muted center pad', text: '아직 기록이 없어요' }));
    main.append(h('h2', { class: 'sec', text: '최근 기록' }), list);
  }
  main.append(h('button', { class: 'fab', onclick: () => go('#/new') }, '+ 직접 입력'));
  return main;
}

function sumBox(label, n) {
  return h('div', { class: 'sum' }, h('span', { class: 'sum-l', text: label }), h('span', { class: 'sum-v', text: won(n) }));
}

function txRow(t, now, failed) {
  const local = String(t.id).startsWith('local:');
  const kindTag = t.kind === 'TOPUP' ? '충전' : t.kind === 'DEPOSIT' ? '입금' : t.kind === 'REFUND' ? '환불' : '';
  const noReason = failed ? '금액을 읽지 못했어요' : t.kind === 'TOPUP' ? '충전 (소비 아님)' : t.kind === 'DEPOSIT' ? '입금' : '이유 없음';
  const reason = t.reason ? h('span', { class: 'r', text: t.reason }) : h('span', { class: 'r none', text: noReason });
  const src = SOURCE_LABEL[t.source] || t.source;
  const sub = [src, t.merchant !== src ? t.merchant : '', catName(t.category_id), t.reason ? '' : t.memo].filter(Boolean).join(' / ');
  return h('li', null, h('button', {
    class: 'tx' + (failed ? ' failed' : '') + (t._queued ? ' queued' : ''),
    onclick: () => (local ? toast('아직 보내는 중이라 고칠 수 없어요') : go(`#/r/${t.id}`)),
  },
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
  form.append(amountBox);
  if (amountCheck) form.append(h('p', { class: 'warn', text: '실제 결제 금액을 확인해 주세요' }), h('p', { class: 'hint', text: '카카오페이 머니가 모자라면 1만 원이 충전되어 실제 결제보다 클 수 있어요.' }));
  if (amountMissing) form.append(h('p', { class: 'warn', text: '문자에서 금액을 읽지 못했어요. 금액을 넣어 주세요.' }));
  if (!isNew && t.amount_parsed !== null && t.amount_parsed !== undefined && Math.abs(t.amount) !== t.amount_parsed) {
    form.append(h('p', { class: 'hint', text: `문자 금액 ${won(t.amount_parsed)}에서 고친 값이에요` }));
  }

  if (!isNew) {
    const kindTag = t.kind === 'TOPUP' ? ' 충전' : t.kind === 'DEPOSIT' ? ' 입금' : t.kind === 'REFUND' ? ' 환불' : '';
    form.append(h('dl', { class: 'meta' },
      h('div', null, h('dt', { text: '출처' }), h('dd', { text: (SOURCE_LABEL[t.source] || t.source) + kindTag })),
      h('div', null, h('dt', { text: '가맹점' }), h('dd', { text: t.merchant || '–' })),
      h('div', null, h('dt', { text: '시각' }), h('dd', { text: timeLabel(t.occurred_at, Date.now()) }))));
    // 쿠팡 메일처럼 메모가 미리 채워진 건은 보여만 준다.
    if (t.memo) form.append(h('p', { class: 'memo-line', text: t.memo }));
  }

  // 이유 칸 하나 (안내 문구 없음)
  const reasonInput = h('input', {
    class: 'field reason', maxLength: 200, value: t.reason || '', enterkeyhint: 'done', 'aria-label': '이유',
  });
  form.append(labeled('이유', reasonInput));
  // 고정 버튼: 누르면 이유가 들어가고 바로 저장된다.
  form.append(h('div', { class: 'quick' }, QUICK_REASONS.map((r) => h('button', {
    type: 'button', class: 'btn quick-btn',
    onclick: () => { reasonInput.value = r; form.requestSubmit(); },
  }, r))));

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
    if (ev.key === 'Enter' && !ev.isComposing) { ev.preventDefault(); reasonInput.focus(); }
  });

  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const amount = amountBox.classList.contains('editing') ? parseWonInput(amountInput.value) : null;
    if ((isNew || amountMissing) && amount === null) {
      amountBox.classList.add('editing', 'error');
      amountInput.focus();
      return;
    }
    const body = { reason: reasonInput.value.trim() };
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
    target.focus();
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
  const urlIn = h('input', { class: 'field', type: 'url', placeholder: 'https://script.google.com/macros/s/…/exec', value: cfg.url, autocapitalize: 'off', spellcheck: false });
  const tokIn = h('input', { class: 'field', type: 'password', placeholder: '쓰기 토큰 붙여 넣기', value: cfg.token, autocapitalize: 'off', spellcheck: false, autocomplete: 'off' });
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
      labeled('저장소 주소 (웹 앱 URL)', urlIn),
      labeled('쓰기 토큰', tokIn),
      h('p', { class: 'hint', text: '토큰은 이 기기에만 저장돼요. 주소창에는 절대 넣지 않아요.' }),
      h('div', { class: 'actions' },
        h('button', { class: 'btn', onclick: () => { setConfig({ url: urlIn.value, token: tokIn.value }); toast('저장했어요'); } }, '저장'),
        h('button', { class: 'btn primary', onclick: () => { setConfig({ url: urlIn.value, token: tokIn.value }); check(); } }, '연결 점검')),
      result),
    h('section', { class: 'box' },
      h('h2', { class: 'sec', text: '단축어가 여는 주소' }),
      h('p', { class: 'hint', text: '단축어는 ingest 응답의 id로 아래 주소를 열면 돼요.' }),
      h('code', { class: 'code', text: `${host}#/r/<id>` }),
      h('p', { class: 'hint', text: '응답에 skip이 있으면(쿠페이 충전) 열지 않아요.' })),
    h('section', { class: 'box' },
      h('h2', { class: 'sec', text: 'Safari와 홈 화면 앱' }),
      h('p', { class: 'hint', text: '단축어가 연 주소는 Safari에서 열릴 수 있어요. Safari와 홈 화면 앱은 저장 공간이 따로라서 두 곳 모두에서 토큰을 한 번씩 넣어 주세요.' })),
    h('section', { class: 'box' },
      h('h2', { class: 'sec', text: '전송 대기' }),
      h('p', { text: state.ops.length ? `${state.ops.length}건 대기 중` : '대기 중인 작업 없음' }),
      h('button', { class: 'btn', onclick: () => { flush(); toast('보내는 중이에요'); } }, '지금 보내기')));
}

/* ---------- 라우터 ---------- */

let renderSeq = 0;
async function render() {
  const seq = ++renderSeq;
  const route = parseRoute(location.hash);
  document.querySelectorAll('.saved').forEach((x) => x.remove());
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
  await refreshOps();
  window.addEventListener('hashchange', render);
  window.addEventListener('online', flush);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') { flush(); loadList().then(() => parseRoute(location.hash).name === 'home' && render()); }
  });
  setInterval(() => { if (state.ops.length) flush(); }, 30000);
  render();
  await Promise.all([loadList(), loadCategories()]);
  if (parseRoute(location.hash).name === 'home') render();
  flush();
  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('./sw.js').catch(() => {});
}

boot();
