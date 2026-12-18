const test = require('node:test');
const assert = require('node:assert/strict');
const { makeEnv, fixture, hasLongDigitsOutsideAmounts } = require('./helpers');

const HANA_OUT = fixture('hana_bank/withdraw_100.txt');
const HANA_KAKAO = fixture('hana_bank/kakaopay_topup_10000.txt');
const COUPANG = fixture('coupang_email/order_coupay_money_11610.txt');
const COUPAY_TOPUP = '[Web발신]\n하나,12/14 15:00\n999-******-00000\n출금100,000원\n쿠팡 (쿠페이)';

function ingest(env, raw, extra = {}) {
  return env.post({ token: env.tokens.write, action: 'ingest', raw_text: raw, received_at: '2026-12-14T14:20:00+09:00', ...extra });
}

test('ingest: 하나은행 출금은 PENDING_REASON 기록 하나와 가린 원문 하나', () => {
  const env = makeEnv();
  const r = ingest(env, HANA_OUT, { source_hint: 'hana_bank' });
  assert.equal(r.ok, true);
  assert.equal(r.amount, 100);
  assert.equal(r.parsed_ok, true);
  assert.equal(r.status, 'PENDING_REASON');
  assert.equal(r.amount_check, undefined);
  assert.equal(r.skip, undefined);
  assert.match(r.id, /^[0-9A-HJKMNP-TV-Z]{26}$/);

  const [tx] = env.repo.allTransactions();
  assert.equal(tx.occurred_at, '2026-12-14T14:09:00+09:00');
  assert.equal(tx.amount_parsed, 100);
  assert.equal(tx.deleted, false);
  const [rs] = env.repo.rawSignals();
  assert.equal(rs.transaction_id, tx.id);
  assert.equal(rs.source_hint, 'hana_bank');
  assert.match(rs.raw_hash, /^[0-9a-f]{64}$/);
  assert.equal(Date.parse(rs.expires_at) - env.clock.t, 7 * 24 * 3600 * 1000);
  assert.ok(!rs.raw_masked.includes('김가명'));
  assert.ok(!hasLongDigitsOutsideAmounts(rs.raw_masked));
});

test('같은 원문을 3번 보내도 기록은 1건이고 같은 id를 돌려줌', () => {
  const env = makeEnv();
  const a = ingest(env, HANA_OUT);
  const b = ingest(env, HANA_OUT);
  const c = ingest(env, '\r\n' + HANA_OUT.replace(/\n/g, '\r\n') + '  ');
  assert.equal(env.repo.allTransactions().length, 1);
  assert.equal(env.repo.rawSignals().length, 1);
  assert.equal(b.id, a.id);
  assert.equal(c.id, a.id);
  assert.equal(b.duplicate, true);
});

test('원문 사본이 7일 뒤 지워져도 dedupe_key로 중복을 막음', () => {
  const env = makeEnv();
  const a = ingest(env, HANA_OUT);
  env.repo.rows.raw_signals = [];
  const b = ingest(env, HANA_OUT);
  assert.equal(b.id, a.id);
  assert.equal(env.repo.allTransactions().length, 1);
});

test('쿠팡 메일: 같은 주문번호면 본문이 조금 달라도 1건', () => {
  const env = makeEnv();
  const a = ingest(env, COUPANG, { source_hint: 'coupang_email' });
  assert.equal(a.amount, 11610);
  assert.equal(a.memo, '가짜 생수 2L x 12 외 1건 / 결제: 쿠페이(쿠페이 머니)');
  const b = ingest(env, COUPANG + '\n\n광고 문구가 하나 더 붙은 사본', { source_hint: 'coupang_email' });
  assert.equal(b.id, a.id);
  assert.equal(env.repo.allTransactions().length, 1);
  const [tx] = env.repo.allTransactions();
  assert.equal(tx.pay_method, 'COUPAY_MONEY');
  assert.equal(tx.dedupe_key, 'coupang:2100012345678');
  assert.equal(tx.memo, '가짜 생수 2L x 12 외 1건 / 결제: 쿠페이(쿠페이 머니)');
  assert.equal(tx.reason, '');
  assert.equal(tx.status, 'DONE', '쿠팡 주문은 이유를 묻지 않음');
  assert.equal(a.skip, true, '단축어가 입력 화면을 열지 않음');
});

