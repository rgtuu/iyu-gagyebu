/**
 * API 동작.
 * 저장소는 ctx.repo로 받는다 (Apps Script는 시트, 테스트는 메모리). 저장소가 할 일:
 *   findTransactionById(id), findTransactionByDedupeKey(key), findRawSignalByHash(hash),
 *   insertTransaction(tx), updateTransaction(tx), insertRawSignal(row),
 *   allTransactions(), listCategories(),
 *   getSetting(key) -> { key, value, updated_at } 또는 null (settings 탭이 없어도 null),
 *   putSetting(row) (settings 탭이 없으면 만든다),
 *   insertCategory(row), updateCategory(row),
 *   listReports() (reports 탭이 없으면 빈 목록), putReport(row) (week가 같은 줄을 바꾸고, 탭이 없으면 만든다),
 *   updateTransactions(txs)? (있으면 여러 건을 한 번에 쓴다)
 * ctx: { repo, tokens: { write, read, report? }, kv, now(), lock(fn)?, setReportToken(value)? }
 * 응답은 언제나 JSON 객체다. 실패하면 { ok: false, error: 코드 }.
 * 사용자 글자(원문, 이유, 가맹점)는 데이터로만 다루고 해석하지 않는다.
 */

var MAX_BODY_CHARS_ = 60000;
var MAX_RAW_CHARS_ = 50000;
var RAW_KEEP_DAYS_ = 7;
var LIST_RECENT_ = 30;
var LIST_CAP_ = 200;
var SYNC_PAGE_ = 200;
var SOURCE_HINTS_ = ['hana_bank', 'coupang_email'];

function actions_() {
  return {
    ingest: { need: 'write', run: actionIngest_ },
    create: { need: 'write', run: actionCreate_ },
    update: { need: 'write', run: actionUpdate_ },
    'delete': { need: 'write', run: actionDelete_ },
    list: { need: 'read', run: actionList_ },
    get: { need: 'read', run: actionGet_ },
    categories: { need: 'read', run: actionCategories_ },
    quick_get: { need: 'read', run: actionQuickGet_ },
    quick_set: { need: 'write', run: actionQuickSet_ },
    // 주간 보고 (60_report.js)
    report_data: { need: 'report', run: actionReportData_ },
    report_categorize: { need: 'report', run: actionReportCategorize_ },
    report_save: { need: 'report', run: actionReportSave_ },
    report_rule: { need: 'report', run: actionReportRule_ },
    report_settings_set: { need: 'write', run: actionReportSettingsSet_ },
    report_get: { need: 'any', run: actionReportGet_ },
    // 홈과 분석 화면, 검색 (55_month.js, 2026-12-17)
    month: { need: 'read', run: actionMonth_ },
    search: { need: 'read', run: actionSearch_ },
    settle_pick: { need: 'read', run: actionSettlePick_ }, // 입금 정산의 짝 후보 (52_settle.js, FR-R46)
    report_token: { need: 'write', run: actionReportToken_ },
    // 웹 푸시 (70_push.js)
    push_key: { need: 'read', run: actionPushKey_ },
    push_subscribe: { need: 'write', run: actionPushSubscribe_ },
    push_unsubscribe: { need: 'write', run: actionPushUnsubscribe_ },
    push_test: { need: 'write', run: actionPushTest_ },
    push_note: { need: 'write', run: actionPushNote_ },
    push_log: { need: 'report', run: actionPushLog_ },
    push_probe: { need: 'report', run: actionPushProbe_ },
    push_ack: { need: 'write', run: actionPushAck_ }
  };
}

function runLocked_(ctx, fn) {
  return ctx.lock ? ctx.lock(fn) : fn();
}

/** POST 본문(글자)을 받아 응답 객체를 돌려준다. */
function handlePost_(bodyText, ctx) {
  return runLocked_(ctx, function () {
    if (typeof bodyText !== 'string' || bodyText.length === 0 || bodyText.length > MAX_BODY_CHARS_) {
      return fail_('bad_request');
    }
    var req;
    try { req = JSON.parse(bodyText); } catch (e) { return fail_('bad_json'); }
    if (!req || typeof req !== 'object' || Array.isArray(req)) return fail_('bad_request');

    var all = actions_();
    var spec = Object.prototype.hasOwnProperty.call(all, req.action) ? all[req.action] : null;
    var auth = authorize_(req.token, spec ? spec.need : 'write', ctx);
    if (!auth.ok) return auth;
    if (!spec) return fail_('unknown_action');
    return spec.run(req, ctx);
  });
}

