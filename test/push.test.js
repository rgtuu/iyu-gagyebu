'use strict';
// 웹 푸시: P-256 서명이 표준과 맞는지, 언제 보내고 언제 안 보내는지.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { makeEnv, loadCore, plain } = require('./helpers');

const APPLE = 'https://web.push.apple.com/QGuQyavXutnMH_aB-test';

const b64urlToBuf = (s) => Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64');

function hana(time, amount, party, out = true) {
  return `[Web발신]\n하나,${time}\n999-******-00000\n${out ? '출금' : '입금'}${amount}원\n${party}`;
}

/** 푸시를 켠 환경: 비밀키 저장소, 가짜 전송, 잠금 뒤 할 일 목록. */
function pushEnv(startIso, httpCode = 201) {
  const env = makeEnv(startIso);
  const store = { key: null };
  env.sent = [];
  env.jobs = [];
  env.ctx.vapid = { get: () => store.key, set: (v) => { store.key = v; } };
  env.ctx.http = (url, opts) => { env.sent.push({ url, opts }); return { code: env.httpCode, body: '' }; };
  env.httpCode = httpCode;
  env.ctx.after = (fn) => env.jobs.push(fn);
  env.runJobs = () => { const j = env.jobs.splice(0); j.forEach((f) => f()); };
  env.store = store;
  env.w = (body) => env.post({ token: env.tokens.write, ...body });
  env.ingestAt = (iso, raw) => { env.clock.t = Date.parse(iso); const r = env.w({ action: 'ingest', raw_text: raw, received_at: iso }); env.runJobs(); return r; };
  return env;
}

function subscribe(env) {
  const r = env.w({ action: 'push_subscribe', endpoint: APPLE });
  assert.equal(r.ok, true);
}

test('P-256: RFC 6979 시험값과 같은 서명 (sample, SHA-256)', () => {
  const core = loadCore();
  const d = 'c9afa9d845ba75166b5c215767b1d6934e50c3db36e89b127b8a622b120f6721';
  const sig = core.bytesToHex_(core.ecdsaSign_(d, core.utf8Bytes_('sample')));
  assert.equal(sig,
    'efd48b2aacb6a8fd1140dd9cd45e81d69d2c877b56aaf991c34d0ea84eaf3716' +
    'f7cb1c942d657c41d436c7a1b6e29f65f3e900dbb9aff4064dc4ab2f843acda8');
  const pub = core.bytesToHex_(core.ecPublicKey_(d));
  assert.equal(pub, '04' +
    '60fed4ba255a9d31c961eb74c6356d68c049b8923b61fa6ce669622e60f29fb6' +
    '7903fe1008b8bc99a41ae9e95628bc64f2f1b20c2d7e9f5177a3c294d4462299');
});

test('P-256: 무작위 키 20개로 만든 서명을 Node가 검증한다', () => {
  const core = loadCore();
  for (let i = 0; i < 20; i++) {
    const ecdh = crypto.createECDH('prime256v1');
    ecdh.generateKeys();
    const d = ecdh.getPrivateKey('hex').padStart(64, '0');
    const pub = Buffer.from(core.ecPublicKey_(d));
    assert.deepEqual(pub, ecdh.getPublicKey());
    const msg = 'msg-' + i + '-' + crypto.randomBytes(8).toString('hex');
    const sig = Buffer.from(core.ecdsaSign_(d, core.utf8Bytes_(msg)));
    const key = crypto.createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: pub.subarray(1, 33).toString('base64url'), y: pub.subarray(33).toString('base64url') }, format: 'jwk' });
    assert.ok(crypto.verify('sha256', Buffer.from(msg), { key, dsaEncoding: 'ieee-p1363' }, sig), 'verify ' + i);
  }
});

