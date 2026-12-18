/**
 * 주간 보고, 정산, 내 계좌 이동 (FR-R01~R20, 사양서 v1.3).
 *
 * 주: 월요일 00:00 ~ 일요일 24:00 (한국 시각). 주 id는 월요일 날짜 'YYYY-MM-DD'.
 * 합계는 서버가 기록에서 계산한다. 그래서 Claude 보고가 없는 주도 앱이 합계와 그래프를 그린다.
 * Claude(일요일 21시 예약 작업)는 보고 토큰으로 기록을 읽고, 카테고리를 한꺼번에 쓰고, 보고 글을 쓴다.
 *
 * 정산 (사용자 결정 2026-12-15):
 *   사용자가 누른 정산 = 입금 기록의 category_id 칸에 글자 「정산」. 상태는 DONE 그대로.
 *   Claude가 찾은 정산 = 그 주 reports 줄의 settlements에만 둔다. 기록은 고치지 않는다.
 *   오늘, 이번 주 합계는 사용자가 누른 정산만 빼고, 이번 달 합계는 둘 다 뺀다.
 *   정산은 어느 카테고리 막대에서도 빼지 않고 합계에서만 뺀다.
 * 내 계좌 이동 = kind TRANSFER. 소비에도 들어온 돈에도 넣지 않는다.
 *   되돌릴 때 쓰려고 이전 종류를 related_id에 'kind:PAYMENT'처럼 적어 둔다.
 */

var SETTLE_ = '정산';
var REPORT_WEEKS_MAX_ = 12;
var REPORT_TEXT_MAX_ = 4000;
var REPORT_CHECK_MAX_ = 30;
var REPORT_CHECK_ITEM_MAX_ = 300;
var REPORT_SETTLE_MAX_ = 50;
var CATEGORIZE_MAX_ = 300;
var MATCH_LOOKBACK_DAYS_ = 7;
var MERCHANT_CAT_MAX_ = 300;
var NONE_CAT_ = 'none';

// 누가 쓴 보고인가 (FR-R22, 12월 16일). 높은 쪽만 낮은 쪽을 덮는다. 빈칸(예전 줄)은 cloud로 본다.
var REPORT_SOURCE_RANK_ = { rule: 1, cloud: 2, pc: 3 };

function reportSource_(row) {
  var s = row && row.source;
  return REPORT_SOURCE_RANK_[s] ? s : 'cloud';
}

function parseJsonObject_(s) {
  if (!s) return {};
  try { var v = JSON.parse(s); return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; } catch (e) { return {}; }
}

/** 서버 규칙이 채운 기록 중 아직 그대로인 것: id -> 규칙이 넣은 카테고리. 사용자가 고친 기록은 빠진다. */
function ruleFilledIds_(reports) {
  var ids = {};
  reports.forEach(function (r) {
    var m = parseJsonObject_(r.rule_cats);
    Object.keys(m).forEach(function (id) { if (typeof m[id] === 'string') ids[id] = m[id]; });
  });
  return ids;
}

// ---- 카테고리 9개로 옮기기 ----

/**
 * 카테고리 탭에 8개가 없으면 넣고, 8개가 아닌 것(처음 설치 때의 11개)은 지우지 않고 숨긴다.
 * 새 서버가 처음 요청을 받을 때 한 번 일어나고, 그 뒤에는 읽기만 한다.
 * 돌려주는 값은 정리한 뒤의 카테고리 전체 (숨긴 것 포함).
 */