/**
 * GET: 읽기 토큰으로 변경분을 조회한다 (동기화용).
 * ?token=읽기토큰&since=ISO시각&since_id=ID  또는  ?token=읽기토큰&what=categories
 * 응답의 next_since, next_since_id를 다음 요청에 그대로 넘기면 빠짐없이 이어진다.
 */
function handleGet_(params, ctx) {
  return runLocked_(ctx, function () {
    params = params || {};
    var auth = authorize_(params.token, 'read_only', ctx);
    if (!auth.ok) return auth;
    if (params.what === 'categories') {
      ensureCategorySet_(ctx.repo);
      return { ok: true, categories: sortedCategories_(ctx.repo) };
    }

    var sinceMs = 0;
    var sinceId = params.since_id ? String(params.since_id) : '';
    if (params.since) {
      sinceMs = parseIsoMs_(String(params.since));
      if (isNaN(sinceMs)) return fail_('bad_since');
    }
    var rows = ctx.repo.allTransactions().filter(function (t) {
      var u = Date.parse(t.updated_at);
      return u > sinceMs || (u === sinceMs && t.id > sinceId);
    }).sort(function (a, b) {
      return (Date.parse(a.updated_at) - Date.parse(b.updated_at)) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    });
    var page = rows.slice(0, SYNC_PAGE_);
    var last = page[page.length - 1];
    return {
      ok: true,
      transactions: page,
      has_more: rows.length > page.length,
      next_since: last ? last.updated_at : (params.since || null),
      next_since_id: last ? last.id : sinceId
    };
  });
}

function detectSourceHint_(text) {
  return /^\s*하나,/m.test(text) ? 'hana_bank' : 'coupang_email';
}

/** 문자나 메일 원문을 받아 기록을 만든다. 같은 원문은 몇 번 와도 기록이 하나다. */
function actionIngest_(req, ctx) {
  var raw = req.raw_text;
  if (typeof raw !== 'string' || raw.trim() === '' || raw.length > MAX_RAW_CHARS_) return fail_('bad_raw_text');
  var now = ctx.now();
  var receivedMs = now;
  if (req.received_at !== undefined && req.received_at !== null && req.received_at !== '') {
    receivedMs = parseIsoMs_(req.received_at);
    if (isNaN(receivedMs)) return fail_('bad_received_at');
  }
  var text = normalizeRaw_(raw);
  var hint = req.source_hint ? String(req.source_hint).toLowerCase() : detectSourceHint_(text);
  if (SOURCE_HINTS_.indexOf(hint) < 0) return fail_('unknown_source_hint');
  var from = typeof req.from === 'string' ? req.from : '';
  var subject = typeof req.subject === 'string' ? req.subject : '';
  var rawHash = sha256Hex_([from, subject, text].join('\n'));
  var repo = ctx.repo;

  // 같은 원문: 7일 안이면 raw_signals로, 그 뒤에도 dedupe_key로 찾는다.
  var seen = repo.findRawSignalByHash(rawHash);
  var existing = seen && seen.transaction_id ? repo.findTransactionById(seen.transaction_id) : null;
  if (!existing) existing = repo.findTransactionByDedupeKey('raw:' + rawHash);
  if (existing) return ingestReply_(existing, { duplicate: true });

  var parsed = hint === 'hana_bank'
    ? parseHanaBank_(text, receivedMs)
    : parseCoupangEmail_(text, { from: from, subject: subject }, receivedMs);
  if (!parsed.recognized) return { ok: true, id: null, parsed_ok: false, ignored: true };

  var dedupeKey = parsed.dedupe_key || ('raw:' + rawHash);
  if (parsed.dedupe_key) {
    var same = repo.findTransactionByDedupeKey(dedupeKey);
    if (same) return ingestReply_(same, { duplicate: true });
  }

  var stamp = kstIso_(now, true);
  var tx = {
    id: ulid_(now),
    occurred_at: parsed.occurred_at || kstIso_(receivedMs, false),
    received_at: kstIso_(receivedMs, true),
    amount: parsed.parsed_ok ? parsed.amount : 0,
    amount_parsed: parsed.parsed_ok ? parsed.amount : null,
    kind: parsed.kind,
    source: parsed.source,
    merchant: truncate_(parsed.merchant || '', MERCHANT_MAX_),
    reason: '',
    memo: truncate_(parsed.memo || '', MEMO_MAX_),
    category_id: '',
    status: '',
    dedupe_key: dedupeKey,
    related_id: '',
    parser_version: parsed.parser_version,
    pay_method: parsed.pay_method || '',
    deleted: false,
    created_at: stamp,
    updated_at: stamp
  };
  // 구독 목록과 맞으면 카테고리 「구독」을 먼저 붙인다 (FR-H12). 상태는 statusFor_가 DONE으로 둔다.
  if (parsed.parsed_ok) applySubscription_(tx);
  tx.status = parsed.parsed_ok ? statusFor_(tx) : 'PARSE_FAILED';
  // 알림을 먼저 보낸다 (FR-I13, 사용자 결정 2026-12-18 「알림 먼저 보내게 해」). 같은 원문 확인은 위에서 끝났다.
  // 시트 쓰기, 가맹점 카테고리, 알림 문구와 push_log는 보낸 뒤 이 잠금 안에서 한다. 알림이 실패해도 기록은 그대로 쓴다.
  var pushed = null;
  try { pushed = pushBeforeSave_(ctx, tx); } catch (e) { console.error('push send: ' + e); }
  applyMerchantMemory_(repo, tx);
  try {
    repo.insertTransaction(tx);
    repo.insertRawSignal({
      id: ulid_(now),
      transaction_id: tx.id,
      source_hint: hint,
      raw_masked: parsed.raw_masked,
      raw_hash: rawHash,
      received_at: tx.received_at,
      expires_at: kstIso_(now + RAW_KEEP_DAYS_ * DAY_MS_, true)
    });
  } catch (e) {
    if (pushed) { try { pushAfterSave_(ctx, pushed, e); } catch (e2) { console.error('push log: ' + e2); } }
    throw e;
  }
  if (pushed) { try { pushAfterSave_(ctx, pushed, null); } catch (e) { console.error('push log: ' + e); } }
  return ingestReply_(tx, { topup_candidate: parsed.topup_candidate });
}

