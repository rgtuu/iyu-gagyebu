// 화면에 쓰는 순수 로직. DOM과 저장소를 모르므로 Node에서 테스트한다.

/**
 * 빠른 버튼 그림 (토스페이스). 담배와 커피는 전부터 쓰던 그림 파일 그대로다 (사용자 결정 2026-12-15).
 * file은 pwa/img/emoji/ 아래 경로. name은 그림을 고를 때 이유 칸이 비어 있으면 먼저 넣는 말이다.
 */
export const QUICK_ICONS = [
  ['cigarette', 'cigarette.png', '담배', '먹을 것'], ['coffee', 'coffee.png', '커피', '먹을 것'],
  ['1F35A', '밥', '먹을 것'], ['1F35C', '국수', '먹을 것'], ['1F354', '햄버거', '먹을 것'], ['1F357', '치킨', '먹을 것'],
  ['1F355', '피자', '먹을 것'], ['1F370', '디저트', '먹을 것'], ['1F36A', '간식', '먹을 것'], ['1F964', '음료', '먹을 것'],
  ['1F9CB', '버블티', '먹을 것'], ['1F37A', '술', '먹을 것'],
  ['1F695', '택시', '이동'], ['1F68C', '버스', '이동'], ['1F687', '지하철', '이동'], ['26FD', '주유', '이동'], ['1F17F', '주차', '이동'],
  ['1F6D2', '장보기', '생활'], ['1F3EA', '편의점', '생활'], ['1F48A', '약', '생활'], ['1F3E5', '병원', '생활'], ['1F487', '미용실', '생활'],
  ['1F455', '옷', '생활'], ['1F381', '선물', '생활'], ['1F4DA', '책', '생활'], ['1F3AC', '영화', '생활'], ['1F3AE', '게임', '생활'],
  ['1F3CB', '운동', '생활'], ['1F4F1', '통신비', '생활'], ['1F9FE', '공과금', '생활'],
].map((a) => (a.length === 4
  ? { id: a[0], file: a[1], name: a[2], group: a[3] }
  : { id: a[0], file: `toss/u${a[0]}.svg`, name: a[1], group: a[2] }));

const ICON_BY_ID = new Map(QUICK_ICONS.map((i) => [i.id, i]));
export function quickIcon(id) { return ICON_BY_ID.get(id) || null; }

/** 이유 칸 아래 빠른 버튼. 누르면 그 말이 이유로 들어가고 바로 저장된다. 설정에서 고친다 (FR-L11). */
export const DEFAULT_QUICK = [
  { mode: 'icon', icon: 'cigarette', reason: '담배' },
  { mode: 'icon', icon: 'coffee', reason: '커피' },
];
export const QUICK_MAX = 12;
export const QUICK_REASON_MAX = 20;

/**
 * 폰에 저장된 빠른 버튼 목록을 믿을 수 있는 모양으로 바꾼다.
 * 저장된 게 없거나 깨졌으면 기본값(담배, 커피). 빈 배열은 「다 지웠다」는 뜻이라 그대로 둔다.
 * 그림이 없거나 모르는 그림이면 글자 버튼으로 보인다. 같은 이유는 하나만 남긴다.
 */
/** 빠른 버튼 고르기 (FR-I04, 2026-12-17): 이유 칸의 쉼표 덩어리에 그 말이 있으면 빼고 없으면 끝에 붙인다. */
export const reasonItems = (v) => String(v || '').split(',').map((x) => x.trim()).filter(Boolean);
export function toggleReason(v, word) {
  const items = reasonItems(v);
  const i = items.indexOf(word);
  if (i >= 0) items.splice(i, 1);
  else items.push(word);
  return items.join(', ');
}

export function normalizeQuick(raw) {
  if (!Array.isArray(raw)) return DEFAULT_QUICK.map((q) => ({ ...q }));
  const out = [];
  const seen = new Set();
  for (const q of raw) {
    if (!q || typeof q !== 'object') continue;
    const reason = String(q.reason == null ? '' : q.reason).trim().slice(0, QUICK_REASON_MAX);
    if (!reason || seen.has(reason)) continue;
    const icon = quickIcon(q.icon) ? q.icon : null;
    const mode = q.mode === 'icon' && icon ? 'icon' : 'text';
    out.push({ mode, icon, reason });
    seen.add(reason);
    if (out.length >= QUICK_MAX) break;
  }
  return out;
}

