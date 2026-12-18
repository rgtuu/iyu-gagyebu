// 주간 보고, 정산, 내 계좌 이동, 보고 토큰 (FR-R01~R20, 사양서 v1.3).
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeEnv, fixture } = require('./helpers');

const SUNDAY = '2026-12-20T21:00:00+09:00'; // 12/14(월) ~ 12/20(일) 주의 보고 시각

function setup() {
  const env = makeEnv(SUNDAY);
  const w = env.tokens.write;
  const make = (amount, at, extra = {}) => env.post({ token: w, action: 'create', amount, occurred_at: at, ...extra }).transaction;
  const report = env.post({ token: w, action: 'report_token' }).token;
  return { env, w, make, report, call: (action, body = {}) => env.post({ token: report, action, ...body }) };
}

test('보고 토큰: 쓰기 토큰으로 만들고, 다시 부르면 같은 값, rotate면 새 값 (예전 값은 거절)', () => {
  const env = makeEnv(SUNDAY);
  const w = env.tokens.write;
  const a = env.post({ token: w, action: 'report_token' });
  assert.equal(a.ok, true);
  assert.equal(a.created, true);
  assert.match(a.token, /^[0-9a-f]{64}$/);
  assert.notEqual(a.token, w);
  assert.notEqual(a.token, env.tokens.read);
  const b = env.post({ token: w, action: 'report_token' });
  assert.equal(b.token, a.token);
  assert.equal(b.created, false);
  assert.equal(env.post({ token: env.tokens.read, action: 'report_token' }).error, 'forbidden');
  assert.equal(env.post({ token: a.token, action: 'report_token' }).error, 'forbidden');
  const c = env.post({ token: w, action: 'report_token', rotate: true });
  assert.notEqual(c.token, a.token);
  assert.equal(env.post({ token: a.token, action: 'report_data' }).error, 'unauthorized');
  assert.equal(env.post({ token: c.token, action: 'report_data' }).ok, true);
});

test('보고 토큰은 보고 동작만: 지우기, 고치기, 만들기, 목록, GET은 거절', () => {
  const { env, make, call, report } = setup();
  const t = make(5000, '2026-12-15T12:00:00+09:00');
  for (const action of ['delete', 'update', 'create', 'ingest', 'list', 'get', 'quick_set', 'categories']) {
    assert.equal(call(action, { id: t.id, amount: 1, raw_text: 'x' }).error, 'forbidden', action);
  }
  assert.equal(env.get({ token: report }).error, 'forbidden');
  assert.equal(env.repo.allTransactions()[0].deleted, false);
  for (const action of ['report_data', 'report_get']) assert.equal(call(action).ok, true, action);
  // 읽기 토큰은 보고 화면만
  assert.equal(env.post({ token: env.tokens.read, action: 'report_get' }).ok, true);
  assert.equal(env.post({ token: env.tokens.read, action: 'report_save', text: 'x' }).error, 'forbidden');
});

test('보고 토큰이 없으면 보고 토큰 역할만 없고 나머지는 그대로', () => {
  const env = makeEnv(SUNDAY);
  assert.equal(env.post({ token: env.tokens.write, action: 'report_data' }).ok, true);
  assert.equal(env.post({ token: env.tokens.read, action: 'list' }).ok, true);
  assert.equal(env.post({ token: '', action: 'report_data' }).error, 'unauthorized');
});

test('report_data: 그 주 기록과 앞 7일 기록, 카테고리 10개, 서버 합계', () => {
  const { make, call } = setup();
  make(9000, '2026-12-10T12:00:00+09:00', { merchant: '김밥천국' }); // 지난주 (정산 맞추기용)
  make(4500, '2026-12-15T09:00:00+09:00', { merchant: '스타벅스', reason: '커피' });
  make(12000, '2026-12-16T19:00:00+09:00', { merchant: '김밥천국' });
  make(4500, '2026-12-17T19:00:00+09:00', { kind: 'DEPOSIT', merchant: '홍길동' });
  make(1000, '2026-12-01T19:00:00+09:00'); // 범위 밖
  const r = call('report_data');
  assert.equal(r.ok, true);
  assert.equal(r.week, '2026-12-14');
  assert.equal(r.week_end, '2026-12-20');
  assert.deepEqual(r.categories.map((c) => c.name), ['식비', '카페', '담배', '편의점', '쇼핑', '생활', '구독', '자기계발', '의료', '기타']);
  assert.equal(r.transactions.length, 4);
  assert.deepEqual(r.transactions.map((t) => t.in_week), [false, true, true, true]);
  assert.equal(r.transactions[0].dedupe_key, undefined, '내부 칸은 보내지 않음');
  assert.equal(r.totals.spend, 16500);
  assert.equal(r.totals.income, 4500);
  assert.equal(r.totals.total, 16500);
  assert.equal(r.previous.week, '2026-12-07');
  assert.equal(r.previous.spend, 9000);
  assert.equal(r.previous_report, null);
  assert.equal(call('report_data', { week: '2026-12-15' }).error, 'bad_week', '월요일이 아님');
  assert.equal(call('report_data', { week: '2026-12-21' }).error, 'bad_week', '앞으로 올 주');
  assert.equal(call('report_data', { week: '2026-12-07' }).week, '2026-12-07');
});

