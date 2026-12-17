// 첫 보고 뒤 고친 것: 담배 섞인 결제 나누기, 확인 목록, 내 계좌 이동, 보고 설정 (FR-R25~R30, 12월 16일).
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeEnv, plain } = require('./helpers');

function setup(at = '2026-12-20T20:00:00+09:00') {
  const env = makeEnv(at);
  const w = env.tokens.write;
  const post = (action, body = {}) => env.post({ token: w, action, ...body });
  const make = (amount, when, extra = {}) => post('create', { amount, occurred_at: when, ...extra }).transaction;
  const get = () => post('report_get', { weeks: 1 }).detail;
  const cat = (d, id) => (d.by_category.find((c) => c.id === id) || { amount: 0 }).amount;
  return { env, post, make, get, cat };
}

test('담배 갑 수 읽기', () => {
  const core = makeEnv('2026-12-20T20:00:00+09:00').core;
  const p = (s) => core.tobaccoPacks_(s);
  assert.equal(p('라면'), 0);
  assert.equal(p(''), 0);
  assert.equal(p('담배'), 1);
  assert.equal(p('담배와 라면'), 1);
  assert.equal(p('담배 2갑'), 2);
  assert.equal(p('담배2 콜라'), 2);
  assert.equal(p('담배 두 갑이랑 물'), 2);
  assert.equal(p('라면, 담배 세갑'), 3);
});

test('담배 섞인 결제: 4,800원은 담배, 편의점에서 산 나머지는 편의점, 다른 가게는 그 기록 카테고리. 합계는 그대로', () => {
  const { make, get, cat } = setup();
  const mix = make(8500, '2026-12-15T09:00:00+09:00', { merchant: '코리아세븐', reason: '담배와 라면', category_id: 'tobacco' });
  make(4800, '2026-12-15T10:00:00+09:00', { merchant: 'CU', reason: '담배', category_id: 'cvs' });
  make(12100, '2026-12-16T10:00:00+09:00', { merchant: 'GS25', reason: '담배 2갑 콜라' });
  make(9000, '2026-12-16T11:00:00+09:00', { merchant: '마트', reason: '담배랑 장보기', category_id: 'living' });
  const d = get();
  assert.equal(d.total, 8500 + 4800 + 12100 + 9000);
  assert.equal(cat(d, 'tobacco'), 4800 + 4800 + 9600 + 4800);
  assert.equal(cat(d, 'food'), 0); // 편의점에서 산 라면은 편의점 (2026-12-17)
  assert.equal(cat(d, 'cvs'), 3700 + 2500); // 「콜라」는 낱말이 없고 미분류라 편의점
  assert.equal(cat(d, 'living'), 4200); // 낱말이 없으면 그 기록의 카테고리
  assert.equal(cat(d, 'none'), 0);
  const t = d.transactions.find((x) => x.id === mix.id);
  assert.deepEqual(plain(t.split), [{ cat: 'tobacco', amount: 4800 }, { cat: 'cvs', amount: 3700 }]);
  const pure = d.transactions.find((x) => x.amount === 4800);
  assert.equal(pure.cat, 'tobacco'); // 담뱃값과 같으면 전부 담배, 나누지 않음
  assert.equal(pure.split, undefined);
});

test('담뱃값은 설정 한 숫자. 바꾸면 나누는 금액도 바뀐다', () => {
  const { post, make, get, cat } = setup();
  make(8500, '2026-12-15T09:00:00+09:00', { merchant: '코리아세븐', reason: '담배와 라면', category_id: 'cvs' });
  assert.equal(post('list').report_settings.tobacco_price, 4800);
  let r = post('report_settings_set', { tobacco_price: 5000 });
  assert.equal(r.ok, true);
  assert.equal(r.report_settings.tobacco_price, 5000);
  assert.equal(cat(get(), 'tobacco'), 5000);
  assert.equal(cat(get(), 'cvs'), 3500);
  assert.equal(post('report_settings_set', { tobacco_price: 0 }).error, 'bad_tobacco_price');
  assert.equal(post('report_settings_set', { tobacco_price: '4800' }).error, 'bad_tobacco_price');
  assert.equal(post('report_settings_set', {}).error, 'bad_request');
  assert.equal(post('report_settings_set', { owner_name: 'x'.repeat(41) }).error, 'bad_owner_name');
});

