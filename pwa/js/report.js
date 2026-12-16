// 주간 보고 화면 (FR-R01~R30). 보고 화면이나 설정을 열 때만 받는다 (첫 로드 JS 100KB, NFR).
// 합계는 서버가 기록에서 계산한다. Claude 보고 글이 없는 주도 숫자와 막대는 보인다.
// 화면 도우미는 app.js가 setup으로 넘긴다 (서로 부르지 않게).

import { won, timeLabel, memoText } from './format.js';
import { SOURCE_LABEL, shortDay, weekLabel, barPercents, reportSourceLabel, isIncoming } from './logic.js';
import { call, isConfigured } from './api.js';

let ui;
/** app.js의 도우미: { state, app, h, go, topbar, backBtn, queueBadge, catName, activeCats, enqueue, toast, txAvatar, setupNeeded, has } */
export function setup(u) { ui = u; }

// 확인 목록의 짧은 표시 (FR-R27). 이유 없음은 표시 없이 시각과 금액만.
const WHY = { tobacco: '담뱃값보다 적어요', transfer: '받는 사람 확인' };

async function loadReport(week) {
  const { state } = ui;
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

export async function renderReport(route) {
  const { state, app, h, go, topbar, backBtn, catName } = ui;
  if (!isConfigured()) return ui.setupNeeded();
  const title = route.cat === 'in' ? '들어온 돈' : route.cat ? catName(route.cat) || '카테고리' : '주간 보고';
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
    const { parseRoute } = ui;
    const now = parseRoute(location.hash);
    if (now.name !== 'report' || now.week !== route.week || now.cat !== route.cat) return null;
  }
  if (route.cat === 'in') return incomingList(data, route, shell);
  return route.cat ? reportCategory(data, route, shell) : reportMain(data, shell);
}

/** 기록 화면으로 가되, 저장하거나 뒤로 가면 이 보고 화면으로 돌아온다 (FR-R27). */
const openTx = (id, back) => ui.go(`#/r/${id}?back=${encodeURIComponent(back)}`);

function reportMain(data, shell) {
  const { h, go } = ui;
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

  // 고른 주: 합계와 카테고리 가로 막대. 가장 큰 카테고리만 진한 색. 막대를 누르면 그 카테고리 기록.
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
  // 들어온 돈을 누르면 그 주 입금 목록 → 기록 화면의 「정산」 버튼 (FR-R29).
  const extra = [];
  if (d.settled) extra.push(h('span', null, '정산 ', h('span', { class: 'dep', text: `-${won(d.settled)}` })));
  if (d.income) {
    extra.push(h('button', { class: 'rp-in', onclick: () => go(`#/report/${d.week}/in`) },
      '들어온 돈 ', h('span', { class: 'dep', text: `+${won(d.income)}` }), ' ›'));
  }

  const week = h('section', { class: 'box rp-week' },
    h('p', { class: 'rp-range', text: weekLabel(d) }),
    h('p', { class: 'rp-total', text: won(d.total) }),
    extra.length ? h('p', { class: 'rp-extra' }, ...extra.flatMap((x, i) => (i ? ['   ', x] : [x]))) : null,
    cats.length ? bars : h('p', { class: 'muted', text: '이 주에는 쓴 돈이 없어요' }));

  const kids = [h('section', { class: 'box rp-weeks' }, h('h2', { class: 'sec', text: '최근 5주' }), weeks), week];
  if (d.report) {
    const rp = h('section', { class: 'box rp-text' }, h('h2', { class: 'sec', text: '보고' }), h('p', { class: 'rp-body', text: d.report.text || '' }));
    const by = reportSourceLabel(d.report.source);
    if (by) rp.append(h('p', { class: 'rp-by', text: '쓴 곳: ' + by }));
    kids.push(rp);
  }
  // 보고 밑에는 한 줄과 이유가 없는 기록만 (FR-R28). 긴 「확인할 것」은 앱에 보이지 않는다.
  const checks = checkList(d);
  if (checks.length) {
    const back = `/report/${d.week}`;
    kids.push(h('section', { class: 'box rp-check' },
      h('h2', { class: 'sec', text: '이유가 없는 기록을 확인해 주세요' }),
      h('ul', { class: 'txlist' }, ...checks.map((t) => txLine(t, Math.abs(Number(t.amount) || 0),
        [timeLabel(t.occurred_at, Date.now()), WHY[t.why]], () => openTx(t.id, back))))));
  }
  const qb = ui.queueBadge();
  if (qb) kids.unshift(qb);
  return shell(...kids);
}

