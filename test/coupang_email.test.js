const test = require('node:test');
const assert = require('node:assert/strict');
const { loadCore, plain, fixture, hasLongDigitsOutsideAmounts } = require('./helpers');

const core = loadCore();
const RECEIVED = Date.parse('2026-12-14T14:40:00+09:00');
const parse = (text, meta = {}) => plain(core.parseCoupangEmail_(text, meta, RECEIVED));
const ORDER = fixture('coupang_email/order_coupay_money_11610.txt');

test('쿠페이 머니 11,610원 주문: 금액, 결제수단, 가맹점, 메모 힌트, 주문번호', () => {
  const r = parse(ORDER);
  assert.equal(r.recognized, true);
  assert.equal(r.parsed_ok, true);
  assert.equal(r.amount, 11610);
  assert.equal(r.kind, 'PAYMENT');
  assert.equal(r.source, 'COUPANG');
  assert.equal(r.merchant, '쿠팡');
  assert.equal(r.pay_method, 'COUPAY_MONEY');
  assert.deepEqual(r.pay_lines, [{ name: '쿠페이(쿠페이 머니)', amount: 11610 }]);
  assert.equal(r.memo_hint, '가짜 생수 2L x 12 외 1건');
  assert.equal(r.memo, '가짜 생수 2L x 12 외 1건 / 결제: 쿠페이(쿠페이 머니)');
  assert.equal(r.dedupe_key, 'coupang:2100012345678');
  assert.equal(r.occurred_at, '2026-12-14T14:40:00+09:00');
  assert.equal(r.parser_version, 'coupang_email@1');
});

test('받으시는 분 이름, 연락처, 주소와 머리글은 raw_masked에 남지 않음', () => {
  const r = parse(ORDER);
  for (const s of ['김가명', '010-0000', '가짜구', '101동', '김*명', 'Subject', '받으시는']) {
    assert.ok(!r.raw_masked.includes(s), `${s}가 남아 있음`);
  }
  assert.ok(r.raw_masked.includes('[배송 정보 삭제]'));
  assert.ok(!hasLongDigitsOutsideAmounts(r.raw_masked), '금액이 아닌 4자리 이상 숫자가 남아 있음');
});

test('총 결제금액을 쓰고 상품 가격이나 결제수단 금액은 쓰지 않음', () => {
  const text = ORDER
    .replace('배송비\n0원', '배송비\n3,000원')
    .replace('쿠페이(쿠페이 머니)\n11,610원', '쿠페이(쿠페이 머니)\n14,610원')
    .replace('총 결제금액\n11,610원', '총 결제금액\n14,610원');
  const r = parse(text);
  assert.equal(r.amount, 14610);
});

test('다른 결제수단이면 pay_method=OTHER', () => {
  const r = parse(ORDER.replace('쿠페이(쿠페이 머니)', '신용카드(가짜카드)'));
  assert.equal(r.pay_method, 'OTHER');
  assert.deepEqual(r.pay_lines, [{ name: '신용카드(가짜카드)', amount: 11610 }]);
});

test('결제수단 줄이 여러 개면 줄마다 이름과 금액', () => {
  const r = parse(ORDER.replace('쿠페이(쿠페이 머니)\n11,610원', '쿠페이(쿠페이 머니) 10,000원\n쿠팡캐시 1,610원'));
  assert.equal(r.pay_method, 'COUPAY_MONEY');
  assert.deepEqual(r.pay_lines, [
    { name: '쿠페이(쿠페이 머니)', amount: 10000 },
    { name: '쿠팡캐시', amount: 1610 },
  ]);
  assert.equal(r.memo, '가짜 생수 2L x 12 외 1건 / 결제: 쿠페이(쿠페이 머니) + 쿠팡캐시');
});

test('상품이 하나면 메모 힌트에 「외 N건」 없음', () => {
  const one = ORDER.replace('가짜 물티슈 100매\n1,710원\n1\n1,710원\n가짜상회\n', '');
  assert.equal(parse(one).memo_hint, '가짜 생수 2L x 12');
});

test('보낸 사람과 제목을 요청 필드로 받아도 처리', () => {
  const body = ORDER.split('\n').slice(4).join('\n');
  const r = parse(body, { from: 'noreply@e.coupang.com', subject: '[쿠팡] 김*명님 주문하신 내역을 확인해 주세요.' });
  assert.equal(r.recognized, true);
  assert.equal(r.amount, 11610);
});

test('보낸 사람이 다르면 기록하지 않음', () => {
  const r = parse(ORDER.replace('noreply@e.coupang.com', 'noreply@e-coupang.example'));
  assert.equal(r.recognized, false);
});

test('「결제하신 내역」 메일(같은 주문의 두 번째 메일)은 건너뜀', () => {
  const r = parse(ORDER.replace('[쿠팡] 김*명님 주문하신 내역을 확인해주세요.', '쿠팡(주)에서 [쿠페이]결제하신 내역입니다.'));
  assert.equal(r.recognized, false);
});

test('총 결제금액이 없으면 PARSE_FAILED', () => {
  const r = parse(ORDER.replace('총 결제금액\n11,610원', ''));
  assert.equal(r.recognized, true);
  assert.equal(r.parsed_ok, false);
});
