'use strict';
// PWA의 순수 모듈(형식, 라우팅, 오프라인 큐 로직) 테스트.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const load = (f) => import(pathToFileURL(path.join(__dirname, '..', 'pwa', 'js', f)).href);

const NOW = Date.parse('2026-12-14T20:00:00+09:00');

test('금액 형식: ₩12,000', async () => {
  const { won, parseWonInput } = await load('format.js');
  assert.equal(won(12000), '₩12,000');
  assert.equal(won(100), '₩100');
  assert.equal(won(0), '₩0');
  assert.equal(won(-4500), '-₩4,500');
  assert.equal(won(1234567), '₩1,234,567');
  assert.equal(won(null), '₩–');
  assert.equal(parseWonInput('₩4,500'), 4500);
  assert.equal(parseWonInput('4500원'), 4500);
  assert.equal(parseWonInput(''), null);
  assert.equal(parseWonInput('abc'), null);
});

test('시각 형식: 한국 시각 24시간제', async () => {
  const { timeLabel, isoKst, toInputValue, fromInputValue } = await load('format.js');
  assert.equal(timeLabel('2026-12-14T14:09:00+09:00', NOW), '오늘 14:09');
  assert.equal(timeLabel('2026-12-14T00:05:00+09:00', NOW), '오늘 00:05');
  assert.equal(timeLabel('2026-12-13T23:59:00+09:00', NOW), '어제 23:59');
  assert.equal(timeLabel('2026-12-01T09:00:00+09:00', NOW), '12/1 09:00');
  assert.equal(timeLabel('2025-12-31T21:00:00+09:00', NOW), '2025/12/31 21:00');
  // UTC로 적힌 시각도 한국 시각으로 보인다.
  assert.equal(timeLabel('2026-12-14T05:09:00Z', NOW), '오늘 14:09');
  assert.equal(isoKst(NOW), '2026-12-14T20:00:00+09:00');
  assert.equal(toInputValue(NOW), '2026-12-14T20:00');
  assert.equal(fromInputValue('2026-12-14T20:00'), '2026-12-14T20:00:00+09:00');
  assert.equal(fromInputValue('bad'), null);
});

test('주소 형식: 단축어가 여는 #/r/<id>', async () => {
  const { parseRoute } = await load('logic.js');
  assert.deepEqual(parseRoute(''), { name: 'home' });
  assert.deepEqual(parseRoute('#/'), { name: 'home' });
  assert.deepEqual(parseRoute('#/r/01KCE3ABCDEFGHJKMNPQRSTVWX'), { name: 'record', id: '01KCE3ABCDEFGHJKMNPQRSTVWX', chain: false });
  assert.deepEqual(parseRoute('#/r/01KCE3ABCDEFGHJKMNPQRSTVWX?chain=1'), { name: 'record', id: '01KCE3ABCDEFGHJKMNPQRSTVWX', chain: true });
  // 보고 화면에서 연 기록 (FR-R27): 보고 주소만 돌아갈 곳으로 받는다
  const id = '01KCE3ABCDEFGHJKMNPQRSTVWX';
  assert.equal(parseRoute(`#/r/${id}?back=${encodeURIComponent('/report/2026-12-14')}`).back, '#/report/2026-12-14');
  assert.equal(parseRoute(`#/r/${id}?back=%2Freport%2F2026-12-14%2Fin`).back, '#/report/2026-12-14/in');
  assert.equal(parseRoute(`#/r/${id}?back=/report`).back, '#/report');
  assert.equal(parseRoute(`#/r/${id}?back=https://evil.example`).back, undefined);
  assert.equal(parseRoute(`#/r/${id}?back=/settings`).back, undefined);
  assert.deepEqual(parseRoute('#/report/2026-12-14/in'), { name: 'report', week: '2026-12-14', cat: 'in' });
  assert.deepEqual(parseRoute('#/r/01KCE3ABCDEFGHJKMNPQRSTVWX?push=1'), { name: 'record', id: '01KCE3ABCDEFGHJKMNPQRSTVWX', chain: false, push: true });
  assert.deepEqual(parseRoute('#/r/01KCE3ABCDEFGHJKMNPQRSTVWX?push=2'), { name: 'record', id: '01KCE3ABCDEFGHJKMNPQRSTVWX', chain: false });
  assert.deepEqual(parseRoute('#/new'), { name: 'new' });
  // 원문을 주소에 실어 보내는 방식은 없다 (사용자 결정 2026-12-14).
  assert.deepEqual(parseRoute('#/new?raw=' + encodeURIComponent('[Web발신]\n하나,12/14')), { name: 'new' });
  assert.deepEqual(parseRoute('#/settings'), { name: 'settings' });
  // 이상한 id는 홈으로 (스크립트 조각이나 경로 문자가 그대로 쓰이지 않게).
  assert.deepEqual(parseRoute('#/r/<img src=x>'), { name: 'home' });
  assert.deepEqual(parseRoute('#/r/../../x'), { name: 'home' });
});

test('카카오페이 10,000원은 금액 확인, 파싱 실패는 금액 입력', async () => {
  const { needsAmountCheck, needsAmount } = await load('logic.js');
  const kp = { source: 'KAKAOPAY', kind: 'PAYMENT', amount: 10000, amount_parsed: 10000, status: 'PENDING_REASON' };
  assert.equal(needsAmountCheck(kp), true);
  assert.equal(needsAmountCheck({ ...kp, amount_parsed: 9000 }), false);
  assert.equal(needsAmountCheck({ ...kp, source: 'HANA_BANK' }), false);
  assert.equal(needsAmountCheck({ ...kp, status: 'DONE' }), false);
  assert.equal(needsAmount({ status: 'PARSE_FAILED' }), true);
  assert.equal(needsAmount({ status: 'PENDING_REASON' }), false);
});

test('쿠팡 쿠페이 출금은 충전 건너뛰기 버튼 대상', async () => {
  const { isTopupCandidate } = await load('logic.js');
  const base = { source: 'HANA_BANK', kind: 'PAYMENT', status: 'PENDING_REASON' };
  assert.equal(isTopupCandidate({ ...base, merchant: '쿠팡(쿠페이)' }), true);
  assert.equal(isTopupCandidate({ ...base, merchant: '쿠 페이' }), true);
  assert.equal(isTopupCandidate({ ...base, merchant: '토스 김가명' }), false);
  assert.equal(isTopupCandidate({ ...base, source: 'COUPANG', merchant: '쿠팡' }), false);
});