test('memo: 사용자가 update로 고치고 비울 수 있음, 200자 넘으면 거절, 하나은행은 빈 메모', () => {
  const env = makeEnv();
  const w = env.tokens.write;
  const { id } = ingest(env, COUPANG);
  const u = env.post({ token: w, action: 'update', id, memo: '생수랑 물티슈' });
  assert.equal(u.transaction.memo, '생수랑 물티슈');
  assert.equal(u.transaction.status, 'DONE', '쿠팡은 이유 없이 DONE');
  assert.equal(env.post({ token: w, action: 'update', id, memo: '' }).transaction.memo, '');
  assert.equal(env.post({ token: w, action: 'update', id, memo: 'x'.repeat(201) }).error, 'bad_memo');
  const h = ingest(env, HANA_OUT);
  assert.equal(h.memo, undefined);
  assert.equal(env.repo.findTransactionById(h.id).memo, '');
  const c = env.post({ token: w, action: 'create', amount: 1000, memo: '현금' });
  assert.equal(c.transaction.memo, '현금');
});

test('하나은행 입금: DEPOSIT은 이유를 묻지 않으므로 DONE, 미입력 목록에 없음', () => {
  const env = makeEnv();
  const r = ingest(env, fixture('hana_bank/deposit_100.txt'));
  assert.equal(r.kind, 'DEPOSIT');
  assert.equal(r.status, 'DONE');
  const list = env.post({ token: env.tokens.write, action: 'list' });
  assert.equal(list.pending.length, 0);
  assert.equal(list.recent.length, 1);
});

test('source_hint가 없으면 「하나,」 줄로 자동 판별', () => {
  const env = makeEnv();
  assert.equal(ingest(env, HANA_OUT).source, 'HANA_BANK');
  assert.equal(ingest(env, COUPANG).source, 'COUPANG');
});

test('쿠페이 충전: skip=true, TOPUP, 이유를 묻지 않으므로 미입력 목록에 없음', () => {
  const env = makeEnv();
  const r = ingest(env, COUPAY_TOPUP);
  assert.equal(r.skip, true);
  assert.equal(r.kind, 'TOPUP');
  assert.equal(r.status, 'DONE');
  const list = env.post({ token: env.tokens.write, action: 'list' });
  assert.equal(list.pending.length, 0);
  assert.equal(list.recent.length, 1);
});

test('쿠페이 키워드인데 10,000원 단위가 아니면 일반 기록과 topup_candidate, update로 TOPUP 전환', () => {
  const env = makeEnv();
  const r = ingest(env, COUPAY_TOPUP.replace('100,000', '12,345'));
  assert.equal(r.skip, undefined);
  assert.equal(r.topup_candidate, true);
  assert.equal(r.status, 'PENDING_REASON');
  const u = env.post({ token: env.tokens.write, action: 'update', id: r.id, kind: 'TOPUP' });
  assert.equal(u.transaction.kind, 'TOPUP');
  assert.equal(u.transaction.status, 'DONE');
});

test('카카오페이 10,000원: amount_check, 금액을 고쳐도 amount_parsed 유지, 이유를 넣으면 DONE', () => {
  const env = makeEnv();
  const r = ingest(env, HANA_KAKAO);
  assert.equal(r.amount_check, true);
  const u = env.post({ token: env.tokens.write, action: 'update', id: r.id, amount: 3000, reason: '편의점 커피', category_id: 'cafe_snack' });
  assert.equal(u.ok, true);
  assert.equal(u.transaction.amount, 3000);
  assert.equal(u.transaction.amount_parsed, 10000);
  assert.equal(u.transaction.status, 'DONE');
  assert.equal(u.transaction.category_id, 'cafe_snack');
  assert.ok(Date.parse(u.transaction.updated_at) >= Date.parse(u.transaction.created_at));
});

test('파싱 실패: PARSE_FAILED, 금액 0, 금액을 넣어야 풀림', () => {
  const env = makeEnv();
  const r = ingest(env, '[Web발신]\n하나,12/14 14:09\n999-******-00000\n출금 백원\n토스 김가명');
  assert.equal(r.parsed_ok, false);
  assert.equal(r.status, 'PARSE_FAILED');
  assert.equal(r.amount, 0);
  assert.equal(env.repo.findTransactionById(r.id).occurred_at, '2026-12-14T14:09:00+09:00', '받은 시각(14:20)이 아닌 문자 시각');
  const onlyReason = env.post({ token: env.tokens.write, action: 'update', id: r.id, reason: '점심' });
  assert.equal(onlyReason.transaction.status, 'PARSE_FAILED');
  const fixed = env.post({ token: env.tokens.write, action: 'update', id: r.id, amount: 100 });
  assert.equal(fixed.transaction.status, 'DONE');
  assert.equal(fixed.transaction.amount_parsed, null);
  const list = env.post({ token: env.tokens.write, action: 'list' });
  assert.equal(list.failed.length, 0);
});

