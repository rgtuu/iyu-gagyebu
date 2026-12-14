const test = require('node:test');
const assert = require('node:assert/strict');
const { loadCore, plain, fixture, hasLongDigitsOutsideAmounts } = require('./helpers');

const core = loadCore();
const RECEIVED = Date.parse('2026-12-14T14:20:00+09:00');
const parse = (text, received = RECEIVED) => plain(core.parseHanaBank_(text, received));

function assertMaskedSafe(masked) {
  assert.ok(!masked.includes('김가명'), '이름이 남아 있음');
  assert.ok(!masked.includes('999-'), '계좌번호가 남아 있음');
  assert.ok(!masked.includes('잔액1'), '잔액이 남아 있음');
  assert.ok(!hasLongDigitsOutsideAmounts(masked), '금액이 아닌 4자리 이상 숫자가 남아 있음');
}

test('출금 100원: 토스, 시각, 금액, 종류', () => {
  const r = parse(fixture('hana_bank/withdraw_100.txt'));
  assert.equal(r.recognized, true);
  assert.equal(r.parsed_ok, true);
  assert.equal(r.amount, 100);
  assert.equal(r.kind, 'PAYMENT');
  assert.equal(r.source, 'HANA_BANK');
  assert.equal(r.merchant, '토스');
  assert.equal(r.occurred_at, '2026-12-14T14:09:00+09:00');
  assert.equal(r.parser_version, 'hana_bank@1');
  assert.equal(r.skip, false);
  assert.equal(r.amount_check, false);
  assertMaskedSafe(r.raw_masked);
  assert.equal(r.raw_masked, '하나,12/14 14:09\n***\n출금100원\n토스 ***');
});

test('입금 100원: DEPOSIT, 보낸 사람 이름은 저장하지 않음', () => {
  const r = parse(fixture('hana_bank/deposit_100.txt'));
  assert.equal(r.parsed_ok, true);
  assert.equal(r.amount, 100);
  assert.equal(r.kind, 'DEPOSIT');
  assert.equal(r.source, 'HANA_BANK');
  assert.equal(r.merchant, '');
  assert.equal(r.occurred_at, '2026-12-14T14:12:00+09:00');
  assertMaskedSafe(r.raw_masked);
});

test('카카오페이 충전 출금 10,000원: KAKAOPAY, amount_check', () => {
  const r = parse(fixture('hana_bank/kakaopay_topup_10000.txt'));
  assert.equal(r.parsed_ok, true);
  assert.equal(r.amount, 10000);
  assert.equal(r.kind, 'PAYMENT');
  assert.equal(r.source, 'KAKAOPAY');
  assert.equal(r.merchant, '카카오페이');
  assert.equal(r.amount_check, true);
  assert.equal(r.skip, false);
  assert.equal(r.occurred_at, '2026-12-14T14:15:00+09:00');
  assertMaskedSafe(r.raw_masked);
});

test('카카오페이 10,000원이 아니면 amount_check 없음', () => {
  const r = parse('[Web발신]\n하나,12/14 14:15\n999-******-00000\n출금20,000원\n카카오페이');
  assert.equal(r.source, 'KAKAOPAY');
  assert.equal(r.amount_check, false);
});

test('가짜 잔액 줄이 끝에 붙어도 결제액만 뽑고 잔액은 남기지 않음', () => {
  const r = parse(fixture('hana_bank/withdraw_100_fake_balance.txt'));
  assert.equal(r.parsed_ok, true);
  assert.equal(r.amount, 100);
  assert.ok(!r.raw_masked.includes('잔액'));
  assert.ok(!r.raw_masked.includes('1,234,567'));
  assertMaskedSafe(r.raw_masked);
});

test('잔액 줄이 금액보다 먼저 와도 결제액만 뽑음', () => {
  const r = parse('[Web발신]\n하나,12/14 14:09\n잔액9,999,999원\n999-******-00000\n출금3,500원\n편의점 김가명');
  assert.equal(r.parsed_ok, true);
  assert.equal(r.amount, 3500);
  assert.ok(!r.raw_masked.includes('9,999,999'));
});