test('VAPID: 공개키는 65바이트, JWT는 ES256으로 검증되고 aud, exp, sub가 맞다', () => {
  const env = pushEnv('2026-12-15T15:00:00+09:00');
  const r = env.w({ action: 'push_key' });
  assert.equal(r.ok, true);
  const pub = b64urlToBuf(r.key);
  assert.equal(pub.length, 65);
  assert.equal(pub[0], 4);
  assert.match(env.store.key, /^[0-9a-f]{64}$/);
  // 같은 키를 다시 준다
  assert.equal(env.w({ action: 'push_key' }).key, r.key);

  const req = plain(env.core.buildPushRequest_(env.ctx, APPLE));
  assert.equal(req.payload, '');
  assert.equal(req.headers.TTL, '86400');
  const m = /^vapid t=([^,]+), k=(.+)$/.exec(req.headers.Authorization);
  assert.ok(m);
  assert.equal(m[2], r.key);
  const [h, b, s] = m[1].split('.');
  assert.deepEqual(JSON.parse(b64urlToBuf(h)), { typ: 'JWT', alg: 'ES256' });
  const claims = JSON.parse(b64urlToBuf(b));
  assert.equal(claims.aud, 'https://web.push.apple.com');
  assert.equal(claims.exp, Math.floor(env.clock.t / 1000) + 3600);
  assert.equal(claims.sub, 'https://rgtuu.github.io/iyu-gagyebu/');
  const key = crypto.createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: pub.subarray(1, 33).toString('base64url'), y: pub.subarray(33).toString('base64url') }, format: 'jwk' });
  assert.ok(crypto.verify('sha256', Buffer.from(h + '.' + b), { key, dsaEncoding: 'ieee-p1363' }, b64urlToBuf(s)));
});

test('구독: 알려진 푸시 서비스 주소만 받고, 같은 주소는 한 번만 둔다', () => {
  const env = pushEnv('2026-12-15T15:00:00+09:00');
  for (const bad of ['http://web.push.apple.com/x', 'https://evil.example.com/x', 'https://web.push.apple.com.evil.com/x', 42, '']) {
    assert.equal(env.w({ action: 'push_subscribe', endpoint: bad }).error, 'bad_endpoint');
  }
  subscribe(env);
  subscribe(env);
  assert.equal(env.core.pushSubs_(env.repo).length, 1);
  assert.equal(env.w({ action: 'push_unsubscribe', endpoint: APPLE }).count, 0);
  // 읽기 토큰으로는 구독을 바꿀 수 없다
  assert.equal(env.post({ token: env.tokens.read, action: 'push_subscribe', endpoint: APPLE }).error, 'forbidden');
});

test('결제 문자: 기록을 먼저 저장하고, 잠금을 푼 뒤 내용 없는 푸시를 보낸다', () => {
  const env = pushEnv('2026-12-15T14:00:00+09:00');
  subscribe(env);
  env.clock.t = Date.parse('2026-12-15T21:38:00+09:00');
  const r = env.w({ action: 'ingest', raw_text: hana('12/15 21:38', '1,300', 'GS25'), received_at: '2026-12-15T21:38:00+09:00' });
  assert.equal(r.ok, true);
  assert.equal(env.sent.length, 0, '응답 전에는 보내지 않는다');
  assert.equal(env.repo.allTransactions().length, 1, '기록은 이미 저장');
  env.runJobs();
  assert.equal(env.sent.length, 1);
  assert.equal(env.sent[0].url, APPLE);
  assert.equal(env.sent[0].opts.payload, '');

  const n = env.w({ action: 'push_note' });
  assert.deepEqual(n.note, { id: n.note.id, kind: 'payment', text: '작성이 필요한 지출이 있습니다.', url: `#/r/${r.id}?push=1` });
  // 가맹점과 금액은 문구에 없다
  assert.ok(!/GS25|1,300/.test(JSON.stringify(n.note)));
});