function ensureCategorySet_(repo) {
  var cats = repo.listCategories();
  var byId = {};
  cats.forEach(function (c) { byId[c.id] = c; });
  var wanted = {};
  var changed = false;
  var inserted = false;
  CATEGORY_SEED_.forEach(function (c, i) {
    wanted[c.id] = true;
    if (!byId[c.id]) {
      repo.insertCategory({ id: c.id, name: c.name, order: i + 1, hidden: false, is_discretionary: c.is_discretionary });
      changed = true;
      inserted = true;
    }
  });
  // 가운데에 새 카테고리가 끼면(자기계발, FR-R43) 있던 것의 순서 번호를 처음 값 순서로 다시 매긴다. 이름과 숨김은 그대로.
  if (inserted) {
    CATEGORY_SEED_.forEach(function (c, i) {
      var e = byId[c.id];
      if (e && !e.hidden && Number(e.order) !== i + 1) { e.order = i + 1; repo.updateCategory(e); }
    });
  }
  cats.forEach(function (c) {
    if (wanted[c.id] || c.hidden) return;
    c.hidden = true;
    c.order = 100 + (Number(c.order) || 0);
    repo.updateCategory(c);
    changed = true;
  });
  return changed ? repo.listCategories() : cats;
}

function activeCategories_(cats) {
  return cats.filter(function (c) { return !c.hidden; })
    .sort(function (a, b) { return (a.order || 0) - (b.order || 0); })
    .map(function (c) { return { id: c.id, name: c.name }; });
}

var LEGACY_TO_ = (function () {
  var m = {};
  LEGACY_CATEGORIES_.forEach(function (c) { m[c.id] = c.to; });
  return m;
})();

// ---- 가게별 카테고리 기억 (settings key=merchant_cat) ----
// 사용자가 보고 화면에서 카테고리를 고치면 그 가게를 기억해 앞으로 오는 기록에 같은 카테고리를 붙인다.
// [[가게, 카테고리], ...] 오래된 것부터. 최대 300곳.

function readMerchantCats_(repo) {
  var row = repo.getSetting('merchant_cat');
  var map = {};
  if (!row || !row.value) return map;
  var list;
  try { list = JSON.parse(row.value); } catch (e) { return map; }
  if (!Array.isArray(list)) return map;
  list.forEach(function (p) {
    if (Array.isArray(p) && typeof p[0] === 'string' && typeof p[1] === 'string' && p[0] && p[1]) map[p[0]] = p[1];
  });
  return map;
}

function rememberMerchant_(repo, merchant, categoryId, nowMs) {
  merchant = String(merchant || '').trim();
  // 쿠팡은 주문마다 품목이 달라 가게로 기억하지 않는다 (FR-R38).
  if (!merchant || categoryId === SETTLE_ || merchant === COUPANG_MERCHANT_) return;
  var map = readMerchantCats_(repo);
  delete map[merchant];
  var pairs = Object.keys(map).map(function (k) { return [k, map[k]]; });
  if (categoryId) pairs.push([merchant, categoryId]);
  if (pairs.length > MERCHANT_CAT_MAX_) pairs = pairs.slice(pairs.length - MERCHANT_CAT_MAX_);
  repo.putSetting({ key: 'merchant_cat', value: JSON.stringify(pairs), updated_at: kstIso_(nowMs, true) });
}

/**
 * 새로 들어오는 소비 기록에 기억한 카테고리를 붙인다. 읽지 못해도 기록은 그대로 만든다.
 * 기억이 없고 가게 이름에 의료 낱말이 있으면 의료 (FR-R44). 이유는 들어올 때 비어 있어 가게 이름만 본다.
 */
function applyMerchantMemory_(repo, tx) {
  if (tx.category_id || !tx.merchant || (tx.kind !== 'PAYMENT' && tx.kind !== 'REFUND') || tx.source === 'COUPANG') return;
  try {
    var cat = readMerchantCats_(repo)[String(tx.merchant).trim()];
    if (cat) tx.category_id = cat;
  } catch (e) {
    console.error('merchant memory: ' + e);
  }
  if (!tx.category_id && isMedicalMerchant_(tx.merchant)) tx.category_id = 'medical';
}

function isMedicalMerchant_(merchant) {
  var m = String(merchant || '').replace(/\s+/g, '');
  return MEDICAL_WORDS_.some(function (w) { return m.indexOf(w) >= 0; });
}

// ---- 주 계산 ----