function sampleList() {
  return {
    recent: [
      { id: 'B', occurred_at: '2026-12-14T14:12:00+09:00', amount: 5000, kind: 'PAYMENT', source: 'HANA_BANK', reason: '', status: 'PENDING_REASON' },
      { id: 'A', occurred_at: '2026-12-14T14:09:00+09:00', amount: 100, kind: 'PAYMENT', source: 'HANA_BANK', reason: '', status: 'PENDING_REASON' },
      { id: 'F', occurred_at: '2026-12-14T13:00:00+09:00', amount: 0, kind: 'PAYMENT', source: 'HANA_BANK', reason: '', status: 'PARSE_FAILED' },
    ],
    pending: [
      { id: 'B', occurred_at: '2026-12-14T14:12:00+09:00', amount: 5000, kind: 'PAYMENT', reason: '', status: 'PENDING_REASON' },
      { id: 'A', occurred_at: '2026-12-14T14:09:00+09:00', amount: 100, kind: 'PAYMENT', reason: '', status: 'PENDING_REASON' },
    ],
    failed: [{ id: 'F', occurred_at: '2026-12-14T13:00:00+09:00', amount: 0, kind: 'PAYMENT', reason: '', status: 'PARSE_FAILED' }],
    summary: { today: 5100, week: 5100, month: 5100 },
  };
}

test('미입력 건은 오래된 것부터', async () => {
  const { nextPendingId } = await load('logic.js');
  const l = sampleList();
  assert.equal(nextPendingId(l, null), 'A');
  assert.equal(nextPendingId(l, 'A'), 'B');
  assert.equal(nextPendingId({ pending: [] }, null), null);
});

test('전송 대기 작업이 목록에 바로 보인다 (오프라인 저장)', async () => {
  const { applyQueue } = await load('logic.js');
  const ops = [
    { action: 'update', body: { id: 'A', reason: '송금 테스트', category_id: 'etc' } },
    { action: 'update', body: { id: 'F', amount: 3000, reason: '' } },
    { action: 'delete', body: { id: 'B' } },
    { action: 'create', body: { client_id: 'm1-abc', amount: 4500, reason: '', merchant: '시장', occurred_at: '2026-12-14T15:00:00+09:00' } },
  ];
  const v = applyQueue(sampleList(), ops, '2026-12-14T20:00:00+09:00');
  const a = v.recent.find((t) => t.id === 'A');
  assert.equal(a.reason, '송금 테스트');
  assert.equal(a.status, 'DONE');
  assert.equal(a._queued, true);
  assert.equal(v.failed.length, 0, '금액을 넣으면 파싱 실패에서 빠진다');
  assert.equal(v.recent.find((t) => t.id === 'F').status, 'PENDING_REASON');
  assert.equal(v.recent.some((t) => t.id === 'B'), false);
  assert.deepEqual(v.pending.map((t) => t.id).sort(), ['F', 'local:m1-abc']);
  assert.equal(v.recent[0].id, 'local:m1-abc', '새 기록이 시각 순서대로 들어간다');
  // 원래 목록은 그대로다.
  assert.equal(sampleList().recent.length, 3);
});

test('큐 전송: 성공은 지우고, 다시 보낼 오류에서 멈추고, 잘못된 요청은 버린다', async () => {
  const { flushQueue } = await load('logic.js');
  const mk = (ops) => {
    const q = ops.map((o, i) => ({ qid: i + 1, ...o }));
    return { q, store: { all: async () => q.slice(), remove: async (id) => { const i = q.findIndex((o) => o.qid === id); if (i >= 0) q.splice(i, 1); } } };
  };
  const err = (code) => Object.assign(new Error(code), { code });

  let s = mk([{ action: 'update', body: { id: '1' } }, { action: 'update', body: { id: '2' } }, { action: 'update', body: { id: '3' } }]);
  let calls = [];
  let r = await flushQueue(s.store, async (a, b) => { calls.push(b.id); if (b.id === '2') throw err('network'); return { ok: true }; });
  assert.deepEqual(calls, ['1', '2']);
  assert.equal(r.sent, 1);
  assert.equal(r.stopped, 'network');
  assert.deepEqual(s.q.map((o) => o.body.id), ['2', '3'], '보내지 못한 것은 순서대로 남는다');

  s = mk([{ action: 'update', body: { id: '1' } }, { action: 'update', body: { id: '2' } }]);
  r = await flushQueue(s.store, async (a, b) => { if (b.id === '1') throw err('not_found'); return { ok: true }; });
  assert.equal(r.sent, 1);
  assert.equal(r.dropped.length, 1);
  assert.equal(r.dropped[0].code, 'not_found');
  assert.equal(s.q.length, 0);

  for (const code of ['unauthorized', 'locked', 'busy', 'internal', 'not_configured']) {
    s = mk([{ action: 'create', body: { id: 'x' } }]);
    r = await flushQueue(s.store, async () => { throw err(code); });
    assert.equal(r.stopped, code);
    assert.equal(s.q.length, 1, `${code}: 큐에 남는다`);
  }
});

test('같은 client_id를 두 번 보내도 서버에는 한 건 (재전송 안전)', async () => {
  const { newClientId } = await load('logic.js');
  const { makeEnv } = require('./helpers');
  const env = makeEnv('2026-12-14T20:00:00+09:00');
  const id = newClientId(NOW, 'a1b2c3d4e5f6');
  assert.match(id, /^[A-Za-z0-9_-]{8,64}$/);
  const body = { client_id: id, amount: 4500, reason: '떡', occurred_at: '2026-12-14T15:00:00+09:00' };
  const one = env.post({ action: 'create', token: env.tokens.write, ...body });
  const two = env.post({ action: 'create', token: env.tokens.write, ...body });
  assert.equal(one.ok, true);
  assert.equal(two.duplicate, true);
  assert.equal(one.transaction.id, two.transaction.id);
});

test('화면 코드는 서버 글자를 HTML로 넣지 않는다', async () => {
  const fs = require('node:fs');
  const dir = path.join(__dirname, '..', 'pwa', 'js');
  for (const f of fs.readdirSync(dir)) {
    const src = fs.readFileSync(path.join(dir, f), 'utf8');
    assert.doesNotMatch(src, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function/, f);
  }
});

test('쓰기 토큰은 주소에 넣지 않는다', async () => {
  const fs = require('node:fs');
  const src = fs.readFileSync(path.join(__dirname, '..', 'pwa', 'js', 'api.js'), 'utf8');
  assert.match(src, /method: 'POST'/);
  assert.doesNotMatch(src, /[?&]token=/);
});

test('첫 로드 JS 100KB 이하 (app.js가 처음 불러오는 파일만, 보고 화면은 나중에)', async () => {
  const fs = require('node:fs');
  const dir = path.join(__dirname, '..', 'pwa', 'js');
  const seen = new Set();
  const walk = (f) => {
    if (seen.has(f)) return;
    seen.add(f);
    const src = fs.readFileSync(path.join(dir, f), 'utf8');
    for (const m of src.matchAll(/^import\s[^;]*?from\s+'\.\/([a-z_]+\.js)';/gms)) walk(m[1]);
  };
  walk('app.js');
  assert.ok(seen.has('logic.js') && seen.has('api.js'), [...seen].join());
  assert.ok(!seen.has('report.js'), '보고 화면은 첫 로드에 넣지 않는다');
  const total = [...seen].reduce((s, f) => s + fs.statSync(path.join(dir, f)).size, 0);
  assert.ok(total <= 100 * 1024, `${total} bytes`);
});

