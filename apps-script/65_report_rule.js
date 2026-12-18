/**
 * 서버 규칙 카테고리 채우기 (FR-R21). 2026-12-17부터 일요일 밤에는 빈 카테고리만 채우고 보고 글과 알림은 만들지 않는다
 * (FR-R36, FR-I15). 아래는 12월 16일의 설명이고 report_rule 동작(손으로 부를 때)은 그대로 남겼다.
 *
 * 서버 규칙 보고 (FR-R21, 12월 16일 결정).
 *
 * 주간 보고는 두 곳이 차례로 맡는다 (클라우드 루틴은 12월 16일 껐다). 서로 실패를 바로 알릴 수 없어서 시간으로 나눈다.
 *   21:00 집 PC 예약 작업: Claude Code로 카테고리, 확인할 것, 정산을 정해 report_save(source=pc).
 *         Claude Code만 실패하면 그 자리에서 report_rule을 부른다.
 *   21:20부터 이 서버: 그 주 보고가 아직 없으면 규칙으로 카테고리를 채우고 숫자 보고를 쓴다.
 * 집 PC가 꺼져 있었으면 켜진 뒤 Claude Code 보고로 덮어쓴다 (FR-R23). 그때 규칙이 틀린 가게는
 * report_categorize가 가게 기억에 넣는다 (FR-R24).
 *
 * 규칙은 짐작이 쉬운 것만 묶는다: 가게 기억 → 구독 목록 → 가게 이름과 이유의 낱말. 모르면 미분류로 두고
 * 「확인할 것」에 올린다 (틀린 카테고리보다 빈 칸이 낫다). 정산은 규칙으로 정하지 않는다.
 */

var RULE_START_MIN_ = 21 * 60 + 20; // 일요일 21:20 (한국 시각)
var RULE_CHECK_LIST_MAX_ = 8;

// 의료 가게 낱말 (FR-R44, 2026-12-18). 들어올 때 가게 이름에도 쓴다 (applyMerchantMemory_).
// 한방은 「한방삼계탕」 같은 식당 이름에도 흔해서 넣지 않는다.
var MEDICAL_WORDS_ = ['병원', '의원', '치과', '한의원', '약국', '의료원', '보건소', '내과', '외과', '소아과', '산부인과',
  '이비인후과', '피부과', '안과', '정형외과', '신경과', '정신건강의학과', '비뇨기과', '재활의학과'];

// 낱말 규칙. 가게 이름은 은행 문자에서 잘려 오므로 앞부분이나 일부로 맞춘다. 순서대로 처음 맞는 것.
var SELF_WORDS_ = ['책', '문제집', '모의고사', '교재', '강의', '인강', '토익', '자격증', '수험서', '기출', '교보문고', '영풍문고', '알라딘', '예스24',
  // 취업, 어학 시험 (2026-12-17). 실전, 해설, 한국사처럼 다른 데도 흔한 낱말은 넣지 않는다.
  'HMAT', 'GSAT', 'SKCT', 'NCS', '인적성', '적성검사', '수험', '토플', '텝스', '오픽', 'OPIC', '한국사능력'];
