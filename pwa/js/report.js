// 분석 화면 (FR-R31~R42). 홈의 「분석」을 누를 때만 받는다 (첫 로드 JS 100KB, NFR-C02).
// 숫자는 서버 month 응답(홈과 같은 것)으로 그린다. 주간 보고 글은 2026-12-17에 없앴다 (FR-R36).
// 화면 도우미는 app.js가 setup으로 넘긴다 (서로 부르지 않게).

import { won, timeLabel, memoText, monthOf } from './format.js';
import { SOURCE_LABEL, isIncoming, isSubscription, topCats, compareLine, reasonCounts, RECORDS_START, monthsBetween } from './logic.js';
import { call, isConfigured } from './api.js';

let ui;
/** app.js의 도우미: { state, app, h, go, topbar, backBtn, queueBadge, catName, activeCats, enqueue, toast, txAvatar, setupNeeded, has, parseRoute, monthData, loadList, loadMonth, monthTxs, homeMonth, loadQuick } */
export function setup(u) { ui = u; }

/** 보고 있는 달의 응답. 없으면 받는다. */
async function getMonth() {
  let md = ui.monthData();
  if (md && md.month) return md;
  const m = ui.homeMonth();
  if (m === monthOf(Date.now())) await ui.loadList(); else await ui.loadMonth(m);
  md = ui.monthData();
  if (md && md.month) return md;
  const e = new Error('load');
  e.code = (md && md.error) || ui.state.listError || 'network';
  throw e;
}

export async function renderReport(route) {
  const { app, h, go, topbar, backBtn, catName } = ui;
  if (!isConfigured()) return ui.setupNeeded();
  const mo = Number(ui.homeMonth().slice(5));
  const title = route.cat === 'in' ? '들어온 돈' : route.cat ? catName(route.cat) || '카테고리' : `${mo}월 분석`;
  const shell = (...kids) => h('main', { class: 'page' }, topbar(title, route.cat
    ? h('button', { class: 'tb-side link', onclick: () => go('#/report') }, '‹ 분석')
    : backBtn()), ...kids);
  let md = ui.monthData();
  if (!md || !md.month) {
    app.replaceChildren(shell(h('p', { class: 'muted center', text: '불러오는 중…' })));
    try {
      md = await getMonth();
    } catch (e) {
      return shell(h('p', { class: 'muted center', text: `불러오지 못했어요 (${e.code})` }));
    }
    const now = ui.parseRoute(location.hash);
    if (now.name !== 'report' || now.cat !== route.cat) return null;
  }
  if (route.cat === 'in') return incomingList(md, shell);
  return route.cat ? categoryList(md, route, shell) : analysis(md, shell);
}

/** 기록 화면으로 가되, 저장하거나 뒤로 가면 이 화면으로 돌아온다 (FR-R27). */
const openTx = (id, back) => ui.go(`#/r/${id}?back=${encodeURIComponent(back)}`);

/** 「12,300원」 */
const wonText = (n) => won(Math.abs(n)).slice(1) + '원';

