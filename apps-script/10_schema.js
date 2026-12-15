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
  settings: ['key', 'value', 'updated_at']
};

var KINDS_ = ['PAYMENT', 'REFUND', 'TOPUP', 'DEPOSIT'];
var SOURCES_ = ['HANA_CARD', 'HANA_BANK', 'KAKAOPAY', 'COUPANG', 'MANUAL'];
var STATUSES_ = ['PENDING_REASON', 'DONE', 'PARSE_FAILED'];
var PAY_METHODS_ = ['COUPAY_MONEY', 'OTHER'];

var NUMBER_FIELDS_ = { amount: true, amount_parsed: true, order: true };
var BOOL_FIELDS_ = { deleted: true, hidden: true, is_discretionary: true };

var MERCHANT_MAX_ = 60;
var REASON_MAX_ = 200;
var MEMO_MAX_ = 200;

// is_discretionary: true = 줄일 수 있는 지출. null = 아직 정하지 않음.
// TODO: gift와 etc의 is_discretionary는 사용자가 정해야 한다.
var CATEGORY_SEED_ = [
  { id: 'meal', name: '식당', is_discretionary: true },
  { id: 'delivery', name: '배달', is_discretionary: true },
  { id: 'cafe_snack', name: '카페 간식', is_discretionary: true },
  { id: 'grocery', name: '장보기 생필품', is_discretionary: false },
  { id: 'transport', name: '교통', is_discretionary: false },
  { id: 'shopping', name: '쇼핑', is_discretionary: true },
  { id: 'subscription', name: '구독 통신', is_discretionary: false },
  { id: 'leisure', name: '문화 여가', is_discretionary: true },
  { id: 'health', name: '건강 의료', is_discretionary: false },
  { id: 'gift', name: '경조사 선물', is_discretionary: null },
  { id: 'etc', name: '기타', is_discretionary: null }
];

function categorySeedRows_() {
  return CATEGORY_SEED_.map(function (c, i) {
    return { id: c.id, name: c.name, order: i + 1, hidden: false, is_discretionary: c.is_discretionary };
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