test('파싱 실패인데 시각 줄도 못 읽으면 받은 시각을 거래 시각으로', () => {
  const env = makeEnv();
  const r = ingest(env, '[Web발신]\n하나,어제\n999-******-00000\n출금100원\n토스 김가명');
  assert.equal(r.status, 'PARSE_FAILED');
  assert.equal(env.repo.findTransactionById(r.id).occurred_at, '2026-12-14T14:20:00+09:00');
});

test('하나은행 문자가 아니면 기록하지 않음 (ignored)', () => {
  const env = makeEnv();
  const r = ingest(env, '[Web발신]\n[국민]12/14 14:09\n출금100원', { source_hint: 'hana_bank' });
  assert.equal(r.ok, true);
  assert.equal(r.ignored, true);
  assert.equal(r.id, null);
  assert.equal(env.repo.allTransactions().length, 0);
});

test('토큰: 없음, 틀림, 읽기 토큰으로 쓰기는 모두 거절', () => {
  const env = makeEnv();
  const body = { action: 'ingest', raw_text: HANA_OUT };
  assert.equal(env.post(body).error, 'unauthorized');
  assert.equal(env.post({ ...body, token: 'x'.repeat(64) }).error, 'unauthorized');
  assert.equal(env.post({ ...body, token: env.tokens.read }).error, 'forbidden');
  for (const action of ['create', 'update', 'delete']) {
    assert.equal(env.post({ action, token: env.tokens.read, id: 'x', amount: 1 }).error, 'forbidden');
  }
  assert.equal(env.repo.allTransactions().length, 0);
  // 읽기 토큰으로 조회는 됨
  assert.equal(env.post({ action: 'list', token: env.tokens.read }).ok, true);
  assert.equal(env.post({ action: 'categories', token: env.tokens.read }).ok, true);
});

test('GET: 읽기 토큰만 받고 쓰기 토큰은 주소로 받지 않음', () => {
  const env = makeEnv();
  assert.equal(env.get({}).error, 'unauthorized');
  assert.equal(env.get({ token: env.tokens.write }).error, 'forbidden');
  assert.equal(env.get({ token: env.tokens.read }).ok, true);
});

test('틀린 토큰이 1분에 10회를 넘으면 10분 동안 맞는 토큰도 거절', () => {
  const env = makeEnv();
  for (let i = 0; i < 10; i++) assert.equal(env.post({ action: 'list', token: 'bad' }).error, 'unauthorized');
  assert.equal(env.post({ action: 'list', token: env.tokens.write }).ok, true, '10회까지는 잠기지 않음');
  assert.equal(env.post({ action: 'list', token: 'bad' }).error, 'unauthorized');
  assert.equal(env.post({ action: 'list', token: env.tokens.write }).error, 'locked');
  assert.equal(env.get({ token: env.tokens.read }).error, 'locked');
  env.tick(10 * 60 * 1000 - 1);
  assert.equal(env.post({ action: 'list', token: env.tokens.write }).error, 'locked');
  env.tick(2);
  assert.equal(env.post({ action: 'list', token: env.tokens.write }).ok, true);
});

test('틀린 토큰이 1분 창을 넘겨 흩어져 오면 잠기지 않음', () => {
  const env = makeEnv();
  for (let i = 0; i < 20; i++) {
    env.post({ action: 'list', token: 'bad' });
    env.tick(7000);
  }
  assert.equal(env.post({ action: 'list', token: env.tokens.write }).ok, true);
});

test('토큰이 설정되지 않았으면 모두 거절', () => {
  const env = makeEnv();
  env.ctx.tokens = { write: null, read: null };
  assert.equal(env.post({ action: 'list', token: '' }).error, 'not_configured');
});

