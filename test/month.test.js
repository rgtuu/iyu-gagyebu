// 홈 한 달 읽기(month)와 검색(search) (2026-12-17, FR-L16, FR-L17, FR-R31~R35).
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeEnv } = require('./helpers');

function setup(at = '2026-12-17T20:00:00+09:00') {
  const env = makeEnv(at);
  const w = env.tokens.write;
  const r = env.tokens.read;
  const make = (amount, when, extra = {}) => env.post({ token: w, action: 'create', amount, occurred_at: when, ...extra }).transaction;
  const month = (body = {}) => env.post({ token: r, action: 'month', ...body });
  return { env, w, r, make, month };
}

test('month: 이번 달 합계, 날짜 칸, 카테고리, 이유 안 적은 날, list 응답도 함께', () => {
  const { env, w, make, month } = setup();
  make(4500, '2026-12-15T09:00:00+09:00', { merchant: '메가MGC커피' }); // 이유 없음, 카테고리는 규칙으로 카페
  make(8000, '2026-12-15T12:00:00+09:00', { merchant: '김밥천국', reason: '점심', category_id: 'food' });
  make(30000, '2026-12-16T12:00:00+09:00', { merchant: '옷가게', reason: '바지', category_id: 'shop' });
  make(-2000, '2026-12-16T13:00:00+09:00', { kind: 'REFUND', merchant: '옷가게', reason: '반품', category_id: 'shop' });
  const dep = make(10000, '2026-12-16T18:00:00+09:00', { kind: 'DEPOSIT', merchant: '친구' });
  make(50000, '2026-12-17T08:00:00+09:00', { kind: 'DEPOSIT', merchant: '월급' });
  make(7000, '2026-12-17T09:00:00+09:00', { kind: 'TRANSFER', merchant: '내 계좌' });
  make(9999, '2026-11-30T09:00:00+09:00', { merchant: '지난달', reason: 'x', category_id: 'other' });
  const card = make(20000, '2026-12-16T15:00:00+09:00', { merchant: '삼성카드', reason: '법카 사용분' });
  env.post({ token: w, action: 'update', id: dep.id, category_id: '정산' });
  env.post({ token: w, action: 'update', id: card.id, category_id: '정산' });
  const m = month();
  assert.equal(m.ok, true);
  assert.equal(m.month, '2026-12');
  assert.equal(m.days_in_month, 31);
  assert.equal(m.today, 17);
  assert.equal(m.spend, 50500, '정산 차액 10,000원 (결제 20,000 - 입금 10,000)은 소비');
  assert.equal(m.settled, 10000, '정산으로 빠진 금액 (FR-R45)');
  assert.equal(m.total, 50500, '정산 입금은 합계에서 따로 빼지 않음 (FR-R45)');
  assert.equal(m.total, m.summary.month, '홈 합계와 같은 기준');
  assert.equal(m.income, 50000, '정산과 내 계좌 이동은 수입이 아님');
  assert.deepEqual(m.days[14], { out: 12500, in: 0, pending: 1, big: false });
  assert.deepEqual(m.days[15], { out: 38000, in: 0, pending: 0, big: true });
  assert.deepEqual(m.days[16], { out: 0, in: 50000, pending: 0, big: false });
  assert.deepEqual(m.by_category.map((c) => [c.id, c.amount]), [['shop', 28000], ['none', 10000], ['food', 8000], ['cafe', 4500]]);
  assert.equal(m.transactions.length, 8);
  const card2 = m.transactions.find((t) => t.merchant === '삼성카드');
  assert.deepEqual([card2.amount, card2.category_id, card2.settle_rest, card2.cat], [20000, '정산', 10000, 'none'], '목록은 원래 금액, 막대에는 차액만');
  assert.deepEqual(card2.split, [{ cat: 'none', amount: 10000 }]);
  assert.equal(m.transactions[0].merchant, '내 계좌', '최신순');
  assert.equal(m.transactions.find((t) => t.merchant === '메가MGC커피').cat, 'cafe');
  assert.equal(m.transactions.find((t) => t.merchant === '메가MGC커피').category_id, '', '기록은 고치지 않음');
  assert.equal(m.big_min, 20000, '기록이 4주보다 적으면 2만 원');
  assert.ok(Array.isArray(m.pending) && m.features.includes('month') && m.categories.some((c) => c.id === 'self'));
  assert.equal(m.prev.month, '2026-11');
  assert.equal(m.prev.days.length, 30);
  assert.equal(m.prev.days[29], 9999);
  assert.equal(m.prev.same_time, null, '11월 1일부터 기록이 없으면 비교하지 않음');
});