/** 서버가 준 확인 목록. 예전 서버면 기록에서 이유 없는 결제만 고른다. */
function checkList(d) {
  if (Array.isArray(d.check_list)) return d.check_list;
  return d.transactions.filter((t) => t.kind === 'PAYMENT' && !String(t.reason || '').trim() && t.status !== 'DONE')
    .sort((a, b) => Date.parse(a.occurred_at) - Date.parse(b.occurred_at)).map((t) => ({ ...t, why: 'reason' }));
}

/** 목록 한 줄: 제목은 가게(없으면 출처), 밑에 시각과 짧은 표시, 오른쪽에 금액. */
function txLine(t, amount, subs, onclick, plus) {
  const { h } = ui;
  return h('li', null, h('button', { class: 'tx', onclick },
    ui.txAvatar(t),
    h('span', { class: 'tx-main' },
      h('span', { class: 'r', text: t.merchant || SOURCE_LABEL[t.source] || '' }),
      h('span', { class: 'sub', text: subs.filter(Boolean).join(' · ') })),
    h('span', { class: 'tx-side' }, h('span', { class: 'amt' + (plus ? ' dep' : ''), text: (plus ? '+' : '') + won(amount) }))));
}

/** 「19.5만」처럼 짧게. 만 원 밑은 그대로. */
function manWon(n) {
  const v = Number(n) || 0;
  if (Math.abs(v) < 10000) return v ? String(v).replace(/\B(?=(\d{3})+(?!\d))/g, ',') : '0';
  const m = Math.round(v / 1000) / 10;
  return (Number.isInteger(m) ? String(m) : m.toFixed(1)) + '만';
}

/**
 * 카테고리 하나의 기록 목록 (날짜, 가게, 금액). 줄을 누르면 카테고리를 고르고, 그 가게를 기억한다.
 * 담배 섞인 결제(FR-R25)는 담배와 나머지 카테고리 목록에 나눈 금액으로 각각 나온다.
 */
function reportCategory(data, route, shell) {
  const { h } = ui;
  const rows = [];
  data.detail.transactions.forEach((t) => {
    if (Array.isArray(t.split)) t.split.filter((p) => p.cat === route.cat).forEach((p) => rows.push({ ...t, part: p.amount }));
    else if (t.cat === route.cat) rows.push(t);
  });
  const now = Date.now();
  const list = h('ul', { class: 'txlist' }, ...rows.map((t) => h('li', null, h('button', {
    class: 'tx', onclick: () => categorySheet(t),
  },
  ui.txAvatar(t),
  h('span', { class: 'tx-main' },
    h('span', { class: 'r' + (t.reason || memoText(t.memo) ? '' : ' none'), text: t.reason || memoText(t.memo) || t.merchant || '' }),
    h('span', { class: 'sub', text: [t.merchant || SOURCE_LABEL[t.source] || '', t.part !== undefined ? `전체 ${won(t.amount)}` : ''].filter(Boolean).join(' · ') })),
  h('span', { class: 'tx-side' },
    h('span', { class: 'amt' + (t.kind === 'REFUND' ? ' plus' : ''), text: won(Math.abs(t.part !== undefined ? t.part : t.amount)) }),
    h('span', { class: 'sub', text: timeLabel(t.occurred_at, now) }))))));
  if (!rows.length) list.append(h('li', { class: 'muted center pad', text: '기록이 없어요' }));
  return shell(ui.queueBadge(), h('section', { class: 'list-card' }, list));
}