test('manifest: 이름, standalone, 180px 이상 아이콘', () => {
  const fs = require('node:fs');
  const m = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'pwa', 'manifest.webmanifest'), 'utf8'));
  assert.equal(m.name, '가계부');
  assert.equal(m.display, 'standalone');
  assert.ok(m.icons.some((i) => parseInt(i.sizes, 10) >= 180));
  for (const i of m.icons) assert.ok(fs.existsSync(path.join(__dirname, '..', 'pwa', i.src)), i.src);
});

test('카테고리 이름: 가운뎃점 없음, 화면 기본값이 시트 초기값과 같다', () => {
  const fs = require('node:fs');
  const { loadCore, plain } = require('./helpers');
  const seed = plain(loadCore().categorySeedRows_()).map((c) => [c.id, c.name]);
  for (const [, name] of seed) assert.doesNotMatch(name, /·/, name);
  const src = fs.readFileSync(path.join(__dirname, '..', 'pwa', 'js', 'app.js'), 'utf8');
  const block = /const DEFAULT_CATS = \[([\s\S]*?)\]\.map/.exec(src)[1];
  const pwa = [...block.matchAll(/\['([a-z_]+)', '([^']+)'\]/g)].map((m) => [m[1], m[2]]);
  assert.deepEqual(pwa, seed);
});

test('빠른 버튼 기본값은 담배, 커피 그림 버튼 (FR-L11)', async () => {
  const { DEFAULT_QUICK, normalizeQuick } = await load('logic.js');
  assert.deepEqual(DEFAULT_QUICK.map((q) => [q.mode, q.icon, q.reason]), [['icon', 'cigarette', '담배'], ['icon', 'coffee', '커피']]);
  // 저장된 게 없거나 깨졌으면 기본값
  for (const raw of [null, undefined, 'x', 3, {}]) assert.deepEqual(normalizeQuick(raw), DEFAULT_QUICK);
  // 기본값을 돌려줄 때 복사본이라 고쳐도 기본값이 안 바뀐다
  normalizeQuick(null)[0].reason = '바뀜';
  assert.equal(DEFAULT_QUICK[0].reason, '담배');
});

test('빠른 버튼 목록 정리: 빈 목록 유지, 모르는 그림은 글자, 빈 이유와 같은 이유는 뺀다', async () => {
  const { normalizeQuick, QUICK_MAX, QUICK_REASON_MAX } = await load('logic.js');
  assert.deepEqual(normalizeQuick([]), []);
  assert.deepEqual(normalizeQuick([
    { mode: 'icon', icon: '1F695', reason: ' 택시 ' },
    { mode: 'icon', icon: 'nope', reason: '점심' },
    { mode: 'icon', reason: '간식' },
    { mode: 'text', icon: '1F35A', reason: '밥' },
    { mode: 'icon', icon: '1F695', reason: '택시' },
    { mode: 'text', reason: '   ' },
    null, 'x',
  ]), [
    { mode: 'icon', icon: '1F695', reason: '택시' },
    { mode: 'text', icon: null, reason: '점심' },
    { mode: 'text', icon: null, reason: '간식' },
    { mode: 'text', icon: '1F35A', reason: '밥' },
  ]);
  assert.equal(normalizeQuick([{ mode: 'text', reason: 'ㄱ'.repeat(50) }])[0].reason.length, QUICK_REASON_MAX);
  const many = Array.from({ length: 30 }, (_, i) => ({ mode: 'text', reason: `이유${i}` }));
  assert.equal(normalizeQuick(many).length, QUICK_MAX);
});

test('빠른 버튼 순서 바꾸기', async () => {
  const { moveItem } = await load('logic.js');
  assert.deepEqual(moveItem(['a', 'b', 'c', 'd'], 0, 2), ['b', 'c', 'a', 'd']);
  assert.deepEqual(moveItem(['a', 'b', 'c', 'd'], 3, 0), ['d', 'a', 'b', 'c']);
  assert.deepEqual(moveItem(['a', 'b'], 1, 9), ['a', 'b']);
  assert.deepEqual(moveItem(['a', 'b'], 5, 0), ['a', 'b']);
  const src = ['a', 'b'];
  moveItem(src, 0, 1);
  assert.deepEqual(src, ['a', 'b']);
});

test('빠른 버튼 그림: 파일이 있고, 서비스 워커가 저장하고, 토스페이스 라이선스가 같이 있다', async () => {
  const fs = require('node:fs');
  const { QUICK_ICONS } = await load('logic.js');
  const root = path.join(__dirname, '..', 'pwa');
  const sw = fs.readFileSync(path.join(root, 'sw.js'), 'utf8');
  assert.equal(new Set(QUICK_ICONS.map((i) => i.id)).size, QUICK_ICONS.length);
  for (const ic of QUICK_ICONS) {
    assert.ok(fs.existsSync(path.join(root, 'img', 'emoji', ic.file)), ic.file);
    assert.ok(sw.includes(`'./img/emoji/${ic.file}'`), `sw.js에 ${ic.file}`);
    assert.ok(ic.name && ic.group, ic.id);
  }
  assert.match(fs.readFileSync(path.join(root, 'img', 'emoji', 'toss', 'LICENSE.txt'), 'utf8'), /토스페이스 라이선스 전문/);
});

test('쿠팡 주문은 이유 없이 DONE (사용자 결정 2026-12-14)', async () => {
  const { statusAfterEdit } = await load('logic.js');
  assert.equal(statusAfterEdit({ source: 'COUPANG', kind: 'PAYMENT', reason: '', status: 'PENDING_REASON' }, false), 'DONE');
  assert.equal(statusAfterEdit({ source: 'HANA_BANK', kind: 'PAYMENT', reason: '', status: 'PENDING_REASON' }, false), 'PENDING_REASON');
});

test('머니그라피 글꼴 파일은 저장소에 두지 않는다 (재배포 금지)', () => {
  const fs = require('node:fs');
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [e.name]));
  const names = walk(path.join(__dirname, '..', 'pwa'));
  assert.ok(!names.some((n) => /moneygraphy/i.test(n)), names.filter((n) => /moneygraphy/i.test(n)).join());
  const css = fs.readFileSync(path.join(__dirname, '..', 'pwa', 'app.css'), 'utf8');
  assert.doesNotMatch(css, /url\([^)]*moneygraphy/i);
});