test('month: 지난달 1일부터 기록이 없으면 비교하지 않음, 지난 달 읽기, 앞으로 올 달은 거절', () => {
  const { make, month } = setup('2027-01-14T10:00:00+09:00');
  make(5000, '2026-12-14T09:00:00+09:00', { merchant: 'a', reason: 'x' });
  make(3000, '2027-01-02T09:00:00+09:00', { merchant: 'b', reason: 'y' });
  assert.equal(month().prev.same_time, null);
  const dec = month({ month: '2026-12' });
  assert.deepEqual([dec.month, dec.today, dec.total, dec.transactions.length], ['2026-12', 0, 5000, 1]);
  assert.equal(month({ month: '2027-02' }).error, 'bad_month');
  assert.equal(month({ month: '2027-13' }).error, 'bad_month');
  assert.equal(month({ month: 'x' }).error, 'bad_month');
});

test('month: 지난달 같은 날 같은 시각까지만 비교', () => {
  const { make, month } = setup('2027-01-10T12:00:00+09:00');
  make(1000, '2026-12-01T00:30:00+09:00', { merchant: 'a', reason: 'x' });
  make(2000, '2026-12-10T11:00:00+09:00', { merchant: 'a', reason: 'x' });
  make(4000, '2026-12-10T13:00:00+09:00', { merchant: 'a', reason: 'x' });
  assert.equal(month().prev.same_time, 3000);
});

test('month: 큰 지출은 지난 4주 결제 중앙값의 5배보다 크고 2만 원보다 큰 결제', () => {
  const { make, month } = setup('2027-01-20T12:00:00+09:00');
  make(1000, '2026-12-01T09:00:00+09:00', { merchant: 'a', reason: 'x' });
  for (let i = 0; i < 5; i++) make(6000, `2027-01-0${i + 2}T09:00:00+09:00`, { merchant: 'b', reason: 'x' });
  make(25000, '2027-01-15T09:00:00+09:00', { merchant: 'c', reason: 'x' });
  make(31000, '2027-01-16T09:00:00+09:00', { merchant: 'd', reason: 'x' });
  const m = month();
  assert.equal(m.big_min, 30000);
  assert.equal(m.days[14].big, false);
  assert.equal(m.days[15].big, true);
});

test('month: 읽기 토큰이 필요', () => {
  const { env } = setup();
  assert.equal(env.post({ action: 'month' }).ok, false);
});

test('search: 가게, 이유, 쿠팡 상품명을 띄어쓰기와 대소문자 없이 찾고 합계는 나간 돈만', () => {
  const { env, r, make, w } = setup();
  make(4500, '2026-12-15T09:00:00+09:00', { merchant: '메가커피' });
  make(1500, '2026-12-16T09:00:00+09:00', { merchant: '씨유', reason: '커 피' });
  make(3000, '2026-12-16T10:00:00+09:00', { kind: 'DEPOSIT', merchant: '친구', reason: '커피값' });
  const cp = make(12000, '2026-12-14T10:00:00+09:00', { merchant: '쿠팡', memo: '카누 커피 100T / 결제: 쿠페이 머니' });
  env.repo.updateTransaction({ ...env.repo.findTransactionById(cp.id), source: 'COUPANG' });
  const gone = make(9000, '2026-12-16T11:00:00+09:00', { merchant: '커피집' });
  env.post({ token: w, action: 'delete', id: gone.id });
  make(5000, '2026-12-16T12:00:00+09:00', { merchant: 'GS25', reason: '라면' });
  const s = env.post({ token: r, action: 'search', q: '커피' });
  assert.equal(s.ok, true);
  assert.equal(s.count, 4);
  assert.equal(s.total, 18000);
  assert.equal(s.results[0].reason, '커피값', '최신순');
  assert.equal(env.post({ token: r, action: 'search', q: 'gs' }).count, 1);
  assert.equal(env.post({ token: r, action: 'search', q: '쿠페이' }).count, 0, '쿠팡 결제 수단은 찾지 않음');
  assert.equal(env.post({ token: r, action: 'search', q: '.*' }).count, 0, '정규식으로 해석하지 않음');
  assert.equal(env.post({ token: r, action: 'search', q: '' }).error, 'bad_q');
  assert.equal(env.post({ token: r, action: 'search', q: '   ' }).error, 'bad_q');
  assert.equal(env.post({ token: r, action: 'search', q: 'x'.repeat(31) }).error, 'bad_q');
  assert.equal(env.post({ token: r, action: 'search', q: 3 }).error, 'bad_q');
});