/** 목록에서 from 자리의 버튼을 to 자리로 옮긴 새 목록. */
export function moveItem(list, from, to) {
  const a = list.slice();
  if (from < 0 || from >= a.length) return a;
  const [x] = a.splice(from, 1);
  a.splice(Math.max(0, Math.min(a.length, to)), 0, x);
  return a;
}

/** 두 빠른 버튼 목록이 같은지 (순서까지). */
export function sameQuick(a, b) {
  return JSON.stringify(normalizeQuick(a)) === JSON.stringify(normalizeQuick(b));
}

/**
 * 서버가 list로 보낸 빠른 버튼 목록을 어떻게 다룰지 (FR-S11).
 * server: 목록, null(서버에 아직 없음), undefined(예전 서버라 키가 없음).
 * dirty: 이 기기에서 고친 것을 아직 못 보냄. hasLocal: 이 기기에 저장한 목록이 있음.
 * 'keep' = 이 기기 사본 그대로, 'adopt' = 서버 목록으로 바꿈, 'migrate' = 이 기기 목록을 서버가 비어 있을 때만 올림.
 * 저장한 목록이 없는 기기(단축어가 여는 Safari 화면 등)는 기본값을 올리지 않는다. 그래야 고친 목록이 기본값에 덮이지 않는다.
 */
export function quickSyncPlan(server, { dirty, hasLocal }) {
  if (server === undefined || dirty) return 'keep';
  if (server === null) return hasLocal ? 'migrate' : 'keep';
  return 'adopt';
}

export const SOURCE_LABEL = {
  HANA_BANK: '하나은행',
  HANA_CARD: '하나카드',
  KAKAOPAY: '카카오페이',
  COUPANG: '쿠팡',
  MANUAL: '직접 입력',
};

// 이 오류는 다시 보내면 될 수 있으므로 큐에 남겨 둔다. 나머지 오류는 요청 자체가 잘못이라 버린다.
export const RETRY_CODES = new Set([
  'network', 'bad_response', 'busy', 'internal', 'locked', 'unauthorized', 'not_configured', 'not_set_up',
]);

/** 카카오페이 10,000원은 자동 충전액일 수 있으니 금액부터 확인한다 (R-UI-07). */
export function needsAmountCheck(tx) {
  return tx.source === 'KAKAOPAY' && tx.kind === 'PAYMENT' && tx.amount_parsed === 10000 && tx.status !== 'DONE';
}

export function needsAmount(tx) {
  return tx.status === 'PARSE_FAILED';
}

/** 쿠팡이나 쿠페이 출금인데 10,000원 단위가 아니라 서버가 건너뛰지 않은 건. 「충전이라 건너뛰기」를 보여준다. */
export function isTopupCandidate(tx) {
  if (tx.source !== 'HANA_BANK' || tx.kind !== 'PAYMENT' || tx.status !== 'PENDING_REASON') return false;
  const m = String(tx.merchant || '').replace(/\s+/g, '').toLowerCase();
  return m.includes('쿠팡') || m.includes('쿠페이');
}

/** 서버 apps-script/25_subscription.js의 SUBSCRIPTIONS_와 같은 목록 (FR-H12). 고칠 때 둘 다 고친다. */
export const SUBSCRIPTIONS = [{ merchantPrefix: '우아한형제들', amount: 1990 }];

/** 구독 목록과 맞는 하나 출금이면 true. 이유를 묻지 않는다. */
export function isSubscription(tx) {
  if (!tx || tx.kind !== 'PAYMENT' || (tx.source !== 'HANA_BANK' && tx.source !== 'HANA_CARD')) return false;
  const m = String(tx.merchant || '').replace(/\s+/g, '');
  return SUBSCRIPTIONS.some((s) => m.startsWith(s.merchantPrefix) && Number(tx.amount) === s.amount);
}

/** 서버의 statusFor_와 같은 규칙 (전송 대기 중인 수정을 화면에 미리 반영할 때 쓴다). */
export function statusAfterEdit(tx, amountGiven) {
  if (tx.status === 'PARSE_FAILED' && !amountGiven) return 'PARSE_FAILED';
  if (tx.reason && String(tx.reason).trim()) return 'DONE';
  if (tx.kind === 'PAYMENT' && tx.category_id === SETTLE) return 'DONE'; // 정산된 지출 (FR-R45)
  if (tx.kind === 'TOPUP' || tx.kind === 'DEPOSIT' || tx.kind === 'TRANSFER') return 'DONE';
  if (tx.source === 'COUPANG') return 'DONE';
  if (isSubscription(tx)) return 'DONE';
  return 'PENDING_REASON';
}