test('메모 표시: 쿠팡 메모 끝의 결제수단은 빼고 상품명만', async () => {
  const { memoText } = await load('format.js');
  assert.equal(memoText('갭 라인 슬리퍼, 블랙, 280 / 결제: 쿠페이(쿠페이 머니)'), '갭 라인 슬리퍼, 블랙, 280');
  assert.equal(memoText('휴지 외 2건 / 결제: 카드 + 쿠페이(쿠페이 머니)'), '휴지 외 2건');
  assert.equal(memoText('결제: 쿠페이(쿠페이 머니)'), '');
  assert.equal(memoText('그냥 메모 / 반반'), '그냥 메모 / 반반');
  assert.equal(memoText(''), '');
  assert.equal(memoText(undefined), '');
});

test('빠른 버튼 시트 맞추기 (FR-S11): 예전 서버와 못 보낸 변경은 사본 유지, 서버가 비면 저장한 기기만 올림', async () => {
  const { quickSyncPlan, sameQuick } = await load('logic.js');
  const list = [{ mode: 'text', icon: null, reason: '점심' }];
  assert.equal(quickSyncPlan(undefined, { dirty: false, hasLocal: true }), 'keep');
  assert.equal(quickSyncPlan(list, { dirty: true, hasLocal: true }), 'keep');
  assert.equal(quickSyncPlan(null, { dirty: true, hasLocal: true }), 'keep');
  assert.equal(quickSyncPlan(null, { dirty: false, hasLocal: true }), 'migrate');
  assert.equal(quickSyncPlan(null, { dirty: false, hasLocal: false }), 'keep');
  assert.equal(quickSyncPlan(list, { dirty: false, hasLocal: false }), 'adopt');
  assert.equal(quickSyncPlan([], { dirty: false, hasLocal: true }), 'adopt');
  assert.equal(sameQuick(list, [{ mode: 'text', reason: ' 점심 ' }]), true);
  assert.equal(sameQuick(list, []), false);
});

test('서버의 빠른 버튼 검사와 앱의 검사가 같은 목록을 받아들임', async () => {
  const { makeEnv } = require('./helpers');
  const { QUICK_ICONS, QUICK_MAX, normalizeQuick } = await load('logic.js');
  const env = makeEnv();
  const all = QUICK_ICONS.slice(0, QUICK_MAX).map((ic) => ({ mode: 'icon', icon: ic.id, reason: ic.name }));
  const res = env.post({ token: env.tokens.write, action: 'quick_set', quick: normalizeQuick(all) });
  assert.equal(res.ok, true);
  assert.deepEqual(normalizeQuick(res.quick), normalizeQuick(all));
});

test('주간 보고 주소: #/report, #/report/<월요일>, #/report/<월요일>/<카테고리>', async () => {
  const { parseRoute } = await load('logic.js');
  assert.deepEqual(parseRoute('#/report'), { name: 'report', week: null, cat: null });
  assert.deepEqual(parseRoute('#/report/2026-12-14'), { name: 'report', week: '2026-12-14', cat: null });
  assert.deepEqual(parseRoute('#/report/2026-12-14/food'), { name: 'report', week: '2026-12-14', cat: 'food' });
  assert.deepEqual(parseRoute('#/report/2026-12-14/none'), { name: 'report', week: '2026-12-14', cat: 'none' });
  assert.deepEqual(parseRoute('#/report/x/<b>'), { name: 'home' });
});

test('보고 막대: 가장 큰 값이 100, 0과 음수는 0, 작은 값도 최소 2', async () => {
  const { barPercents, weekLabel, shortDay } = await load('logic.js');
  assert.deepEqual(barPercents([12000, 4500, 3000, 0, -500, 10]), [100, 38, 25, 0, 0, 2]);
  assert.deepEqual(barPercents([0, 0]), [0, 0]);
  assert.deepEqual(barPercents([]), []);
  assert.equal(shortDay('2026-12-07'), '12/7');
  assert.equal(weekLabel({ week: '2026-12-14', week_end: '2026-12-20' }), '12/14 ~ 12/20');
});

test('정산과 내 계좌 이동: 정산은 입금과 결제의 「정산」 (FR-R45), 이동은 이유 없이 DONE, 되돌리면 적어 둔 종류', async () => {
  const { isSettled, serverHas, transferUndoKind, isIncoming, statusAfterEdit, applyQueue } = await load('logic.js');
  assert.equal(isSettled({ kind: 'DEPOSIT', category_id: '정산' }), true);
  assert.equal(isSettled({ kind: 'PAYMENT', category_id: '정산' }), true);
  assert.equal(isSettled({ kind: 'REFUND', category_id: '정산' }), false);
  assert.equal(statusAfterEdit({ kind: 'PAYMENT', source: 'HANA_BANK', category_id: '정산', reason: '' }), 'DONE');
  assert.equal(isSettled({ kind: 'DEPOSIT', category_id: '' }), false);
  assert.equal(serverHas({ features: ['report', 'settle'] }, 'settle'), true);
  assert.equal(serverHas({}, 'report'), false, '예전 서버');
  assert.equal(serverHas(null, 'report'), false);
  assert.equal(transferUndoKind({ related_id: 'kind:DEPOSIT' }), 'DEPOSIT');
  assert.equal(transferUndoKind({ related_id: '' }), 'PAYMENT');
  assert.equal(transferUndoKind({ related_id: 'kind:EVIL' }), 'PAYMENT');
  assert.equal(isIncoming({ kind: 'DEPOSIT' }), true);
  assert.equal(isIncoming({ kind: 'TRANSFER', related_id: 'kind:DEPOSIT' }), true);
  assert.equal(isIncoming({ kind: 'TRANSFER', related_id: 'kind:PAYMENT' }), false);
  assert.equal(isIncoming({ kind: 'TRANSFER', related_id: '' }), false);
  assert.equal(isIncoming({ kind: 'PAYMENT' }), false);
  assert.equal(statusAfterEdit({ kind: 'TRANSFER', reason: '', source: 'HANA_BANK', status: 'PENDING_REASON' }, false), 'DONE');
  const list = {
    recent: [{ id: 'A', kind: 'PAYMENT', source: 'HANA_BANK', status: 'PENDING_REASON', reason: '', occurred_at: '2026-12-14T10:00:00+09:00' }],
    pending: [{ id: 'A', kind: 'PAYMENT', source: 'HANA_BANK', status: 'PENDING_REASON', reason: '', occurred_at: '2026-12-14T10:00:00+09:00' }],
    failed: [],
  };
  const v = applyQueue(list, [{ action: 'update', body: { id: 'A', kind: 'TRANSFER' } }], '2026-12-14T11:00:00+09:00');
  assert.equal(v.recent[0].kind, 'TRANSFER');
  assert.equal(v.pending.length, 0, '이동으로 바꾸면 이유 비어 있음에서 빠짐');
});