/** 그 시각이 든 주의 월요일 00:00 (한국 시각)을 밀리초로. */
function weekStartMs_(ms) {
  var p = kstParts_(ms);
  var dayStart = Date.UTC(p.y, p.mo - 1, p.d) - KST_OFFSET_MS_;
  var dow = new Date(dayStart + KST_OFFSET_MS_).getUTCDay(); // 0 = 일요일
  return dayStart - ((dow + 6) % 7) * DAY_MS_;
}

function weekId_(startMs) {
  var p = kstParts_(startMs);
  return p.y + '-' + pad_(p.mo) + '-' + pad_(p.d);
}

/** 'YYYY-MM-DD' 월요일이면 그 주 시작 밀리초, 아니면 NaN. */
function parseWeekId_(s) {
  var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ''));
  if (!m) return NaN;
  var ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) - KST_OFFSET_MS_;
  if (weekId_(ms) !== m[0] || weekStartMs_(ms) !== ms) return NaN;
  return ms;
}

/** 요청의 week (없으면 이번 주). 앞으로 올 주는 받지 않는다. */
function requestWeek_(req, ctx) {
  var cur = weekStartMs_(ctx.now());
  if (req.week === undefined || req.week === null || req.week === '') return cur;
  var ms = parseWeekId_(req.week);
  if (isNaN(ms) || ms > cur) return NaN;
  return ms;
}

function isUserSettled_(t) {
  return !t.deleted && t.kind === 'DEPOSIT' && t.category_id === SETTLE_;
}

/** 소비 기록 한 건이 어느 카테고리 막대에 들어가는지. 모르면 'none'(미분류). */
function resolveCategory_(t, activeIds, merchantCats) {
  var c = t.category_id;
  if (c && activeIds[c]) return c;
  if (c && LEGACY_TO_[c] && activeIds[LEGACY_TO_[c]]) return LEGACY_TO_[c];
  var m = merchantCats[String(t.merchant || '').trim()];
  if (m && activeIds[m]) return m;
  return NONE_CAT_;
}

/**
 * 주간 합계와 주 기록의 카테고리: 고른 카테고리에 화면 규칙(편의점 이유 낱말, 쿠팡 상품명)을 얹는다.
 * 빈 카테고리는 미분류 그대로 둔다 (Claude와 규칙 채우기가 볼 몫, FR-R21).
 */
function weekCategory_(t, env) {
  var c = resolveCategory_(t, env.activeIds, env.merchantCats);
  return c === NONE_CAT_ ? c : shownCategory_(t, c, env);
}

/** reports 탭을 읽는다. 탭이 없거나 못 읽으면 빈 목록 (홈 합계가 멈추지 않게). */
function safeReports_(repo) {
  try { return repo.listReports() || []; } catch (e) { console.error('reports read: ' + e); return []; }
}

function parseJsonList_(s) {
  if (!s) return [];
  try { var v = JSON.parse(s); return Array.isArray(v) ? v : []; } catch (e) { return []; }
}

/**
 * Claude가 찾은 정산: 입금 id -> true. 사용자가 직접 누른 정산과 겹치면 사용자 것만 센다.
 * reports 줄의 settlements는 [{ deposit_id, category_id? }].
 */
function claudeSettledIds_(reports) {
  var ids = {};
  reports.forEach(function (r) {
    parseJsonList_(r.settlements).forEach(function (s) {
      if (s && typeof s.deposit_id === 'string') ids[s.deposit_id] = true;
    });
  });
  return ids;
}

/**
 * 한 주의 숫자. all은 지우지 않은 기록 전체.
 * spend: 정산되지 않은 결제와 환불(음수)과 정산 차액의 합 (isSpend_와 같음). settled_user: 정산으로 빠진 금액 (FR-R45).
 * settled_claude: Claude가 찾은 정산 입금 합 (보여 주기만). total = spend (0 아래로는 내려가지 않음).
 * income: 들어온 돈 (정산으로 표시한 입금과 Claude 정산 입금은 뺌). 2026-12-18 전에는 정산 입금을 total에서 뺐다.
 */