/* ---------- 주간 보고, 정산, 내 계좌 이동 (FR-R01~R20) ---------- */

/** 사용자가 누른 정산: 입금과 결제의 카테고리 칸에 글자 「정산」 (사양서 v1.3, 결제는 2026-12-18 FR-R45). */
export const SETTLE = '정산';
export const isSettled = (tx) => (tx.kind === 'DEPOSIT' || tx.kind === 'PAYMENT') && tx.category_id === SETTLE;

/** 서버가 보고, 정산, 내 계좌 이동을 아는지. 예전 서버의 list에는 features가 없다. */
export function serverHas(list, feature) {
  return Boolean(list && Array.isArray(list.features) && list.features.includes(feature));
}

/** 「내 계좌 이동」을 되돌릴 때의 종류. 서버가 related_id에 'kind:PAYMENT'처럼 적어 둔다. */
export function transferUndoKind(tx) {
  const m = /^kind:(PAYMENT|REFUND|TOPUP|DEPOSIT)$/.exec(String(tx.related_id || ''));
  return m ? m[1] : 'PAYMENT';
}

/** 들어온 돈: 입금, 또는 입금을 내 계좌 이동으로 바꾼 것. */
export function isIncoming(tx) {
  return tx.kind === 'DEPOSIT' || (tx.kind === 'TRANSFER' && transferUndoKind(tx) === 'DEPOSIT');
}

/** 'YYYY-MM-DD' -> '12/14' */
export function shortDay(id) {
  const m = /^\d{4}-(\d{2})-(\d{2})$/.exec(String(id || ''));
  return m ? `${Number(m[1])}/${Number(m[2])}` : '';
}

/** 주 이름: 「12/14 ~ 12/20」 */
export function weekLabel(w) {
  return w ? `${shortDay(w.week)} ~ ${shortDay(w.week_end)}` : '';
}

// 보고 쓴 곳 (FR-R22)
const REPORT_BY = { pc: 'Claude (집 PC)', cloud: 'Claude (클라우드)', rule: '서버 규칙 (숫자만)' };
export const reportSourceLabel = (s) => (Object.hasOwn(REPORT_BY, s) ? REPORT_BY[s] : '');

/** 막대 길이 0~100. 가장 큰 값이 100, 0 이하는 0, 그 밖은 최소 2. */
export function barPercents(values) {
  const max = Math.max(0, ...values.map((v) => Number(v) || 0));
  return values.map((v) => {
    const n = Number(v) || 0;
    if (n <= 0 || max <= 0) return 0;
    return Math.max(2, Math.round((n / max) * 100));
  });
}

const byOccurredDesc = (a, b) => Date.parse(b.occurred_at) - Date.parse(a.occurred_at);
const byOccurredAsc = (a, b) => Date.parse(a.occurred_at) - Date.parse(b.occurred_at);

/**
 * 서버 목록에 아직 못 보낸 큐 작업을 덧입힌다. 오프라인에서도 저장한 내용이 바로 보이게 하려는 것이다.
 * 덧입힌 기록에는 _queued=true를 붙인다.
 */
export function applyQueue(list, ops, nowIso, cap = 30) {
  if (!list) return list;
  const clone = (t) => ({ ...t });
  let recent = (list.recent || []).map(clone);
  let pending = (list.pending || []).map(clone);
  let failed = (list.failed || []).map(clone);
  const EDITABLE = ['reason', 'memo', 'category_id', 'amount', 'kind', 'merchant', 'occurred_at'];

  for (const op of ops || []) {
    const b = op.body || {};
    if (op.action === 'update') {
      const patch = (t) => {
        if (t.id !== b.id) return t;
        const n = { ...t, _queued: true };
        for (const k of EDITABLE) if (b[k] !== undefined) n[k] = b[k];
        // 서버처럼 이전 종류를 적어 둔다.
        if (n.kind === 'TRANSFER' && t.kind !== 'TRANSFER' && !n.related_id) n.related_id = 'kind:' + t.kind;
        if (n.kind !== 'TRANSFER' && t.kind === 'TRANSFER' && /^kind:/.test(n.related_id || '')) n.related_id = '';
        n.status = statusAfterEdit({ ...n, status: t.status }, b.amount !== undefined);
        return n;
      };
      recent = recent.map(patch);
      const moved = [...pending, ...failed].map(patch);
      const seen = new Set();
      const uniq = moved.filter((t) => (seen.has(t.id) ? false : seen.add(t.id)));
      pending = uniq.filter((t) => t.status === 'PENDING_REASON');
      failed = uniq.filter((t) => t.status === 'PARSE_FAILED');
    } else if (op.action === 'delete') {
      const keep = (t) => t.id !== b.id;
      recent = recent.filter(keep);
      pending = pending.filter(keep);
      failed = failed.filter(keep);
    } else if (op.action === 'create') {
      const t = {
        id: 'local:' + b.client_id,
        occurred_at: b.occurred_at || nowIso,
        amount: b.kind === 'REFUND' ? -Math.abs(b.amount) : b.amount,
        amount_parsed: null,
        kind: b.kind || 'PAYMENT',
        source: 'MANUAL',
        merchant: b.merchant || '',
        reason: b.reason || '',
        memo: b.memo || '',
        category_id: b.category_id || '',
        _queued: true,
      };
      t.status = statusAfterEdit({ ...t, status: '' }, true);
      recent = [t, ...recent].sort(byOccurredDesc).slice(0, cap);
      if (t.status === 'PENDING_REASON') pending = [t, ...pending];
    }
  }
  return { ...list, recent: recent.sort(byOccurredDesc), pending: pending.sort(byOccurredDesc), failed: failed.sort(byOccurredDesc) };
}