test('report_categorize: 한 요청으로 빈 카테고리만 쓰고, 사용자가 고친 것과 입금은 건드리지 않음', () => {
  const { env, w, make, call } = setup();
  const a = make(4500, '2026-12-15T09:00:00+09:00', { merchant: '스타벅스' });
  const b = make(12000, '2026-12-16T19:00:00+09:00', { merchant: '김밥천국' });
  const c = make(3000, '2026-12-16T20:00:00+09:00', { merchant: 'GS25' });
  const d = make(5000, '2026-12-17T19:00:00+09:00', { kind: 'DEPOSIT' });
  env.post({ token: w, action: 'update', id: c.id, category_id: 'cvs' });
  const writesBefore = env.repo.writes;
  const r = call('report_categorize', {
    items: [
      { id: a.id, category_id: 'cafe' }, { id: b.id, category_id: 'food' }, { id: c.id, category_id: 'food' },
      { id: d.id, category_id: 'food' }, { id: 'NOPE', category_id: 'food' }, { id: a.id, category_id: 'food' },
      { id: b.id, category_id: 'meal' },
    ],
  });
  assert.equal(r.ok, true);
  assert.equal(r.applied, 2);
  assert.deepEqual(r.results.map((x) => x.result), ['set', 'set', 'already_set', 'not_spending', 'not_found', 'duplicate', 'duplicate']);
  assert.equal(env.repo.writes - writesBefore, 2);
  const byId = Object.fromEntries(env.repo.allTransactions().map((t) => [t.id, t]));
  assert.equal(byId[a.id].category_id, 'cafe');
  assert.equal(byId[a.id].reason, '', '다른 칸은 그대로');
  assert.equal(byId[c.id].category_id, 'cvs', '사용자가 고친 것은 그대로');
  assert.equal(byId[d.id].category_id, '');
  assert.equal(call('report_categorize', { items: [{ id: a.id, category_id: 'meal' }] }).results[0].result, 'bad_category', '숨긴 옛 카테고리는 못 씀');
  assert.equal(call('report_categorize', { items: [] }).error, 'bad_items');
  assert.equal(call('report_categorize', { items: [{ id: a.id }] }).error, 'bad_items');
});

test('가게 기억: 앱에서 카테고리를 고치면 그 가게의 새 기록과 Claude 분류에 같은 카테고리', () => {
  const { env, w, make, call } = setup();
  const a = make(4500, '2026-12-15T09:00:00+09:00', { merchant: '하나,출금' });
  const u = env.post({ token: w, action: 'update', id: a.id, category_id: 'living', remember_merchant: true });
  assert.equal(u.ok, true);
  const b = make(3000, '2026-12-16T09:00:00+09:00', { merchant: '하나,출금' });
  assert.equal(b.category_id, '', '직접 입력은 그대로');
  assert.equal(call('report_categorize', { items: [{ id: b.id, category_id: 'food' }] }).results[0].category_id, 'living');
  // 문자로 들어오는 기록에도 붙는다
  const raw = fixture('hana_bank/withdraw_100.txt');
  const ing = env.post({ token: w, action: 'ingest', raw_text: raw, received_at: '2026-12-16T14:20:00+09:00' });
  const merchant = env.repo.allTransactions().find((t) => t.id === ing.id).merchant;
  env.post({ token: w, action: 'update', id: ing.id, category_id: 'tobacco', remember_merchant: true });
  const ing2 = env.post({ token: w, action: 'ingest', raw_text: raw.replace('100원', '4,500원'), received_at: '2026-12-16T15:20:00+09:00' });
  const t2 = env.repo.allTransactions().find((t) => t.id === ing2.id);
  assert.equal(t2.merchant, merchant);
  assert.equal(t2.category_id, 'tobacco');
  assert.equal(t2.status, 'PENDING_REASON', '상태는 그대로 (단축어 흐름 그대로)');
  assert.equal(env.post({ token: w, action: 'update', id: ing.id, category_id: 'cvs', remember_merchant: 'yes' }).error, 'bad_request');
});