function ingestReply_(tx, extra) {
  var r = {
    ok: true,
    id: tx.id,
    amount: tx.amount,
    parsed_ok: tx.amount_parsed !== null,
    kind: tx.kind,
    source: tx.source,
    merchant: tx.merchant,
    status: tx.status
  };
  if (tx.source === 'KAKAOPAY' && tx.kind === 'PAYMENT' && tx.amount_parsed === 10000) r.amount_check = true;
  // 쿠팡 주문은 적을 이유가 없으니 단축어가 입력 화면을 열지 않는다 (사용자 결정 2026-12-14).
  if (tx.kind === 'TOPUP' || tx.source === 'COUPANG') r.skip = true;
  // 구독도 적을 이유가 없다 (FR-H12).
  if (subscriptionFor_(tx)) { r.skip = true; r.subscription = true; }
  if (tx.memo) r.memo = tx.memo;
  Object.keys(extra || {}).forEach(function (k) {
    if (extra[k]) r[k] = extra[k];
  });
  return r;
}

/**
 * 이유가 있으면 DONE.
 * 충전(TOPUP)과 입금(DEPOSIT)은 소비가 아니라서 이유를 묻지 않으므로 DONE (입금은 사용자 결정 2026-12-14).
 * 내 계좌 이동(TRANSFER)도 소비가 아니라서 DONE (사용자 결정 2026-12-15).
 * 쿠팡 주문은 메모에 상품명이 있어 이유를 묻지 않으므로 DONE (사용자 결정 2026-12-14).
 * 구독 목록과 맞는 하나 출금도 이유를 묻지 않으므로 DONE (FR-H12, 사용자 결정 2026-12-16).
 * 나머지는 PENDING_REASON.
 */
function statusFor_(tx) {
  if (tx.reason && String(tx.reason).trim() !== '') return 'DONE';
  if (isSettledSpend_(tx)) return 'DONE'; // 정산된 지출은 이유를 묻지 않는다 (FR-R45)
  if (tx.kind === 'TOPUP' || tx.kind === 'DEPOSIT' || tx.kind === 'TRANSFER') return 'DONE';
  if (tx.source === 'COUPANG') return 'DONE';
  if (subscriptionFor_(tx)) return 'DONE';
  return 'PENDING_REASON';
}