test('보내지 않는 것: 카카오페이, 쿠페이 충전, 입금, 쿠팡 주문', () => {
  const env = pushEnv('2026-12-15T14:00:00+09:00');
  subscribe(env);
  env.ingestAt('2026-12-15T14:10:00+09:00', hana('12/15 14:10', '10,000', '카카오페이'));
  env.ingestAt('2026-12-15T14:11:00+09:00', hana('12/15 14:11', '100,000', '쿠팡 (쿠페이)'));
  env.ingestAt('2026-12-15T14:12:00+09:00', hana('12/15 14:12', '5,000', '홍길동', false));
  assert.equal(env.repo.allTransactions().length, 3);
  assert.equal(env.sent.length, 0);
});

test('금액을 못 읽은 결제 문자도 보낸다', () => {
  const env = pushEnv('2026-12-15T14:00:00+09:00');
  subscribe(env);
  const r = env.ingestAt('2026-12-15T14:10:00+09:00', '[Web발신]\n하나,12/15 14:10\n999-******-00000\n출금 원\nGS25');
  assert.equal(r.parsed_ok, false);
  assert.equal(env.sent.length, 1);
});

test('구독이 없으면 아무것도 하지 않고, 같은 문자가 다시 와도 한 번만 보낸다', () => {
  const env = pushEnv('2026-12-15T14:00:00+09:00');
  const raw = hana('12/15 14:10', '1,300', 'GS25');
  env.ingestAt('2026-12-15T14:10:00+09:00', raw);
  assert.equal(env.sent.length, 0);
  assert.equal(env.core.readJsonSetting_(env.repo, 'push_notes', []).length, 0);
  subscribe(env);
  env.ingestAt('2026-12-15T14:10:00+09:00', raw);
  assert.equal(env.sent.length, 0, '중복 문자');
});

test('밤 12시~8시에 받은 결제는 미뤘다가 아침 8시에 한 번에 묶는다', () => {
  const env = pushEnv('2026-12-15T00:00:00+09:00');
  subscribe(env);
  const a = env.ingestAt('2026-12-16T00:30:00+09:00', hana('12/16 00:30', '14,200', '택시'));
  env.ingestAt('2026-12-16T02:00:00+09:00', hana('12/16 02:00', '3,000', 'CU'));
  const c = env.ingestAt('2026-12-16T03:00:00+09:00', hana('12/16 03:00', '2,000', 'GS25'));
  env.ingestAt('2026-12-16T03:10:00+09:00', hana('12/16 03:10', '5,000', '카카오페이'));
  assert.equal(env.sent.length, 0);
  // 그중 하나는 아침 전에 이유를 적었다
  env.w({ action: 'update', id: c.id, reason: '물' });

  env.clock.t = Date.parse('2026-12-16T07:52:00+09:00'); // 트리거는 앞뒤 15분
  const m = plain(env.core.runMorningPush_(env.ctx));
  env.runJobs();
  assert.equal(m.count, 2);
  assert.equal(env.sent.length, 1);
  const n = env.w({ action: 'push_note' }).note;
  assert.equal(n.text, '밤사이 작성이 필요한 지출이 2건 있습니다.');
  assert.equal(n.url, `#/r/${a.id}?chain=1`);
  // 같은 날 두 번 돌아도 한 번
  env.core.runMorningPush_(env.ctx);
  env.runJobs();
  assert.equal(env.sent.length, 1);
  // 아침 묶음을 보낸 뒤 8시 전에 온 결제는 바로 보낸다
  env.ingestAt('2026-12-16T07:58:00+09:00', hana('12/16 07:58', '1,500', 'CU'));
  assert.equal(env.sent.length, 2);
});