test('정산: 사용자가 누르면 입금과 결제 카테고리 칸에 「정산」, 상태 DONE, 환불과 충전에는 못 씀 (FR-R45)', () => {
  const { env, w, make } = setup();
  const pay = make(20000, '2026-12-19T19:00:00+09:00', { merchant: '고기집' });
  const refund = make(-3000, '2026-12-19T20:00:00+09:00', { kind: 'REFUND', merchant: '고기집' });
  const dep = make(10000, '2026-12-20T10:00:00+09:00', { kind: 'DEPOSIT', merchant: '홍길동' });
  assert.equal(dep.status, 'DONE');
  const u = env.post({ token: w, action: 'update', id: dep.id, reason: '고기 나눈 거', category_id: '정산' });
  assert.equal(u.ok, true);
  assert.equal(u.transaction.category_id, '정산');
  assert.equal(u.transaction.status, 'DONE');
  assert.equal(pay.status, 'PENDING_REASON');
  const p = env.post({ token: w, action: 'update', id: pay.id, category_id: '정산' });
  assert.equal(p.ok, true, '결제도 정산으로 표시함 (2026-12-18)');
  assert.equal(p.transaction.category_id, '정산');
  assert.equal(p.transaction.status, 'DONE', '정산된 지출은 이유를 묻지 않음');
  assert.equal(env.post({ token: w, action: 'list' }).pending.some((t) => t.id === pay.id), false);
  assert.equal(env.post({ token: w, action: 'update', id: refund.id, category_id: '정산' }).error, 'bad_category');
  assert.equal(env.post({ token: w, action: 'create', amount: 100, kind: 'TOPUP', category_id: '정산' }).error, 'bad_category');
  assert.equal(env.post({ token: w, action: 'create', amount: 100, category_id: '정산' }).transaction.status, 'DONE');
  // 결제를 내 계좌 이동으로 바꾸면 정산 표시가 지워지고 정산을 풀면 이유를 다시 물음
  assert.equal(env.post({ token: w, action: 'update', id: pay.id, kind: 'TRANSFER' }).transaction.category_id, '');
  env.post({ token: w, action: 'update', id: pay.id, kind: 'PAYMENT' });
  env.post({ token: w, action: 'update', id: pay.id, category_id: '정산' });
  assert.equal(env.post({ token: w, action: 'update', id: pay.id, category_id: '' }).transaction.status, 'PENDING_REASON');
  // 입금이 아니게 바꾸면 정산 표시가 지워진다
  const t = env.post({ token: w, action: 'update', id: dep.id, kind: 'TRANSFER' }).transaction;
  assert.equal(t.category_id, '');
  // 정산은 가게 기억에 들어가지 않는다
  env.post({ token: w, action: 'update', id: dep.id, kind: 'DEPOSIT' });
  env.post({ token: w, action: 'update', id: dep.id, category_id: '정산', remember_merchant: true });
  assert.equal(env.repo.getSetting('merchant_cat'), null);
  // list는 입금 줄의 정산을 이유 힌트에 넣지 않는다
  const l = env.post({ token: w, action: 'list' });
  assert.equal(l.hints.reasons.includes('고기 나눈 거'), false);
  assert.deepEqual(l.features, ['report', 'settle', 'settle_pay', 'settle_link', 'transfer', 'report_settings', 'month', 'search']);
});