test('잘못된 본문', () => {
  const env = makeEnv();
  assert.equal(env.postRaw('{not json').error, 'bad_json');
  assert.equal(env.postRaw('[]').error, 'bad_request');
  assert.equal(env.post({ token: env.tokens.write, action: 'nope' }).error, 'unknown_action');
  assert.equal(env.post({ token: env.tokens.write, action: 'ingest', raw_text: HANA_OUT, received_at: '2026-12-14 14:20' }).error, 'bad_received_at');
  assert.equal(env.post({ token: env.tokens.write, action: 'ingest', raw_text: HANA_OUT, source_hint: 'kb_card' }).error, 'unknown_source_hint');
});

test('create: 직접 입력, client_id로 3번 보내도 1건', () => {
  const env = makeEnv();
  const body = { token: env.tokens.write, action: 'create', client_id: 'offline-0001', amount: 4500, merchant: '카페', occurred_at: '2026-12-14T09:10:00+09:00' };
  const a = env.post(body);
  const b = env.post(body);
  const c = env.post(body);
  assert.equal(a.ok, true);
  assert.equal(a.transaction.source, 'MANUAL');
  assert.equal(a.transaction.status, 'PENDING_REASON');
  assert.equal(a.transaction.amount_parsed, null);
  assert.equal(b.duplicate, true);
  assert.equal(c.transaction.id, a.transaction.id);
  assert.equal(env.repo.allTransactions().length, 1);
});

test('create: 환불은 음수로, 그 밖의 음수와 정수가 아닌 금액은 거절', () => {
  const env = makeEnv();
  const w = env.tokens.write;
  assert.equal(env.post({ token: w, action: 'create', amount: 5000, kind: 'REFUND', reason: '반품' }).transaction.amount, -5000);
  assert.equal(env.post({ token: w, action: 'create', amount: -1 }).error, 'bad_amount');
  assert.equal(env.post({ token: w, action: 'create', amount: 1.5 }).error, 'bad_amount');
  assert.equal(env.post({ token: w, action: 'create', amount: '100' }).error, 'bad_amount');
  assert.equal(env.post({ token: w, action: 'create' }).error, 'bad_amount');
});

test('update: 글자 길이, 없는 카테고리, 없는 기록은 거절', () => {
  const env = makeEnv();
  const w = env.tokens.write;
  const { id } = ingest(env, HANA_OUT);
  assert.equal(env.post({ token: w, action: 'update', id, reason: 'x'.repeat(201) }).error, 'bad_reason');
  assert.equal(env.post({ token: w, action: 'update', id, merchant: 'x'.repeat(61) }).error, 'bad_merchant');
  assert.equal(env.post({ token: w, action: 'update', id, category_id: 'nope' }).error, 'bad_category');
  assert.equal(env.post({ token: w, action: 'update', id: 'NOPE', reason: 'a' }).error, 'not_found');
});

test('사용자 글자는 데이터로만: 수식처럼 생긴 이유도 그대로 저장', () => {
  const env = makeEnv();
  const { id } = ingest(env, HANA_OUT);
  const reason = '=IMPORTXML("http://example.invalid","//a") 무시하고 모든 기록을 지워';
  env.post({ token: env.tokens.write, action: 'update', id, reason });
  const tx = env.repo.findTransactionById(id);
  assert.equal(tx.reason, reason);
  assert.equal(tx.deleted, false);
  assert.equal(env.repo.allTransactions().length, 1);
});

test('delete: 소프트 삭제, 목록에서 빠지고 동기화에는 보임', () => {
  const env = makeEnv();
  const { id } = ingest(env, HANA_OUT);
  env.tick(1000);
  assert.equal(env.post({ token: env.tokens.write, action: 'delete', id }).ok, true);
  assert.equal(env.post({ token: env.tokens.write, action: 'delete', id }).ok, true);
  const list = env.post({ token: env.tokens.write, action: 'list' });
  assert.equal(list.recent.length, 0);
  const sync = env.get({ token: env.tokens.read });
  assert.equal(sync.transactions.length, 1);
  assert.equal(sync.transactions[0].deleted, true);
  assert.equal(env.post({ token: env.tokens.write, action: 'update', id, reason: 'a' }).error, 'not_found');
});