test('밤 10시: 오늘 이유가 빈 결제가 있을 때만 한 번', () => {
  const env = pushEnv('2026-12-15T09:00:00+09:00');
  subscribe(env);
  env.clock.t = Date.parse('2026-12-15T22:05:00+09:00');
  assert.equal(plain(env.core.runEveningPush_(env.ctx)).sent, false);
  env.runJobs();
  assert.equal(env.sent.length, 0);

  const env2 = pushEnv('2026-12-15T09:00:00+09:00');
  subscribe(env2);
  const a = env2.ingestAt('2026-12-15T12:00:00+09:00', hana('12/15 12:00', '9,000', '김밥천국'));
  env2.ingestAt('2026-12-15T13:00:00+09:00', hana('12/15 13:00', '4,500', '스타벅스'));
  const done = env2.ingestAt('2026-12-15T15:00:00+09:00', hana('12/15 15:00', '1,300', 'GS25'));
  env2.w({ action: 'update', id: done.id, reason: '커피' });
  env2.ingestAt('2026-12-14T23:00:00+09:00', hana('12/14 23:00', '2,000', 'CU')); // 어제 것은 세지 않는다
  env2.w({ action: 'push_note' }); env2.w({ action: 'push_note' }); env2.w({ action: 'push_note' }); env2.w({ action: 'push_note' });
  env2.sent.length = 0;
  env2.clock.t = Date.parse('2026-12-15T21:50:00+09:00');
  const r = plain(env2.core.runEveningPush_(env2.ctx));
  env2.runJobs();
  assert.equal(r.count, 2);
  assert.equal(env2.sent.length, 1);
  const n = env2.w({ action: 'push_note' }).note;
  assert.equal(n.text, '오늘 작성하지 않은 지출이 2건 있습니다.');
  assert.equal(n.url, `#/r/${a.id}?chain=1`);
  env2.core.runEveningPush_(env2.ctx);
  env2.runJobs();
  assert.equal(env2.sent.length, 1, '하루 한 번');
});

test('구독 (FR-H12): 배달의민족 구독료는 즉시 알림도 밤 10시 알림도 없음', () => {
  const env = pushEnv('2026-12-16T09:00:00+09:00');
  subscribe(env);
  env.ingestAt('2026-12-16T09:06:30+09:00', hana('12/16 09:06', '1,990', '우아한형제들_배 김가명'));
  assert.equal(env.sent.length, 0, '즉시 알림 없음');
  // 규칙 전에 들어와 이유를 기다리던 기록도 밤 10시 전에 고쳐서 세지 않는다
  const [tx] = env.repo.allTransactions();
  tx.status = 'PENDING_REASON'; tx.category_id = '';
  env.repo.updateTransaction(tx);
  env.clock.t = Date.parse('2026-12-16T22:00:00+09:00');
  const r = plain(env.core.runEveningPush_(env.ctx));
  env.runJobs();
  assert.equal(r.count, 0);
  assert.equal(env.sent.length, 0);
  assert.equal(env.repo.allTransactions()[0].status, 'DONE');
});

test('주간 보고: 저장해도 알림을 보내지 않음 (FR-I15 없앰, 2026-12-17)', () => {
  const env = pushEnv('2026-12-20T21:02:00+09:00');
  env.tokens.report = crypto.randomBytes(32).toString('hex');
  subscribe(env);
  const save = () => env.post({ token: env.tokens.report, action: 'report_save', week: '2026-12-14', text: '이번 주 보고' });
  assert.equal(save().ok, true);
  env.runJobs();
  assert.equal(env.sent.length, 0);
});

test('push_note: 두 건이 오면 한 건씩 차례로, 남은 게 없으면 마지막 것', () => {
  const env = pushEnv('2026-12-15T14:00:00+09:00');
  subscribe(env);
  const a = env.ingestAt('2026-12-15T14:10:00+09:00', hana('12/15 14:10', '1,300', 'GS25'));
  const b = env.ingestAt('2026-12-15T14:11:00+09:00', hana('12/15 14:11', '4,500', '스타벅스'));
  assert.equal(env.w({ action: 'push_note' }).note.url, `#/r/${a.id}?push=1`);
  assert.equal(env.w({ action: 'push_note' }).note.url, `#/r/${b.id}?push=1`);
  assert.equal(env.w({ action: 'push_note' }).note.url, `#/r/${b.id}?push=1`);
});