test('홈 합계: 정산된 지출은 세지 않고 정산 입금은 빼지 않음 (FR-R45). 입금과 이동은 소비가 아님', () => {
  const { env, w, make, call } = setup();
  make(20000, '2026-12-20T12:00:00+09:00');
  make(5000, '2026-12-18T12:00:00+09:00');
  const mine = make(8000, '2026-12-20T13:00:00+09:00', { kind: 'DEPOSIT' });
  const claude = make(3000, '2026-12-19T13:00:00+09:00', { kind: 'DEPOSIT' });
  make(50000, '2026-12-20T14:00:00+09:00', { kind: 'DEPOSIT' }); // 월급 같은 입금
  const tr = make(100000, '2026-12-20T15:00:00+09:00');
  env.post({ token: w, action: 'update', id: tr.id, kind: 'TRANSFER' });
  const card = make(9000, '2026-12-20T16:00:00+09:00', { merchant: '삼성카드' });
  env.post({ token: w, action: 'update', id: mine.id, category_id: '정산' });
  let s = env.post({ token: w, action: 'list' }).summary;
  assert.deepEqual(s, { today: 29000, week: 34000, month: 34000 }, '정산 입금은 빼지 않음');
  env.post({ token: w, action: 'update', id: card.id, category_id: '정산' });
  s = env.post({ token: w, action: 'list' }).summary;
  assert.deepEqual(s, { today: 21000, week: 26000, month: 26000 }, '정산된 지출 9,000원에서 입금 8,000원을 뺀 차액 1,000원만 셈');
  assert.equal(call('report_save', { text: '보고', settlements: [{ deposit_id: claude.id, category_id: 'food' }] }).ok, true);
  s = env.post({ token: w, action: 'list' }).summary;
  assert.deepEqual(s, { today: 21000, week: 26000, month: 26000 }, 'Claude 정산 입금은 빼지 않음');
});

test('홈 합계: reports 탭을 못 읽어도 list는 멈추지 않음', () => {
  const { env, w, make } = setup();
  make(1000, '2026-12-20T12:00:00+09:00');
  env.repo.listReports = () => { throw new Error('missing sheet: reports'); };
  const l = env.post({ token: w, action: 'list' });
  assert.equal(l.ok, true);
  assert.equal(l.summary.today, 1000);
});

test('내 계좌 이동: TRANSFER로 바꾸면 이유 없어도 DONE, 되돌리면 원래 종류와 상태', () => {
  const { env, w, make } = setup();
  const t = make(300000, '2026-12-20T12:00:00+09:00');
  assert.equal(t.status, 'PENDING_REASON');
  const a = env.post({ token: w, action: 'update', id: t.id, kind: 'TRANSFER' }).transaction;
  assert.equal(a.kind, 'TRANSFER');
  assert.equal(a.status, 'DONE');
  assert.equal(a.related_id, 'kind:PAYMENT');
  assert.equal(a.amount, 300000);
  assert.equal(env.post({ token: w, action: 'list' }).pending.length, 0);
  const b = env.post({ token: w, action: 'update', id: t.id, kind: 'PAYMENT' }).transaction;
  assert.equal(b.status, 'PENDING_REASON');
  assert.equal(b.related_id, '');
  const d = make(70000, '2026-12-20T12:00:00+09:00', { kind: 'DEPOSIT' });
  assert.equal(env.post({ token: w, action: 'update', id: d.id, kind: 'TRANSFER' }).transaction.related_id, 'kind:DEPOSIT');
  assert.equal(env.post({ token: w, action: 'update', id: d.id, kind: 'BOGUS' }).error, 'bad_kind');
});

test('report_save: 숫자는 서버가 계산, 같은 주를 다시 쓰면 바꿈, 지난주 숫자는 늦은 결제를 반영', () => {
  const { env, make, call } = setup();
  env.clock.t = Date.parse('2026-12-13T21:00:00+09:00');
  make(10000, '2026-12-12T12:00:00+09:00', { merchant: '김밥천국', category_id: 'meal' });
  const last = call('report_save', { text: '지난주', check_items: ['이유 없음 1건'] });
  assert.equal(last.ok, true);
  assert.equal(last.report.week, '2026-12-07');
  assert.equal(last.report.total, 10000);
  assert.deepEqual(last.report.by_category[0], { id: 'food', name: '식비', amount: 10000 }, '옛 카테고리는 새 카테고리로 셈');
  env.clock.t = Date.parse(SUNDAY);
  make(2000, '2026-12-13T23:00:00+09:00'); // 지난주 결제가 늦게 들어옴
  const dep = make(4000, '2026-12-16T12:00:00+09:00', { kind: 'DEPOSIT' });
  make(6000, '2026-12-16T12:00:00+09:00', { merchant: '스타벅스', category_id: 'cafe' });
  const r = call('report_save', { text: '이번 주는 카페가 많았습니다.', check_items: ['스타벅스 6,000원: 이유가 비었습니다'], settlements: [{ deposit_id: dep.id }] });
  assert.equal(r.ok, true);
  assert.equal(r.previous_refreshed, true);
  assert.equal(r.report.spend, 6000);
  assert.equal(r.report.settled, 0, '정산된 지출이 없음 (FR-R45)');
  assert.equal(r.report.total, 6000, 'Claude 정산 입금은 합계에서 빼지 않음');
  assert.equal(r.report.income, 0, 'Claude 정산 입금은 들어온 돈에서 빠짐');
  assert.deepEqual(r.report.settlements, [{ deposit_id: dep.id }]);
  const rows = Object.fromEntries(env.repo.listReports().map((x) => [x.week, x]));
  assert.equal(rows['2026-12-07'].total, 12000);
  assert.equal(rows['2026-12-07'].text, '지난주', '지난주 글은 그대로');
  const first = rows['2026-12-14'].generated_at;
  env.tick(60000);
  const again = call('report_save', { text: '다시 씀' });
  assert.equal(env.repo.listReports().length, 2);
  assert.equal(again.report.text, '다시 씀');
  assert.equal(again.report.generated_at, first);
  assert.equal(again.report.settled, 0, '정산도 새로 쓴 것으로 바뀜');
  // 검사
  assert.equal(call('report_save', { text: 1 }).error, 'bad_text');
  assert.equal(call('report_save', { text: 'x'.repeat(4001) }).error, 'bad_text');
  assert.equal(call('report_save', { check_items: 'x' }).error, 'bad_check_items');
  assert.equal(call('report_save', { settlements: [{ deposit_id: 'NOPE' }] }).error, 'bad_settlements');
  const pay = env.repo.allTransactions().find((t) => t.kind === 'PAYMENT');
  assert.equal(call('report_save', { settlements: [{ deposit_id: pay.id }] }).error, 'bad_settlements', '입금만');
  assert.equal(call('report_save', { settlements: [{ deposit_id: dep.id, category_id: 'nope' }] }).error, 'bad_settlements');
});