/** 환불은 음수로 맞춘다. 나머지 종류에 음수가 오면 null. */
function signedAmount_(kind, amount) {
  if (kind === 'REFUND') return -Math.abs(amount);
  return amount < 0 ? null : amount;
}

/** merchant, reason, category_id, occurred_at 검사. 문제가 있으면 오류 코드를 돌려준다. */
function checkEditableFields_(req, ctx) {
  if (req.merchant !== undefined && (typeof req.merchant !== 'string' || req.merchant.length > MERCHANT_MAX_)) return 'bad_merchant';
  if (req.reason !== undefined && (typeof req.reason !== 'string' || req.reason.length > REASON_MAX_)) return 'bad_reason';
  if (req.memo !== undefined && (typeof req.memo !== 'string' || req.memo.length > MEMO_MAX_)) return 'bad_memo';
  // 「정산」은 입금과 결제에만 쓰는 표시다 (사용자가 누른 정산, FR-R17, FR-R45). 종류는 actionCreate_와 actionUpdate_가 본다.
  if (req.category_id !== undefined && req.category_id !== '' && req.category_id !== SETTLE_) {
    if (typeof req.category_id !== 'string') return 'bad_category';
    var exists = ensureCategorySet_(ctx.repo).some(function (c) { return c.id === req.category_id; });
    if (!exists) return 'bad_category';
  }
  if (req.remember_merchant !== undefined && typeof req.remember_merchant !== 'boolean') return 'bad_request';
  if (req.occurred_at !== undefined && isNaN(parseIsoMs_(req.occurred_at))) return 'bad_occurred_at';
  if (req.kind !== undefined && KINDS_.indexOf(req.kind) < 0) return 'bad_kind';
  if (req.amount !== undefined && !isValidAmount_(req.amount)) return 'bad_amount';
  return null;
}

/**
 * 직접 입력. client_id를 주면 같은 client_id로 몇 번 보내도 기록이 하나다 (오프라인 재전송 대비).
 */
function actionCreate_(req, ctx) {
  var repo = ctx.repo;
  var now = ctx.now();
  var clientId = req.client_id === undefined || req.client_id === null ? '' : String(req.client_id);
  if (clientId && !/^[A-Za-z0-9_-]{8,64}$/.test(clientId)) return fail_('bad_client_id');
  if (clientId) {
    var ex = repo.findTransactionByDedupeKey('manual:' + clientId);
    if (ex) return { ok: true, duplicate: true, transaction: ex };
  }
  if (req.amount === undefined) return fail_('bad_amount');
  var err = checkEditableFields_(req, ctx);
  if (err) return fail_(err);

  var kind = req.kind || 'PAYMENT';
  if (req.category_id === SETTLE_ && !settleKind_(kind)) return fail_('bad_category');
  var amount = signedAmount_(kind, req.amount);
  if (amount === null) return fail_('bad_amount');
  var occurredMs = req.occurred_at !== undefined ? parseIsoMs_(req.occurred_at) : now;
  var id = ulid_(now);
  var stamp = kstIso_(now, true);
  var tx = {
    id: id,
    occurred_at: kstIso_(occurredMs, false),
    received_at: stamp,
    amount: amount,
    amount_parsed: null,
    kind: kind,
    source: 'MANUAL',
    merchant: req.merchant || '',
    reason: req.reason || '',
    memo: req.memo || '',
    category_id: req.category_id || '',
    status: '',
    dedupe_key: 'manual:' + (clientId || id),
    related_id: '',
    parser_version: '',
    pay_method: '',
    deleted: false,
    created_at: stamp,
    updated_at: stamp
  };
  tx.status = statusFor_(tx);
  repo.insertTransaction(tx);
  return { ok: true, transaction: tx };
}

/**
 * 이유, 메모, 카테고리, 금액, 가맹점, 시각, 종류 수정.
 * 금액을 고쳐도 amount_parsed는 그대로 둔다 (파서 값과 비교용).
 * PARSE_FAILED는 금액을 넣어야 풀린다.
 */