/** 그 주 들어온 돈. 누르면 기록 화면 (입금이면 「정산」 버튼이 있다, FR-R29). */
function incomingList(data, route, shell) {
  const { h } = ui;
  const rows = data.detail.transactions.filter(isIncoming);
  const back = `/report/${route.week}/in`;
  const list = h('ul', { class: 'txlist' }, ...rows.map((t) => txLine(t, Math.abs(Number(t.amount) || 0),
    [timeLabel(t.occurred_at, Date.now()), t.reason, t.kind === 'TRANSFER' ? '내 계좌 이동' : ''], () => openTx(t.id, back), true)));
  if (!rows.length) list.append(h('li', { class: 'muted center pad', text: '기록이 없어요' }));
  return shell(ui.queueBadge(), h('section', { class: 'list-card' }, list));
}

/** 아래에서 올라오는 카테고리 고르기 판. 고르면 그 기록을 바꾸고 같은 가게를 기억한다. */
function categorySheet(t) {
  const { h, catName, activeCats, enqueue, toast } = ui;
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

/* ---------- 설정 화면의 보고 칸 ---------- */

/** 설정 > 보고 토큰과 보고 설정. 예전 서버면 숨긴다. */
export function settingsBoxes() {
  if (!isConfigured() || !ui.has('report')) return [];
  return [reportSettingsBox(), reportTokenBox()].filter(Boolean);
}

/**
 * 설정 > 보고 설정 (FR-R30): 담뱃값(FR-R25)과 내 이름(FR-R26). 시트 settings 탭에 저장된다.
 * 바로 서버에 보낸다 (큐에 넣지 않음). 서버가 모르면 숨긴다.
 */
function reportSettingsBox() {
  const { h, state } = ui;
  const cur = state.list && state.list.report_settings;
  if (!ui.has('report_settings') || !cur) return null;
  const price = h('input', { class: 'field', inputMode: 'numeric', value: String(cur.tobacco_price || ''), 'aria-label': '담뱃값' });
  const name = h('input', { class: 'field', value: cur.owner_name || '', maxLength: 40, autocomplete: 'off', 'aria-label': '내 이름' });
  const msg = h('p', { class: 'hint', 'aria-live': 'polite' });
  const save = async () => {
    const n = Number(price.value.replace(/[^0-9]/g, ''));
    if (!Number.isInteger(n) || n < 1 || n > 100000) { msg.textContent = '담뱃값을 숫자로 적어 주세요'; price.focus(); return; }
    msg.textContent = '저장하는 중…';
    try {
      const r = await call('report_settings_set', { tobacco_price: n, owner_name: name.value.trim() });
      state.list.report_settings = r.report_settings;
      state.report = null;
      msg.textContent = '저장했어요';
    } catch (e) {
      msg.textContent = `저장하지 못했어요 (${e.code || 'network'})`;
    }
  };
  const lab = (t, input) => h('label', { class: 'lab' }, h('span', { class: 'label', text: t }), input);
  return h('section', { class: 'box' },
    h('h2', { class: 'sec', text: '보고 설정' }),
    lab('담뱃값 (한 갑)', price),
    lab('내 이름 (내 계좌 이동 확인)', name),
    h('div', { class: 'actions one' }, h('button', { class: 'btn', onclick: save }, '저장')),
    msg);
}

/**
 * 설정 > 보고 토큰: 일요일 보고 예약 작업이 쓰는 토큰을 만들어 복사한다 (보고만 할 수 있는 토큰).
 * 값은 화면에 보이지 않는다.
 */
function reportTokenBox() {
  const { h } = ui;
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