var RULE_WORDS_ = [
  { cat: 'tobacco', words: ['담배', '전자담배', '아이코스', '릴하이브리드'] },
  { cat: 'medical', words: MEDICAL_WORDS_ }, // FR-R44: 생활보다 먼저
  { cat: 'self', words: SELF_WORDS_ }, // FR-R43
  { cat: 'cafe', words: ['카페', '커피', '스타벅스', '메가엠지씨', '메가커피', '이디야', '투썸', '빽다방', '컴포즈', '할리스',
    '폴바셋', '공차', '라떼', '아메리카노', '블루보틀', '더벤티', '매머드'] },
  { cat: 'cvs', words: ['편의점', 'GS25', '지에스25', '씨유', '세븐일레븐', '코리아세븐', '이마트24', '미니스톱'] },
  { cat: 'food', words: ['식당', '김밥', '국밥', '분식', '버거', '맥도날드', '롯데리아', '맘스터치', '서브웨이', '치킨',
    '피자', '배달의민족', '우아한형제들', '요기요', '쿠팡이츠', '점심', '저녁', '아침', '식사', '밥', '떡볶이', '짜장', '도시락', '라면', '샌드위치', '빵', '과자'] },
  { cat: 'sub', words: ['넷플릭스', '유튜브', '멜론', '디즈니', '티빙', '왓챠', '스포티파이', '구독'] },
  { cat: 'living', words: ['다이소', '이마트', '홈플러스', '롯데마트', '마트', '택시', '버스', '지하철',
    '교통', '주유', '관리비', '통신', '세탁'] },
  { cat: 'shop', words: ['쿠팡', '무신사', '올리브영', '지그재그', '에이블리', '29cm', '네이버페이'] }
];

// 쿠팡 상품명 낱말 (FR-R38). 순서대로 처음 맞는 것, 못 맞으면 쇼핑.
var COUPANG_WORDS_ = [
  { cat: 'self', words: SELF_WORDS_ },
  { cat: 'food', words: ['생수', '라면', '즉석밥', '햇반', '과자', '우유', '커피', '음료', '두유', '김치', '쌀', '계란', '달걀',
    '닭가슴살', '견과', '시리얼', '젤리', '초콜릿', '간식', '식품', '주스', '탄산수', '콜라', '사이다', '프로틴', '만두', '소시지',
    '참치', '스팸', '도시락', '반찬', '고기', '삼겹', '과일', '바나나', '사과', '귤', '빵', '아이스크림', '컵밥', '국수', '밀키트'] },
  { cat: 'living', words: ['휴지', '화장지', '물티슈', '세제', '섬유유연제', '샴푸', '린스', '바디워시', '치약', '칫솔', '비누',
    '키친타올', '종이컵', '수세미', '쓰레기봉투', '지퍼백', '건전지', '마스크', '생리대', '면도', '방향제', '청소', '락스',
    '세정제', '핸드워시', '영양제', '비타민', '밴드', '렌즈'] }
];
// 「책상」 「책장」은 책이 아니다.
var COUPANG_NOT_SELF_ = /책상|책장|책꽂이|책받침/g;

/** 쿠팡 메모 「첫 상품명 외 N건 / 결제: …」에서 첫 상품명. */
function coupangFirstItem_(memo) {
  return String(memo || '').split(' / 결제:')[0].replace(/\s외\s\d+건$/, '').trim();
}

/** 쿠팡 기록의 카테고리: 첫 상품명 낱말로 식비, 생활, 자기계발을 보고 못 정하면 쇼핑 (FR-R38). */
function coupangCategory_(t, env) {
  var name = coupangFirstItem_(t.memo).toUpperCase().replace(/\s+/g, '');
  for (var i = 0; i < COUPANG_WORDS_.length; i++) {
    var r = COUPANG_WORDS_[i];
    if (!env.activeIds[r.cat]) continue;
    var hay = r.cat === 'self' ? name.replace(COUPANG_NOT_SELF_, '') : name;
    for (var j = 0; j < r.words.length; j++) {
      if (hay.indexOf(r.words[j].toUpperCase()) >= 0) return r.cat;
    }
  }
  return env.activeIds.shop ? 'shop' : '';
}

/** 'CU' 처럼 짧은 영문은 낱말 일부로 맞추면 틀리기 쉬워 가게 이름 맨 앞에서만 본다. */
var RULE_PREFIX_ = [{ cat: 'cvs', re: /^CU(\s|$|[^A-Za-z])/i }];