test('보고 화면 파일이 서비스 워커 버전과 함께 올라감', () => {
  const fs = require('node:fs');
  const root = path.join(__dirname, '..', 'pwa');
  const sw = fs.readFileSync(path.join(root, 'sw.js'), 'utf8');
  assert.match(sw, /const VERSION = 'v58';/);
  const rep = fs.readFileSync(path.join(root, 'js', 'report.js'), 'utf8');
  assert.ok(rep.includes('export async function renderReport'), '분석 화면 (FR-R31)');
  assert.ok(sw.includes("'./js/report.js'"), '보고 화면 파일도 오프라인 저장');
  // pwa/js의 모든 파일이 서비스 워커 목록에 있다
  for (const f of fs.readdirSync(path.join(root, 'js'))) assert.ok(sw.includes(`'./js/${f}'`), f);
  assert.ok(sw.includes("'./js/record.js'"), '기록 화면 파일도 오프라인 저장 (알림으로 열 때 기다리지 않게)');
  for (const f of ['app.js', 'report.js', 'record.js', 'search.js']) {
    assert.ok(!/innerHTML/.test(fs.readFileSync(path.join(root, 'js', f), 'utf8')), `${f}: 서버 글자는 textContent로만`);
  }
});

test('푸시: 서비스 워커가 알림을 띄우고 앱 주소만 연다, 공개키 변환', async () => {
  const fs = require('node:fs');
  const root = path.join(__dirname, '..', 'pwa');
  const sw = fs.readFileSync(path.join(root, 'sw.js'), 'utf8');
  assert.ok(sw.includes("addEventListener('push'"));
  assert.ok(sw.includes("addEventListener('notificationclick'"));
  assert.ok(sw.includes("'./js/push.js'"));
  assert.ok(sw.includes("action: 'push_note'"));
  assert.ok(sw.includes("text: '작성이 필요한 지출이 있습니다.'"), '문구를 못 받아도 띄운다');
  // safeUrl 정규식을 꺼내 시험
  const re = new RegExp(/function safeUrl\(u\) \{\n\s+return typeof u === 'string' && (\/.+\/)\.test/.exec(sw)[1].slice(1, -1));
  assert.ok(re.test('#/r/01KCE3ABCDEFGHJKMNPQRSTVWX?push=1'));
  assert.ok(re.test('#/report'));
  assert.ok(!re.test('https://evil.example.com/'));
  assert.ok(!re.test('#/r/<img>'));
  assert.ok(!re.test('javascript:alert(1)'));
  globalThis.atob = globalThis.atob || ((s) => Buffer.from(s, 'base64').toString('binary'));
  const { b64urlToBytes } = await load('push.js');
  const bytes = require('node:crypto').randomBytes(65);
  assert.deepEqual(Buffer.from(b64urlToBytes(bytes.toString('base64url'))), bytes);
});

test('알림을 눌러 남긴 주소: 1분 안의 안전한 주소만, 읽으면 지움', async () => {
  const store = new Map();
  const cache = {
    async match(k) { if (!store.has(k)) return undefined; const v = store.get(k); return { json: async () => JSON.parse(v) }; },
    async delete(k) { return store.delete(k); },
  };
  globalThis.window = globalThis.window || globalThis;
  globalThis.caches = { open: async () => cache };
  const { takePendingOpen } = await load('push.js');
  const now = Date.now();
  assert.equal(await takePendingOpen(now), null);
  store.set('./__gb_open__', JSON.stringify({ url: '#/r/AB12?push=1', at: now - 3000 }));
  assert.equal(await takePendingOpen(now), '#/r/AB12?push=1');
  assert.equal(await takePendingOpen(now), null, '한 번 읽으면 지워진다');
  store.set('./__gb_open__', JSON.stringify({ url: '#/r/AB12?push=1', at: now - 120000 }));
  assert.equal(await takePendingOpen(now), null, '오래된 것은 무시');
  store.set('./__gb_open__', JSON.stringify({ url: 'https://evil.test/', at: now }));
  assert.equal(await takePendingOpen(now), null, '앱 밖 주소는 무시');
  delete globalThis.caches;
});

test('알림에 담겨 온 기록 사본: 같은 id일 때만 준다', async () => {
  const store = new Map();
  globalThis.window = globalThis.window || globalThis;
  globalThis.caches = { open: async () => ({ async match(k) { return store.has(k) ? { json: async () => JSON.parse(store.get(k)) } : undefined; } }) };
  const { readPushTx } = await load('push.js');
  assert.equal(await readPushTx('AB12'), null);
  store.set('./__gb_tx__/AB12', JSON.stringify({ id: 'AB12', kind: 'PAYMENT', amount: -4500 }));
  assert.equal((await readPushTx('AB12')).amount, -4500);
  store.set('./__gb_tx__/CD34', JSON.stringify({ id: 'XX', kind: 'PAYMENT' }));
  assert.equal(await readPushTx('CD34'), null);
  delete globalThis.caches;
});

test('기록 화면: 결제 알림으로 열면 서버(get)보다 알림 사본을 먼저 쓴다 (NFR-R01)', () => {
  const src = require('node:fs').readFileSync(path.join(__dirname, '..', 'pwa', 'js', 'record.js'), 'utf8');
  const body = src.slice(src.indexOf('export async function renderRecord'));
  assert.ok(body.indexOf('readPushTx(route.id)') > 0);
  assert.ok(body.indexOf('readPushTx(route.id)') < body.indexOf("call('get'"));
});

test('서버 호출: 15초까지 기다리고, 읽기만 한 번 더 부른다', async () => {
  const store = new Map([['gb.api_url', 'https://example.test/exec'], ['gb.write_token', 't']]);
  globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
  const sent = [];
  let plan = [];
  globalThis.fetch = async (url, init) => {
    sent.push(JSON.parse(init.body).action);
    const step = plan.shift();
    if (step === 'fail') throw new TypeError('Load failed');
    if (step === 'hang') {
      return new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted'))));
    }
    return { json: async () => ({ ok: true, step }) };
  };
  const { call, DEFAULT_TIMEOUT_MS, READ_ACTIONS } = await load('api.js');
  assert.equal(DEFAULT_TIMEOUT_MS, 15000);
  for (const a of ['update', 'create', 'delete', 'quick_set', 'push_test', 'push_subscribe', 'report_token']) {
    assert.ok(!READ_ACTIONS.has(a), `${a}는 쓰기라 다시 부르지 않음`);
  }

  plan = ['fail', 'second'];
  assert.equal((await call('list', {}, 15000, { retryDelayMs: 0 })).step, 'second', '목록은 한 번 실패해도 받아 온다');
  assert.deepEqual(sent, ['list', 'list']);

  sent.length = 0;
  plan = ['fail', 'fail'];
  await assert.rejects(call('list', {}, 15000, { retryDelayMs: 0 }), (e) => e.code === 'network');
  assert.equal(sent.length, 2, '두 번까지만');

  sent.length = 0;
  plan = ['fail', 'second'];
  await assert.rejects(call('update', { id: 'x', reason: 'r' }), (e) => e.code === 'network');
  assert.deepEqual(sent, ['update'], '쓰기는 큐가 다시 보내므로 여기서 다시 부르지 않는다');

  sent.length = 0;
  plan = ['hang', 'second'];
  assert.equal((await call('get', { id: 'x' }, 20, { retryDelayMs: 0 })).step, 'second', '답이 없으면 끊고 다시 부른다');

  globalThis.fetch = async () => ({ json: async () => ({ ok: false, error: 'not_found' }) });
  sent.length = 0;
  await assert.rejects(call('get', { id: 'x' }, 15000, { retryDelayMs: 0 }), (e) => e.code === 'not_found');
  delete globalThis.fetch;
  delete globalThis.localStorage;
});

test('당겨서 새로고침 (FR-L15): 당길수록 무거워지고, 서비스 워커가 저장한다', async () => {
  const fs = require('node:fs');
  const { pullDistance, PULL_MAX, PULL_TRIGGER } = await load('pull.js');
  const { BLINK_MS } = await load('face.js');
  assert.equal(BLINK_MS, 1000, '감기 500ms + 뜨기 500ms (사용자 결정 2026-12-16)');
  const css = fs.readFileSync(path.join(__dirname, '..', 'pwa', 'app.css'), 'utf8');
  assert.match(css, /animation: face-lid 1s infinite/);
  assert.equal(pullDistance(0), 0);
  assert.equal(pullDistance(-30), 0);
  assert.ok(pullDistance(40) < 40, '손가락보다 덜 내려간다');
  assert.ok(pullDistance(120) >= PULL_TRIGGER, '보통 당기면 새로고침 거리에 닿는다');
  assert.ok(pullDistance(10000) <= PULL_MAX);
  assert.ok(pullDistance(80) > pullDistance(40));
  const root = path.join(__dirname, '..', 'pwa');
  const sw = fs.readFileSync(path.join(root, 'sw.js'), 'utf8');
  assert.ok(sw.includes("'./js/pull.js'") && sw.includes("'./js/face.js'"));
  const app = fs.readFileSync(path.join(root, 'js', 'app.js'), 'utf8');
  assert.ok(app.includes('setupPull('));
});

test('구독 (FR-H12): 앱의 목록이 서버 목록과 같고, 고칠 때 이유를 묻지 않음', async () => {
  const fs = require('node:fs');
  const { isSubscription, statusAfterEdit, SUBSCRIPTIONS } = await load('logic.js');
  const core = require('./helpers').loadCore();
  assert.deepEqual(SUBSCRIPTIONS.map((s) => [s.merchantPrefix, s.amount]),
    JSON.parse(JSON.stringify(core.SUBSCRIPTIONS_)).map((s) => [s.merchant_prefix, s.amount]));
  const tx = { source: 'HANA_BANK', kind: 'PAYMENT', merchant: '우아한형제들_배', amount: 1990, reason: '', status: 'DONE' };
  assert.equal(isSubscription(tx), true);
  assert.equal(statusAfterEdit(tx, false), 'DONE');
  assert.equal(isSubscription({ ...tx, amount: 2000 }), false);
  assert.equal(statusAfterEdit({ ...tx, amount: 2000, status: 'PENDING_REASON' }, true), 'PENDING_REASON');
  void fs;
});

test('보고 출처 이름: PC, 클라우드, 서버 규칙. 모르는 값은 빈 글자', async () => {
  const { reportSourceLabel } = await load('logic.js');
  assert.equal(reportSourceLabel('pc'), 'Claude (집 PC)');
  assert.equal(reportSourceLabel('cloud'), 'Claude (클라우드)');
  assert.equal(reportSourceLabel('rule'), '서버 규칙 (숫자만)');
  assert.equal(reportSourceLabel('toString'), '');
  assert.equal(reportSourceLabel(undefined), '');
});

test('홈 (FR-L16): 달력 칸 금액, 주 목록, 날짜 머리글, 묶음 막대, 한 줄 비교, 날짜 묶음', async () => {
  const { shortWon, monthWeeks, dayLabel, shiftMonth, monthOf } = await load('format.js');
  const { topCats, compareLine, groupByDay, applyQueue } = await load('logic.js');
  assert.deepEqual([shortWon(6800), shortWon(18000), shortWon(-33000), shortWon(1234567)], ['6,800', '1.8만', '3.3만', '123만']);
  const w = monthWeeks('2026-12');
  assert.deepEqual(w[0], [0, 0, 1, 2, 3, 4, 5]);
  assert.deepEqual(w[w.length - 1], [27, 28, 29, 30, 31, 0, 0]);
  assert.equal(dayLabel('2026-12', 17), '17일 목요일');
  assert.deepEqual([shiftMonth('2026-12', 1), shiftMonth('2026-01', -1)], ['2027-01', '2025-12']);
  assert.equal(monthOf(Date.parse('2026-11-30T23:59:00+09:00')), '2026-11');
  const t = topCats([{ id: 'shop', name: '쇼핑', amount: 30000 }, { id: 'food', name: '식비', amount: 10000 }, { id: 'cafe', name: '카페', amount: 5000 },
    { id: 'none', name: '미분류', amount: 3000 }, { id: 'sub', name: '구독', amount: 2000 }, { id: 'other', name: '기타', amount: -500 }]);
  assert.deepEqual(t.map((c) => [c.name, c.amount, Boolean(c.color)]), [['쇼핑', 30000, true], ['식비', 10000, true], ['카페', 5000, true], ['그 외', 5000, false]]);
  assert.equal(Math.round(t.reduce((s, c) => s + c.pct, 0)), 100);
  assert.deepEqual(compareLine({ total: 50000, prev: { same_time: 80000 }, by_category: [] }, true), { pre: '지난달보다 ', amt: 30000, text: ' 덜 쓰는 중' });
  assert.equal(compareLine({ total: 9000, prev: { same_time: 1000 } }, false).text, ' 더 썼어요');
  assert.equal(compareLine({ total: 9000, prev: { same_time: null }, by_category: [{ id: 'none', amount: 9000 }, { id: 'shop', name: '쇼핑', amount: 1 }] }, true).text, '쇼핑에 제일 많이 썼어요');
  assert.equal(compareLine({ total: 0, prev: { same_time: null }, by_category: [] }, true).text, '아직 쓴 돈이 없어요');
  const g = groupByDay([{ occurred_at: '2026-12-17T09:00:00+09:00' }, { occurred_at: '2026-12-17T08:00:00+09:00' }, { occurred_at: '2026-12-05T08:00:00+09:00' }]);
  assert.deepEqual(g.map((x) => [x.d, x.txs.length]), [[17, 2], [5, 1]]);
  // 한 달 목록에 새 기록이 대기 중이어도 30건에서 자르지 않는다
  const recent = Array.from({ length: 40 }, (_, i) => ({ id: 'T' + i, occurred_at: `2026-12-${String(1 + (i % 28)).padStart(2, '0')}T09:00:00+09:00`, amount: 1, kind: 'PAYMENT' }));
  const v = applyQueue({ recent, pending: [], failed: [] }, [{ action: 'create', body: { client_id: 'abc12345', amount: 5, occurred_at: '2026-12-17T10:00:00+09:00' } }], '2026-12-17T10:00:00+09:00', Infinity);
  assert.equal(v.recent.length, 41);
});

test('분석 (FR-R31, FR-R37): 이유별 횟수, 분석 화면 주소, 쌓인 달 수', async () => {
  const { reasonCounts, parseRoute, monthsBetween, RECORDS_START } = await load('logic.js');
  const tx = (reason, kind = 'PAYMENT') => ({ reason, kind });
  const r = reasonCounts([tx('커피'), tx('출근길 커피'), tx('담배 2갑'), tx('담배와 커피'), tx('커피', 'DEPOSIT'), tx('점심'), tx('')], ['담배', '커피', '술']);
  assert.deepEqual(r, [{ word: '커피', n: 3, unit: '번' }, { word: '담배', n: 3, unit: '갑' }]);
  assert.deepEqual(parseRoute('#/report/c/shop'), { name: 'report', week: null, cat: 'shop' });
  assert.deepEqual(parseRoute('#/report/c/in'), { name: 'report', week: null, cat: 'in' });
  assert.equal(parseRoute('#/r/01JFAKEID0001?back=/report/c/in').back, '#/report/c/in');
  assert.equal(parseRoute('#/r/01JFAKEID0001?back=/report/c/../x').back, undefined);
  assert.deepEqual([monthsBetween(RECORDS_START, '2026-12'), monthsBetween(RECORDS_START, '2027-03')], [0, 3]);
});

test('직전 화면 사본: 받은 지 얼마나 됐는지 (NFR-R06)', async () => {
  const { agoLabel } = await load('format.js');
  assert.equal(agoLabel(20 * 1000), '방금 전 기록');
  assert.equal(agoLabel(3 * 60000), '3분 전 기록');
  assert.equal(agoLabel(125 * 60000), '2시간 전 기록');
  assert.equal(agoLabel(50 * 3600000), '2일 전 기록');
  const app = require('node:fs').readFileSync(path.join(__dirname, '..', 'pwa', 'js', 'app.js'), 'utf8');
  // 사본에는 토큰을 두지 않는다 (주소만 비교용으로 둔다).
  const save = app.slice(app.indexOf('function saveCache'), app.indexOf('function useCache'));
  assert.doesNotMatch(save, /token/);
});

test('홈 검색: 주소와 돌아갈 곳 (FR-L17)', async () => {
  const { parseRoute } = await load('logic.js');
  assert.equal(parseRoute('#/search').name, 'search');
  assert.equal(parseRoute('#/r/abcdefghij12?back=/search').back, '#/search');
  assert.equal(parseRoute('#/r/abcdefghij12?back=/search2').back, undefined);
});

test('홈 검색: 폰 사본에서 찾기, 대소문자와 띄어쓰기 무시, 합계는 나간 돈만 (FR-L17)', async () => {
  const { searchLocal, dateHead } = await load('search.js');
  const txs = [
    { id: 'a1', kind: 'PAYMENT', source: 'HANA_BANK', merchant: '메가MGC커피', reason: '', amount: 2000, occurred_at: '2026-12-17T07:41:00+09:00' },
    { id: 'a2', kind: 'PAYMENT', source: 'MANUAL', merchant: '편의점', reason: '커피 우유', amount: 1800, occurred_at: '2026-12-16T09:00:00+09:00' },
    { id: 'a3', kind: 'DEPOSIT', source: 'HANA_BANK', merchant: '커피값 정산', reason: '', amount: 3000, occurred_at: '2026-12-15T18:00:00+09:00' },
    { id: 'a4', kind: 'PAYMENT', source: 'COUPANG', merchant: '쿠팡', reason: '', memo: '원두 커피 1kg / 결제:커피페이', amount: 15000, occurred_at: '2026-12-14T10:00:00+09:00' },
    { id: 'a5', kind: 'PAYMENT', source: 'COUPANG', merchant: '쿠팡', reason: '', memo: '휴지 / 결제:커피카드', amount: 9000, occurred_at: '2026-12-13T10:00:00+09:00' },
    { id: 'a6', kind: 'PAYMENT', source: 'MANUAL', merchant: '스타벅스', reason: '커피', amount: 4500, deleted: true, occurred_at: '2026-12-12T10:00:00+09:00' },
    { id: 'a1', kind: 'PAYMENT', source: 'HANA_BANK', merchant: '메가MGC커피', reason: '', amount: 2000, occurred_at: '2026-12-17T07:41:00+09:00' },
  ];
  const r = searchLocal(txs, '커 피');
  assert.deepEqual(r.results.map((t) => t.id), ['a1', 'a2', 'a3', 'a4']);
  assert.equal(r.count, 4);
  assert.equal(r.total, 2000 + 1800 + 15000);
  assert.equal(searchLocal(txs, 'mgc').count, 1);
  assert.equal(searchLocal(txs, '.*').count, 0);
  assert.equal(dateHead('2026-12-17', NOW), '12월 17일 목요일');
  assert.equal(dateHead('2027-01-02', NOW), '2027년 1월 2일 토요일');
});

test('홈 고른 날: 고른 날, 이번 달은 오늘, 지난 달은 마지막 기록 날 (FR-L16)', async () => {
  const { pickDay } = await load('logic.js');
  const days = Array.from({ length: 30 }, () => ({ out: 0, in: 0, pending: 0 }));
  days[19] = { out: 5000, in: 0, pending: 0 };
  assert.equal(pickDay({ month: '2026-11', today: 0, days }, null), 20);
  assert.equal(pickDay({ month: '2026-11', today: 0, days }, { month: '2026-11', day: 3 }), 3);
  assert.equal(pickDay({ month: '2026-11', today: 0, days }, { month: '2026-12', day: 3 }), 20);
  assert.equal(pickDay({ month: '2026-12', today: 17, days }, null), 17);
  assert.equal(pickDay({ month: '2026-10', today: 0, days: days.map(() => ({})) }, null), 1);
});

test('빠른 버튼 고르기: 누르면 붙이고 다시 누르면 뺀다, 적은 글자와 함께 (FR-I04, 2026-12-17)', async () => {
  const { toggleReason, reasonItems } = await load('logic.js');
  assert.equal(toggleReason('', '담배'), '담배');
  assert.equal(toggleReason('담배', '커피'), '담배, 커피');
  assert.equal(toggleReason('담배, 커피', '담배'), '커피');
  assert.equal(toggleReason('삼각김밥', '담배'), '삼각김밥, 담배');
  assert.equal(toggleReason('담배와 라면', '담배'), '담배와 라면, 담배'); // 덩어리가 같을 때만 고른 것으로 본다
  assert.deepEqual(reasonItems(' 담배 ,, 커피 '), ['담배', '커피']);
});

test('앱이 켜질 때 구독 다시 올리기: 허락받고 구독이 있으면 12시간에 한 번만 (FR-I13)', async () => {
  const store = new Map([['gb.api_url', 'https://example.test/exec'], ['gb.write_token', 't']]);
  const saved = { navigator: Object.getOwnPropertyDescriptor(globalThis, 'navigator'), location: globalThis.location, ls: globalThis.localStorage, fetch: globalThis.fetch, caches: globalThis.caches };
  globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
  globalThis.window = globalThis.window || globalThis;
  globalThis.PushManager = function PushManager() {};
  globalThis.Notification = { permission: 'granted' };
  globalThis.location = { protocol: 'https:' };
  let sub = { endpoint: 'https://web.push.apple.com/abc' };
  const keyed = { endpoint: 'https://web.push.apple.com/abc', toJSON: () => ({ endpoint: 'https://web.push.apple.com/abc', keys: { p256dh: 'P', auth: 'A' } }) };
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { serviceWorker: { ready: Promise.resolve({ pushManager: { getSubscription: async () => sub } }) } },
  });
  globalThis.caches = { open: async () => ({ put: async () => {}, delete: async () => {} }) };
  const sent = [];
  globalThis.fetch = async (url, init) => { sent.push(JSON.parse(init.body)); return { json: async () => ({ ok: true, count: 1 }) }; };
  try {
    const { refreshPush } = await load('push.js');
    const t0 = Date.parse('2026-12-17T19:00:00+09:00');
    assert.equal(await refreshPush(t0), true);
    assert.deepEqual(sent.map((b) => [b.action, b.endpoint]), [['push_subscribe', 'https://web.push.apple.com/abc']]);
    assert.equal(await refreshPush(t0 + 60 * 60 * 1000), false, '12시간 안에는 다시 안 올림');
    assert.equal(sent.length, 1);
    assert.equal(sent[0].keys, undefined, '키를 못 주는 브라우저면 키 없이');
    sub = keyed;
    assert.equal(await refreshPush(t0 + 13 * 60 * 60 * 1000), true, '12시간이 지나면 다시 올림');
    assert.equal(sent.length, 2);
    assert.deepEqual(sent[1].keys, { p256dh: 'P', auth: 'A' }, '암호화 키도 올린다 (v53)');
    sub = null;
    assert.equal(await refreshPush(t0 + 30 * 60 * 60 * 1000), false, '폰에 구독이 없으면 안 올림');
    globalThis.Notification.permission = 'default';
    sub = { endpoint: 'https://web.push.apple.com/abc' };
    assert.equal(await refreshPush(t0 + 60 * 60 * 60 * 1000), false, '허락 전이면 안 올림');
    assert.equal(sent.length, 2);
  } finally {
    if (saved.navigator) Object.defineProperty(globalThis, 'navigator', saved.navigator); else delete globalThis.navigator;
    globalThis.location = saved.location;
    globalThis.localStorage = saved.ls;
    globalThis.fetch = saved.fetch;
    if (saved.caches) globalThis.caches = saved.caches; else delete globalThis.caches;
    delete globalThis.PushManager;
    delete globalThis.Notification;
  }
});

