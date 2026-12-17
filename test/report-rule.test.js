// 주간 보고 세 단계: 서버 규칙 보고, 보고 출처, 규칙이 틀린 가게 기억 (FR-R21~R24, 12월 16일).
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeEnv, plain } = require('./helpers');

const SUN_2125 = '2026-12-20T21:25:00+09:00';

function setup(at = SUN_2125) {
  const env = makeEnv(at);
  const w = env.tokens.write;
  const make = (amount, when, extra = {}) => env.post({ token: w, action: 'create', amount, occurred_at: when, ...extra }).transaction;
  const report = env.post({ token: w, action: 'report_token' }).token;
  const call = (action, body = {}) => env.post({ token: report, action, ...body });
  const tx = (id) => env.repo.allTransactions().find((t) => t.id === id);
  const tick = () => plain(env.core.reportFallbackTick_(env.ctx));
  return { env, w, make, report, call, tx, tick };
}

test('서버 규칙 보고: 가게 기억, 가게 이름, 이유로 묶고 모르는 것은 비워 둔다', () => {
  const { env, w, make, call, tx } = setup();
  const star = make(4500, '2026-12-15T09:00:00+09:00', { merchant: '스타벅스강남', reason: '' });
  const gs = make(3000, '2026-12-15T12:00:00+09:00', { merchant: 'GS25역삼점' });
  const cu = make(2000, '2026-12-16T12:00:00+09:00', { merchant: 'CU 선릉' });
  const cult = make(9000, '2026-12-16T13:00:00+09:00', { merchant: 'CULTURELAND' });
  const smoke = make(4500, '2026-12-16T18:00:00+09:00', { merchant: '홍길동상회', reason: '담배' });
  const mine = make(8000, '2026-12-17T12:00:00+09:00', { merchant: '김밥천국', category_id: 'living' });
  const memo = make(15000, '2026-12-18T12:00:00+09:00', { merchant: '단골집' });
  const odd = make(7000, '2026-12-18T19:00:00+09:00', { merchant: '알수없음', reason: '그거' });
  const dep = make(6000, '2026-12-19T10:00:00+09:00', { kind: 'DEPOSIT' });
  env.post({ token: w, action: 'update', id: memo.id, category_id: 'food', remember_merchant: true });
  env.post({ token: w, action: 'update', id: memo.id, category_id: '' }); // 기록은 비우고 기억만 남김
  const r = call('report_rule');
  assert.equal(r.ok, true);
  assert.equal(r.ran, true);
  assert.equal(r.report.source, 'rule');
  assert.equal(tx(star.id).category_id, 'cafe');
  assert.equal(tx(gs.id).category_id, 'cvs');
  assert.equal(tx(cu.id).category_id, 'cvs');
  assert.equal(tx(cult.id).category_id, '');
  assert.equal(tx(smoke.id).category_id, 'tobacco');
  assert.equal(tx(mine.id).category_id, 'living');
  assert.equal(tx(memo.id).category_id, 'food');
  assert.equal(tx(odd.id).category_id, '');
  assert.equal(tx(dep.id).category_id, '');
  assert.equal(r.categorized, 5);
  assert.equal(r.unknown, 2);
  assert.match(r.report.text, /서버가 숫자만/);
  assert.match(r.report.text, /53,000원/);
  const checks = r.report.check_items.join('\n');
  assert.match(checks, /CULTURELAND 9,000원: 카테고리를 정하지 못했습니다/);
  assert.match(checks, /스타벅스강남 4,500원: 이유가 비었습니다/);
  assert.match(checks, /6,000원 입금: 정산인지 확인/);
  const row = env.repo.listReports()[0];
  assert.equal(row.source, 'rule');
  assert.equal(JSON.parse(row.rule_cats)[star.id], 'cafe');
  assert.equal(JSON.parse(row.rule_cats)[mine.id], undefined);
  // 두 번째는 아무것도 안 함
  const again = call('report_rule');
  assert.deepEqual([again.ran, again.source], [false, 'rule']);
});

test('보고 출처: 규칙 < 클라우드 < PC. 낮은 출처는 높은 출처를 덮지 못함', () => {
  const { make, call } = setup();
  make(1000, '2026-12-15T09:00:00+09:00', { merchant: '스타벅스' });
  assert.equal(call('report_rule').ran, true);
  let s = call('report_save', { text: '클라우드 보고' });
  assert.equal(s.ok, true);
  assert.equal(s.replaced, 'rule');
  assert.equal(s.report.source, 'cloud');
  s = call('report_save', { text: 'PC 보고', source: 'pc' });
  assert.deepEqual([s.ok, s.replaced, s.report.source], [true, 'cloud', 'pc']);
  s = call('report_save', { text: '늦은 클라우드' });
  assert.deepEqual([s.ok, s.error, s.source], [false, 'better_report_exists', 'pc']);
  assert.equal(call('report_rule').ran, false);
  assert.equal(call('report_save', { text: 'PC 다시', source: 'pc' }).ok, true);
  assert.equal(call('report_save', { text: 'x', source: 'rule' }).error, 'bad_source');
  const g = call('report_get', { weeks: 1 });
  assert.equal(g.weeks[0].source, 'pc');
  assert.equal(g.detail.report.source, 'pc');
  assert.equal(g.detail.report.text, 'PC 다시');
});