function computeWeek_(all, startMs, env) {
  var endMs = startMs + 7 * DAY_MS_;
  var w = { week: weekId_(startMs), week_end: weekId_(endMs - DAY_MS_), spend: 0, settled_user: 0, settled_claude: 0, settled: 0, total: 0, income: 0, count: 0 };
  var byCat = {};
  withSettleRests_(all).forEach(function (t) {
    var at = Date.parse(t.occurred_at);
    if (t.deleted || isNaN(at) || at < startMs || at >= endMs) return;
    var amount = Number(t.amount) || 0;
    if (t.rest_of !== undefined) w.settled_user += t.rest_of - amount; // 차액은 아래에서 소비로 셈
    if (isSettledSpend_(t)) {
      w.settled_user += amount; // 정산된 지출 (FR-R45). 합계에서는 처음부터 빠진다.
    } else if (t.kind === 'PAYMENT' || t.kind === 'REFUND') {
      w.spend += amount;
      w.count += 1;
      // 담배 섞인 결제는 담배와 나머지로 나눠 센다 (FR-R25).
      categoryParts_(t, weekCategory_(t, env), env).forEach(function (p) {
        byCat[p.cat] = (byCat[p.cat] || 0) + p.amount;
      });
    } else if (t.kind === 'DEPOSIT') {
      // 정산으로 표시한 입금은 들어온 돈에서 빠지고 합계에서도 빼지 않는다 (FR-R45, 2026-12-18).
      if (isUserSettled_(t)) return;
      if (env.claudeIds[t.id]) w.settled_claude += amount;
      else w.income += amount;
    }
  });
  w.settled = w.settled_user;
  w.total = Math.max(0, w.spend);
  w.by_category = env.cats.map(function (c) { return { id: c.id, name: c.name, amount: byCat[c.id] || 0 }; })
    .concat(byCat[NONE_CAT_] ? [{ id: NONE_CAT_, name: '미분류', amount: byCat[NONE_CAT_] }] : [])
    .sort(function (a, b) { return b.amount - a.amount; });
  return w;
}

/** 보고 계산에 쓰는 것을 한 번에 모은다. */
function reportEnv_(repo, reportsOverride) {
  var cats = activeCategories_(ensureCategorySet_(repo));
  var activeIds = {};
  cats.forEach(function (c) { activeIds[c.id] = true; });
  var reports = reportsOverride || safeReports_(repo);
  var merchantCats = {};
  try { merchantCats = readMerchantCats_(repo); } catch (e) { merchantCats = {}; }
  var rs = readReportSettings_(repo);
  return {
    cats: cats, activeIds: activeIds, reports: reports, claudeIds: claudeSettledIds_(reports), merchantCats: merchantCats,
    tobaccoPrice: rs.tobacco_price, ownerName: rs.owner_name
  };
}

function liveTransactions_(repo) {
  return repo.allTransactions().filter(function (t) { return !t.deleted; });
}

function findReport_(reports, id) {
  for (var i = 0; i < reports.length; i++) if (reports[i].week === id) return reports[i];
  return null;
}

/** Claude와 앱에 보내는 기록 모양 (중복 키, 파서 버전 같은 내부 칸은 뺀다). */
function reportTx_(t, extra) {
  var o = {
    id: t.id, occurred_at: t.occurred_at, amount: t.amount, amount_parsed: t.amount_parsed, kind: t.kind,
    source: t.source, merchant: t.merchant, reason: t.reason, memo: t.memo, category_id: t.category_id,
    status: t.status, pay_method: t.pay_method
  };
  Object.keys(extra || {}).forEach(function (k) { o[k] = extra[k]; });
  return o;
}

// ---- 동작 ----

/**
 * report_data (쓰기 또는 보고 토큰): Claude가 보고를 쓰려고 읽는 것.
 * { week? } -> { week, week_end, now, categories, merchant_categories, totals, previous, previous_report,
 *               transactions: 그 주 기록 + 정산 맞추기용으로 그 앞 7일 기록 (in_week로 구별) }
 */