test('report_get: 최근 5주 합계와 고른 주의 카테고리 막대 (큰 것부터), 보고가 없어도 숫자', () => {
  const { env, make, call } = setup();
  make(30000, '2026-11-20T12:00:00+09:00'); // 5주 전 밖
  make(7000, '2026-11-17T12:00:00+09:00', { category_id: 'food' }); // 11/16 주 (5주 중 첫 주)
  make(4500, '2026-12-15T09:00:00+09:00', { merchant: '스타벅스', category_id: 'cafe' });
  make(12000, '2026-12-16T19:00:00+09:00', { merchant: '김밥천국', category_id: 'food' });
  make(3000, '2026-12-17T19:00:00+09:00', { merchant: '모름' });
  const r = env.post({ token: env.tokens.write, action: 'report_get' });
  assert.equal(r.ok, true);
  assert.deepEqual(r.weeks.map((x) => x.week), ['2026-11-16', '2026-11-23', '2026-11-30', '2026-12-07', '2026-12-14']);
  assert.equal(r.weeks[0].total, 37000);
  assert.equal(r.weeks[4].total, 19500);
  assert.equal(r.weeks[4].has_report, false);
  assert.equal(r.detail.week, '2026-12-14');
  assert.deepEqual(r.detail.by_category.slice(0, 3).map((c) => [c.name, c.amount]), [['식비', 12000], ['카페', 4500], ['미분류', 3000]]);
  assert.equal(r.detail.by_category.length, 11);
  assert.equal(r.detail.report, null);
  assert.equal(r.detail.transactions.length, 3);
  assert.equal(r.detail.transactions.find((t) => t.merchant === '모름').cat, 'none');
  call('report_save', { text: '보고 글', check_items: ['확인'] });
  const g = call('report_get', { week: '2026-12-14', weeks: 2 });
  assert.equal(g.weeks.length, 2);
  assert.equal(g.weeks[1].has_report, true);
  assert.equal(g.detail.report.text, '보고 글');
  assert.deepEqual(g.detail.report.check_items, ['확인']);
  assert.equal(call('report_get', { weeks: 13 }).error, 'bad_weeks');
  assert.equal(call('report_get', { weeks: '5' }).error, 'bad_weeks');
});

test('합계는 0 아래로 내려가지 않음: 환불이 쓴 돈보다 커도 0, 정산된 지출은 settled에만', () => {
  const { env, w, make, call } = setup();
  make(2000, '2026-12-20T09:00:00+09:00');
  make(-6000, '2026-12-20T10:00:00+09:00', { kind: 'REFUND' });
  const card = make(5000, '2026-12-20T11:00:00+09:00');
  env.post({ token: w, action: 'update', id: card.id, category_id: '정산' });
  const dep = make(6000, '2026-12-20T12:00:00+09:00', { kind: 'DEPOSIT' });
  env.post({ token: w, action: 'update', id: dep.id, category_id: '정산' });
  assert.deepEqual(env.post({ token: w, action: 'list' }).summary, { today: 0, week: 0, month: 0 });
  const g = call('report_get', { weeks: 1 });
  assert.equal(g.weeks[0].total, 0);
  assert.equal(g.detail.settled, 5000);
  assert.equal(g.detail.spend, -4000);
  assert.equal(g.detail.income, 0, '정산 입금은 들어온 돈이 아님');
  assert.equal(g.detail.transactions.find((t) => t.id === card.id).cat, undefined, '정산된 지출은 막대에 없음');
});