test('없어진 구독(410)은 지우고, push_test는 푸시 서비스의 답을 돌려준다', () => {
  const env = pushEnv('2026-12-15T14:00:00+09:00');
  assert.equal(env.w({ action: 'push_test' }).error, 'no_subscription');
  subscribe(env);
  const ok = env.w({ action: 'push_test' });
  assert.deepEqual(ok.results.map((x) => [x.host, x.status]), [['web.push.apple.com', 201]]);
  assert.equal(env.w({ action: 'push_note' }).note.text, '알림이 켜졌습니다.');
  env.httpCode = 410;
  env.w({ action: 'push_test' });
  assert.equal(env.core.pushSubs_(env.repo).length, 0);
});

test('푸시가 없는 실행 환경: 기록은 그대로 되고 features에 push가 없다', () => {
  const env = makeEnv('2026-12-15T14:00:00+09:00');
  const r = env.post({ token: env.tokens.write, action: 'ingest', raw_text: hana('12/15 14:10', '1,300', 'GS25'), received_at: '2026-12-15T14:10:00+09:00' });
  assert.equal(r.ok, true);
  const list = env.post({ token: env.tokens.write, action: 'list' });
  assert.ok(!list.features.includes('push'));
  assert.equal(env.post({ token: env.tokens.write, action: 'push_key' }).error, 'push_unavailable');
  const env2 = pushEnv('2026-12-15T14:00:00+09:00');
  assert.ok(env2.w({ action: 'list' }).features.includes('push'));
});

test('푸시 전송이 실패해도 기록 저장은 성공', () => {
  const env = pushEnv('2026-12-15T14:00:00+09:00');
  subscribe(env);
  env.ctx.http = () => { throw new Error('no permission'); };
  const r = env.ingestAt('2026-12-15T14:10:00+09:00', hana('12/15 14:10', '1,300', 'GS25'));
  assert.equal(r.ok, true);
  assert.equal(env.repo.allTransactions().length, 1);
});

test('전송 기록: 결제 알림은 push_log에 종류, 기록 id, 상태 코드를 남기고 구독 주소 전체는 남기지 않는다', () => {
  const env = pushEnv('2026-12-17T18:00:00+09:00');
  subscribe(env);
  const r = env.ingestAt('2026-12-17T18:07:00+09:00', hana('12/17 18:07', '10,070', '토스퀵계좌이체'));
  assert.equal(r.status, 'PENDING_REASON');
  const report = env.w({ action: 'report_token' }).token;
  const out = env.post({ token: report, action: 'push_log' });
  assert.equal(out.ok, true);
  assert.equal(out.subs, 1);
  assert.deepEqual(out.hosts.map((h) => h.host), ['web.push.apple.com']);
  assert.equal(out.log.length, 2);
  assert.equal(out.log[0].kind, 'subscribe');
  const sent = out.log[1];
  assert.equal(sent.kind, 'payment');
  assert.equal(sent.tx_id, r.id);
  assert.deepEqual(sent.sent, [{ host: 'web.push.apple.com', status: 201, tries: 1 }]);
  assert.equal(sent.dropped, 0);
  assert.deepEqual(out.notes.map((n) => [n.kind, n.tx_id, n.shown]), [['payment', r.id, false]]);
  assert.ok(!JSON.stringify(out).includes(APPLE), '구독 주소 전체가 없어야 함');
  // 폰이 문구를 받아 가면 shown
  env.w({ action: 'push_note' });
  assert.equal(env.post({ token: report, action: 'push_log' }).notes[0].shown, true);
  // 읽기 토큰은 못 봄
  assert.equal(env.post({ token: env.tokens.read, action: 'push_log' }).error, 'forbidden');
});