function actionReportData_(req, ctx) {
  var startMs = requestWeek_(req, ctx);
  if (isNaN(startMs)) return fail_('bad_week');
  var repo = ctx.repo;
  var env = reportEnv_(repo);
  var all = liveTransactions_(repo);
  var endMs = startMs + 7 * DAY_MS_;
  var fromMs = startMs - MATCH_LOOKBACK_DAYS_ * DAY_MS_;
  var rows = all.filter(function (t) {
    var at = Date.parse(t.occurred_at);
    return !isNaN(at) && at >= fromMs && at < endMs;
  }).sort(function (a, b) { return Date.parse(a.occurred_at) - Date.parse(b.occurred_at); })
    .map(function (t) {
      var at = Date.parse(t.occurred_at);
      return reportTx_(t, { in_week: at >= startMs, user_settled: isUserSettled_(t) });
    });
  var ruleIds = ruleFilledIds_(env.reports);
  rows.forEach(function (o) {
    // 서버 규칙이 넣고 아무도 안 고친 카테고리: Claude가 다시 묶어도 된다 (report_categorize가 받아 준다).
    if (ruleIds[o.id] && ruleIds[o.id] === o.category_id) o.rule_cat = o.category_id;
  });
  var prevStart = startMs - 7 * DAY_MS_;
  var prevReport = findReport_(env.reports, weekId_(prevStart));
  var curReport = findReport_(env.reports, weekId_(startMs));
  return {
    ok: true,
    week: weekId_(startMs),
    week_end: weekId_(endMs - DAY_MS_),
    now: kstIso_(ctx.now(), false),
    categories: env.cats,
    merchant_categories: env.merchantCats,
    totals: computeWeek_(all, startMs, env),
    previous: computeWeek_(all, prevStart, env),
    previous_report: prevReport ? {
      text: prevReport.text, check_items: parseJsonList_(prevReport.check_items), settlements: parseJsonList_(prevReport.settlements)
    } : null,
    report_source: curReport ? reportSource_(curReport) : null,
    // FR-R25: 이유에 「담배」가 있는 결제는 이 금액 × 갑 수를 담배로 따로 센다 (서버가 계산하니 카테고리는 하나만 정하면 된다).
    tobacco_price: env.tobaccoPrice,
    // FR-R27: 앱이 보여 주는 확인 목록 (이유 없음, 담뱃값보다 적음, 남에게 간 이동)
    check_list: reportCheckList_(all.filter(function (t) {
      var at = Date.parse(t.occurred_at);
      return !isNaN(at) && at >= startMs && at < endMs;
    }), env),
    transactions: rows
  };
}

/**
 * report_categorize (쓰기 또는 보고 토큰): 카테고리를 한 요청으로 한꺼번에 쓴다 (잠금을 한 번만 잡으려고).
 * { items: [{ id, category_id }] } -> { applied, results: [{ id, result, category_id? }] }
 * result: set | replaced_rule | already_set | not_found | not_spending | bad_category | duplicate.
 * 카테고리가 빈 결제와 환불만 쓴다. 사용자가 고친 카테고리와 정산은 건드리지 않는다.
 * 사용자가 기억시킨 가게면 그 카테고리가 이긴다.
 * 서버 규칙이 넣고 아무도 안 고친 카테고리는 다시 쓸 수 있다 (FR-R24). 규칙과 다르게 묶으면
 * 그 가게를 기억해 다음 서버 규칙 보고가 나아지게 한다 (learned에 적는다).
 */
