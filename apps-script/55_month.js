/**
 * 홈과 분석 화면의 한 달 읽기, 그리고 검색 (2026-12-17, FR-L16, FR-L17, FR-R31~R35).
 *
 * 합계 기준은 홈 합계와 같다: 소비 = 정산되지 않은 결제와 환불 (isSpend_), 이번 달 합계 = 소비 (0 아래로 안 내려감, FR-R45).
 * 날짜 칸의 금액은 그날 소비와 들어온 돈이다 (정산은 날짜 칸에서 빼지 않고 위 합계에서만 뺀다).
 * 카테고리가 빈 결제는 서버 규칙(ruleCategory_)으로 정한 카테고리로 센다. 화면 계산만이고 기록은 고치지 않는다.
 */

var MONTH_BIG_MIN_ = 20000;        // 큰 지출: 2만 원보다 크고
var MONTH_BIG_TIMES_ = 5;          // 지난 4주 결제 중앙값의 5배보다 큰 결제 (FR-L16)
var MONTH_BIG_DAYS_ = 28;
var SEARCH_Q_MAX_ = 30;
var SEARCH_SHOW_ = 200;

/** 'YYYY-MM' -> 그 달 1일 00:00 (한국 시각) 밀리초. 아니면 NaN. */
function parseMonthId_(s) {
  var m = /^(\d{4})-(\d{2})$/.exec(String(s || ''));
  if (!m) return NaN;
  var mo = Number(m[2]);
  if (mo < 1 || mo > 12) return NaN;
  return Date.UTC(Number(m[1]), mo - 1, 1) - KST_OFFSET_MS_;
}

function monthStartOf_(ms) {
  var p = kstParts_(ms);
  return Date.UTC(p.y, p.mo - 1, 1) - KST_OFFSET_MS_;
}

/** 그 달 다음 달 1일. */
function nextMonthStart_(startMs) {
  var p = kstParts_(startMs);
  return Date.UTC(p.y, p.mo, 1) - KST_OFFSET_MS_;
}

function monthId_(startMs) {
  var p = kstParts_(startMs);
  return p.y + '-' + pad_(p.mo);
}

function median_(nums) {
  if (!nums.length) return 0;
  var a = nums.slice().sort(function (x, y) { return x - y; });
  var h = Math.floor(a.length / 2);
  return a.length % 2 ? a[h] : (a[h - 1] + a[h]) / 2;
}

/**
 * 고른 카테고리 c 위에 화면 규칙을 얹는다. 기록은 고치지 않는다.
 * 편의점 가게는 저장된 칸보다 이유 낱말이 먼저 (편의점에서 산 커피는 카페, FR-R21).
 * 쿠팡에 저장된 쇼핑은 상품명이 식비, 생활, 자기계발을 가리키면 그쪽 (쿠팡에서 산 책은 자기계발, FR-R38).
 */
function shownCategory_(t, c, env) {
  if (t.kind !== 'PAYMENT' && t.kind !== 'REFUND') return c;
  if (env.activeIds.cvs && isCvsMerchant_(t.merchant)) return cvsCategory_(t, c, env, false);
  if (t.source === 'COUPANG' && c === 'shop') return coupangCategory_(t, env) || c;
  return c;
}

/** 소비 기록의 화면용 카테고리: 기록, 옛 id, 가게 기억, 화면 규칙, 그다음 서버 규칙. 모르면 'none'. */
function displayCategory_(t, env) {
  var c = shownCategory_(t, resolveCategory_(t, env.activeIds, env.merchantCats), env);
  if (c !== NONE_CAT_) return c;
  return ruleCategory_(t, env) || NONE_CAT_;
}

/** 소비 기록 o에 화면 카테고리 cat과 (담배를 나눴으면) split을 붙이고 나눈 조각을 돌려준다. */
function attachCategory_(t, o, env) {
  var cat = displayCategory_(t, env);
  var parts = categoryParts_(t, cat, env);
  o.cat = parts.length === 1 ? parts[0].cat : cat;
  if (parts.length > 1) o.split = parts;
  return parts;
}

/**
 * [fromMs, toMs) 의 소비, 정산된 지출, 들어온 돈. total = max(0, 소비).
 * 소비(isSpend_)에는 정산된 결제가 없고 정산 차액은 들어간다. settled는 정산으로 빠진 금액으로 보여 주기만 한다 (FR-R45).
 * 정산으로 표시한 입금은 들어온 돈에서 빠진다.
 */