/** 가게가 편의점인지: 편의점 낱말이 들었거나 CU로 시작. */
function isCvsMerchant_(merchant) {
  var m = String(merchant || '').trim();
  for (var p = 0; p < RULE_PREFIX_.length; p++) {
    if (RULE_PREFIX_[p].cat === 'cvs' && RULE_PREFIX_[p].re.test(m)) return true;
  }
  var u = m.toUpperCase().replace(/\s+/g, '');
  for (var i = 0; i < RULE_WORDS_.length; i++) {
    if (RULE_WORDS_[i].cat !== 'cvs') continue;
    for (var j = 0; j < RULE_WORDS_[i].words.length; j++) {
      if (u.indexOf(RULE_WORDS_[i].words[j].toUpperCase()) >= 0) return true;
    }
  }
  return false;
}

/**
 * 담배를 뗀 나머지의 카테고리 (FR-R25). 이유에서 담배 말을 빼고 남은 낱말로 정한다. 가게 이름은 낱말로 보지 않는다.
 * 편의점 가게: 먹을거리는 편의점, 커피는 카페, 다른 카테고리 낱말은 그 카테고리. 서로 다른 것이 섞이면 금액을 몰라 편의점.
 *   낱말이 없으면 기록 카테고리(식비, 담배, 미분류면 편의점) (사용자 결정 2026-12-17 「편의점에서 산 식비는 편의점에」).
 * 다른 가게: 처음 맞는 낱말, 없으면 기록 카테고리, 그것도 담배나 미분류면 편의점 (「나머지는 식비나 그렇게」).
 */
function restCategory_(t, cat, env) {
  if (isCvsMerchant_(t.merchant)) return cvsCategory_(t, cat === 'tobacco' ? NONE_CAT_ : cat, env, true);
  var found = reasonCategories_(t.reason, env, true, false);
  return found.length ? found[0] : cat === 'tobacco' || cat === NONE_CAT_ ? 'cvs' : cat;
}

/** 이유 낱말이 가리키는 카테고리들 (규칙 순서). skipTobacco면 담배 말을 빼고, cvsShop이면 먹을거리를 편의점으로. */
function reasonCategories_(reason, env, skipTobacco, cvsShop) {
  var hay = String(reason || '');
  if (skipTobacco) hay = hay.replace(/(전자)?담배\s*(\d{1,2}|한|두|세|네|다섯)?\s*갑?/g, ' ');
  hay = hay.toUpperCase().replace(/\s+/g, '');
  var found = [];
  for (var i = 0; i < RULE_WORDS_.length; i++) {
    var r = RULE_WORDS_[i];
    if ((skipTobacco && r.cat === 'tobacco') || !env.activeIds[r.cat]) continue;
    for (var j = 0; j < r.words.length; j++) {
      if (hay.indexOf(r.words[j].toUpperCase()) < 0) continue;
      var c = cvsShop && r.cat === 'food' ? 'cvs' : r.cat;
      if (found.indexOf(c) < 0) found.push(c);
      break;
    }
  }
  return found;
}

/**
 * 편의점 가게 결제의 화면 카테고리 (FR-R21, FR-R25, 사용자 결정 2026-12-17). 이유 낱말로 정한다:
 * 커피는 카페, 먹을거리는 편의점, 다른 카테고리 낱말은 그 카테고리, 담배가 있으면 담배(나누기는 categoryParts_).
 * 담배 아닌 것이 섞이면 금액을 몰라 편의점. 낱말이 없으면 cat(저장된 카테고리), 식비나 미분류면 편의점.
 * 저장된 칸이 편의점이어도 이유가 커피면 카페로 센다. 기록은 고치지 않는다.
 */
function cvsCategory_(t, cat, env, skipTobacco) {
  var found = reasonCategories_(t.reason, env, skipTobacco, true);
  if (found.indexOf('tobacco') >= 0) return 'tobacco';
  if (found.length) return found.length === 1 ? found[0] : 'cvs';
  return cat === NONE_CAT_ || cat === 'food' || !cat ? 'cvs' : cat;
}