function actionReportCategorize_(req, ctx) {
  var items = req.items;
  if (!Array.isArray(items) || items.length === 0 || items.length > CATEGORIZE_MAX_) return fail_('bad_items');
  var repo = ctx.repo;
  var env = reportEnv_(repo);
  var stamp = kstIso_(ctx.now(), true);
  var results = [];
  var changed = [];
  var learned = [];
  var seen = {};
  var ruleIds = ruleFilledIds_(env.reports);
  for (var i = 0; i < items.length; i++) {
    var it = items[i];
    if (!it || typeof it.id !== 'string' || typeof it.category_id !== 'string') return fail_('bad_items');
    var id = it.id;
    if (seen[id]) { results.push({ id: id, result: 'duplicate' }); continue; }
    seen[id] = true;
    if (!env.activeIds[it.category_id]) { results.push({ id: id, result: 'bad_category' }); continue; }
    var tx = repo.findTransactionById(id);
    if (!tx || tx.deleted) { results.push({ id: id, result: 'not_found' }); continue; }
    if (tx.kind !== 'PAYMENT' && tx.kind !== 'REFUND') { results.push({ id: id, result: 'not_spending' }); continue; }
    var merchant = String(tx.merchant || '').trim();
    var remembered = env.merchantCats[merchant];
    var want = remembered && env.activeIds[remembered] ? remembered : it.category_id;
    var fromRule = Boolean(tx.category_id) && ruleIds[id] === tx.category_id;
    if (tx.category_id && (!fromRule || tx.category_id === want)) {
      results.push({ id: id, result: 'already_set', category_id: tx.category_id });
      continue;
    }
    tx.category_id = want;
    tx.updated_at = stamp;
    changed.push(tx);
    results.push({ id: id, result: fromRule ? 'replaced_rule' : 'set', category_id: want });
    if (fromRule && merchant && !remembered) {
      env.merchantCats[merchant] = want;
      learned.push({ merchant: merchant, category_id: want });
    }
  }
  if (changed.length) {
    if (repo.updateTransactions) repo.updateTransactions(changed);
    else changed.forEach(function (t) { repo.updateTransaction(t); });
  }
  // 같은 가게가 여러 번이면 마지막 것만 기억한다.
  var lastByMerchant = {};
  learned.forEach(function (l) { lastByMerchant[l.merchant] = l.category_id; });
  Object.keys(lastByMerchant).forEach(function (m) { rememberMerchant_(repo, m, lastByMerchant[m], ctx.now()); });
  learned = Object.keys(lastByMerchant).map(function (m) { return { merchant: m, category_id: lastByMerchant[m] }; });
  return { ok: true, applied: changed.length, results: results, learned: learned };
}

function reportRow_(w, extra, prev, stamp) {
  return {
    week: w.week, week_end: w.week_end, total: w.total, spend: w.spend, settled: w.settled, income: w.income,
    by_category: JSON.stringify(w.by_category.map(function (c) { return { id: c.id, name: c.name, amount: c.amount }; })),
    text: extra.text, check_items: extra.check_items, settlements: extra.settlements,
    generated_at: prev && prev.generated_at ? prev.generated_at : stamp,
    updated_at: stamp,
    source: extra.source || (prev ? reportSource_(prev) : 'cloud'),
    rule_cats: extra.rule_cats !== undefined ? extra.rule_cats : (prev ? prev.rule_cats || '' : '')
  };
}

function reportOut_(row) {
  if (!row) return null;
  return {
    week: row.week, week_end: row.week_end, total: row.total, spend: row.spend, settled: row.settled, income: row.income,
    by_category: parseJsonList_(row.by_category), text: row.text, check_items: parseJsonList_(row.check_items),
    settlements: parseJsonList_(row.settlements), generated_at: row.generated_at, updated_at: row.updated_at,
    source: reportSource_(row)
  };
}

/**
 * report_save (쓰기 또는 보고 토큰): 그 주 보고를 쓴다. 숫자는 서버가 기록에서 다시 계산한다.
 * { week?, text, check_items: [글자], settlements: [{ deposit_id, category_id? }], source?: 'pc' | 'cloud' (기본 cloud) }
 *   -> { report, previous_refreshed, replaced? (덮어쓴 보고의 출처) }
 * 같은 주를 다시 쓰면 글과 정산을 바꾼다. 더 높은 출처가 이미 쓴 주는 bad: better_report_exists (FR-R22). 지난주 줄이 있으면 숫자를 다시 계산해 늦게 온 결제를 반영한다 (글은 그대로).
 */