function rangeTotals_(all, fromMs, toMs, env) {
  var r = { spend: 0, settled: 0, income: 0, total: 0 };
  withSettleRests_(all).forEach(function (t) {
    var at = Date.parse(t.occurred_at);
    if (isNaN(at) || at < fromMs || at >= toMs) return;
    var amount = Number(t.amount) || 0;
    if (t.rest_of !== undefined) r.settled += t.rest_of - amount; // 차액은 소비, 나머지는 정산
    if (isSpend_(t)) r.spend += amount;
    else if (isSettledSpend_(t)) r.settled += amount;
    else if (t.kind === 'DEPOSIT' && !isUserSettled_(t) && !env.claudeIds[t.id]) r.income += amount;
  });
  r.total = Math.max(0, r.spend);
  return r;
}

/** 큰 지출 기준 금액. 기록이 4주보다 적으면 2만 원. */
function bigSpendMin_(all, nowMs) {
  var first = Infinity;
  all.forEach(function (t) { var at = Date.parse(t.occurred_at); if (!isNaN(at) && at < first) first = at; });
  if (!(first <= nowMs - MONTH_BIG_DAYS_ * DAY_MS_)) return MONTH_BIG_MIN_;
  var from = nowMs - MONTH_BIG_DAYS_ * DAY_MS_;
  var amounts = all.filter(function (t) {
    var at = Date.parse(t.occurred_at);
    return t.kind === 'PAYMENT' && isSpend_(t) && at >= from && at < nowMs;
  }).map(function (t) { return Number(t.amount) || 0; });
  return Math.max(MONTH_BIG_MIN_, MONTH_BIG_TIMES_ * median_(amounts));
}

/**
 * month (읽기 토큰): 홈 한 번에 필요한 것 전부. list 응답(pending, summary, quick, features ...)에 더해
 * { month, days_in_month, today (그 달이 이번 달이면 오늘 날짜, 아니면 0), categories,
 *   total, spend, settled, income, by_category: [{ id, name, amount }] (큰 순서, 0원 뺌),
 *   days: [{ out, in, pending, big }] (1일부터), big_min,
 *   prev: { month, days: [날마다 소비], same_time: 지난달 같은 때까지 합계 | null (기록이 모자라면 null) },
 *   transactions: 그 달 기록 최신순 (소비에는 cat, 담배를 나눈 결제에는 split) }
 * { month?: 'YYYY-MM' } 앞으로 올 달은 bad_month.
 */
function actionMonth_(req, ctx) {
  var now = ctx.now();
  var curStart = monthStartOf_(now);
  var startMs = req.month === undefined || req.month === null || req.month === '' ? curStart : parseMonthId_(req.month);
  if (isNaN(startMs) || startMs > curStart) return fail_('bad_month');
  var endMs = nextMonthStart_(startMs);
  var prevStart = monthStartOf_(startMs - DAY_MS_);
  var all = ctx.repo.allTransactions().filter(function (t) { return !t.deleted; }).sort(byOccurredDesc_);
  var res = listCore_(all, ctx);
  var env = reportEnv_(ctx.repo);
  var nDays = Math.round((endMs - startMs) / DAY_MS_);
  var nPrev = Math.round((startMs - prevStart) / DAY_MS_);
  var bigMin = bigSpendMin_(all, now);
  var days = [];
  var prevDays = [];
  var i;
  for (i = 0; i < nDays; i++) days.push({ out: 0, 'in': 0, pending: 0, big: false });
  for (i = 0; i < nPrev; i++) prevDays.push(0);
  var byCat = {};
  var txs = [];
  var first = Infinity;
  var view = withSettleRests_(all); // 같은 순서. 정산 차액은 차액만큼의 소비 (FR-R45)
  all.forEach(function (t, i) {
    var at = Date.parse(t.occurred_at);
    if (isNaN(at)) return;
    if (at < first) first = at;
    var e = view[i];
    var amount = Number(e.amount) || 0;
    if (at >= prevStart && at < startMs && isSpend_(e)) prevDays[Math.floor((at - prevStart) / DAY_MS_)] += amount;
    if (at < startMs || at >= endMs) return;
    var day = days[Math.floor((at - startMs) / DAY_MS_)];
    var o = {};
    Object.keys(t).forEach(function (k) { o[k] = t[k]; });
    if (isSpend_(e)) {
      day.out += amount;
      if (t.kind === 'PAYMENT' && e === t && amount > bigMin) day.big = true;
      var parts = attachCategory_(e, o, env);
      parts.forEach(function (p) { byCat[p.cat] = (byCat[p.cat] || 0) + p.amount; });
      if (e !== t) { o.settle_rest = amount; o.split = parts; } // 분석 목록에 차액과 「전체」가 보인다
    } else if (t.kind === 'DEPOSIT' && !isUserSettled_(t) && !env.claudeIds[t.id]) {
      day['in'] += amount;
    }
    if (t.status === 'PENDING_REASON') day.pending += 1;
    txs.push(o);
  });
  var tot = rangeTotals_(all, startMs, endMs, env);
  // 지난달 비교: 지난달 1일부터 기록이 있을 때만 (FR-R32). 이번 달은 지난달 같은 날 같은 시각까지, 지난 달은 한 달 전체.
  var sameTime = null;
  if (first <= prevStart + DAY_MS_) {
    var cut = startMs === curStart ? Math.min(prevStart + (now - startMs), startMs) : startMs;
    sameTime = rangeTotals_(all, prevStart, cut, env).total;
  }
  var names = { none: '미분류' };
  env.cats.forEach(function (c) { names[c.id] = c.name; });
  res.month = monthId_(startMs);
  res.days_in_month = nDays;
  res.today = startMs === curStart ? kstParts_(now).d : 0;
  res.categories = env.cats;
  res.total = tot.total;
  res.spend = tot.spend;
  res.settled = tot.settled;
  res.income = tot.income;
  res.by_category = Object.keys(byCat).filter(function (k) { return byCat[k] !== 0; })
    .map(function (k) { return { id: k, name: names[k] || k, amount: byCat[k] }; })
    .sort(function (a, b) { return b.amount - a.amount; });
  res.days = days;
  res.big_min = bigMin;
  res.prev = { month: monthId_(prevStart), days: prevDays, same_time: sameTime };
  res.transactions = txs;
  return res;
}

