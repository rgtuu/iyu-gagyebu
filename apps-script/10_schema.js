/**
 * 시트 구조와 값 변환.
 * 시트에는 모든 값을 글자로 적고 읽을 때 타입을 되살린다.
 * 그래서 "="로 시작하는 이유나 가맹점 글자도 수식이 아닌 글자로 남는다.
 */

var SCHEMA_ = {
  transactions: [
    'id', 'occurred_at', 'received_at', 'amount', 'amount_parsed', 'kind', 'source', 'merchant',
    'reason', 'memo', 'category_id', 'status', 'dedupe_key', 'related_id', 'parser_version', 'pay_method',
    'deleted', 'created_at', 'updated_at'
  ],
  categories: ['id', 'name', 'order', 'hidden', 'is_discretionary'],
  raw_signals: ['id', 'transaction_id', 'source_hint', 'raw_masked', 'raw_hash', 'received_at', 'expires_at'],
  // 앱 설정. 한 줄에 하나 (key=quick: 빠른 버튼 목록 JSON, FR-S11). 없으면 서버가 처음 쓸 때 만든다.
  settings: ['key', 'value', 'updated_at'],
  // 주간 보고 (월~일). 한 주에 한 줄. 없으면 서버가 처음 쓸 때 만든다.
  // by_category, check_items, settlements, rule_cats는 JSON 글자. 숫자는 서버가 기록에서 계산한다.
  // source: 누가 썼나 (pc | cloud | rule, 빈칸은 cloud). rule_cats: 서버 규칙이 채운 기록 {id: 카테고리}.
  // source와 rule_cats는 12월 16일에 붙은 칸이라 예전 탭에는 머리글이 없을 수 있다 (putReport가 채운다).
  reports: ['week', 'week_end', 'total', 'spend', 'settled', 'income', 'by_category', 'text', 'check_items',
    'settlements', 'generated_at', 'updated_at', 'source', 'rule_cats']
};

// TRANSFER: 내 계좌 사이 이동. 소비에도 들어온 돈에도 넣지 않는다.
var KINDS_ = ['PAYMENT', 'REFUND', 'TOPUP', 'DEPOSIT', 'TRANSFER'];
var SOURCES_ = ['HANA_CARD', 'HANA_BANK', 'KAKAOPAY', 'COUPANG', 'MANUAL'];
var STATUSES_ = ['PENDING_REASON', 'DONE', 'PARSE_FAILED'];
var PAY_METHODS_ = ['COUPAY_MONEY', 'OTHER'];

var NUMBER_FIELDS_ = { amount: true, amount_parsed: true, order: true, total: true, spend: true, settled: true, income: true };
var BOOL_FIELDS_ = { deleted: true, hidden: true, is_discretionary: true };

var MERCHANT_MAX_ = 60;
var REASON_MAX_ = 200;
var MEMO_MAX_ = 200;

// is_discretionary: true = 줄일 수 있는 지출. null = 아직 정하지 않음.
// 카테고리 8개 (사용자 결정 2026-12-15)에 자기계발 (2026-12-17)과 의료 (2026-12-18)를 더해 10개. 새 시트는 이것으로 시작한다.
var CATEGORY_SEED_ = [
  { id: 'food', name: '식비', is_discretionary: true },
  { id: 'cafe', name: '카페', is_discretionary: true },
  { id: 'tobacco', name: '담배', is_discretionary: true },
  { id: 'cvs', name: '편의점', is_discretionary: true },
  { id: 'shop', name: '쇼핑', is_discretionary: true },
  { id: 'living', name: '생활', is_discretionary: false },
  { id: 'sub', name: '구독', is_discretionary: false },
  { id: 'self', name: '자기계발', is_discretionary: false }, // FR-R43 (2026-12-17): 책, 문제집, 강의, 시험비
  { id: 'medical', name: '의료', is_discretionary: false }, // FR-R44 (2026-12-18): 병원, 의원, 치과, 한의원, 약국
  { id: 'other', name: '기타', is_discretionary: null }
];

// 처음 설치 때 넣던 카테고리 11개. 지우지 않고 숨긴다 (ensureCategorySet_).
// 이 id가 붙은 기록은 합계에서 오른쪽 새 카테고리로 센다.
var LEGACY_CATEGORIES_ = [
  { id: 'meal', name: '식당', to: 'food' },
  { id: 'delivery', name: '배달', to: 'food' },
  { id: 'cafe_snack', name: '카페 간식', to: 'cafe' },
  { id: 'grocery', name: '장보기 생필품', to: 'living' },
  { id: 'transport', name: '교통', to: 'living' },
  { id: 'shopping', name: '쇼핑', to: 'shop' },
  { id: 'subscription', name: '구독 통신', to: 'sub' },
  { id: 'leisure', name: '문화 여가', to: 'other' },
  { id: 'health', name: '건강 의료', to: 'medical' }, // 의료가 생긴 뒤로 (FR-R44)
  { id: 'gift', name: '경조사 선물', to: 'other' },
  { id: 'etc', name: '기타', to: 'other' }
];

function categorySeedRows_() {
  return CATEGORY_SEED_.map(function (c, i) {
    return { id: c.id, name: c.name, order: i + 1, hidden: false, is_discretionary: c.is_discretionary };
  });
}

/** 예전 시트의 카테고리 탭 모양 (테스트가 지금 쓰는 시트를 흉내 낼 때 쓴다). */
function legacyCategoryRows_() {
  return LEGACY_CATEGORIES_.map(function (c, i) {
    return { id: c.id, name: c.name, order: i + 1, hidden: false, is_discretionary: null };
  });
}

/** 객체를 시트 한 줄(모두 글자)로 바꾼다. */
function serializeRow_(table, obj) {
  return SCHEMA_[table].map(function (field) {
    var v = obj[field];
    if (v === null || v === undefined) return '';
    if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
    return String(v);
  });
}

/** 시트 한 줄을 객체로 되살린다. 사람이 시트에서 직접 고친 값(숫자, 날짜, 체크박스)도 받는다. */
function deserializeRow_(table, values) {
  var obj = {};
  SCHEMA_[table].forEach(function (field, i) {
    var v = values[i];
    var empty = v === '' || v === null || v === undefined;
    if (v instanceof Date) v = kstIso_(v.getTime(), true);
    if (NUMBER_FIELDS_[field]) obj[field] = empty ? null : Number(v);
    else if (BOOL_FIELDS_[field]) obj[field] = empty ? null : (v === true || String(v).toUpperCase() === 'TRUE');
    else obj[field] = empty ? '' : String(v);
  });
  return obj;
}