function actionUpdate_(req, ctx) {
  var repo = ctx.repo;
  var tx = typeof req.id === 'string' && req.id ? repo.findTransactionById(req.id) : null;
  if (!tx || tx.deleted) return fail_('not_found');
  var err = checkEditableFields_(req, ctx);
  if (err) return fail_(err);

  var oldKind = tx.kind;
  var oldLink = isUserSettled_(tx) ? settleLinkOf_(tx) : ''; // 입금 정산의 짝 결제 (FR-R46)
  if (req.kind !== undefined) tx.kind = req.kind;
  var nextCat = req.category_id !== undefined ? req.category_id : tx.category_id;
  if (nextCat === SETTLE_ && !settleKind_(tx.kind)) {
    if (req.category_id === SETTLE_) return fail_('bad_category');
    tx.category_id = ''; // 입금이나 결제가 아니게 되면 정산 표시를 지운다
  }
  // 정산이 풀리거나 입금이 아니게 되면 짝 이음을 먼저 지운다 (kind: 표시가 들어갈 자리).
  var settleAfter = tx.kind === 'DEPOSIT' && (req.category_id !== undefined ? req.category_id : tx.category_id) === SETTLE_;
  if (!settleAfter && /^settle:/.test(tx.related_id || '')) tx.related_id = '';
  // 내 계좌 이동: 되돌릴 때 쓰려고 이전 종류를 적어 두고, 되돌리면 지운다.
  if (tx.kind === 'TRANSFER' && oldKind !== 'TRANSFER' && !tx.related_id) tx.related_id = 'kind:' + oldKind;
  if (tx.kind !== 'TRANSFER' && oldKind === 'TRANSFER' && /^kind:/.test(tx.related_id || '')) tx.related_id = '';
  var amountGiven = req.amount !== undefined;
  var amount = amountGiven ? req.amount : tx.amount;
  if (!amountGiven && req.kind !== undefined) amount = Math.abs(amount);
  amount = signedAmount_(tx.kind, amount);
  if (amount === null) return fail_('bad_amount');
  tx.amount = amount;
  if (req.merchant !== undefined) tx.merchant = req.merchant;
  if (req.reason !== undefined) tx.reason = req.reason;
  if (req.memo !== undefined) tx.memo = req.memo;
  if (req.category_id !== undefined) tx.category_id = req.category_id;
  if (req.occurred_at !== undefined) tx.occurred_at = kstIso_(parseIsoMs_(req.occurred_at), false);
  if (!(tx.status === 'PARSE_FAILED' && !amountGiven)) tx.status = statusFor_(tx);
  tx.updated_at = kstIso_(ctx.now(), true);
  // 입금 정산의 짝 결제: 결제를 먼저 쓰고 입금을 쓴다 (FR-R46).
  var plan = planSettleLink_(req, tx, oldLink, repo, ctx.now());
  if (plan.error) return fail_(plan.error);
  if (isUserSettled_(tx)) tx.related_id = plan.link ? 'settle:' + plan.link : '';
  plan.changed.forEach(function (p) { repo.updateTransaction(p); });
  repo.updateTransaction(tx);
  // 보고 화면에서 카테고리를 고치면 그 가게를 기억한다 (앞으로 오는 기록에 같은 카테고리).
  if (req.remember_merchant === true && req.category_id !== undefined && (tx.kind === 'PAYMENT' || tx.kind === 'REFUND')) {
    rememberMerchant_(repo, tx.merchant, tx.category_id, ctx.now());
  }
  var res = { ok: true, transaction: tx };
  if (plan.changed.length) res.settled_with = plan.changed.map(function (p) { return { id: p.id, category_id: p.category_id }; });
  return res;
}

/** 소프트 삭제. 이미 지운 기록을 다시 지워도 성공으로 본다. */
function actionDelete_(req, ctx) {
  var repo = ctx.repo;
  var tx = typeof req.id === 'string' && req.id ? repo.findTransactionById(req.id) : null;
  if (!tx) return fail_('not_found');
  if (!tx.deleted) {
    tx.deleted = true;
    tx.updated_at = kstIso_(ctx.now(), true);
    repo.updateTransaction(tx);
  }
  return { ok: true, id: tx.id };
}

function byOccurredDesc_(a, b) {
  return (Date.parse(b.occurred_at) - Date.parse(a.occurred_at)) || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);
}

/**
 * 홈 화면용 목록.
 * recent: 최근 30건, pending: 이유 미입력, failed: 파싱 실패 (지운 기록은 빼고 거래 시각 최신순).
 * summary: 오늘, 이번 주(월요일 시작), 이번 달 소비 합계 (한국 시각 기준).
 * hints: 입력 화면용 자주 쓴 이유 5개와 가맹점별 최근 카테고리.
 */
