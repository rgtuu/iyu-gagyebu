// 기록 화면: 알림으로 연 화면, 기록 입력(#/r/<id>), 직접 입력(#/new) (FR-I01~I09, FR-I13).
// 첫 로드 JS 100KB(NFR-C02)를 지키려고 app.js에서 떼어 열 때 받는다 (2026-12-17). 서비스 워커가 미리 받아 둔다.
// 화면 도우미는 app.js가 setup으로 넘긴다. 화면의 모든 글자는 textContent로 넣는다.

import { won, timeLabel, isoKst, parseWonInput, memoText } from './format.js';
import {
  SOURCE_LABEL, needsAmountCheck, needsAmount, isTopupCandidate, nextPendingId, parseRoute, newClientId,
  SETTLE, isSettled, transferUndoKind, reasonItems, toggleReason,
} from './logic.js';
import { call, isConfigured } from './api.js';
import { readPushTx } from './push.js';

let ui;
let state, app, h, emoji, txIcon, go, topbar, backBtn, enqueue, toast, has, findTx, view, setupNeeded, labeled, loadQuick, quickFace;
/** app.js의 도우미 */
export function setup(u) {
  ui = u;
  ({ state, app, h, emoji, txIcon, go, topbar, backBtn, enqueue, toast, has, findTx, view, setupNeeded, labeled, loadQuick, quickFace } = u);
}