test('의료 (FR-R44): 병원과 약국 문자는 들어올 때 의료, 가게 기억이 먼저, 규칙은 생활보다 의료가 먼저', () => {
  const { env, w, make, call } = setup();
  const raw = fixture('hana_bank/withdraw_100.txt');
  const ingestAs = (merchant, at) => {
    const r = env.post({ token: w, action: 'ingest', raw_text: raw.replace('토스 김가명', merchant).replace('출금100원', '출금' + at.slice(14, 16) + '00원'), received_at: at });
    return env.repo.allTransactions().find((t) => t.id === r.id);
  };
  const hosp = ingestAs('우리호병원', '2026-12-18T16:32:00+09:00');
  assert.equal(hosp.merchant, '우리호병원');
  assert.equal(hosp.category_id, 'medical');
  assert.equal(hosp.status, 'PENDING_REASON', '상태는 그대로 (알림 그대로)');
  assert.equal(ingestAs('단비약국', '2026-12-18T16:39:00+09:00').category_id, 'medical');
  assert.equal(ingestAs('스타벅스', '2026-12-18T16:41:00+09:00').category_id, '', '의료 낱말이 없으면 비워 둠');
  // 가게 기억이 먼저
  const t = make(5000, '2026-12-18T10:00:00+09:00', { merchant: '동네의원' });
  env.post({ token: w, action: 'update', id: t.id, category_id: 'other', remember_merchant: true });
  assert.equal(ingestAs('동네의원', '2026-12-18T16:45:00+09:00').category_id, 'other');
  // 화면 규칙: 이유에 약국이 있으면 생활이 아니라 의료, 옛 health는 의료
  const empty = make(3000, '2026-12-18T11:00:00+09:00', { merchant: '하나,출금', reason: '약국 / 감기약' });
  const old = make(7000, '2026-12-18T11:30:00+09:00', { merchant: '어딘가', reason: 'x' });
  env.repo.updateTransaction({ ...env.repo.findTransactionById(old.id), category_id: 'health' });
  const m = env.post({ token: env.tokens.read, action: 'month' });
  const cat = (id) => m.transactions.find((x) => x.id === id).cat;
  assert.equal(cat(empty.id), 'medical');
  assert.equal(cat(old.id), 'medical');
  assert.equal(cat(hosp.id), 'medical');
  // 이미 들어온 빈 기록은 report_categorize로 카테고리 칸만 의료, 이유는 그대로
  const r = call('report_categorize', { items: [{ id: empty.id, category_id: 'medical' }] });
  assert.equal(r.results[0].result, 'set');
  const after = env.repo.allTransactions().find((x) => x.id === empty.id);
  assert.deepEqual([after.category_id, after.reason], ['medical', '약국 / 감기약']);
});