test('확인 목록: 이유 없는 결제, 담뱃값보다 적은 결제, 남에게 간 내 계좌 이동', () => {
  const { env, post, make, get } = setup();
  const empty = make(3000, '2026-12-15T09:00:00+09:00', { merchant: 'GS25' });
  make(5000, '2026-12-15T10:00:00+09:00', { merchant: '식당', reason: '점심' });
  const cp = make(1990, '2026-12-15T11:00:00+09:00', { merchant: '쿠팡' });
  const row = { ...env.repo.allTransactions().find((t) => t.id === cp.id), source: 'COUPANG', status: 'DONE' };
  env.repo.updateTransaction(row); // 쿠팡 메일 기록은 이유가 필요 없다
  const cheap = make(4000, '2026-12-16T10:00:00+09:00', { merchant: 'CU', reason: '담배' });
  const self = make(100000, '2026-12-16T11:00:00+09:00', { merchant: '홍길동' });
  const other = make(30000, '2026-12-16T12:00:00+09:00', { merchant: '김철수' });
  const said = make(20000, '2026-12-16T13:00:00+09:00', { merchant: '이영희', reason: '모임비' });
  const dep = make(50000, '2026-12-17T10:00:00+09:00', { kind: 'DEPOSIT' });
  for (const t of [self, other, said, dep]) post('update', { id: t.id, kind: 'TRANSFER' });
  // 내 이름을 안 적었으면 이동은 확인하지 않는다
  let list = get().check_list;
  assert.deepEqual(list.map((x) => [x.id, x.why]), [[empty.id, 'reason'], [cheap.id, 'tobacco']]);
  post('report_settings_set', { owner_name: '홍길동' });
  list = get().check_list;
  assert.deepEqual(list.map((x) => [x.id, x.why]), [[empty.id, 'reason'], [cheap.id, 'tobacco'], [other.id, 'transfer']]);
  assert.equal(list[0].amount, 3000);
  assert.equal(list[0].merchant, 'GS25');
  assert.equal(list[0].occurred_at, empty.occurred_at);
  // 이유를 적으면 빠진다
  post('update', { id: empty.id, reason: '물' });
  assert.equal(get().check_list.some((x) => x.id === empty.id), false);
  // 보고 데이터에도 같은 목록과 담뱃값
  const report = post('report_token').token;
  const data = env_post(post, report);
  assert.equal(data.tobacco_price, 4800);
  assert.deepEqual(data.check_list.map((x) => x.why), ['tobacco', 'transfer']);
});

function env_post(post, report) {
  // report 토큰으로 report_data를 부른다
  return post('report_data', { token: report });
}

test('규칙 보고의 확인할 것도 같은 기준', () => {
  const { post, make } = setup('2026-12-20T21:25:00+09:00');
  make(4000, '2026-12-16T10:00:00+09:00', { merchant: 'CU', reason: '담배' });
  const other = make(30000, '2026-12-16T12:00:00+09:00', { merchant: '김철수' });
  post('update', { id: other.id, kind: 'TRANSFER' });
  post('report_settings_set', { owner_name: '홍길동' });
  const report = post('report_token').token;
  const r = post('report_rule', { token: report });
  const checks = r.report.check_items.join('\n');
  assert.match(checks, /CU 4,000원: 담뱃값보다 적어/);
  assert.match(checks, /김철수 30,000원 이동: 받는 사람이 내 이름이 아닙니다/);
});

test('내 이름 맞추기: 쉼표로 여러 이름, 공백 무시, 이름 없으면 확인 안 함', () => {
  const core = makeEnv('2026-12-20T20:00:00+09:00').core;
  assert.equal(core.isOwnName_('홍길동', ''), true);
  assert.equal(core.isOwnName_('홍길동', '홍 길동'), true);
  assert.equal(core.isOwnName_('김철수', '홍길동, 길동'), false);
  assert.equal(core.isOwnName_('길동', '홍길동'), true);
  assert.equal(core.isOwnName_('', '홍길동'), true);
});

test('담배 나머지: 편의점의 「담배와 삼각김밥 그리고 라면」은 편의점, 「담배, 커피」는 카페, 섞이면 편의점, 다른 가게 김밥은 식비 (2026-12-17)', () => {
  const { make, get, cat } = setup();
  const a = make(8500, '2026-12-15T09:00:00+09:00', { merchant: '코리아세븐동천', reason: '담배와 삼각김밥 그리고 라면', category_id: 'tobacco' });
  const b = make(6800, '2026-12-15T10:00:00+09:00', { merchant: 'CU', reason: '담배, 커피' });
  const c = make(9000, '2026-12-15T11:00:00+09:00', { merchant: 'GS25', reason: '담배, 커피, 삼각김밥' });
  const e = make(7800, '2026-12-15T12:00:00+09:00', { merchant: '김밥천국', reason: '담배랑 김밥' });
  const d = get();
  const split = (x) => plain(d.transactions.find((y) => y.id === x.id).split);
  assert.deepEqual(split(a), [{ cat: 'tobacco', amount: 4800 }, { cat: 'cvs', amount: 3700 }]);
  assert.deepEqual(split(b), [{ cat: 'tobacco', amount: 4800 }, { cat: 'cafe', amount: 2000 }]);
  assert.deepEqual(split(c), [{ cat: 'tobacco', amount: 4800 }, { cat: 'cvs', amount: 4200 }]);
  assert.deepEqual(split(e), [{ cat: 'tobacco', amount: 4800 }, { cat: 'food', amount: 3000 }]);
  assert.equal(cat(d, 'tobacco'), 4800 * 4);
  assert.equal(d.transactions.find((x) => x.id === a.id).reason, '담배와 삼각김밥 그리고 라면'); // 이유는 그대로
});