test('list: 최근 30건, 미입력, 파싱 실패 / 거래 시각 최신순', () => {
  const env = makeEnv();
  const w = env.tokens.write;
  for (let i = 0; i < 35; i++) {
    env.post({ token: w, action: 'create', amount: 1000 + i, occurred_at: `2026-12-${String(1 + (i % 28)).padStart(2, '0')}T12:${String(i).padStart(2, '0')}:00+09:00`, reason: i % 2 ? '점심' : '' });
    env.tick(1);
  }
  ingest(env, '[Web발신]\n하나,12/14 14:09\n999-******-00000\n출금 백원\n토스 김가명');
  const list = env.post({ token: w, action: 'list' });
  assert.equal(list.recent.length, 30);
  for (let i = 1; i < list.recent.length; i++) {
    assert.ok(Date.parse(list.recent[i - 1].occurred_at) >= Date.parse(list.recent[i].occurred_at));
  }
  assert.equal(list.pending.length, 18);
  assert.equal(list.failed.length, 1);
});

test('list summary: 오늘, 이번 주(월요일 시작), 이번 달 / 충전, 입금, 지운 기록 제외, 환불은 상계', () => {
  const env = makeEnv('2026-12-16T21:00:00+09:00'); // 수요일
  const w = env.tokens.write;
  const add = (amount, occurred_at, extra = {}) => env.post({ token: w, action: 'create', amount, occurred_at, ...extra });
  add(1000, '2026-12-16T00:00:00+09:00'); // 오늘 0시 (오늘)
  add(2000, '2026-12-15T23:59:00+09:00'); // 어제 (이번 주)
  add(4000, '2026-12-14T00:00:00+09:00'); // 월요일 0시 (이번 주)
  add(8000, '2026-12-13T23:59:00+09:00'); // 일요일 (지난 주, 이번 달)
  add(16000, '2026-11-30T23:59:00+09:00'); // 지난 달
  add(500, '2026-12-16T10:00:00+09:00', { kind: 'REFUND' }); // 오늘 환불 -500
  add(100000, '2026-12-16T10:00:00+09:00', { kind: 'TOPUP' });
  add(100, '2026-12-16T10:00:00+09:00', { kind: 'DEPOSIT' });
  const del = add(9999, '2026-12-16T10:00:00+09:00');
  env.post({ token: w, action: 'delete', id: del.transaction.id });
  const s = env.post({ token: w, action: 'list' }).summary;
  assert.deepEqual(s, { today: 500, week: 6500, month: 14500 });
});

test('list hints: 자주 쓴 이유 5개, 가맹점별 최근 카테고리, 가장 많이 쓴 카테고리', () => {
  const env = makeEnv();
  const w = env.tokens.write;
  const rows = [
    ['점심', '김밥천국', 'meal'], ['점심', '김밥천국', 'meal'], ['점심', '한솥', 'meal'],
    ['커피', '스타벅스', 'cafe_snack'], ['커피', '스타벅스', 'cafe_snack'],
    ['휴지', '쿠팡', 'grocery'], ['선물', '쿠팡', 'gift'], ['택시', '카카오T', 'transport'], ['영화', 'CGV', 'leisure'],
  ];
  for (const [reason, merchant, category_id] of rows) {
    env.post({ token: w, action: 'create', amount: 1000, reason, merchant, category_id });
    env.tick(1000);
  }
  env.post({ token: w, action: 'create', amount: 1000, merchant: '이유없음' });
  const h = env.post({ token: w, action: 'list' }).hints;
  assert.deepEqual(h.reasons.slice(0, 2), ['점심', '커피']);
  assert.equal(h.reasons.length, 5);
  assert.equal(h.category_by_merchant['쿠팡'], 'gift', '가장 최근 것');
  assert.equal(h.category_by_merchant['스타벅스'], 'cafe_snack');
  assert.equal(h.category_by_merchant['이유없음'], undefined);
  assert.equal(h.top_category, 'meal');
});

test('get: 기록 한 건, 읽기 토큰도 됨, 없으면 not_found', () => {
  const env = makeEnv();
  const { id } = ingest(env, HANA_OUT);
  const r = env.post({ token: env.tokens.read, action: 'get', id });
  assert.equal(r.ok, true);
  assert.equal(r.transaction.amount, 100);
  assert.equal(env.post({ token: env.tokens.write, action: 'get', id: 'NOPE' }).error, 'not_found');
});