export async function renderRecord(route) {
  if (!isConfigured()) return setupNeeded();
  let tx = findTx(route.id);
  // 결제 알림으로 열었으면 알림에 담겨 온 사본으로 바로 그린다. 서버를 부르면 4~10초 걸린다 (NFR-R01, 2026-12-18).
  if (!tx && route.push) {
    const snap = await readPushTx(route.id);
    if (pushFits(snap) && snap.status !== 'DONE') return pushForm(snap, route);
  }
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
 * 빠른 버튼 줄 (FR-L11): 누르면 이유 칸에 그 말을 붙이거나 빼기만 하고 저장은 파란 저장 버튼으로 (FR-I04, 2026-12-17).
 * 여러 개 고를 수 있다. 목록은 설정에서 고친다. 서버 목록이 늦게 오면 이 줄만 다시 그린다 (키보드가 닫히지 않게).
 */
// extra: 줄 끝에 붙는 버튼 { el, onPick } (알림 화면의 「내 계좌 이동」). 빠른 버튼을 누르면 onPick을 부른다.
function quickRow(reasonInput, extra) {
  const row = h('div', { class: 'quick' });
  const mark = () => {
    const items = reasonItems(reasonInput.value);
    for (const b of row.children) {
      if (!b.dataset.reason) continue;
      const on = items.includes(b.dataset.reason);
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    }
  };
  const fill = () => {
    const quick = loadQuick();
    row.hidden = !quick.length && !extra;
    row.replaceChildren(...quick.map((q) => h('button', {
      type: 'button', class: 'btn quick-btn', 'data-reason': q.reason, 'aria-label': q.reason,
      onclick: () => { reasonInput.value = toggleReason(reasonInput.value, q.reason); if (extra) extra.onPick(); mark(); },
    }, quickFace(q))), ...(extra ? [extra.el] : []));
    mark();
  };
  reasonInput.addEventListener('input', mark);
  fill();
  state.redrawQuick.push(fill);
  return row;
}

/**
 * 결제 푸시를 눌러 연 화면 (FR-I13): 가맹점과 시각, 큰 금액, 빈 이유 칸, 빠른 버튼(12-16 추가).
 * 안내 문구와 예시는 없다. 빠른 버튼은 고르기만 하고 Enter(완료)나 파란 저장 버튼으로 저장 (2026-12-17).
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
  // 하나은행 출금은 「내 계좌 이동」도 고를 수 있다 (FR-I13, FR-R18, 사용자 결정 2026-12-17).
  // 고르면 빠른 버튼에서 고른 말은 빠지고 저장하면 TRANSFER가 된다. 빠른 버튼을 다시 고르면 풀린다.
  let moved = false;
  let moveBtn = null;
  const paint = () => { moveBtn.classList.toggle('on', moved); moveBtn.setAttribute('aria-pressed', moved ? 'true' : 'false'); };
  if (t.source === 'HANA_BANK' && has('transfer')) {
    moveBtn = h('button', {
      type: 'button', class: 'btn quick-btn quick-wide', 'aria-pressed': 'false',
      onclick: () => {
        moved = !moved;
        if (moved) {
          for (const q of loadQuick()) if (reasonItems(reasonInput.value).includes(q.reason)) reasonInput.value = toggleReason(reasonInput.value, q.reason);
          reasonInput.dispatchEvent(new Event('input'));
        }
        paint();
      },
    }, h('span', { text: '내 계좌 이동' }));
  }
  const extra = moveBtn ? { el: moveBtn, onPick: () => { if (moved) { moved = false; paint(); } } } : null;
  form.append(quickRow(reasonInput, extra), h('button', { type: 'submit', class: 'btn primary push-save' }, '저장'));
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const reason = reasonInput.value.trim();
    if (!reason && !moved) { reasonInput.focus(); return; }
    reasonInput.blur();
    const body = { id: t.id };
    if (reason) body.reason = reason;
    if (moved) body.kind = 'TRANSFER';
    await enqueue('update', body);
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
export function recordForm(tx, route) {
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
    if (quickFits) form.append(quickRow(reasonInput));
  }

  // 입금: 「정산」을 누르면 짝 결제를 골라 함께 정산 (FR-R46, 2026-12-18 「추천으로가자」). 서버가 settle_link를 알 때만.
  if (!isNew && t.kind === 'DEPOSIT' && has('settle_link')) form.append(settleBox(t, reasonInput, route));
  // 입금(예전 서버): 「정산」 켜고 끄기 (12-15 결정). 입금 목록에는 정산 표시가 없다.
  // 결제: 같은 버튼 (FR-R45, 2026-12-18). 정산된 결제는 합계에서 빠지고 목록에 「정산됨」. 서버가 settle_pay를 알 때만.
  else if (!isNew && ((t.kind === 'DEPOSIT' && has('settle')) || (t.kind === 'PAYMENT' && has('settle_pay')))) {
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

  // 내 계좌 이동(TRANSFER)은 합계에서 뺀다. 은행 문자로는 몰라 사람이 표시.
  if (!isNew && t.kind !== 'TOPUP' && has('transfer')) {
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
  const page = h('main', { class: 'page' }, topbar(title, route.back ? backBtn('‹ 뒤로', route.back) : backBtn(route.chain ? '‹ 그만' : '‹ 홈'), right), form);

  // 포커스 (R-UI-02, R-UI-07, R-UI-09). iOS가 키보드를 막으면 입력란을 한 번 탭하면 된다.
  requestAnimationFrame(() => {
    const target = amountOpen ? amountInput : reasonInput;
    if (target) target.focus();
    if (amountCheck) amountInput.select();
  });
  return page;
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
    if (route.back) go(route.back); // 보고 화면에서 왔으면 그리로 (FR-R27)
    else if (route.chain && next) go(`#/r/${next}?chain=1`);
    else {
      go('#/');
      if (next) toast(`이유 비어 있음 ${v.pending.length}건`, { label: '다음 미입력 건', run: () => go(`#/r/${next}?chain=1`) });
    }
  }, 500);
}

/** 「삼성카드 141,200원」 */
function payLabel(p) {
  return (p.merchant || SOURCE_LABEL[p.source] || '결제') + ' ' + won(p.amount).slice(1) + '원';
}

/**
 * 입금의 정산 칸 (FR-R46). 정산 전: 「정산」을 누르면 짝 후보를 받아 「삼성카드 141,200원과 정산합니다」.
 * 정산 뒤: 「삼성카드 141,200원과 정산됨」과 짝 바꾸기, 정산 풀기. 이음이 없는 예전 정산은 「짝 결제 잇기」.
 */
function settleBox(t, reasonInput, route) {
  const box = h('div', { class: 'settle-box' });
  const save = async (body, msg) => {
    if (reasonInput) body.reason = reasonInput.value.trim();
    await enqueue('update', { id: t.id, ...body });
    toast(msg);
    leave(route, t.id);
  };
  const settleWith = (id) => save({ category_id: SETTLE, settle_with: id }, id === 'none' ? '짝 없이 정산했어요' : '함께 정산했어요');
  const line = (text) => h('p', { class: 'settle-line', text });
  const btn = (cls, text, onclick) => h('button', { type: 'button', class: 'btn ' + cls, onclick }, text);
  const fetchPick = async () => {
    box.replaceChildren(line('짝이 될 결제를 찾는 중…'));
    try { return await call('settle_pick', { id: t.id }); } catch (e) { return null; }
  };
  // 후보에서 고르기. first가 있으면 한 줄로 먼저 보이고 「다른 결제」로 나머지를 편다.
  const choose = (pick) => {
    const cands = pick.candidates || [];
    const list = (items) => h('div', { class: 'settle-list' }, ...items.map((c) =>
      btn('settle-pick', payLabel(c) + ' / ' + timeLabel(c.occurred_at, Date.now()), () => settleWith(c.id))));
    const kids = [];
    if (cands.length) {
      kids.push(line(payLabel(cands[0]) + '과 정산합니다'));
      kids.push(btn('settle on', '이 결제와 정산', () => settleWith(cands[0].id)));
      if (cands.length > 1) {
        const more = btn('ghost', '다른 결제', () => more.replaceWith(list(cands.slice(1))));
        kids.push(more);
      }
    } else {
      kids.push(line('7일 안에 짝이 될 결제가 없어요'));
    }
    kids.push(btn('ghost', '짝 없이 정산', () => settleWith('none')));
    box.replaceChildren(...kids);
  };
  if (!isSettled(t)) {
    box.append(btn('settle', '정산', async () => {
      const pick = await fetchPick();
      if (!pick) return settleWith('auto'); // 인터넷이 없으면 서버가 첫 후보와 잇는다
      choose(pick);
    }));
    return box;
  }
  // 정산된 입금: 지금 짝을 보인다.
  const shown = async () => {
    const pick = await fetchPick();
    const unsettle = btn('ghost', '정산 풀기', () => save({ category_id: '' }, '정산을 풀었어요'));
    if (!pick) { box.replaceChildren(line('정산됨'), unsettle); return; }
    const head = pick.link === 'none' ? '짝 없이 정산됨' : pick.link ? payLabel(pick.link) + '과 정산됨' : '정산됨 (짝 결제 없음)';
    const change = btn(pick.link ? 'ghost' : 'settle on', pick.link ? '짝 바꾸기' : '짝 결제 잇기', () => choose(pick));
    box.replaceChildren(line(head), change, unsettle);
  };
  shown();
  return box;
}

function leave(route, id) {
  if (route.back) return go(route.back);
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