function analysis(md, shell) {
  const { h, go } = ui;
  const isCur = md.today > 0;
  const kids = [];
  const qb = ui.queueBadge();
  if (qb) kids.push(qb);

  // 1. 지출과 수입 (FR-R31). 수입을 누르면 입금 목록과 정산 버튼 (FR-R29).
  kids.push(h('section', { class: 'an-io' },
    h('div', { class: 'an-cell' }, h('span', { class: 'sum-l', text: '지출' }), h('span', { class: 'an-v', text: wonText(md.total) })),
    h('button', { class: 'an-cell tap', onclick: () => go('#/report/c/in') },
      h('span', { class: 'sum-l', text: '수입 ›' }), h('span', { class: 'an-v dep', text: wonText(md.income) }))));

  // 2. 지난달 비교와 누적 선 (FR-R32, FR-R34)
  const c = compareLine(md, isCur);
  const both = md.prev && md.prev.same_time !== null && md.prev.same_time !== undefined;
  kids.push(h('section', { class: 'box an-cmp' },
    h('div', { class: 'an-cmp-t' },
      h('p', { class: 'hm-cmp' + (c.cat ? ' tap' : ''), onclick: c.cat ? () => go('#/report/c/' + c.cat) : null },
        c.pre || '', c.amt ? h('span', { class: 'dep', text: wonText(c.amt) }) : '', c.text || '', c.cat ? h('span', { class: 'chev', text: ' ›' }) : ''),
      spark(md, both)),
    h('p', { class: 'an-lg' },
      both ? h('span', { class: 'lg' }, h('i', { class: 'ln prev' }), `${Number(md.prev.month.slice(5))}월`) : null,
      h('span', { class: 'lg' }, h('i', { class: 'ln cur' }), `${Number(md.month.slice(5))}월`))));

  // 3. 소비 분석: 묶음 막대와 카테고리 전체 목록, 이유별 횟수 (FR-R33, FR-R37)
  const tops = topCats(md.by_category);
  const color = new Map(tops.filter((t) => t.color).map((t) => [t.id, t.color]));
  const cats = (md.by_category || []).filter((x) => x.amount !== 0);
  const bar = h('div', { class: 'stack', 'aria-hidden': 'true' }, ...tops.map((t) => {
    const s = h('span', { class: 'stack-p' + (t.color ? '' : ' rest') });
    s.style.width = t.pct + '%';
    if (t.color) s.style.background = t.color;
    return s;
  }));
  const list = h('ul', { class: 'an-cats' }, ...cats.map((x) => h('li', null, h('button', {
    class: 'an-cat', onclick: () => go(`#/report/c/${x.id}`),
  },
  h('i', { class: 'lg-dot' + (color.has(x.id) ? '' : ' rest'), style: color.has(x.id) ? `background:${color.get(x.id)}` : null }),
  h('span', { class: 'an-cat-n', text: x.name }),
  h('span', { class: 'an-cat-a', text: wonText(x.amount) }),
  h('span', { class: 'card-go', text: '›' })))));
  const counts = reasonCounts(ui.monthTxs(md), ui.loadQuick().map((q) => q.reason));
  kids.push(h('section', { class: 'box' },
    h('h2', { class: 'sec', text: '소비 분석' }),
    cats.length ? bar : null,
    cats.length ? list : h('p', { class: 'muted', text: '이 달에는 쓴 돈이 없어요' }),
    counts.length ? h('p', { class: 'an-why', text: counts.map((x) => `${x.word} ${x.n}${x.unit}`).join(', ') }) : null));

  // 4. 예상 남는 돈 (FR-R41): 입금이 3개월 쌓이기 전에는 실제 숫자
  const months = Math.min(3, monthsBetween(RECORDS_START, md.month) + 1);
  kids.push(h('section', { class: 'box' },
    h('h2', { class: 'sec', text: '예상 남는 돈' }),
    h('p', { class: 'an-line' }, h('span', { text: '이번 달 들어온 돈' }), h('span', { class: 'dep', text: wonText(md.income) })),
    h('p', { class: 'an-line' }, h('span', { text: '들어온 돈에서 쓴 돈을 빼면' }), h('span', { text: (md.income - md.total < 0 ? '-' : '') + wonText(md.income - md.total) })),
    h('p', { class: 'an-faint', text: `입금이 3개월 쌓이면 예상으로 바뀌어요 (${months}/3)` })));

  // 5. 앞으로 나갈 돈 (FR-R42): 기록이 두 달 쌓이기 전에는 빈 상태
  kids.push(h('section', { class: 'box' },
    h('h2', { class: 'sec', text: '앞으로 나갈 돈' }),
    h('p', { class: 'an-faint', text: '매달 나가는 돈이 쌓이면 여기에 보여요' })));

  // 6. 고정지출 (FR-R40): 지금은 구독 목록에 있는 결제만
  const subs = ui.monthTxs(md).filter((t) => isSubscription(t));
  const subTotal = subs.reduce((s, t) => s + (Number(t.amount) || 0), 0);
  kids.push(h('section', { class: 'box' },
    h('h2', { class: 'sec', text: subs.length ? `고정지출 ${wonText(subTotal)}` : '고정지출' }),
    subs.length ? h('ul', { class: 'txlist an-sub' }, ...subs.map((t) => txLine(t, Math.abs(Number(t.amount) || 0),
      [timeLabel(t.occurred_at, Date.now())], () => openTx(t.id, '/report')))) : null,
    h('p', { class: 'an-faint', text: '같은 곳에 두 달 나가면 여기에 모여요' })));
  return shell(...kids);
}