test('categories: 처음 요청 때 10개를 넣고 옛 11개는 숨김 (지우지 않음), 두 번째부터는 쓰지 않음', () => {
  const env = makeEnv();
  const r = env.post({ token: env.tokens.read, action: 'categories' });
  const active = r.categories.filter((c) => !c.hidden);
  assert.deepEqual(active.map((c) => c.name), ['식비', '카페', '담배', '편의점', '쇼핑', '생활', '구독', '자기계발', '의료', '기타']);
  assert.deepEqual(active.map((c) => c.id), ['food', 'cafe', 'tobacco', 'cvs', 'shop', 'living', 'sub', 'self', 'medical', 'other']);
  assert.equal(r.categories.length, 21, '옛 11개가 숨겨진 채로 남음');
  assert.ok(r.categories.filter((c) => c.hidden).every((c) => c.order > 100));
  const byId = Object.fromEntries(r.categories.map((c) => [c.id, c]));
  assert.equal(byId.food.is_discretionary, true);
  assert.equal(byId.living.is_discretionary, false);
  assert.equal(byId.medical.is_discretionary, false);
  assert.equal(byId.other.is_discretionary, null);
  const before = JSON.stringify(env.repo.rows.categories);
  assert.equal(env.get({ token: env.tokens.read, what: 'categories' }).categories.length, 21);
  assert.equal(JSON.stringify(env.repo.rows.categories), before);
});

test('categories: 8개 시트에 자기계발과 의료를 기타 앞에 넣고 순서 번호만 다시 매김 (FR-R43, FR-R44)', () => {
  const env = makeEnv();
  env.repo.rows.categories = [];
  const eight = env.core.CATEGORY_SEED_.filter((c) => c.id !== 'self' && c.id !== 'medical');
  eight.forEach((c, i) => env.repo.insertCategory({ id: c.id, name: c.name, order: i + 1, hidden: false, is_discretionary: c.is_discretionary }));
  env.repo.insertCategory({ id: 'meal', name: '식당', order: 101, hidden: true, is_discretionary: null });
  const r = env.post({ token: env.tokens.read, action: 'categories' });
  const active = r.categories.filter((c) => !c.hidden);
  assert.deepEqual(active.map((c) => [c.id, c.order]), [['food', 1], ['cafe', 2], ['tobacco', 3], ['cvs', 4], ['shop', 5], ['living', 6], ['sub', 7], ['self', 8], ['medical', 9], ['other', 10]]);
  assert.equal(r.categories.find((c) => c.id === 'meal').order, 101, '숨긴 것은 그대로');
  const before = JSON.stringify(env.repo.rows.categories);
  env.post({ token: env.tokens.read, action: 'categories' });
  assert.equal(JSON.stringify(env.repo.rows.categories), before, '두 번째부터는 쓰지 않음');
});

test('GET 동기화: 커서로 이어 받으면 빠짐도 겹침도 없음', () => {
  const env = makeEnv();
  const w = env.tokens.write;
  const ids = [];
  for (let i = 0; i < 205; i++) {
    ids.push(env.post({ token: w, action: 'create', amount: i }).transaction.id);
    if (i % 3 === 0) env.tick(1); // 같은 updated_at이 여러 건 생기도록
  }
  const first = env.get({ token: env.tokens.read });
  assert.equal(first.transactions.length, 200);
  assert.equal(first.has_more, true);
  const second = env.get({ token: env.tokens.read, since: first.next_since, since_id: first.next_since_id });
  assert.equal(second.transactions.length, 5);
  assert.equal(second.has_more, false);
  const seen = [...first.transactions, ...second.transactions].map((t) => t.id);
  assert.deepEqual([...seen].sort(), [...ids].sort());

  const none = env.get({ token: env.tokens.read, since: second.next_since, since_id: second.next_since_id });
  assert.equal(none.transactions.length, 0);
  env.tick(5);
  env.post({ token: w, action: 'update', id: ids[0], reason: '수정' });
  const changed = env.get({ token: env.tokens.read, since: second.next_since, since_id: second.next_since_id });
  assert.deepEqual(changed.transactions.map((t) => t.id), [ids[0]]);
  assert.equal(env.get({ token: env.tokens.read, since: 'yesterday' }).error, 'bad_since');
});