test('정산 차액 (FR-R45, 「차액은 지출로 둠」): 가까운 정산 입금을 빼고 남은 만큼 소비', () => {
  const { env, w, make, call } = setup();
  const settle = (t) => env.post({ token: w, action: 'update', id: t.id, category_id: '정산' });
  // 12-18처럼 입금(11:32)이 결제(11:37)보다 먼저
  const dep = make(133800, '2026-12-18T11:32:00+09:00', { kind: 'DEPOSIT' });
  const card = make(141200, '2026-12-18T11:37:00+09:00', { merchant: '삼성카드', reason: '법카 사용분 빠져나감' });
  settle(dep);
  assert.equal(env.post({ token: w, action: 'list' }).summary.week, 141200, '결제를 정산하기 전에는 전부 셈');
  settle(card);
  assert.equal(env.post({ token: w, action: 'list' }).summary.week, 7400, '차액 7,400원');
  // 더치페이: 결제 40,000원에 친구 입금 두 건 (사흘 뒤까지)
  const dinner = make(40000, '2026-12-15T19:00:00+09:00', { merchant: '고기집', reason: '회식' });
  settle(make(15000, '2026-12-15T21:00:00+09:00', { kind: 'DEPOSIT' }));
  settle(make(15000, '2026-12-17T09:00:00+09:00', { kind: 'DEPOSIT' }));
  settle(dinner);
  // 붙은 입금이 없는 정산된 결제는 전부 빠짐, 7일 밖 입금은 붙지 않음
  settle(make(9000, '2026-12-14T08:00:00+09:00', { merchant: '현금으로 받음' }));
  settle(make(5000, '2026-12-01T10:00:00+09:00', { kind: 'DEPOSIT' }));
  const s = env.post({ token: w, action: 'list' }).summary;
  assert.equal(s.week, 7400 + 10000, '법카 차액 + 내 몫 10,000원');
  assert.equal(s.month, 17400);
  const m = env.post({ token: env.tokens.read, action: 'month' });
  assert.equal(m.total, 17400);
  assert.equal(m.days[17].out, 7400);
  assert.equal(m.days[14].out, 10000);
  assert.equal(m.days[13].out, 0, '입금이 없는 정산된 결제');
  const row = m.transactions.find((t) => t.id === card.id);
  assert.deepEqual([row.amount, row.settle_rest, row.reason], [141200, 7400, '법카 사용분 빠져나감'], '기록은 그대로');
  assert.equal(m.by_category.reduce((a, c) => a + c.amount, 0), 17400, '막대도 같은 기준');
  // 검색 합계와 주간 숫자
  const q = env.post({ token: env.tokens.read, action: 'search', q: '삼성카드' });
  assert.deepEqual([q.total, q.results[0].settle_rest], [7400, 7400]);
  const g = call('report_get', { weeks: 1 });
  assert.equal(g.weeks[0].total, 17400);
  assert.equal(g.detail.spend, 17400);
  assert.equal(g.detail.settled, 141200 - 7400 + 30000 + 9000);
  assert.equal(g.detail.transactions.find((t) => t.id === card.id).settle_rest, 7400);
  // 입금 정산을 풀면 붙은 입금이 없어 결제가 전부 빠짐
  env.post({ token: w, action: 'update', id: dep.id, category_id: '' });
  assert.equal(env.post({ token: w, action: 'list' }).summary.week, 10000);
});

test('정산 차액: 입금이 결제보다 크면 0, 정산된 결제가 여럿이면 남은 금액이 입금 이상인 결제에 붙임', () => {
  const { env, w, make } = setup();
  const settle = (t) => { env.post({ token: w, action: 'update', id: t.id, category_id: '정산' }); return t; };
  settle(make(3000, '2026-12-19T23:00:00+09:00', { merchant: '택시' }));
  settle(make(4000, '2026-12-20T09:00:00+09:00', { kind: 'DEPOSIT' }));
  assert.equal(env.post({ token: w, action: 'list' }).summary.week, 0, '입금이 더 크면 차액 0');
  // 작은 결제가 더 가까워도 큰 입금은 그 금액이 들어가는 결제에 붙는다
  settle(make(50000, '2026-12-16T12:00:00+09:00', { merchant: '법카' }));
  settle(make(2000, '2026-12-17T12:00:00+09:00', { merchant: '커피' }));
  settle(make(48000, '2026-12-17T13:00:00+09:00', { kind: 'DEPOSIT' }));
  assert.equal(env.post({ token: w, action: 'list' }).summary.week, 2000 + 0, '법카 차액 2,000원, 커피는 붙은 입금이 없어 빠짐');
});