function actionReportSave_(req, ctx) {
  var startMs = requestWeek_(req, ctx);
  if (isNaN(startMs)) return fail_('bad_week');
  var text = req.text === undefined || req.text === null ? '' : req.text;
  if (typeof text !== 'string' || text.length > REPORT_TEXT_MAX_) return fail_('bad_text');
  var checks = req.check_items === undefined ? [] : req.check_items;
  if (!Array.isArray(checks) || checks.length > REPORT_CHECK_MAX_) return fail_('bad_check_items');
  for (var i = 0; i < checks.length; i++) {
    if (typeof checks[i] !== 'string' || checks[i].length > REPORT_CHECK_ITEM_MAX_) return fail_('bad_check_items');
  }
  var settles = req.settlements === undefined ? [] : req.settlements;
  if (!Array.isArray(settles) || settles.length > REPORT_SETTLE_MAX_) return fail_('bad_settlements');
  var source = req.source === undefined || req.source === null || req.source === '' ? 'cloud' : req.source;
  if (source !== 'pc' && source !== 'cloud') return fail_('bad_source');
  return saveReport_(ctx, startMs, { text: text, checks: checks, settles: settles, source: source });
}

/**
 * 보고 한 주를 저장한다 (report_save와 서버 규칙 보고가 같이 쓴다).
 * opt: { text, checks, settles, source: pc|cloud|rule, rule_cats?: {id: 카테고리} }
 */
function saveReport_(ctx, startMs, opt) {
  var text = opt.text;
  var checks = opt.checks;
  var settles = opt.settles;
  var repo = ctx.repo;
  var env0 = reportEnv_(repo);
  var endMs = startMs + 7 * DAY_MS_;
  var clean = [];
  var seen = {};
  for (var j = 0; j < settles.length; j++) {
    var s = settles[j];
    if (!s || typeof s.deposit_id !== 'string') return fail_('bad_settlements');
    if (s.category_id !== undefined && s.category_id !== '' && !env0.activeIds[s.category_id]) return fail_('bad_settlements');
    if (seen[s.deposit_id]) continue;
    var d = repo.findTransactionById(s.deposit_id);
    var at = d ? Date.parse(d.occurred_at) : NaN;
    if (!d || d.deleted || d.kind !== 'DEPOSIT' || isNaN(at) || at < startMs || at >= endMs) return fail_('bad_settlements');
    seen[s.deposit_id] = true;
    var o = { deposit_id: s.deposit_id };
    if (s.category_id) o.category_id = s.category_id;
    clean.push(o);
  }

  var id = weekId_(startMs);
  var stamp = kstIso_(ctx.now(), true);
  var prevRow = findReport_(env0.reports, id);
  var prevSource = prevRow ? reportSource_(prevRow) : null;
  if (prevRow && REPORT_SOURCE_RANK_[prevSource] > REPORT_SOURCE_RANK_[opt.source]) {
    return { ok: false, error: 'better_report_exists', source: prevSource };
  }
  var extra = {
    text: text, check_items: JSON.stringify(checks), settlements: JSON.stringify(clean), source: opt.source,
    // 규칙 보고를 Claude 보고로 덮으면 규칙 표시는 지운다 (그 사이 Claude가 다시 묶었다).
    rule_cats: opt.source === 'rule' ? JSON.stringify(opt.rule_cats || {}) : ''
  };
  // 새 정산을 넣은 상태로 다시 계산한다.
  var reports = env0.reports.filter(function (r) { return r.week !== id; }).concat([{ week: id, settlements: extra.settlements }]);
  var env = reportEnv_(repo, reports);
  var all = liveTransactions_(repo);
  var row = reportRow_(computeWeek_(all, startMs, env), extra, prevRow, stamp);
  repo.putReport(row);

  var refreshed = false;
  var lastId = weekId_(startMs - 7 * DAY_MS_);
  var last = findReport_(env0.reports, lastId);
  if (last) {
    var lastRow = reportRow_(computeWeek_(all, startMs - 7 * DAY_MS_, env),
      { text: last.text, check_items: last.check_items, settlements: last.settlements, source: reportSource_(last), rule_cats: last.rule_cats || '' }, last, stamp);
    repo.putReport(lastRow);
    refreshed = true;
  }
  // 보고 알림은 2026-12-17에 없앴다 (FR-I15). 보고 글을 만들지 않는다 (FR-R36).
  var out = { ok: true, report: reportOut_(row), previous_refreshed: refreshed };
  if (prevRow) out.replaced = prevSource;
  return out;
}