test('예전 보고 줄(출처 칸 없음)은 클라우드로 보고, 규칙 보고가 덮지 않음', () => {
  const { env, call } = setup();
  env.repo.putReport({ week: '2026-12-14', week_end: '2026-12-20', total: 0, text: '예전 보고' });
  assert.equal(call('report_get', { weeks: 1 }).weeks[0].source, 'cloud');
  assert.deepEqual([call('report_rule').ran, call('report_rule').source], [false, 'cloud']);
});

test('PC가 다시 묶을 때: 규칙이 넣은 카테고리는 바꿀 수 있고, 다르면 가게를 기억해 다음 규칙 보고에 씀', () => {
  const { env, w, make, call, tx, tick } = setup();
  const a = make(4500, '2026-12-15T09:00:00+09:00', { merchant: '밥집카페' }); // 규칙은 카페로 봄
  const b = make(3000, '2026-12-15T12:00:00+09:00', { merchant: 'GS25' });
  const c = make(5000, '2026-12-16T12:00:00+09:00', { merchant: '이마트' }); // 사용자가 앱에서 고칠 것
  assert.equal(call('report_rule').ran, true);
  env.post({ token: w, action: 'update', id: c.id, category_id: 'shop' });
  const d = call('report_data');
  assert.equal(d.report_source, 'rule');
  assert.equal(d.transactions.find((t) => t.id === a.id).rule_cat, 'cafe');
  assert.equal(d.transactions.find((t) => t.id === c.id).rule_cat, undefined);
  const r = call('report_categorize', { items: [
    { id: a.id, category_id: 'food' }, { id: b.id, category_id: 'cvs' }, { id: c.id, category_id: 'living' }] });
  assert.deepEqual(r.results.map((x) => x.result), ['replaced_rule', 'already_set', 'already_set']);
  assert.deepEqual(r.learned, [{ merchant: '밥집카페', category_id: 'food' }]);
  assert.equal(tx(a.id).category_id, 'food');
  assert.equal(tx(c.id).category_id, 'shop');
  assert.equal(call('report_save', { text: 'PC', source: 'pc' }).replaced, 'rule');
  assert.equal(env.repo.listReports()[0].rule_cats, '');
  // 다음 주 규칙 보고는 기억을 씀
  const next = make(4500, '2026-12-22T09:00:00+09:00', { merchant: '밥집카페' });
  env.clock.t = Date.parse('2026-12-27T21:30:00+09:00');
  assert.equal(tick().ran, true);
  assert.equal(tx(next.id).category_id, 'food');
});

test('10분 확인: 일요일 21:20 전과 화~토는 하지 않고, 월요일은 지난주가 비었을 때만', () => {
  const { env, make, tick } = setup('2026-12-19T21:30:00+09:00'); // 토요일
  make(1000, '2026-12-15T09:00:00+09:00', { merchant: '스타벅스' });
  assert.equal(tick().ran, false);
  env.clock.t = Date.parse('2026-12-20T21:10:00+09:00');
  assert.equal(tick().ran, false);
  env.clock.t = Date.parse('2026-12-20T21:20:00+09:00');
  const r = tick();
  assert.deepEqual([r.ran, r.week], [true, '2026-12-14']);
  env.clock.t = Date.parse('2026-12-20T21:30:00+09:00');
  assert.equal(tick().ran, false);
  env.clock.t = Date.parse('2026-12-21T09:00:00+09:00'); // 월요일, 지난주 보고 있음
  assert.equal(tick().ran, false);
  env.clock.t = Date.parse('2026-12-29T09:00:00+09:00'); // 다음 주 월요일이 아니라 화요일
  assert.equal(tick().ran, false);
});

test('10분 확인: 일요일에 못 했으면 월요일에 지난주 빈 카테고리를 채움 (보고 줄은 만들지 않음, 2026-12-17)', () => {
  const { env, make, tx, tick } = setup('2026-12-21T00:10:00+09:00');
  const a = make(4500, '2026-12-19T09:00:00+09:00', { merchant: '메가MGC커피' });
  const b = make(3000, '2026-12-19T10:00:00+09:00', { merchant: '단골집', category_id: 'food' });
  const r = tick();
  assert.deepEqual([r.ran, r.week, r.categorized, r.unknown], [true, '2026-12-14', 1, 0]);
  assert.equal(tx(a.id).category_id, 'cafe');
  assert.equal(tx(b.id).category_id, 'food');
  assert.equal(env.repo.listReports().length, 0, '보고 줄 없음');
  assert.equal(env.repo.getSetting('rule_fill_week').value, '2026-12-14');
  env.clock.t = Date.parse('2026-12-21T00:20:00+09:00');
  assert.equal(tick().ran, false, '한 주는 한 번');
});