test('입금 정산과 짝 결제 (FR-R46): 후보, 이음, 결제도 정산, 짝 없이, auto, 바꾸기와 풀기', () => {
  const { env, w, make, call } = setup();
  const rd = env.tokens.read;
  const pick = (id) => env.post({ token: rd, action: 'settle_pick', id });
  const tx = (id) => env.repo.findTransactionById(id);
  const coffee = make(2000, '2026-12-18T07:41:00+09:00', { merchant: '메가MGC', reason: '커피' });
  const card = make(141200, '2026-12-18T11:37:00+09:00', { merchant: '삼성카드' });
  const old = make(150000, '2026-12-05T10:00:00+09:00', { merchant: '7일 밖' });
  const dep = make(133800, '2026-12-18T11:32:00+09:00', { kind: 'DEPOSIT' });
  // 후보: 들어가는 결제가 먼저, 7일 밖은 없음
  const p = pick(dep.id);
  assert.equal(p.ok, true);
  assert.equal(p.link, null);
  assert.deepEqual(p.candidates.map((c) => c.id), [card.id, coffee.id]);
  assert.equal(p.candidates.some((c) => c.id === old.id), false);
  assert.equal(pick(card.id).error, 'bad_kind');
  assert.equal(call('settle_pick', { id: dep.id }).error, 'forbidden', '보고 토큰은 못 씀');
  // 입금 정산 + 짝 결제 한 번에
  assert.equal(card.status, 'PENDING_REASON');
  const u = env.post({ token: w, action: 'update', id: dep.id, category_id: '정산', settle_with: card.id });
  assert.equal(u.ok, true);
  assert.deepEqual(u.settled_with, [{ id: card.id, category_id: '정산' }]);
  assert.equal(tx(dep.id).related_id, 'settle:' + card.id);
  assert.deepEqual([tx(card.id).category_id, tx(card.id).status], ['정산', 'DONE']);
  assert.equal(env.post({ token: w, action: 'list' }).summary.week, 2000 + 7400, '차액만 남음');
  assert.equal(pick(dep.id).link.id, card.id);
  // 이유만 고쳐도 이음은 그대로
  env.post({ token: w, action: 'update', id: dep.id, reason: '법카' });
  assert.equal(tx(dep.id).related_id, 'settle:' + card.id);
  // 잘못된 짝
  assert.equal(env.post({ token: w, action: 'update', id: dep.id, settle_with: dep.id }).error, 'bad_settle_with');
  assert.equal(env.post({ token: w, action: 'update', id: dep.id, settle_with: 'NOPE' }).error, 'bad_settle_with');
  assert.equal(env.post({ token: w, action: 'update', id: dep.id, category_id: '', settle_with: card.id }).error, 'bad_settle_with', '정산이 아니면 못 이음');
  assert.equal(tx(card.id).category_id, '정산', '실패하면 아무것도 바꾸지 않음');
  // 짝 바꾸기: 전 결제는 다른 입금이 없으면 풀림
  env.post({ token: w, action: 'update', id: dep.id, settle_with: coffee.id });
  assert.deepEqual([tx(card.id).category_id, tx(card.id).status], ['', 'PENDING_REASON']);
  assert.equal(tx(coffee.id).category_id, '정산');
  // 짝 없이
  env.post({ token: w, action: 'update', id: dep.id, settle_with: 'none' });
  assert.equal(tx(dep.id).related_id, 'settle:none');
  assert.equal(tx(coffee.id).category_id, '');
  assert.equal(pick(dep.id).link, 'none');
  // auto: 서버가 첫 후보와 이음
  env.post({ token: w, action: 'update', id: dep.id, category_id: '정산', settle_with: 'auto' });
  assert.equal(tx(dep.id).related_id, 'settle:' + card.id);
  // 더치페이: 다른 입금이 이어져 있으면 하나를 풀어도 결제는 정산 유지
  const dep2 = make(3000, '2026-12-18T12:00:00+09:00', { kind: 'DEPOSIT' });
  env.post({ token: w, action: 'update', id: dep2.id, category_id: '정산', settle_with: card.id });
  env.post({ token: w, action: 'update', id: dep.id, category_id: '' });
  assert.equal(tx(dep.id).related_id, '');
  assert.equal(tx(card.id).category_id, '정산', 'dep2가 남아 있음');
  assert.equal(env.post({ token: w, action: 'list' }).summary.week, 2000 + 138200);
  // 이동으로 바꾸면 이음을 지우고 kind:DEPOSIT, 결제는 풀림
  const moved = env.post({ token: w, action: 'update', id: dep2.id, kind: 'TRANSFER' }).transaction;
  assert.deepEqual([moved.category_id, moved.related_id], ['', 'kind:DEPOSIT']);
  assert.equal(tx(card.id).category_id, '');
  // 이은 입금은 더 가까운 다른 정산 결제에 붙지 않음
  const lunch = make(20000, '2026-12-19T12:00:00+09:00', { merchant: '점심' });
  const taxi = make(20000, '2026-12-19T12:05:00+09:00', { merchant: '택시' });
  const dep3 = make(15000, '2026-12-19T12:06:00+09:00', { kind: 'DEPOSIT' });
  env.post({ token: w, action: 'update', id: taxi.id, category_id: '정산' });
  env.post({ token: w, action: 'update', id: dep3.id, category_id: '정산', settle_with: lunch.id });
  const m = env.post({ token: rd, action: 'month' });
  assert.equal(m.days[18].out, 5000, '점심 차액 5,000원, 택시는 이은 입금이 없어 전부 빠짐');
});