test('1월 1일에 받은 12/31 23:58 문자는 전년도', () => {
  const text = '[Web발신]\n하나,12/31 23:58\n999-******-00000\n출금100원\n토스 김가명';
  const r = parse(text, Date.parse('2027-01-01T00:01:00+09:00'));
  assert.equal(r.occurred_at, '2026-12-31T23:58:00+09:00');
});

test('1월에 받은 1월 거래는 그해', () => {
  const text = '[Web발신]\n하나,01/02 08:00\n999-******-00000\n출금100원\n토스 김가명';
  const r = parse(text, Date.parse('2027-01-02T08:01:00+09:00'));
  assert.equal(r.occurred_at, '2027-01-02T08:00:00+09:00');
});

test('쿠페이 충전 출금(10,000원 단위): TOPUP, COUPANG, skip', () => {
  const r = parse('[Web발신]\n하나,12/14 15:00\n999-******-00000\n출금100,000원\n쿠팡 (쿠페이)');
  assert.equal(r.kind, 'TOPUP');
  assert.equal(r.source, 'COUPANG');
  assert.equal(r.skip, true);
  assert.equal(r.amount, 100000);
});

test('쿠페이 키워드가 있어도 10,000원 단위가 아니면 일반 기록으로 열고 충전 후보 표시', () => {
  const r = parse('[Web발신]\n하나,12/14 15:00\n999-******-00000\n출금12,345원\n쿠 페 이');
  assert.equal(r.kind, 'PAYMENT');
  assert.equal(r.source, 'HANA_BANK');
  assert.equal(r.skip, false);
  assert.equal(r.topup_candidate, true);
});

test('「하나,」 줄이 없으면 기록을 만들지 않음', () => {
  const r = parse('[Web발신]\n[국민]12/14 14:09\n출금100원');
  assert.equal(r.recognized, false);
});

test('금액 형식이 다르면 PARSE_FAILED, 원문 사본은 가림', () => {
  const r = parse('[Web발신]\n하나,12/14 14:09\n999-******-00000\n출금 백원\n토스 김가명');
  assert.equal(r.recognized, true);
  assert.equal(r.parsed_ok, false);
  assert.equal(r.amount, null);
  assertMaskedSafe(r.raw_masked);
});

test('PARSE_FAILED여도 시각 줄을 읽을 수 있으면 문자 시각을 씀', () => {
  const badAmount = parse('[Web발신]\n하나,12/14 18:30\n999-******-00000\n출금 삼천원\n편의점 김가명');
  assert.equal(badAmount.parsed_ok, false);
  assert.equal(badAmount.occurred_at, '2026-12-14T18:30:00+09:00');
  const extraLine = parse('[Web발신]\n하나,12/31 23:58\n999-******-00000\n출금100원\n토스 김가명\n추가 줄', Date.parse('2027-01-01T00:01:00+09:00'));
  assert.equal(extraLine.parsed_ok, false);
  assert.equal(extraLine.occurred_at, '2026-12-31T23:58:00+09:00', '실패 기록도 연도 보정');
  const badTime = parse('[Web발신]\n하나,어제 18:30\n999-******-00000\n출금100원\n토스 김가명');
  assert.equal(badTime.parsed_ok, false);
  assert.equal(badTime.occurred_at, null, '시각을 못 읽으면 비워 두고 서버가 받은 시각을 씀');
});

test('다섯 줄이 아니면 PARSE_FAILED', () => {
  const r = parse('[Web발신]\n하나,12/14 14:09\n999-******-00000\n출금100원\n토스 김가명\n추가 줄 1234');
  assert.equal(r.parsed_ok, false);
  assertMaskedSafe(r.raw_masked);
});

test('없는 날짜(02/30)는 PARSE_FAILED', () => {
  const r = parse('[Web발신]\n하나,02/30 10:00\n999-******-00000\n출금100원\n토스 김가명');
  assert.equal(r.parsed_ok, false);
});

test('CRLF 줄바꿈과 앞뒤 공백도 처리', () => {
  const r = parse('  [Web발신]\r\n  하나,12/14 14:09 \r\n999-******-00000\r\n출금1,500원\r\n  GS25 김가명  \r\n');
  assert.equal(r.parsed_ok, true);
  assert.equal(r.amount, 1500);
  assert.equal(r.merchant, 'GS25');
});
