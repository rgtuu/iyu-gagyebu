// 화면에 쓰는 순수 로직. DOM과 저장소를 모르므로 Node에서 테스트한다.

/** 이유 칸 아래 고정 버튼. 누르면 그 말이 이유로 들어가고 바로 저장된다 (사용자 요청 2026-12-14). */
export const QUICK_REASONS = ['담배', '커피'];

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

/** 서버의 statusFor_와 같은 규칙 (전송 대기 중인 수정을 화면에 미리 반영할 때 쓴다). */
export function statusAfterEdit(tx, amountGiven) {
  if (tx.status === 'PARSE_FAILED' && !amountGiven) return 'PARSE_FAILED';
  if (tx.reason && String(tx.reason).trim()) return 'DONE';
  if (tx.kind === 'TOPUP' || tx.kind === 'DEPOSIT') return 'DONE';
  if (tx.source === 'COUPANG') return 'DONE';
  return 'PENDING_REASON';
}

const byOccurredDesc = (a, b) => Date.parse(b.occurred_at) - Date.parse(a.occurred_at);
const byOccurredAsc = (a, b) => Date.parse(a.occurred_at) - Date.parse(b.occurred_at);

/**
 * 서버 목록에 아직 못 보낸 큐 작업을 덧입힌다. 오프라인에서도 저장한 내용이 바로 보이게 하려는 것이다.
 * 덧입힌 기록에는 _queued=true를 붙인다.
 */
export function applyQueue(list, ops, nowIso) {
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
      recent = [t, ...recent].sort(byOccurredDesc).slice(0, 30);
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
 * 해시 주소 해석: #/  #/r/<id>[?chain=1]  #/new  #/settings
 * 문자 원문은 주소에 싣지 않는다 (Safari 방문 기록에 남기 때문). 단축어는 ingest를 먼저 보내고 id로만 연다.
 */
export function parseRoute(hash) {
  const h = String(hash || '').replace(/^#/, '');
  const qi = h.indexOf('?');
  const path = qi >= 0 ? h.slice(0, qi) : h;
  const q = new URLSearchParams(qi >= 0 ? h.slice(qi + 1) : '');
  if (path === '' || path === '/') return { name: 'home' };
  const m = /^\/r\/([0-9A-Za-z]{10,40})$/.exec(path);
  if (m) return { name: 'record', id: m[1], chain: q.get('chain') === '1' };
  if (path === '/new') return { name: 'new' };
  if (path === '/settings') return { name: 'settings' };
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
