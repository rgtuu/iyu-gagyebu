// 홈 검색 (FR-L17). 홈 돋보기를 누를 때만 받는다 (첫 로드 JS 100KB, NFR-C02).
// 폰 사본(이번 달과 지난달, NFR-R06)에서 먼저 찾아 바로 보이고 서버 search가 전체 기간으로 바꾼다.
// 화면 도우미는 app.js가 setup으로 넘긴다.

import { dayLabel, monthOf } from './format.js';
import { call } from './api.js';

let ui;
/** app.js의 도우미: { state, h, go, topbar, backBtn, txRow, has, localTxs, withQueue } */
export function setup(u) { ui = u; }

export const SEARCH_MAX = 30;
export const SHOW_MAX = 200;

/** 서버 searchNorm_과 같다: 소문자, 띄어쓰기 없앰. */
export const norm = (s) => String(s || '').toLowerCase().replace(/\s+/g, '');

/** 찾을 글자: 가게, 이유, 메모 (쿠팡은 결제 수단을 뺀 상품명). 서버 searchHay_와 같은 규칙. */
function hay(t) {
  const memo = t.source === 'COUPANG' ? String(t.memo || '').split(' / 결제:')[0] : t.memo;
  return norm(t.merchant) + '\n' + norm(t.reason) + '\n' + norm(memo);
}

// 서버 isSpend_와 같은 기준: 정산된 결제는 빼고 서버가 알려 준 정산 차액(settle_rest)만 센다 (FR-R45).
const spendOf = (t) => {
  if (t.deleted || (t.kind !== 'PAYMENT' && t.kind !== 'REFUND')) return 0;
  if (t.kind === 'PAYMENT' && t.category_id === '정산') return Number(t.settle_rest) || 0;
  return Number(t.amount) || 0;
};

/** 기록 묶음에서 찾는다. 검색어는 글자로만 비교한다 (정규식으로 해석하지 않음). */
export function searchLocal(txs, q) {
  const n = norm(q);
  const seen = new Set();
  const hits = [];
  for (const t of txs || []) {
    if (!t || t.deleted || seen.has(t.id) || !n || hay(t).indexOf(n) < 0) continue;
    seen.add(t.id);
    hits.push(t);
  }
  hits.sort((a, b) => String(b.occurred_at).localeCompare(String(a.occurred_at)));
  const total = hits.reduce((s, t) => s + spendOf(t), 0);
  return { q, count: hits.length, total, results: hits.slice(0, SHOW_MAX) };
}

/** 결과 날짜 머리: 「12월 17일 목요일」, 다른 해면 앞에 연도. */
export function dateHead(day, nowMs) {
  const [y, m, d] = day.split('-').map(Number);
  const year = String(y) === monthOf(nowMs).slice(0, 4) ? '' : y + '년 ';
  return `${year}${m}월 ${dayLabel(day.slice(0, 7), d)}`;
}

let outEl = null;
let seq = 0;

export function renderSearch() {
  const { h, topbar, backBtn, state } = ui;
  const s = state.search || (state.search = { q: '', res: null, note: '' });
  const input = h('input', {
    class: 'search-in', type: 'search', maxLength: SEARCH_MAX, value: s.q, enterkeyhint: 'search',
    placeholder: '가게, 이유, 쿠팡 상품', 'aria-label': '검색어', autocomplete: 'off',
  });
  let timer = null;
  // 토스 검색 화면처럼 회색 둥근 칸, 왼쪽 돋보기, 오른쪽 지우기 (2026-12-17 사용자가 보낸 사진).
  const clear = h('button', { class: 'search-x', type: 'button', 'aria-label': '지우기', hidden: !s.q, onclick: () => {
    input.value = '';
    clear.hidden = true;
    clearTimeout(timer);
    run('');
    input.focus();
  } }, '×');
  input.addEventListener('input', () => {
    clear.hidden = !input.value;
    clearTimeout(timer);
    timer = setTimeout(() => run(input.value), 250);
  });
  input.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    clearTimeout(timer);
    run(input.value);
    input.blur();
  });
  outEl = h('div', { class: 'search-out' });
  const page = h('main', { class: 'page' }, topbar('검색', backBtn()), h('label', { class: 'search-bar' },
    h('img', { class: 'search-ic', src: 'img/emoji/toss/u1F50D.svg', alt: '', 'aria-hidden': 'true', draggable: false }), input, clear), outEl);
  draw();
  // 기록을 고치고 돌아오면 같은 검색을 다시 해 고친 이유를 반영한다 (보이던 결과는 그대로 둔 채).
  if (s.q.trim()) run(s.q, true);
  else setTimeout(() => input.focus(), 0);
  return page;
}

async function run(raw, again) {
  const s = ui.state.search;
  const q = raw.trim();
  s.q = raw;
  const my = ++seq;
  if (!q) {
    s.res = null;
    s.note = '';
    return draw();
  }
  if (!again || !s.res) {
    s.res = searchLocal(ui.localTxs(), q);
    s.note = ui.has('search') ? 'wait' : 'only';
    draw();
  }
  if (!ui.has('search')) return;
  try {
    const r = await call('search', { q });
    if (my !== seq) return;
    s.res = { q, count: r.count, total: r.total, results: ui.withQueue(r.results || []) };
    s.note = '';
  } catch (e) {
    if (my !== seq) return;
    if (s.note === 'wait') s.note = 'only';
  }
  draw();
}

function draw() {
  const { h, state, txRow } = ui;
  const s = state.search;
  const r = s && s.res;
  if (!outEl) return;
  if (!r) {
    outEl.replaceChildren(h('p', { class: 'muted center pad', text: '가게 이름, 적은 이유, 쿠팡 상품으로 찾아요' }));
    return;
  }
  const now = Date.now();
  // 홈에서 고른 달과 상관없이 전체 기간을 찾는다는 것을 앞에 밝힌다 (사용자 결정 2026-12-17).
  const kids = [h('p', { class: 'search-sum' },
    h('span', { class: 'search-all', text: '전체 기간 ' }), h('b', { text: r.q }), ` ${r.count}건 `, h('span', { class: 'search-tot', text: Number(r.total || 0).toLocaleString('ko-KR') + '원' }))];
  if (s.note) kids.push(h('p', { class: 'search-note', text: s.note === 'wait' ? '전체 기간을 찾는 중이에요' : '이번 달과 지난달만 찾았어요' }));
  const box = h('section', { class: 'list-card days' });
  let cur = '';
  let ul = null;
  for (const t of r.results) {
    const day = String(t.occurred_at).slice(0, 10);
    if (day !== cur) {
      cur = day;
      ul = h('ul', { class: 'txlist' });
      box.append(h('h2', { class: 'day-h', text: dateHead(day, now) }), ul);
    }
    // 충전과 내 계좌 이동은 txRow가 금액을 흐리게 쓴다 (홈과 같음, 합계에서도 빠짐).
    ul.append(txRow(t, now, t.status === 'PARSE_FAILED', `#/r/${t.id}?back=/search`));
  }
  if (!r.results.length) box.append(h('p', { class: 'muted center pad', text: '찾은 기록이 없어요' }));
  if (r.count > r.results.length) box.append(h('p', { class: 'muted center pad', text: `최근 ${r.results.length}건까지만 보여요` }));
  kids.push(box);
  outEl.replaceChildren(...kids);
}