/** 이유 미입력 중 가장 오래된 것 (지금 보고 있는 것과 전송 대기 중인 새 기록은 빼고). */
export function nextPendingId(list, excludeId) {
  if (!list) return null;
  const next = [...(list.pending || [])]
    .filter((t) => t.id !== excludeId && !String(t.id).startsWith('local:'))
    .sort(byOccurredAsc)[0];
  return next ? next.id : null;
}

/**
 * 해시 주소 해석: #/  #/r/<id>[?chain=1]  #/new  #/settings  #/report[/<주>[/<카테고리>]]
 * 문자 원문은 주소에 싣지 않는다 (Safari 방문 기록에 남기 때문). 단축어는 ingest를 먼저 보내고 id로만 연다.
 */
export function parseRoute(hash) {
  const h = String(hash || '').replace(/^#/, '');
  const qi = h.indexOf('?');
  const path = qi >= 0 ? h.slice(0, qi) : h;
  const q = new URLSearchParams(qi >= 0 ? h.slice(qi + 1) : '');
  if (path === '' || path === '/') return { name: 'home' };
  const m = /^\/r\/([0-9A-Za-z]{10,40})$/.exec(path);
  if (m) {
    const r = { name: 'record', id: m[1], chain: q.get('chain') === '1' };
    // 결제 푸시를 눌러 연 화면: 가맹점, 금액, 이유 칸만 (FR-I13)
    if (q.get('push') === '1') r.push = true;
    // 보고 화면에서 연 기록: 저장하거나 뒤로 가면 그 보고 화면으로 (FR-R27). 보고 주소만 받는다.
    const back = q.get('back') || '';
    if (/^(\/report(\/\d{4}-\d{2}-\d{2}(\/[a-z_]{1,20})?|\/c\/[a-z_]{1,20})?|\/search)$/.test(back)) r.back = '#' + back;
    return r;
  }
  if (path === '/new') return { name: 'new' };
  if (path === '/settings') return { name: 'settings' };
  if (path === '/search') return { name: 'search' }; // 검색어는 주소에 두지 않고 state.search에 둔다 (FR-L17)
  const r = /^\/report(?:\/(\d{4}-\d{2}-\d{2})(?:\/([a-z_]{1,20}))?)?$/.exec(path);
  if (r) return { name: 'report', week: r[1] || null, cat: r[2] || null };
  const c = /^\/report\/c\/([a-z_]{1,20})$/.exec(path); // 분석 화면의 카테고리, in = 들어온 돈
  if (c) return { name: 'report', week: null, cat: c[1] };
  return { name: 'home' };
}

/**
 * 큐를 앞에서부터 보낸다. 다시 보내면 될 오류에서 멈추고, 요청이 잘못된 작업은 버린다.
 * store: { all(): Promise<op[]>, remove(qid): Promise }   call(action, body): Promise
 */
export async function flushQueue(store, call) {
  const ops = await store.all();
  const dropped = [];
  let sent = 0;
  for (const op of ops) {
    try {
      await call(op.action, op.body);
      await store.remove(op.qid);
      sent += 1;
    } catch (e) {
      const code = (e && e.code) || 'network';
      if (RETRY_CODES.has(code)) return { sent, dropped, stopped: code };
      await store.remove(op.qid);
      dropped.push({ op, code });
    }
  }
  return { sent, dropped, stopped: null };
}

/** 직접 입력의 client_id: 같은 입력을 여러 번 보내도 서버에 한 건만 생긴다. */
export function newClientId(nowMs, randomHex) {
  return 'm' + nowMs.toString(36) + '-' + randomHex;
}

/* ---------- 홈 (FR-L16, FR-R32, FR-R33) ---------- */

export const CAT_COLORS = ['#2fb67c', '#ffb02e', '#9b6cf2'];

/** 묶음 막대: 큰 순서로 3개는 색, 나머지는 「그 외」 한 칸. 0원 이하는 뺀다. */
export function topCats(byCat, n = 3) {
  const pos = (byCat || []).filter((c) => c.amount > 0);
  const total = pos.reduce((s, c) => s + c.amount, 0);
  const out = pos.slice(0, n).map((c, i) => ({ id: c.id, name: c.name, amount: c.amount, color: CAT_COLORS[i] }));
  const rest = pos.slice(n).reduce((s, c) => s + c.amount, 0);
  if (rest > 0) out.push({ id: 'rest', name: '그 외', amount: rest, color: '' });
  return out.map((c) => ({ ...c, pct: total ? (c.amount / total) * 100 : 0 }));
}

/**
 * 합계 아래 한 줄: { amt, text } (amt가 있으면 「지난달보다 {amt} 덜 쓰는 중」처럼 금액만 파랑).
 * 지난달 기록이 모자라면 가장 큰 카테고리 문장 (FR-R32).
 */
export function compareLine(m, isCur) {
  const tail = isCur ? ' 쓰는 중' : ' 썼어요';
  if (m && m.prev && m.prev.same_time !== null && m.prev.same_time !== undefined) {
    const d = m.total - m.prev.same_time;
    if (d === 0) return { text: '지난달과 같이' + tail };
    return { pre: '지난달보다 ', amt: Math.abs(d), text: (d < 0 ? ' 덜' : ' 더') + tail };
  }
  const top = ((m && m.by_category) || []).find((c) => c.amount > 0 && c.id !== 'none');
  if (top) return { text: `${top.name}에 제일 많이 썼어요`, cat: top.id };
  return { text: m && m.total > 0 ? '' : '아직 쓴 돈이 없어요' };
}

/** 홈에서 고른 날 (FR-L16): 고른 날이 그 달이면 그날, 아니면 이번 달은 오늘, 지난 달은 마지막 기록이 있는 날. */
export function pickDay(md, sel) {
  if (sel && sel.month === md.month) return sel.day;
  if (md.today > 0) return md.today;
  const days = md.days || [];
  let last = days.length;
  while (last > 1 && !days[last - 1].out && !days[last - 1].in && !days[last - 1].pending) last--;
  return Math.max(1, last);
}

/** 날짜별 묶음 (최신 날짜부터). txs는 최신순. */
export function groupByDay(txs) {
  const out = [];
  for (const t of txs || []) {
    const d = Number(String(t.occurred_at).slice(8, 10));
    if (!out.length || out[out.length - 1].d !== d) out.push({ d, txs: [] });
    out[out.length - 1].txs.push(t);
  }
  return out;
}

/* ---------- 분석 (FR-R37, FR-R41) ---------- */

/** 기록이 쌓이기 시작한 달 (첫 기록 2026-12-14). */
export const RECORDS_START = '2026-12';

export function monthsBetween(a, b) {
  const [y1, m1] = a.split('-').map(Number);
  const [y2, m2] = b.split('-').map(Number);
  return (y2 - y1) * 12 + (m2 - m1);
}

/**
 * 이유별 횟수: 빠른 버튼 이유를 품은 결제를 센다. 「담배 2갑」은 2갑 (FR-R25와 같은 해석). 많은 순서로 3개.
 * -> [{ word, n, unit }]
 */
export function reasonCounts(txs, words) {
  const count = new Map();
  for (const t of txs || []) {
    if (t.kind !== 'PAYMENT') continue;
    const r = String(t.reason || '').replace(/\s+/g, '');
    if (!r) continue;
    for (const w of words || []) {
      const k = String(w).replace(/\s+/g, '');
      if (!k || !r.includes(k)) continue;
      const packs = k === '담배' ? Number((/담배(\d+)/.exec(r) || [])[1]) || 1 : 1;
      count.set(w, (count.get(w) || 0) + packs);
    }
  }
  return [...count].map(([word, n]) => ({ word, n, unit: word === '담배' ? '갑' : '번' }))
    .sort((a, b) => b.n - a.n).slice(0, 3);
}