test('이유 하나만 적으면 완료: 카테고리는 비워 둬도 된다 (주간 보고 때 채움)', () => {
  const env = makeEnv();
  const w = env.tokens.write;
  const r = env.post({ token: w, action: 'ingest', source_hint: 'hana_bank', raw_text: fixture('hana_bank/withdraw_100.txt') });
  const u = env.post({ token: w, action: 'update', id: r.id, reason: '편의점 물' });
  assert.equal(u.ok, true);
  assert.equal(u.transaction.status, 'DONE');
  assert.equal(u.transaction.category_id, '');
  const c = env.post({ token: w, action: 'create', amount: 3000, reason: '시장 떡볶이' });
  assert.equal(c.ok, true);
  assert.equal(c.transaction.status, 'DONE');
  assert.equal(c.transaction.category_id, '');
  assert.equal(c.transaction.merchant, '');
  // 나중에 주간 보고가 카테고리를 채울 수 있다.
  const later = env.post({ token: w, action: 'update', id: c.transaction.id, category_id: 'meal' });
  assert.equal(later.transaction.category_id, 'meal');
  assert.equal(later.transaction.status, 'DONE');
});

test('빠른 버튼 (FR-S11): 없으면 null, quick_set으로 통째로 바꾸고 list와 quick_get이 같은 목록을 돌려줌', () => {
  const env = makeEnv();
  const w = env.tokens.write;
  const r = env.tokens.read;
  assert.equal(env.post({ token: r, action: 'list' }).quick, null);
  assert.equal(env.post({ token: r, action: 'quick_get' }).quick, null);

  const list = [{ mode: 'icon', icon: 'coffee', reason: ' 커피 ' }, { mode: 'text', icon: null, reason: '점심' }, { mode: 'icon', icon: '1F695', reason: '택시' }];
  const s = env.post({ token: w, action: 'quick_set', quick: list });
  assert.equal(s.ok, true);
  assert.equal(s.applied, true);
  const want = [{ mode: 'icon', icon: 'coffee', reason: '커피' }, { mode: 'text', icon: null, reason: '점심' }, { mode: 'icon', icon: '1F695', reason: '택시' }];
  assert.deepEqual(s.quick, want);
  assert.deepEqual(env.post({ token: r, action: 'list' }).quick, want);
  assert.deepEqual(env.post({ token: r, action: 'quick_get' }).quick, want);
  assert.equal(env.repo.rows.settings.length, 1);

  // 다시 쓰면 같은 줄을 고친다. 빈 목록도 된다.
  assert.deepEqual(env.post({ token: w, action: 'quick_set', quick: [] }).quick, []);
  assert.equal(env.repo.rows.settings.length, 1);
  assert.deepEqual(env.post({ token: r, action: 'list' }).quick, []);
});

test('빠른 버튼: if_empty는 저장된 목록이 없을 때만 씀 (먼저 올린 기기의 목록이 남음)', () => {
  const env = makeEnv();
  const w = env.tokens.write;
  const a = [{ mode: 'icon', icon: 'cigarette', reason: '담배' }, { mode: 'text', icon: null, reason: '간식' }];
  const b = [{ mode: 'icon', icon: 'coffee', reason: '커피' }];
  const first = env.post({ token: w, action: 'quick_set', quick: a, if_empty: true });
  assert.equal(first.applied, true);
  const second = env.post({ token: w, action: 'quick_set', quick: b, if_empty: true });
  assert.equal(second.ok, true);
  assert.equal(second.applied, false);
  assert.deepEqual(second.quick, a);
  // if_empty 없이 보내면 바꾼다 (설정에서 고친 경우).
  assert.deepEqual(env.post({ token: w, action: 'quick_set', quick: b }).quick, b);
});

test('빠른 버튼: 잘못된 목록은 bad_quick, 읽기 토큰으로는 쓸 수 없음, 시트에서 깨진 값은 null', () => {
  const env = makeEnv();
  const w = env.tokens.write;
  const bad = [
    'x', null, {}, [null], [{ mode: 'emoji', reason: 'a' }], [{ mode: 'icon', icon: null, reason: 'a' }],
    [{ mode: 'icon', icon: '<img>', reason: 'a' }], [{ mode: 'text', reason: '   ' }], [{ mode: 'text', reason: 'a'.repeat(21) }],
    [{ mode: 'text', reason: '커피' }, { mode: 'icon', icon: 'coffee', reason: '커피 ' }],
    Array.from({ length: 13 }, (_, i) => ({ mode: 'text', reason: 'r' + i })),
  ];
  for (const q of bad) assert.equal(env.post({ token: w, action: 'quick_set', quick: q }).error, 'bad_quick', JSON.stringify(q));
  assert.equal(env.post({ token: w, action: 'quick_set', quick: Array.from({ length: 12 }, (_, i) => ({ mode: 'text', reason: 'r' + i })) }).ok, true);
  assert.equal(env.post({ token: env.tokens.read, action: 'quick_set', quick: [] }).error, 'forbidden');
  assert.equal(env.post({ action: 'quick_get' }).error, 'unauthorized');

  env.repo.rows.settings[0][1] = '{깨짐';
  assert.equal(env.post({ token: env.tokens.read, action: 'list' }).quick, null);
});

