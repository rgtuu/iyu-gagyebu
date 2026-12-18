/**
 * 구독 결제 (FR-H12).
 * 목록에 있는 하나 출금(가맹점 앞부분 + 금액이 맞는 것)은 구독으로 둔다:
 * 카테고리 「구독」, 이유를 묻지 않음(DONE), 그래서 즉시 알림, 밤 10시, 아침 밤사이 알림과 「이유 미입력」에서 빠진다.
 * 실제 기록에서 가맹점 글자와 금액을 확인한 것만 넣는다 (금액을 짐작해서 넣지 않는다).
 * 가맹점은 은행 문자 다섯째 줄의 첫 공백 앞이라 잘려 온다 (예: 「우아한형제들_배」). 그래서 앞부분으로 맞춘다.
 */

var SUBSCRIPTIONS_ = [
  // 12-16 09:06 첫 결제 확인 (하나 출금, 가맹점 「우아한형제들_배」)
  { name: '배달의민족', merchant_prefix: '우아한형제들', amount: 1990, category_id: 'sub' }
];

var SUBSCRIPTION_SOURCES_ = { HANA_BANK: true, HANA_CARD: true };

/** 기록이 구독 목록과 맞으면 그 항목, 아니면 null. 금액을 손으로 고치면 더는 맞지 않는다. */
function subscriptionFor_(tx) {
  if (!tx || tx.deleted || tx.kind !== 'PAYMENT' || !SUBSCRIPTION_SOURCES_[tx.source]) return null;
  var merchant = String(tx.merchant || '').replace(/\s+/g, '');
  var amount = Number(tx.amount);
  for (var i = 0; i < SUBSCRIPTIONS_.length; i++) {
    var s = SUBSCRIPTIONS_[i];
    if (merchant.indexOf(s.merchant_prefix) === 0 && amount === s.amount) return s;
  }
  return null;
}

/** 새 기록에 구독 카테고리를 붙인다 (카테고리가 비어 있을 때만). */
function applySubscription_(tx) {
  var s = subscriptionFor_(tx);
  if (s && !tx.category_id) tx.category_id = s.category_id;
  return s;
}

/**
 * 이 규칙이 생기기 전에 들어와 아직 이유를 기다리는 구독 기록을 고친다.
 * 카테고리가 비었으면 「구독」을 넣고 상태를 DONE으로. 이유와 금액은 건드리지 않는다.
 * 10분 쿠팡 메일 트리거와 밤 10시, 아침 밤사이 알림 전에 부른다. 고친 건수를 돌려준다.
 */
function healSubscriptions_(ctx) {
  var stamp = kstIso_(ctx.now(), true);
  var changed = liveTransactions_(ctx.repo).filter(function (t) {
    return t.status === 'PENDING_REASON' && subscriptionFor_(t);
  });
  changed.forEach(function (t) {
    applySubscription_(t);
    t.status = 'DONE';
    t.updated_at = stamp;
  });
  if (changed.length) {
    if (ctx.repo.updateTransactions) ctx.repo.updateTransactions(changed);
    else changed.forEach(function (t) { ctx.repo.updateTransaction(t); });
  }
  return changed.length;
}