/** 검색용으로 글자를 맞춘다: 소문자, 띄어쓰기 없앰. */
function searchNorm_(s) {
  return String(s || '').toLowerCase().replace(/\s+/g, '');
}

/** 기록에서 찾을 글자: 가게, 이유, 메모 (쿠팡은 결제 수단을 뺀 상품명). */
function searchHay_(t) {
  var memo = t.source === 'COUPANG' ? coupangFirstItem_(t.memo) + ' ' + String(t.memo || '').split(' / 결제:')[0] : t.memo;
  return searchNorm_(t.merchant) + '\n' + searchNorm_(t.reason) + '\n' + searchNorm_(memo);
}

/**
 * search (읽기 토큰): 지운 기록을 뺀 전체 기간에서 가게, 이유, 메모를 찾는다 (FR-L17).
 * { q: 1~30자 } -> { q, count, total (나간 돈만), results: 최신순 200건 (소비에는 cat, 담배를 나눈 결제에는 split) }
 * 검색어는 글자로만 비교한다 (정규식으로 해석하지 않음).
 */
function actionSearch_(req, ctx) {
  if (typeof req.q !== 'string') return fail_('bad_q');
  var q = searchNorm_(req.q);
  if (!q || req.q.length > SEARCH_Q_MAX_) return fail_('bad_q');
  var all = ctx.repo.allTransactions().filter(function (t) { return !t.deleted; });
  var hits = all.filter(function (t) {
    return searchHay_(t).indexOf(q) >= 0;
  }).sort(byOccurredDesc_);
  var total = 0;
  var rest = {};
  withSettleRests_(all).forEach(function (t) { if (t.rest_of !== undefined) rest[t.id] = t; });
  hits.forEach(function (t) { var e = rest[t.id] || t; if (isSpend_(e)) total += Number(e.amount) || 0; });
  var shown = hits.slice(0, SEARCH_SHOW_);
  var env = shown.length ? reportEnv_(ctx.repo) : null;
  // 기록 줄이 홈과 같은 카테고리를 보이게 화면 카테고리를 붙인다 (FR-L17, FR-R38).
  var results = shown.map(function (t) {
    var o = {};
    Object.keys(t).forEach(function (k) { o[k] = t[k]; });
    var e = rest[t.id] || t;
    if (isSpend_(e)) {
      var parts = attachCategory_(e, o, env);
      if (e !== t) { o.settle_rest = e.amount; o.split = parts; }
    }
    return o;
  });
  return { ok: true, q: req.q, count: hits.length, total: total, results: results };
}