test('보고가 이미 있는 주도 빈 카테고리는 채우고 보고 줄은 그대로', () => {
  const { env, make, call, tx, tick } = setup('2026-12-20T21:00:00+09:00');
  const a = make(2000, '2026-12-17T07:41:00+09:00', { merchant: '메가MGC커피' });
  call('report_save', { text: 'PC 보고', source: 'pc' });
  const before = JSON.stringify(env.repo.rows.reports);
  env.clock.t = Date.parse('2026-12-20T21:20:00+09:00');
  assert.equal(tick().categorized, 1);
  assert.equal(tx(a.id).category_id, 'cafe');
  assert.equal(JSON.stringify(env.repo.rows.reports), before);
});

test('쿠팡은 첫 상품명으로 식비, 생활, 자기계발, 쇼핑 (FR-R38). 가게 기억에 넣지 않음', () => {
  const { env, w, make, tx, tick } = setup('2026-12-20T21:20:00+09:00');
  const c = (memo) => {
    const t = make(10000, '2026-12-16T12:00:00+09:00', { merchant: '쿠팡', memo });
    env.repo.updateTransaction({ ...tx(t.id), source: 'COUPANG' });
    return t.id;
  };
  const exam = c('HMAT 실전모의고사 6회분 / 결제: 쿠페이 머니');
  const water = c('가짜 생수 2L x 12 외 1건 / 결제: 카드');
  const tissue = c('3겹 화장지 30롤 / 결제: 카드');
  const desk = c('원목 책상 1200 / 결제: 카드');
  const slipper = c('갭 라인 슬리퍼 / 결제: 카드');
  const empty = c('');
  env.post({ token: w, action: 'update', id: slipper, category_id: 'other', remember_merchant: true });
  env.post({ token: w, action: 'update', id: slipper, category_id: '' });
  assert.equal(env.repo.getSetting('merchant_cat'), null, '쿠팡은 기억하지 않음');
  tick();
  assert.deepEqual([exam, water, tissue, desk, slipper, empty].map((id) => tx(id).category_id),
    ['self', 'food', 'living', 'shop', 'shop', 'shop']);
});

test('규칙 보고 글에 지난주 비교 문장이 없음 (사용자 결정 5번)', () => {
  const { make, call } = setup();
  make(4500, '2026-12-15T09:00:00+09:00', { merchant: '스타벅스' });
  const p = call('report_rule', { preview: true });
  assert.doesNotMatch(p.text, /지난주/);
  assert.match(p.text, /이번 주에 4,500원을 썼습니다/);
});

test('report_rule: 보고 토큰과 쓰기 토큰만, 앞으로 올 주는 거절', () => {
  const { env, call } = setup();
  assert.equal(env.post({ token: env.tokens.read, action: 'report_rule' }).error, 'forbidden');
  assert.equal(call('report_rule', { week: '2026-12-21' }).error, 'bad_week');
  assert.equal(env.post({ token: env.tokens.write, action: 'report_rule', week: '2026-12-07' }).ran, true);
});

test('미리 보기: Claude 보고가 있어도 규칙 보고를 계산만 하고 시트와 기록은 그대로', () => {
  const { env, make, call, tx } = setup();
  const a = make(4500, '2026-12-15T09:00:00+09:00', { merchant: '스타벅스' });
  const b = make(9000, '2026-12-16T09:00:00+09:00', { merchant: '모르는가게' });
  make(3000, '2026-12-16T12:00:00+09:00', { merchant: '김밥천국', category_id: 'food' });
  call('report_save', { text: 'PC 보고', source: 'pc' });
  const before = JSON.stringify(env.repo.rows);
  const p = call('report_rule', { preview: true });
  assert.equal(p.ok, true);
  assert.equal(p.preview, true);
  assert.equal(p.existing_source, 'pc');
  assert.deepEqual(p.picks.map((x) => [x.id, x.category_id]), [[a.id, 'cafe']]);
  assert.deepEqual(p.unknown.map((x) => x.id), [b.id]);
  assert.deepEqual(p.by_category.map((c) => [c.id, c.amount]), [['none', 9000], ['cafe', 4500], ['food', 3000]]);
  assert.equal(p.total, 16500);
  assert.match(p.text, /16,500원/);
  assert.equal(JSON.stringify(env.repo.rows), before, '시트는 그대로');
  assert.equal(tx(a.id).category_id, '');
  assert.equal(call('report_get', { weeks: 1 }).detail.report.text, 'PC 보고');
  assert.equal(call('report_rule', { preview: 'yes' }).error, 'bad_request');
});