/** 누적 선: 지난달 회색 점선, 이번 달 파란 실선, 오늘 점 (FR-R34). 축 숫자 없음. */
function spark(md, both) {
  const NS = 'http://www.w3.org/2000/svg';
  const W = 120;
  const H = 52;
  const acc = (arr, upto) => { let s = 0; return arr.slice(0, upto).map((v) => (s += v)); };
  const cur = acc(md.days.map((d) => d.out), md.today || md.days.length);
  const prev = both ? acc(md.prev.days, md.prev.days.length) : [];
  const n = Math.max(md.days.length, prev.length);
  const top = Math.max(1, ...cur, ...prev);
  const pt = (v, i) => `${((i + 1) / n * W).toFixed(1)},${(H - 4 - Math.max(0, v) / top * (H - 8)).toFixed(1)}`;
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.setAttribute('class', 'spark');
  svg.setAttribute('aria-hidden', 'true');
  const line = (vals, cls) => {
    const p = document.createElementNS(NS, 'polyline');
    p.setAttribute('points', vals.map(pt).join(' '));
    p.setAttribute('class', cls);
    svg.append(p);
  };
  if (prev.length) line(prev, 'sp-prev');
  if (cur.length) {
    line(cur, 'sp-cur');
    const [x, y] = pt(cur[cur.length - 1], cur.length - 1).split(',');
    const dot = document.createElementNS(NS, 'circle');
    dot.setAttribute('cx', x); dot.setAttribute('cy', y); dot.setAttribute('r', 3.5);
    dot.setAttribute('class', 'sp-dot');
    svg.append(dot);
  }
  return svg;
}

/** 목록 한 줄: 제목은 가게(없으면 출처), 밑에 시각과 짧은 표시, 오른쪽에 금액. */
function txLine(t, amount, subs, onclick, plus) {
  const { h } = ui;
  return h('li', null, h('button', { class: 'tx', onclick },
    ui.txAvatar(t),
    h('span', { class: 'tx-main' },
      h('span', { class: 'r', text: t.merchant || SOURCE_LABEL[t.source] || '' }),
      h('span', { class: 'sub', text: subs.filter(Boolean).join(' / ') })),
    h('span', { class: 'tx-side' }, h('span', { class: 'amt' + (plus ? ' dep' : ''), text: (plus ? '+' : '') + won(amount) }))));
}

/**
 * 카테고리 하나의 기록 목록 (날짜, 가게, 금액). 줄을 누르면 카테고리를 고르고, 그 가게를 기억한다.
 * 담배 섞인 결제(FR-R25)는 담배와 나머지 카테고리 목록에 나눈 금액으로 각각 나온다.
 */
function categoryList(md, route, shell) {
  const { h } = ui;
  const rows = [];
  ui.monthTxs(md).forEach((t) => {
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
    h('span', { class: 'sub', text: [t.merchant || SOURCE_LABEL[t.source] || '', t.part !== undefined ? `전체 ${won(t.amount)}` : ''].filter(Boolean).join(' / ') })),
  h('span', { class: 'tx-side' },
    h('span', { class: 'amt' + (t.kind === 'REFUND' ? ' plus' : ''), text: won(Math.abs(t.part !== undefined ? t.part : t.amount)) }),
    h('span', { class: 'sub', text: timeLabel(t.occurred_at, now) }))))));
  if (!rows.length) list.append(h('li', { class: 'muted center pad', text: '기록이 없어요' }));
  return shell(ui.queueBadge(), h('section', { class: 'list-card' }, list));
}

/** 그 달 들어온 돈. 누르면 기록 화면 (입금이면 「정산」 버튼이 있다, FR-R29). */
function incomingList(md, shell) {
  const { h } = ui;
  const rows = ui.monthTxs(md).filter(isIncoming);
  const list = h('ul', { class: 'txlist' }, ...rows.map((t) => txLine(t, Math.abs(Number(t.amount) || 0),
    [timeLabel(t.occurred_at, Date.now()), t.reason, t.kind === 'TRANSFER' ? '내 계좌 이동' : ''], () => openTx(t.id, '/report/c/in'), true)));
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