test('정산된 지출 줄과 달력 작은 금액 (FR-R45, FR-L16, 2026-12-18)', () => {
  const fs = require('node:fs');
  const app = fs.readFileSync(path.join(__dirname, '..', 'pwa', 'js', 'app.js'), 'utf8');
  const rec = fs.readFileSync(path.join(__dirname, '..', 'pwa', 'js', 'record.js'), 'utf8');
  assert.match(app, /settled \? '정산됨' \+ \(t\.settle_rest > 0 \? ' \/ 차액 '/, '정산된 결제는 카테고리 대신 「정산됨」, 차액이 있으면 같이');
  assert.match(app, /TOPUP' \|\| settled \? ' moved-out'/, '금액은 충전처럼 흐리게');
  assert.match(rec, /t\.kind === 'PAYMENT' && has\('settle_pay'\)/, '결제 정산 버튼은 새 서버일 때만');
  // 달력 칸: 1,000원보다 작으면 원을 붙인다 (12-17 「+1」)
  const won = (n) => '₩' + String(Math.abs(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const src = /const calWon = (.+);/.exec(app)[1];
  const calWon = new Function('won', 'return ' + src)(won);
  assert.equal(calWon(1), '1원');
  assert.equal(calWon(999), '999원');
  assert.equal(calWon(1000), '1,000');
  assert.equal(calWon(141200), '141,200');
});

test('기기 안 검색 합계: 정산된 결제는 빼고 차액만 (FR-R45)', async () => {
  const { searchLocal } = await load('search.js');
  const r = searchLocal([
    { id: 'a', kind: 'PAYMENT', merchant: '삼성카드', amount: 141200, category_id: '정산', settle_rest: 7400, occurred_at: '2026-12-18T11:37:00+09:00' },
    { id: 'b', kind: 'PAYMENT', merchant: '삼성카드', amount: 9000, category_id: '정산', occurred_at: '2026-12-17T11:37:00+09:00' },
    { id: 'c', kind: 'PAYMENT', merchant: '삼성카드', amount: 1000, category_id: '', occurred_at: '2026-12-16T11:37:00+09:00' },
  ], '삼성');
  assert.equal(r.total, 8400);
});

test('입금 정산 칸 (FR-R46): 짝 결제 한 줄, 다른 결제, 짝 없이, 인터넷이 없으면 auto', () => {
  const fs = require('node:fs');
  const rec = fs.readFileSync(path.join(__dirname, '..', 'pwa', 'js', 'record.js'), 'utf8');
  assert.match(rec, /t\.kind === 'DEPOSIT' && has\('settle_link'\)\) form\.append\(settleBox/);
  assert.match(rec, /call\('settle_pick', \{ id: t\.id \}\)/);
  assert.match(rec, /payLabel\(cands\[0\]\) \+ '과 정산합니다'/);
  assert.match(rec, /settle_with: id/);
  assert.match(rec, /return settleWith\('auto'\)/);
  for (const w of ['이 결제와 정산', '다른 결제', '짝 없이 정산', '짝 바꾸기', '짝 결제 잇기', '정산 풀기']) assert.ok(rec.includes(`'${w}'`), w);
});