function actionList_(req, ctx) {
  var all = ctx.repo.allTransactions().filter(function (t) { return !t.deleted; }).sort(byOccurredDesc_);
  return listCore_(all, ctx);
}

/** list 응답. all은 지우지 않은 기록 전체(최신순). month도 같은 것을 함께 보낸다. */
function listCore_(all, ctx) {
  var res = {
    ok: true,
    recent: all.slice(0, LIST_RECENT_),
    pending: all.filter(function (t) { return t.status === 'PENDING_REASON'; }).slice(0, LIST_CAP_),
    failed: all.filter(function (t) { return t.status === 'PARSE_FAILED'; }).slice(0, LIST_CAP_),
    summary: spendSummary_(all, ctx.now(), claudeSettledIds_(safeReports_(ctx.repo))),
    hints: inputHints_(all),
    // 새 앱이 이 서버가 주간 보고, 정산, 내 계좌 이동을 아는지 알아보는 표시. 예전 서버는 이 키가 없다.
    // month, search: 홈 달력과 분석 화면, 검색 (2026-12-17).
    features: ['report', 'settle', 'settle_pay', 'settle_link', 'transfer', 'report_settings', 'month', 'search'].concat(ctx.vapid ? ['push'] : []),
    report_settings: readReportSettings_(ctx.repo) // 담뱃값, 내 이름 (FR-R30)
  };
  // 빠른 버튼 목록을 같이 보낸다 (앱을 열 때 요청을 더 하지 않으려고). 못 읽으면 키를 빼서 앱이 가진 사본을 쓰게 한다.
  try { res.quick = readQuick_(ctx.repo); } catch (e) { console.error('quick read: ' + e); }
  return res;
}

/** 기록 한 건. 지운 기록도 deleted=true로 돌려준다. */
function actionGet_(req, ctx) {
  var tx = typeof req.id === 'string' && req.id ? ctx.repo.findTransactionById(req.id) : null;
  if (!tx) return fail_('not_found');
  return { ok: true, transaction: tx };
}

/**
 * 소비로 세는 것: PAYMENT와 REFUND(음수로 상계). TOPUP, DEPOSIT, TRANSFER는 뺀다.
 * 정산된 결제(카테고리 칸 「정산」)도 뺀다 (FR-R45). 홈, 달력, 막대, 검색, 주간 숫자가 모두 이것을 쓴다.
 */
function isSpend_(t) {
  return !t.deleted && (t.kind === 'PAYMENT' || t.kind === 'REFUND') && !isSettledSpend_(t);
}

/** 정산된 지출: 사용자가 「정산」을 누른 결제 (FR-R45). */
function isSettledSpend_(t) {
  return !t.deleted && t.kind === 'PAYMENT' && t.category_id === SETTLE_;
}

var SETTLE_PAIR_MS_ = 7 * DAY_MS_;

/**
 * 정산 차액 (FR-R45, 사용자 결정 2026-12-18 「차액은 지출로 둠」).
 * 정산으로 표시한 입금을 큰 것부터 앞뒤 7일 안의 정산된 결제 하나에 붙인다. 고르는 순서는
 * 남은 금액이 입금 이상인 결제, 그다음 입금보다 먼저 한 결제(돈은 보통 쓴 뒤에 돌려받음), 그다음 시각이 가까운 결제.
 * 법카 입금은 그 결제에, 더치페이 입금은 그 밥값에 붙는다.
 * 붙은 입금이 있고 결제 금액이 입금 합보다 크면 차액 -> { 결제 id: 차액 }. 붙은 입금이 없으면 결제는 전부 빠진다.
 */
