/**
 * 입금 정산과 짝 결제 (FR-R46, 사용자 결정 2026-12-18 「추천으로가자」).
 * 입금에서 「정산」을 한 번 누르면 고른 결제도 함께 정산으로 저장하고 둘을 잇는다.
 * 정산 입금의 related_id: 'settle:<결제 id>'는 이은 결제, 'settle:none'은 짝 없이 정산.
 * 빈칸은 이음 없는 예전 정산이고 합계에서는 FR-R45의 가까운 결제 규칙으로 붙인다 (settleRests_).
 */

var SETTLE_LINK_RE_ = /^settle:(.+)$/;
var SETTLE_NONE_ = 'none';
var SETTLE_PICK_MAX_ = 5;

/** 입금의 이음: 결제 id, 'none', 이음이 없으면 ''. */
function settleLinkOf_(t) {
  var m = SETTLE_LINK_RE_.exec(String(t.related_id || ''));
  return m ? m[1] : '';
}

/** 결제에 이어진 정산 입금 합 (dep은 빼고). */
function settleLinkedSums_(all, exceptId) {
  var sums = {};
  all.forEach(function (d) {
    if (d.id === exceptId || !isUserSettled_(d)) return;
    var pid = settleLinkOf_(d);
    if (pid && pid !== SETTLE_NONE_) sums[pid] = (sums[pid] || 0) + (Number(d.amount) || 0);
  });
  return sums;
}

/**
 * 입금 dep의 짝 후보 결제 (지우지 않은 결제, 앞뒤 7일). 많아야 다섯 개.
 * 순서: 남은 금액(이미 이은 입금을 뺀 것)이 입금 이상, 입금보다 먼저 한 결제, 시각이 가까운 결제.
 */
function settleCandidates_(all, dep) {
  var at = Date.parse(dep.occurred_at);
  var amount = Number(dep.amount) || 0;
  if (isNaN(at)) return [];
  var linked = settleLinkedSums_(all, dep.id);
  return all.filter(function (p) {
    if (p.deleted || p.kind !== 'PAYMENT') return false;
    var pat = Date.parse(p.occurred_at);
    return !isNaN(pat) && Math.abs(pat - at) <= SETTLE_PAIR_MS_;
  }).map(function (p) {
    var pat = Date.parse(p.occurred_at);
    var rest = (Number(p.amount) || 0) - (linked[p.id] || 0);
    return { p: p, rest: rest, key: [rest >= amount ? 0 : 1, pat <= at ? 0 : 1, Math.abs(pat - at)] };
  }).sort(function (a, b) {
    return lessKey_(a.key, b.key) ? -1 : lessKey_(b.key, a.key) ? 1 : 0;
  }).slice(0, SETTLE_PICK_MAX_).map(function (c) { return settleSummary_(c.p, c.rest); });
}

function settleSummary_(p, rest) {
  return {
    id: p.id, merchant: p.merchant, reason: p.reason, amount: p.amount, occurred_at: p.occurred_at,
    source: p.source, settled: isSettledSpend_(p), rest: rest === undefined ? p.amount : rest
  };
}

/**
 * settle_pick (읽기 토큰): { id: 입금 id } -> { link: 이은 결제 요약 | 'none' | null, candidates: [결제 요약] }
 */
function actionSettlePick_(req, ctx) {
  var dep = typeof req.id === 'string' && req.id ? ctx.repo.findTransactionById(req.id) : null;
  if (!dep || dep.deleted) return fail_('not_found');
  if (dep.kind !== 'DEPOSIT') return fail_('bad_kind');
  var all = ctx.repo.allTransactions().filter(function (t) { return !t.deleted; });
  var link = isUserSettled_(dep) ? settleLinkOf_(dep) : '';
  var linkTx = null;
  if (link && link !== SETTLE_NONE_) {
    for (var i = 0; i < all.length; i++) if (all[i].id === link) linkTx = all[i];
  }
  return {
    ok: true,
    link: link === SETTLE_NONE_ ? SETTLE_NONE_ : linkTx ? settleSummary_(linkTx) : null,
    candidates: settleCandidates_(all, dep)
  };
}

/**
 * update에서 입금의 이음을 정한다. tx는 요청을 반영한 입금(아직 쓰지 않음), oldLink는 고치기 전 이음.
 * 바뀐 결제들을 돌려준다 (입금보다 먼저 쓴다). 잘못된 settle_with면 { error }.
 */
function planSettleLink_(req, tx, oldLink, repo, nowMs) {
  var settled = isUserSettled_(tx);
  var want = req.settle_with;
  if (want !== undefined) {
    if (typeof want !== 'string' || !want || !settled) return { error: 'bad_settle_with' };
  }
  var all = null;
  var allTx = function () {
    if (!all) all = repo.allTransactions().filter(function (t) { return !t.deleted; });
    return all;
  };
  var newLink = '';
  if (settled) {
    if (want === undefined) newLink = oldLink;
    else if (want === SETTLE_NONE_) newLink = SETTLE_NONE_;
    else if (want === 'auto') {
      var c = settleCandidates_(allTx(), tx);
      newLink = c.length ? c[0].id : SETTLE_NONE_;
    } else {
      var p = repo.findTransactionById(want);
      if (!p || p.deleted || p.kind !== 'PAYMENT') return { error: 'bad_settle_with' };
      newLink = want;
    }
  }
  var changed = [];
  var stamp = kstIso_(nowMs, true);
  if (newLink && newLink !== SETTLE_NONE_ && newLink !== oldLink) {
    var pay = repo.findTransactionById(newLink);
    if (pay.category_id !== SETTLE_) {
      pay.category_id = SETTLE_;
      pay.status = statusFor_(pay);
      pay.updated_at = stamp;
      changed.push(pay);
    }
  }
  // 전에 이은 결제: 다른 정산 입금이 이어져 있지 않으면 정산을 푼다.
  if (oldLink && oldLink !== SETTLE_NONE_ && oldLink !== newLink) {
    var others = settleLinkedSums_(allTx(), tx.id)[oldLink];
    var old = repo.findTransactionById(oldLink);
    if (!others && old && !old.deleted && old.category_id === SETTLE_) {
      old.category_id = '';
      old.status = statusFor_(old);
      old.updated_at = stamp;
      changed.push(old);
    }
  }
  return { link: newLink, changed: changed };
}