/** 기록 한 건을 규칙으로 묶는다. 못 묶으면 ''. */
function ruleCategory_(t, env) {
  var merchant = String(t.merchant || '').trim();
  if (t.source === 'COUPANG') return coupangCategory_(t, env); // 가게 기억보다 상품명 (FR-R38)
  var m = env.merchantCats[merchant];
  if (m && env.activeIds[m]) return m;
  var sub = subscriptionFor_(t);
  if (sub && env.activeIds[sub.category_id]) return sub.category_id;
  for (var p = 0; p < RULE_PREFIX_.length; p++) {
    if (RULE_PREFIX_[p].re.test(merchant) && env.activeIds[RULE_PREFIX_[p].cat]) return RULE_PREFIX_[p].cat;
  }
  var hay = (merchant + ' ' + String(t.reason || '')).toUpperCase().replace(/\s+/g, '');
  for (var i = 0; i < RULE_WORDS_.length; i++) {
    var r = RULE_WORDS_[i];
    if (!env.activeIds[r.cat]) continue;
    for (var j = 0; j < r.words.length; j++) {
      if (hay.indexOf(r.words[j].toUpperCase()) >= 0) return r.cat;
    }
  }
  return '';
}

function wonText_(n) {
  var v = Math.round(Number(n) || 0);
  var s = String(Math.abs(v)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return (v < 0 ? '-' : '') + s + '원';
}

function shortTxLabel_(t) {
  var p = kstParts_(Date.parse(t.occurred_at));
  var who = String(t.merchant || '').trim() || '가게 모름';
  return p.mo + '/' + p.d + ' ' + who + ' ' + wonText_(t.amount);
}

/** 규칙 보고의 글. 숫자만 짧게. 지난주 비교 문장은 2026-12-17에 뺐다 (사용자 결정 5번). */
function ruleReportText_(w) {
  var lines = ['Claude가 이번 주 보고를 쓰지 못해 서버가 숫자만 정리했습니다.'];
  lines.push('이번 주에 ' + wonText_(w.total) + '을 썼습니다.');
  var top = (w.by_category || []).filter(function (c) { return c.amount > 0 && c.id !== NONE_CAT_; })[0];
  if (top) lines.push('가장 많이 쓴 곳은 ' + top.name + ' ' + wonText_(top.amount) + '입니다.');
  if (w.income > 0) lines.push('들어온 돈은 ' + wonText_(w.income) + '입니다.');
  return lines.join(' ');
}

/** 규칙 보고의 「확인할 것」. */
var RULE_WHY_TEXT_ = { reason: ': 이유가 비었습니다', tobacco: ': 담뱃값보다 적어 나누지 않았습니다', transfer: ' 이동: 받는 사람이 내 이름이 아닙니다' };

function ruleCheckItems_(weekTxs, unknown, env) {
  var items = [];
  var list = reportCheckList_(weekTxs, env);
  list.slice(0, RULE_CHECK_LIST_MAX_).forEach(function (t) { items.push(shortTxLabel_(t) + RULE_WHY_TEXT_[t.why]); });
  if (list.length > RULE_CHECK_LIST_MAX_) items.push('확인할 기록이 ' + (list.length - RULE_CHECK_LIST_MAX_) + '건 더 있습니다');
  unknown.slice(0, RULE_CHECK_LIST_MAX_).forEach(function (t) { items.push(shortTxLabel_(t) + ': 카테고리를 정하지 못했습니다'); });
  if (unknown.length > RULE_CHECK_LIST_MAX_) items.push('카테고리를 못 정한 결제가 ' + (unknown.length - RULE_CHECK_LIST_MAX_) + '건 더 있습니다');
  var deposits = weekTxs.filter(function (t) { return t.kind === 'DEPOSIT' && !isUserSettled_(t); });
  deposits.slice(0, RULE_CHECK_LIST_MAX_).forEach(function (t) { items.push(shortTxLabel_(t) + ' 입금: 정산인지 확인해 주세요'); });
  return items.slice(0, REPORT_CHECK_MAX_).map(function (s) { return s.slice(0, REPORT_CHECK_ITEM_MAX_); });
}

/**
 * 그 주를 규칙으로 묶으면 어떻게 되는지 계산만 한다 (시트는 고치지 않는다).
 * 이미 카테고리가 있는 기록은 그대로 두고, 빈 결제와 환불만 규칙으로 채운 사본으로 숫자와 글을 만든다.
 */
function planRuleReport_(ctx, startMs, env) {
  var endMs = startMs + 7 * DAY_MS_;
  var all = liveTransactions_(ctx.repo);
  var weekTxs = all.filter(function (t) {
    var at = Date.parse(t.occurred_at);
    return !isNaN(at) && at >= startMs && at < endMs;
  }).sort(function (a, b) { return Date.parse(a.occurred_at) - Date.parse(b.occurred_at); });
  var pk = pickRuleCategories_(weekTxs, env);
  var picks = pk.picks;
  var unknown = pk.unknown;
  var filled = all.map(function (t) {
    if (!picks[t.id]) return t;
    var o = {};
    Object.keys(t).forEach(function (k) { o[k] = t[k]; });
    o.category_id = picks[t.id];
    return o;
  });
  var w = computeWeek_(filled, startMs, env);
  return {
    picks: picks, unknown: unknown, weekTxs: weekTxs, week: w,
    text: ruleReportText_(w), checks: ruleCheckItems_(weekTxs, unknown, env)
  };
}

/** 카테고리가 빈 결제와 환불을 규칙으로 묶는다. -> { picks: {id: 카테고리}, unknown: [기록] } */
function pickRuleCategories_(txs, env) {
  var picks = {};
  var unknown = [];
  txs.forEach(function (t) {
    if (t.deleted || (t.kind !== 'PAYMENT' && t.kind !== 'REFUND') || t.category_id) return;
    var c = ruleCategory_(t, env);
    if (c) picks[t.id] = c; else unknown.push(t);
  });
  return { picks: picks, unknown: unknown };
}

/**
 * 그 주의 빈 카테고리만 규칙으로 채운다 (FR-R21, 2026-12-17). 보고 줄, 확인할 것, 알림은 만들지 않는다.
 * 사용자가 고친 카테고리와 정산은 건드리지 않는다. -> { ok, ran: true, week, categorized, unknown }
 */
function fillRuleCategories_(ctx, startMs) {
  var repo = ctx.repo;
  var env = reportEnv_(repo);
  var endMs = startMs + 7 * DAY_MS_;
  var weekTxs = liveTransactions_(repo).filter(function (t) {
    var at = Date.parse(t.occurred_at);
    return !isNaN(at) && at >= startMs && at < endMs;
  });
  var pk = pickRuleCategories_(weekTxs, env);
  var stamp = kstIso_(ctx.now(), true);
  var changed = weekTxs.filter(function (t) { return pk.picks[t.id]; });
  changed.forEach(function (t) { t.category_id = pk.picks[t.id]; t.updated_at = stamp; });
  if (changed.length) {
    if (repo.updateTransactions) repo.updateTransactions(changed);
    else changed.forEach(function (t) { repo.updateTransaction(t); });
  }
  return { ok: true, ran: true, week: weekId_(startMs), categorized: changed.length, unknown: pk.unknown.length };
}

/**
 * 그 주의 서버 규칙 보고를 쓴다. 보고가 이미 있으면(누가 썼든) 아무것도 하지 않는다.
 * -> { ok, ran: false, source } | { ok, ran: true, categorized, unknown, report }
 */
function runRuleReport_(ctx, startMs) {
  var repo = ctx.repo;
  var env = reportEnv_(repo);
  var id = weekId_(startMs);
  var existing = findReport_(env.reports, id);
  if (existing) return { ok: true, ran: false, week: id, source: reportSource_(existing) };
  var plan = planRuleReport_(ctx, startMs, env);
  var stamp = kstIso_(ctx.now(), true);
  var changed = plan.weekTxs.filter(function (t) { return plan.picks[t.id]; });
  changed.forEach(function (t) { t.category_id = plan.picks[t.id]; t.updated_at = stamp; });
  if (changed.length) {
    if (repo.updateTransactions) repo.updateTransactions(changed);
    else changed.forEach(function (t) { repo.updateTransaction(t); });
  }
  var res = saveReport_(ctx, startMs, { text: plan.text, checks: plan.checks, settles: [], source: 'rule', rule_cats: plan.picks });
  if (!res.ok) return res;
  return { ok: true, ran: true, week: id, categorized: changed.length, unknown: plan.unknown.length, report: res.report };
}

/**
 * 미리 보기: 보고가 이미 있어도 규칙 보고를 계산만 해서 돌려준다. 시트와 기록은 그대로다.
 * Claude 보고와 나란히 놓고 무엇을 고칠지 정하는 데 쓴다.
 */
function previewRuleReport_(ctx, startMs) {
  var env = reportEnv_(ctx.repo);
  var existing = findReport_(env.reports, weekId_(startMs));
  var plan = planRuleReport_(ctx, startMs, env);
  var w = plan.week;
  return {
    ok: true, preview: true, week: w.week, week_end: w.week_end,
    existing_source: existing ? reportSource_(existing) : null,
    total: w.total, spend: w.spend, settled: w.settled, income: w.income,
    by_category: w.by_category.filter(function (c) { return c.amount !== 0; }),
    text: plan.text, check_items: plan.checks,
    picks: plan.weekTxs.filter(function (t) { return plan.picks[t.id]; }).map(function (t) {
      return { id: t.id, occurred_at: t.occurred_at, merchant: t.merchant, reason: t.reason, amount: t.amount, category_id: plan.picks[t.id] };
    }),
    unknown: plan.unknown.map(function (t) {
      return { id: t.id, occurred_at: t.occurred_at, merchant: t.merchant, reason: t.reason, amount: t.amount };
    })
  };
}

/**
 * report_rule (쓰기 또는 보고 토큰): 집 PC에서 Claude Code만 실패했을 때 바로 부른다.
 * { week?, preview? } -> { ran: false, source } (이미 보고가 있음) | { ran: true, categorized, unknown, report }
 * preview: true면 아무것도 쓰지 않고 계산만 (previewRuleReport_ 참고).
 */
function actionReportRule_(req, ctx) {
  var startMs = requestWeek_(req, ctx);
  if (isNaN(startMs)) return fail_('bad_week');
  if (req.preview !== undefined && typeof req.preview !== 'boolean') return fail_('bad_request');
  if (req.preview) return previewRuleReport_(ctx, startMs);
  return runRuleReport_(ctx, startMs);
}

var RULE_FILL_KEY_ = 'rule_fill_week';

/**
 * 10분마다 불린다. 일요일 21:20 ~ 24:00에는 이번 주, 월요일에는 지난주(일요일에 못 한 경우)의 빈 카테고리를
 * 규칙으로 채운다 (FR-R14, FR-R21). 한 주는 한 번만 (settings rule_fill_week). 보고 글은 쓰지 않는다 (2026-12-17).
 * 그 밖의 시간이나 이미 채운 주면 { ok, ran: false }.
 */
function reportFallbackTick_(ctx) {
  var now = ctx.now();
  var p = kstParts_(now);
  var dow = new Date(Date.UTC(p.y, p.mo - 1, p.d)).getUTCDay(); // 0 = 일요일
  var cur = weekStartMs_(now);
  var target;
  if (dow === 0 && p.h * 60 + p.mi >= RULE_START_MIN_) target = cur;
  else if (dow === 1) target = cur - 7 * DAY_MS_;
  else return { ok: true, ran: false };
  var id = weekId_(target);
  var done = ctx.repo.getSetting(RULE_FILL_KEY_);
  if (done && done.value === id) return { ok: true, ran: false };
  var res = fillRuleCategories_(ctx, target);
  ctx.repo.putSetting({ key: RULE_FILL_KEY_, value: id, updated_at: kstIso_(ctx.now(), true) });
  return res;
}