test('편의점 결제는 담배가 없어도 이유 낱말로: 저장 칸이 편의점이어도 커피는 카페 (FR-R21, 2026-12-17)', () => {
  const env = makeEnv('2026-12-17T12:00:00+09:00');
  const W = env.tokens.write;
  const mk = (amount, extra) => env.post({ token: W, action: 'create', amount, occurred_at: '2026-12-16T10:00:00+09:00', ...extra }).transaction;
  const coffee = mk(1300, { merchant: '씨유(CU)동천유', reason: '커피', category_id: 'cvs' });
  const ramen = mk(1500, { merchant: 'GS25', reason: '라면', category_id: 'food' });
  const mixed = mk(3000, { merchant: '세븐일레븐', reason: '커피, 삼각김밥' });
  const book = mk(9000, { merchant: 'CU', reason: '토익 문제집' });
  const plain = mk(2000, { merchant: '이마트24', category_id: 'shop' });
  const cheapTobacco = mk(4000, { merchant: 'CU', reason: '담배' });
  const outside = mk(4500, { merchant: '스타벅스', reason: '커피', category_id: 'cvs' });
  const m = env.post({ token: W, action: 'month' });
  const cat = (t) => m.transactions.find((x) => x.id === t.id).cat;
  assert.equal(cat(coffee), 'cafe');
  assert.equal(cat(ramen), 'cvs');
  assert.equal(cat(mixed), 'cvs');
  assert.equal(cat(book), 'self');
  assert.equal(cat(plain), 'shop'); // 낱말이 없으면 저장된 칸
  assert.equal(cat(cheapTobacco), 'tobacco');
  assert.equal(cat(outside), 'cvs'); // 편의점이 아닌 가게는 저장된 칸 그대로
  assert.equal(m.by_category.find((c) => c.id === 'cafe').amount, 1300);
  assert.equal(m.transactions.find((x) => x.id === coffee.id).category_id, 'cvs'); // 기록은 그대로
});

test('쿠팡에 저장된 쇼핑은 상품명으로: 책은 자기계발, 홈과 검색과 주간 합계가 같음 (FR-R38, 2026-12-17)', () => {
  const env = makeEnv('2026-12-17T12:00:00+09:00');
  const W = env.tokens.write;
  const mk = (amount, memo, category_id) => {
    const t = env.post({ token: W, action: 'create', amount, occurred_at: '2026-12-15T19:48:00+09:00', merchant: '쿠팡', memo, category_id }).transaction;
    env.repo.updateTransaction({ ...env.repo.findTransactionById(t.id), source: 'COUPANG' });
    return t;
  };
  const book = mk(18000, '2026 하반기 HMAT 현대자동차그룹 온라인 적성검사 실전모의고사 6회분, 시대고시기획 / 결제: 쿠페이 머니', 'shop');
  const slipper = mk(11610, '갭 라인 슬리퍼, 블랙, 280 / 결제: 쿠페이 머니', 'shop');
  const desk = mk(50000, '접이식 책상 / 결제: 쿠페이 머니', 'shop');
  const chosen = mk(9000, '토익 기출 문제집 / 결제: 쿠페이 머니', 'other'); // 사용자가 일부러 고른 다른 카테고리
  const skct = mk(16000, 'SK 종합역량검사 SKCT 대비 외 1건 / 결제: 쿠페이 머니', 'shop'); // 책 낱말 없이 시험 이름만
  const ncs = mk(15000, '공기업 NCS 직업기초능력 / 결제: 쿠페이 머니', ''); // 빈 칸도 규칙으로
  const m = env.post({ token: W, action: 'month' });
  const cat = (list, t) => list.find((x) => x.id === t.id).cat;
  assert.equal(cat(m.transactions, book), 'self');
  assert.equal(cat(m.transactions, slipper), 'shop');
  assert.equal(cat(m.transactions, desk), 'shop'); // 책상은 책이 아님
  assert.equal(cat(m.transactions, chosen), 'other');
  assert.equal(cat(m.transactions, skct), 'self');
  assert.equal(cat(m.transactions, ncs), 'self');
  assert.equal(m.by_category.find((c) => c.id === 'self').amount, 18000 + 16000 + 15000);
  const s = env.post({ token: env.tokens.read, action: 'search', q: 'HMAT' });
  assert.equal(s.results[0].cat, 'self', '검색 결과도 홈과 같은 카테고리');
  const g = env.post({ token: W, action: 'report_get' });
  assert.equal(cat(g.detail.transactions, book), 'self');
  assert.equal(g.detail.by_category.find((c) => c.id === 'self').amount, 18000 + 16000, '주간 합계는 빈 칸을 미분류로 둠');
  assert.equal(env.repo.findTransactionById(book.id).category_id, 'shop', '기록은 그대로');
});