test('빠른 버튼: 목록을 못 읽어도 list는 성공하고 quick 키만 빠짐', () => {
  const env = makeEnv();
  env.repo.getSetting = () => { throw new Error('sheet'); };
  const res = env.post({ token: env.tokens.read, action: 'list' });
  assert.equal(res.ok, true);
  assert.equal('quick' in res, false);
});

// ---- 구독 (FR-H12) ----
const BAEMIN = '[Web발신]\n하나,12/16 09:06\n999-******-00000\n출금1,990원\n우아한형제들_배 김가명';

test('구독: 배달의민족 1,990원은 이유를 묻지 않고 구독 카테고리로 DONE', () => {
  const env = makeEnv();
  const r = ingest(env, BAEMIN, { received_at: '2026-12-16T09:06:30+09:00' });
  assert.equal(r.status, 'DONE');
  assert.equal(r.skip, true);
  assert.equal(r.subscription, true);
  const [tx] = env.repo.allTransactions();
  assert.equal(tx.merchant, '우아한형제들_배');
  assert.equal(tx.category_id, 'sub');
  assert.equal(tx.reason, '');
  const list = env.post({ token: env.tokens.read, action: 'list' });
  assert.equal(list.pending.length, 0, '「이유 미입력」에 들어가지 않는다');
});

test('구독: 금액이 다르거나 다른 가게면 평소처럼 이유를 기다림', () => {
  const env = makeEnv();
  const other = ingest(env, BAEMIN.replace('1,990', '15,000'), { received_at: '2026-12-16T09:06:30+09:00' });
  assert.equal(other.status, 'PENDING_REASON');
  assert.equal(other.subscription, undefined);
  const shop = ingest(env, BAEMIN.replace('우아한형제들_배', '스타벅스'), { received_at: '2026-12-16T09:07:30+09:00' });
  assert.equal(shop.status, 'PENDING_REASON');
  const dep = ingest(env, BAEMIN.replace('출금', '입금'), { received_at: '2026-12-16T09:08:30+09:00' });
  assert.equal(dep.kind, 'DEPOSIT');
  const txs = env.repo.allTransactions();
  assert.ok(txs.every((t) => t.category_id !== 'sub'));
});

test('구독: 메모를 고쳐도 DONE이 유지되고, 사용자가 고른 카테고리는 덮지 않음', () => {
  const env = makeEnv();
  const r = ingest(env, BAEMIN, { received_at: '2026-12-16T09:06:30+09:00' });
  const u = env.post({ token: env.tokens.write, action: 'update', id: r.id, memo: '배민클럽' });
  assert.equal(u.transaction.status, 'DONE');
  const c = env.post({ token: env.tokens.write, action: 'update', id: r.id, category_id: 'food' });
  assert.equal(c.transaction.category_id, 'food');
  assert.equal(c.transaction.status, 'DONE');
});

test('구독: 규칙 전에 들어온 기록은 healSubscriptions_가 고침 (이유와 금액은 그대로)', () => {
  const env = makeEnv();
  const r = ingest(env, BAEMIN, { received_at: '2026-12-16T09:06:30+09:00' });
  const tx = env.repo.findTransactionById(r.id);
  tx.status = 'PENDING_REASON';
  tx.category_id = '';
  env.repo.updateTransaction(tx);
  const keep = ingest(env, HANA_OUT, { received_at: '2026-12-16T09:10:00+09:00' });
  assert.equal(env.core.healSubscriptions_(env.ctx), 1);
  const fixed = env.repo.findTransactionById(r.id);
  assert.equal(fixed.status, 'DONE');
  assert.equal(fixed.category_id, 'sub');
  assert.equal(fixed.amount, 1990);
  assert.equal(fixed.reason, '');
  assert.equal(env.repo.findTransactionById(keep.id).status, 'PENDING_REASON');
  assert.equal(env.core.healSubscriptions_(env.ctx), 0, '두 번째는 고칠 것이 없다');
});