function settleRests_(txs) {
  var pays = txs.filter(isSettledSpend_);
  if (!pays.length) return {};
  var got = {};
  // 짝을 이어 둔 입금 (FR-R46)은 그 결제에만 붙고 「짝 없이」는 어디에도 붙지 않는다.
  var payIds = {};
  pays.forEach(function (p) { payIds[p.id] = true; });
  txs.forEach(function (d) {
    var link = isUserSettled_(d) ? settleLinkOf_(d) : '';
    if (link && payIds[link]) got[link] = (got[link] || 0) + (Number(d.amount) || 0);
  });
  var deps = txs.filter(function (d) { return isUserSettled_(d) && !settleLinkOf_(d) && !isNaN(Date.parse(d.occurred_at)); })
    .sort(function (a, b) { return (Number(b.amount) || 0) - (Number(a.amount) || 0) || Date.parse(a.occurred_at) - Date.parse(b.occurred_at); });
  deps.forEach(function (d) {
    var at = Date.parse(d.occurred_at);
    var amount = Number(d.amount) || 0;
    var best = null;
    var bestKey = null;
    pays.forEach(function (p) {
      var gap = Math.abs(Date.parse(p.occurred_at) - at);
      if (!(gap <= SETTLE_PAIR_MS_)) return;
      var key = [(Number(p.amount) || 0) - (got[p.id] || 0) >= amount ? 0 : 1, Date.parse(p.occurred_at) <= at ? 0 : 1, gap];
      if (!best || lessKey_(key, bestKey)) { best = p; bestKey = key; }
    });
    if (best) got[best.id] = (got[best.id] || 0) + amount;
  });
  var rest = {};
  pays.forEach(function (p) {
    if (got[p.id] === undefined) return;
    var r = (Number(p.amount) || 0) - got[p.id];
    if (r > 0) rest[p.id] = r;
  });
  return rest;
}

function lessKey_(a, b) {
  for (var i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] < b[i];
  return false;
}

/**
 * 합계용 기록 목록: 차액이 있는 정산된 결제를 차액만큼의 소비 기록(사본)으로 바꾼다. 기록은 고치지 않는다.
 * 사본은 category_id가 비어 화면 규칙으로 카테고리를 정하고 rest_of에 원래 금액이 있다.
 */
function withSettleRests_(txs) {
  var rest = settleRests_(txs);
  if (!Object.keys(rest).length) return txs;
  return txs.map(function (t) {
    if (!rest[t.id]) return t;
    var o = {};
    Object.keys(t).forEach(function (k) { o[k] = t[k]; });
    o.amount = rest[t.id];
    o.category_id = '';
    o.rest_of = Number(t.amount) || 0;
    return o;
  });
}

/** 「정산」을 쓸 수 있는 종류. */
function settleKind_(kind) {
  return kind === 'DEPOSIT' || kind === 'PAYMENT';
}

/**
 * 오늘, 이번 주, 이번 달 합계 = 소비 (isSpend_, 정산된 결제는 처음부터 빠짐).
 * 2026-12-18부터 정산 입금을 빼지 않는다 (FR-R45). 결제와 입금을 둘 다 정산으로 표시하면 두 번 빠지기 때문이다.
 * claudeIds는 예전 호출과 맞추려고 받기만 한다.
 */
function spendSummary_(txs, nowMs, claudeIds) {
  txs = withSettleRests_(txs); // 정산 차액은 소비 (FR-R45)
  var p = kstParts_(nowMs);
  var dayStart = Date.UTC(p.y, p.mo - 1, p.d) - KST_OFFSET_MS_;
  var dow = new Date(dayStart + KST_OFFSET_MS_).getUTCDay(); // 0 = 일요일
  var weekStart = dayStart - ((dow + 6) % 7) * DAY_MS_;
  var monthStart = Date.UTC(p.y, p.mo - 1, 1) - KST_OFFSET_MS_;
  var dayEnd = dayStart + DAY_MS_;
  var sum = { today: 0, week: 0, month: 0 };
  txs.forEach(function (t) {
    var at = Date.parse(t.occurred_at);
    if (t.deleted || isNaN(at) || at >= dayEnd) return;
    var amount = Number(t.amount) || 0;
    if (isSpend_(t)) {
      if (at >= dayStart) sum.today += amount;
      if (at >= weekStart) sum.week += amount;
      if (at >= monthStart) sum.month += amount;
    }
  });
  // 환불이 그날 쓴 돈보다 크면 음수가 되므로 0에서 멈춘다.
  sum.today = Math.max(0, sum.today);
  sum.week = Math.max(0, sum.week);
  sum.month = Math.max(0, sum.month);
  return sum;
}