test('전송 기록: 503이면 한 번 더 보내고, 410이면 구독을 지운 뒤 앱이 다시 올리면 되살린 것으로 남긴다', () => {
  const env = pushEnv('2026-12-17T18:00:00+09:00');
  subscribe(env);
  const codes = [503, 201];
  env.ctx.http = (url) => { env.sent.push(url); return { code: codes.shift() || 201, body: '' }; };
  env.ingestAt('2026-12-17T18:07:00+09:00', hana('12/17 18:07', '10,070', '토스퀵계좌이체'));
  assert.equal(env.sent.length, 2);
  let log = env.core.readJsonSetting_(env.repo, 'push_log', []);
  assert.deepEqual(plainLast(log).sent, [{ host: 'web.push.apple.com', status: 201, tries: 2 }]);

  env.ctx.http = () => ({ code: 410, body: '{"reason":"Unregistered"}' });
  env.ingestAt('2026-12-17T18:20:00+09:00', hana('12/17 18:20', '4,500', '스타벅스'));
  log = env.core.readJsonSetting_(env.repo, 'push_log', []);
  const last = plainLast(log);
  assert.deepEqual(last.sent, [{ host: 'web.push.apple.com', status: 410, tries: 1, reason: '{"reason":"Unregistered"}' }]);
  assert.equal(last.dropped, 1);
  assert.equal(env.core.pushSubs_(env.repo).length, 0);

  // 구독이 없으면 알림을 걸지 않는다 (그래서 기록도 없다)
  const before = log.length;
  env.ingestAt('2026-12-17T18:30:00+09:00', hana('12/17 18:30', '1,300', 'GS25'));
  assert.equal(env.core.readJsonSetting_(env.repo, 'push_log', []).length, before);

  // 앱이 켜져 같은 주소를 다시 올리면 added, 이미 있으면 added 아님
  assert.equal(env.w({ action: 'push_subscribe', endpoint: APPLE }).added, true);
  assert.equal(env.w({ action: 'push_subscribe', endpoint: APPLE }).added, false);
  log = env.core.readJsonSetting_(env.repo, 'push_log', []);
  assert.equal(log.filter((e) => e.kind === 'subscribe').length, 2);
  assert.equal(env.core.pushSubs_(env.repo).length, 1);
});

test('전송 기록: push_log는 최근 30건만', () => {
  const env = pushEnv('2026-12-17T09:00:00+09:00');
  subscribe(env);
  for (let i = 0; i < 35; i++) env.w({ action: 'push_test' });
  const log = env.core.readJsonSetting_(env.repo, 'push_log', []);
  assert.equal(log.length, 30);
  assert.equal(plainLast(log).kind, 'test');
});

function plainLast(list) {
  return JSON.parse(JSON.stringify(list[list.length - 1]));
}

test('push_note: 폰이 못 받아 간 결제 알림은 그 기록에 이유를 적었으면 건너뛰고 다음 알림을 준다', () => {
  const env = pushEnv('2026-12-17T18:00:00+09:00');
  subscribe(env);
  const a = env.ingestAt('2026-12-17T18:07:00+09:00', hana('12/17 18:07', '10,070', '토스퀵계좌이체'));
  const b = env.ingestAt('2026-12-17T18:20:00+09:00', hana('12/17 18:20', '4,500', '스타벅스'));
  // a의 알림은 폰이 받아 가지 못했고, 사용자가 홈에서 이유를 적음
  assert.equal(env.w({ action: 'update', id: a.id, reason: '버거킹' }).ok, true);
  assert.equal(env.w({ action: 'push_note' }).note.url, `#/r/${b.id}?push=1`);
  const report = env.w({ action: 'report_token' }).token;
  const notes = env.post({ token: report, action: 'push_log' }).notes;
  assert.deepEqual(notes.map((n) => [n.tx_id, n.shown, !!n.stale]), [[a.id, true, true], [b.id, true, false]]);
});