/**
 * report_get (세 토큰 모두): 앱 보고 화면.
 * { weeks? (1~12, 기본 5), week? } ->
 *   { categories, weeks: [{ week, week_end, total, spend, settled, income, has_report, source }] (오래된 주부터),
 *     detail: { 그 주 숫자, by_category, report: { text, check_items, generated_at, source } | null, transactions } }
 * source: pc | cloud | rule (보고가 없으면 null).
 * 숫자는 언제나 지금 기록으로 다시 계산한다.
 */
function actionReportGet_(req, ctx) {
  var n = req.weeks === undefined ? 5 : req.weeks;
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > REPORT_WEEKS_MAX_) return fail_('bad_weeks');
  var startMs = requestWeek_(req, ctx);
  if (isNaN(startMs)) return fail_('bad_week');
  var repo = ctx.repo;
  var env = reportEnv_(repo);
  var all = liveTransactions_(repo);
  var cur = weekStartMs_(ctx.now());
  var weeks = [];
  for (var i = n - 1; i >= 0; i--) {
    var ws = cur - i * 7 * DAY_MS_;
    var w = computeWeek_(all, ws, env);
    var wr = findReport_(env.reports, w.week);
    weeks.push({ week: w.week, week_end: w.week_end, total: w.total, spend: w.spend, settled: w.settled, income: w.income, has_report: Boolean(wr), source: wr ? reportSource_(wr) : null });
  }
  var detail = computeWeek_(all, startMs, env);
  var rep = findReport_(env.reports, detail.week);
  detail.report = rep ? { text: rep.text, check_items: parseJsonList_(rep.check_items), generated_at: rep.generated_at, source: reportSource_(rep) } : null;
  var endMs = startMs + 7 * DAY_MS_;
  var weekTxs = all.filter(function (t) {
    var at = Date.parse(t.occurred_at);
    return !isNaN(at) && at >= startMs && at < endMs && t.kind !== 'TOPUP';
  }).sort(byOccurredDesc_);
  var rest = {};
  withSettleRests_(all).forEach(function (t) { if (t.rest_of !== undefined) rest[t.id] = t; });
  detail.transactions = weekTxs.map(function (t) {
    var extra = {};
    var e = rest[t.id] || t; // 정산 차액 (FR-R45)
    if (isSpend_(e)) {
      extra.cat = weekCategory_(e, env);
      var parts = categoryParts_(e, extra.cat, env);
      if (parts.length > 1 || e !== t) extra.split = parts; // FR-R25: 막대 목록에 나눈 금액으로 각각 나온다
      else if (parts[0].cat !== extra.cat) extra.cat = parts[0].cat;
      if (e !== t) extra.settle_rest = e.amount;
    }
    return reportTx_(t, extra);
  });
  detail.check_list = reportCheckList_(weekTxs, env); // FR-R27
  return { ok: true, categories: env.cats, weeks: weeks, detail: detail };
}

/**
 * report_token (쓰기 토큰만): 보고 전용 토큰을 만들어 돌려준다. 이미 있으면 그 값을 돌려준다.
 * { rotate?: true } 면 새 값으로 바꾼다 (예전 값은 바로 못 쓴다).
 */
function actionReportToken_(req, ctx) {
  var cur = ctx.tokens.report;
  var ok = typeof cur === 'string' && cur.length >= MIN_TOKEN_LEN_ && cur !== ctx.tokens.write && cur !== ctx.tokens.read;
  if (ok && req.rotate !== true) return { ok: true, token: cur, created: false };
  if (!ctx.setReportToken) return fail_('not_configured');
  var t = randomBytes_(32).map(function (b) { return (b < 16 ? '0' : '') + b.toString(16); }).join('');
  ctx.setReportToken(t);
  ctx.tokens.report = t;
  return { ok: true, token: t, created: true };
}