/** 이유가 적힌 최근 200건에서 자주 쓴 이유 5개와 가맹점별 최근 카테고리, 가장 많이 쓴 카테고리를 뽑는다. */
function inputHints_(txs) {
  var done = txs.filter(function (t) { return !t.deleted && t.reason && t.kind !== 'DEPOSIT' && t.kind !== 'TRANSFER'; })
    .sort(function (a, b) { return Date.parse(b.updated_at) - Date.parse(a.updated_at); })
    .slice(0, 200);
  var reasonCount = {};
  var reasonOrder = [];
  var catCount = {};
  var byMerchant = {};
  done.forEach(function (t) {
    var r = String(t.reason).trim();
    if (!Object.prototype.hasOwnProperty.call(reasonCount, r)) { reasonCount[r] = 0; reasonOrder.push(r); }
    reasonCount[r] += 1;
    if (t.category_id) {
      catCount[t.category_id] = (catCount[t.category_id] || 0) + 1;
      if (t.merchant && !Object.prototype.hasOwnProperty.call(byMerchant, t.merchant)) byMerchant[t.merchant] = t.category_id;
    }
  });
  var reasons = reasonOrder.slice().sort(function (a, b) {
    return (reasonCount[b] - reasonCount[a]) || (reasonOrder.indexOf(a) - reasonOrder.indexOf(b));
  }).slice(0, 5);
  var topCategory = null;
  Object.keys(catCount).forEach(function (c) { if (!topCategory || catCount[c] > catCount[topCategory]) topCategory = c; });
  return { reasons: reasons, category_by_merchant: byMerchant, top_category: topCategory };
}

function sortedCategories_(repo) {
  return repo.listCategories().sort(function (a, b) { return (a.order || 0) - (b.order || 0); });
}

function actionCategories_(req, ctx) {
  ensureCategorySet_(ctx.repo);
  return { ok: true, categories: sortedCategories_(ctx.repo) };
}

// ---- 빠른 버튼 목록 (FR-S11): settings 탭 key=quick 한 줄에 JSON으로 둔다 ----
// 홈 화면 앱과 단축어가 여는 Safari 화면은 저장 공간이 따로라서 목록을 서버에 둔다.
// 그림 id가 앱에 있는지는 서버가 모른다. 모양만 검사하고, 모르는 그림은 앱이 글자 버튼으로 보여 준다.

var QUICK_MAX_ = 12;
var QUICK_REASON_MAX_ = 20;

/** 목록을 검사해 깨끗한 사본을 돌려준다. 잘못이 있으면 null. 빈 목록도 된다 (모두 지운 경우). */
function cleanQuick_(list) {
  if (!Array.isArray(list) || list.length > QUICK_MAX_) return null;
  var out = [];
  var seen = {};
  for (var i = 0; i < list.length; i++) {
    var q = list[i];
    if (!q || typeof q !== 'object' || Array.isArray(q)) return null;
    if (q.mode !== 'icon' && q.mode !== 'text') return null;
    var icon = q.icon === undefined || q.icon === null || q.icon === '' ? null : q.icon;
    if (icon !== null && (typeof icon !== 'string' || !/^[A-Za-z0-9_-]{1,40}$/.test(icon))) return null;
    if (q.mode === 'icon' && icon === null) return null;
    if (typeof q.reason !== 'string') return null;
    var reason = q.reason.trim();
    if (reason === '' || reason.length > QUICK_REASON_MAX_) return null;
    if (Object.prototype.hasOwnProperty.call(seen, reason)) return null;
    seen[reason] = true;
    out.push({ mode: q.mode, icon: icon, reason: reason });
  }
  return out;
}

/** 저장된 목록. 아직 없거나 사람이 시트에서 고쳐 깨졌으면 null. */
function readQuick_(repo) {
  var row = repo.getSetting('quick');
  if (!row || !row.value) return null;
  var parsed;
  try { parsed = JSON.parse(row.value); } catch (e) { return null; }
  return cleanQuick_(parsed);
}

function actionQuickGet_(req, ctx) {
  return { ok: true, quick: readQuick_(ctx.repo) };
}

/**
 * 목록을 통째로 바꾼다. if_empty=true면 저장된 목록이 없을 때만 쓴다
 * (기기에 있던 목록을 처음 올릴 때. 먼저 올린 기기의 목록이 남는다).
 * 응답의 quick은 쓴 뒤 서버에 있는 목록이다. applied=false면 쓰지 않았다.
 */
function actionQuickSet_(req, ctx) {
  var list = cleanQuick_(req.quick);
  if (!list) return fail_('bad_quick');
  if (req.if_empty === true) {
    var cur = readQuick_(ctx.repo);
    if (cur !== null) return { ok: true, quick: cur, applied: false };
  }
  ctx.repo.putSetting({ key: 'quick', value: JSON.stringify(list), updated_at: kstIso_(ctx.now(), true) });
  return { ok: true, quick: list, applied: true };
}
