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
  env.ctx.pushEncrypt = true; // 암호화 시험용 (서버 기본값은 PUSH_ENCRYPT_)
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

test('결제 문자: 시트에 쓰기 전에 알림부터 보내고, 쓴 뒤 문구와 기록을 남긴다 (2026-12-18 「알림 먼저 보내게 해」)', () => {
  const env = pushEnv('2026-12-15T14:00:00+09:00');
  subscribe(env);
  const atSend = [];
  env.ctx.http = (url, opts) => {
    env.sent.push({ url, opts });
    atSend.push({ txs: env.repo.allTransactions().length, notes: env.core.readJsonSetting_(env.repo, 'push_notes', []).length });
    return { code: 201, body: '' };
  };
  env.clock.t = Date.parse('2026-12-15T21:38:00+09:00');
  env.ctx.started = Date.now();
  const r = env.w({ action: 'ingest', raw_text: hana('12/15 21:38', '1,300', 'GS25'), received_at: '2026-12-15T21:38:00+09:00' });
  assert.equal(r.ok, true);
  assert.equal(env.sent.length, 1, '응답 안에서 이미 보냄 (잠금을 푼 뒤로 미루지 않음)');
  assert.deepEqual(atSend, [{ txs: 0, notes: 0 }], '보낼 때는 아직 시트에 아무것도 안 씀');
  assert.equal(env.jobs.length, 0);
  assert.equal(env.repo.allTransactions().length, 1, '보낸 뒤 기록을 씀');
  assert.equal(env.sent[0].url, APPLE);
  assert.equal(env.sent[0].opts.payload, '');

  const n = env.w({ action: 'push_note' });
  assert.deepEqual(n.note, { id: n.note.id, kind: 'payment', text: '작성이 필요한 지출이 있습니다.', url: `#/r/${r.id}?push=1` });
  // 가맹점과 금액은 문구에 없다
  assert.ok(!/GS25|1,300/.test(JSON.stringify(n.note)));
  const log = plainLast(env.core.readJsonSetting_(env.repo, 'push_log', []));
  assert.equal(log.tx_id, r.id);
  assert.equal(typeof log.total_ms, 'number');
});

test('알림을 보낸 뒤 시트 쓰기가 실패하면 save_error를 남기고 오류를 돌려준다. 다시 보내면 기록이 생긴다', () => {
  const env = pushEnv('2026-12-15T14:00:00+09:00');
  subscribe(env);
  const insert = env.repo.insertTransaction.bind(env.repo);
  env.repo.insertTransaction = () => { throw new Error('Service Spreadsheets timed out'); };
  env.clock.t = Date.parse('2026-12-15T15:00:00+09:00');
  const raw = hana('12/15 15:00', '4,500', '스타벅스');
  // Apps Script에서는 doPost의 safeRun_이 이 예외를 오류 응답으로 바꿔 단축어에 돌려준다.
  assert.throws(() => env.w({ action: 'ingest', raw_text: raw, received_at: '2026-12-15T15:00:00+09:00' }), /timed out/);
  assert.equal(env.sent.length, 1, '알림은 이미 감');
  assert.equal(env.repo.allTransactions().length, 0);
  const log = plainLast(env.core.readJsonSetting_(env.repo, 'push_log', []));
  assert.match(log.save_error, /timed out/);
  assert.equal(env.core.readJsonSetting_(env.repo, 'push_notes', []).length, 0, '없는 기록의 문구는 남기지 않음');
  env.repo.insertTransaction = insert;
  const again = env.w({ action: 'ingest', raw_text: raw, received_at: '2026-12-15T15:00:00+09:00' });
  assert.equal(again.ok, true);
  assert.equal(env.repo.allTransactions().length, 1);
  assert.equal(env.sent.length, 2, '다시 보내면 알림도 한 번 더 (사양서 FR-I13 예외)');
});

test('같은 문자가 두 번 와도 알림은 한 번 (먼저 보내도 중복 확인은 보내기 전에)', () => {
  const env = pushEnv('2026-12-15T14:00:00+09:00');
  subscribe(env);
  const raw = hana('12/15 15:00', '4,500', '스타벅스');
  env.ingestAt('2026-12-15T15:00:00+09:00', raw);
  const dup = env.ingestAt('2026-12-15T15:00:05+09:00', raw);
  assert.equal(dup.duplicate, true);
  assert.equal(env.sent.length, 1);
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

test('밤 12시~6시에 받은 결제는 미뤘다가 6시 뒤 첫 10분 트리거에서 한 번에 묶는다', () => {
  const env = pushEnv('2026-12-15T00:00:00+09:00');
  subscribe(env);
  const a = env.ingestAt('2026-12-16T00:30:00+09:00', hana('12/16 00:30', '14,200', '택시'));
  env.ingestAt('2026-12-16T02:00:00+09:00', hana('12/16 02:00', '3,000', 'CU'));
  const c = env.ingestAt('2026-12-16T03:00:00+09:00', hana('12/16 03:00', '2,000', 'GS25'));
  env.ingestAt('2026-12-16T03:10:00+09:00', hana('12/16 03:10', '5,000', '카카오페이'));
  assert.equal(env.sent.length, 0);
  // 그중 하나는 아침 전에 이유를 적었다
  env.w({ action: 'update', id: c.id, reason: '물' });

  env.clock.t = Date.parse('2026-12-16T06:04:00+09:00'); // 6시 뒤 첫 10분 트리거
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
  // 아침 묶음을 보낸 뒤 온 결제는 바로 보낸다
  env.ingestAt('2026-12-16T06:30:00+09:00', hana('12/16 06:30', '1,500', 'CU'));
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
  assert.deepEqual(sent.sent, [{ host: 'web.push.apple.com', status: 201, tries: 1, enc: false }]);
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
  assert.deepEqual(plainLast(log).sent, [{ host: 'web.push.apple.com', status: 201, tries: 2, enc: false }]);

  env.ctx.http = () => ({ code: 410, body: '{"reason":"Unregistered"}' });
  env.ingestAt('2026-12-17T18:20:00+09:00', hana('12/17 18:20', '4,500', '스타벅스'));
  log = env.core.readJsonSetting_(env.repo, 'push_log', []);
  const last = plainLast(log);
  assert.deepEqual(last.sent, [{ host: 'web.push.apple.com', status: 410, tries: 1, enc: false, reason: '{"reason":"Unregistered"}' }]);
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

// ---- 내용을 암호화해 담은 푸시 (RFC 8291, 2026-12-18) ----

/** 폰 쪽 키: 브라우저가 구독할 때 만드는 것과 같은 꼴. */
function phoneKeys() {
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  const auth = crypto.randomBytes(16);
  return { ecdh, auth, keys: { p256dh: ecdh.getPublicKey().toString('base64url'), auth: auth.toString('base64url') } };
}

/** 브라우저가 하는 풀기 (RFC 8291, RFC 8188). Node 표준 라이브러리만 쓴다. */
function decryptPush(bytes, phone) {
  const b = Buffer.from(bytes);
  const salt = b.subarray(0, 16);
  const rs = b.readUInt32BE(16);
  const idlen = b[20];
  const asPub = b.subarray(21, 21 + idlen);
  const ct = b.subarray(21 + idlen);
  const hmac = (k, m) => crypto.createHmac('sha256', k).update(m).digest();
  const shared = phone.ecdh.computeSecret(asPub);
  const prkKey = hmac(phone.auth, shared);
  const ikm = hmac(prkKey, Buffer.concat([Buffer.from('WebPush: info\0'), phone.ecdh.getPublicKey(), asPub, Buffer.from([1])]));
  const prk = hmac(salt, ikm);
  const cek = hmac(prk, Buffer.from('Content-Encoding: aes128gcm\0\x01', 'latin1')).subarray(0, 16);
  const nonce = hmac(prk, Buffer.from('Content-Encoding: nonce\0\x01', 'latin1')).subarray(0, 12);
  const d = crypto.createDecipheriv('aes-128-gcm', cek, nonce);
  d.setAuthTag(ct.subarray(ct.length - 16));
  const pt = Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]);
  assert.equal(pt[pt.length - 1], 2, '마지막 레코드 표시');
  return { rs, idlen, data: JSON.parse(pt.subarray(0, pt.length - 1).toString('utf8')) };
}

test('AES: FIPS-197 시험값, GCM은 Node와 같은 결과', () => {
  const core = loadCore();
  const key = [...Buffer.from('000102030405060708090a0b0c0d0e0f', 'hex')];
  const pt = [...Buffer.from('00112233445566778899aabbccddeeff', 'hex')];
  assert.equal(Buffer.from(core.aesBlock_(core.aesExpandKey_(key), pt)).toString('hex'), '69c4e0d86a7b0430d8cdb78070b4c55a');
  for (const len of [0, 1, 15, 16, 17, 100, 333]) {
    const k = crypto.randomBytes(16); const iv = crypto.randomBytes(12); const m = crypto.randomBytes(len);
    const c = crypto.createCipheriv('aes-128-gcm', k, iv);
    const want = Buffer.concat([c.update(m), c.final(), c.getAuthTag()]);
    assert.equal(Buffer.from(core.aesGcmEncrypt_([...k], [...iv], [...m])).toString('hex'), want.toString('hex'), 'len ' + len);
  }
});

test('암호화: 무작위 폰 키 10개로 만든 본문을 Node가 풀고, 머리는 salt, 4096, 65바이트 공개키', () => {
  const core = loadCore();
  for (let i = 0; i < 10; i++) {
    const phone = phoneKeys();
    const text = JSON.stringify({ v: 1, t: '작성이 필요한 지출이 있습니다.', u: '#/r/X' + i + '?push=1', i });
    const body = core.encryptPushPayload_(phone.keys.p256dh, phone.keys.auth, text);
    assert.ok(Array.from(body).every((x) => x >= 0 && x <= 255));
    const out = decryptPush(body, phone);
    assert.equal(out.rs, 4096);
    assert.equal(out.idlen, 65);
    assert.equal(out.data.i, i);
  }
  const phone = phoneKeys();
  assert.throws(() => core.encryptPushPayload_(phone.keys.p256dh, 'AAAA', 'x'));
  const off = Buffer.from(phone.ecdh.getPublicKey()); off[64] ^= 1; // 곡선 밖의 점
  assert.throws(() => core.encryptPushPayload_(off.toString('base64url'), phone.keys.auth, 'x'));
});

test('결제 알림: 키가 있으면 문구, 열 주소, 기록 사본을 암호화해 담고 폰이 되묻지 않은 것으로 표시한다', () => {
  const env = pushEnv('2026-12-18T09:00:00+09:00');
  const phone = phoneKeys();
  const s = env.w({ action: 'push_subscribe', endpoint: APPLE, keys: phone.keys });
  assert.equal(s.ok, true);
  assert.equal(s.keys, true);
  env.ctx.started = Date.now();
  const r = env.ingestAt('2026-12-18T09:10:00+09:00', hana('12/18 09:10', '10,070', '(주)비케이알'));
  assert.equal(env.sent.length, 1);
  const { opts } = env.sent[0];
  assert.equal(opts.headers['Content-Encoding'], 'aes128gcm');
  assert.equal(opts.headers['Content-Type'], 'application/octet-stream');
  const { data } = decryptPush(opts.payload, phone);
  assert.equal(data.v, 1);
  assert.equal(data.k, 'payment');
  assert.equal(data.t, '작성이 필요한 지출이 있습니다.');
  assert.equal(data.u, `#/r/${r.id}?push=1`);
  assert.equal(data.tx.id, r.id);
  assert.equal(data.tx.merchant, '(주)비케이알');
  assert.equal(data.tx.amount_parsed, 10070);
  assert.equal(data.tx.status, 'PENDING_REASON');
  assert.equal(data.t.includes('비케이알') || data.t.includes('10,070'), false, '잠금 화면 문구에는 가맹점과 금액이 없다');
  // 되묻기가 오더라도 같은 문구를 다시 받아 가지 않는다
  const notes = plain(env.core.readJsonSetting_(env.repo, 'push_notes', []));
  assert.deepEqual(notes.map((n) => [n.shown, n.via]), [[true, 'push']]);
  const log = plainLast(env.core.readJsonSetting_(env.repo, 'push_log', []));
  assert.deepEqual(log.sent, [{ host: 'web.push.apple.com', status: 201, tries: 1, enc: true }]);
  assert.equal(typeof log.enc_ms, 'number');
  assert.equal(typeof log.ingest_ms, 'number');
  assert.equal(typeof log.send_ms, 'number');
});

test('암호화한 푸시를 거절(400)하면 본문 없이 다시 보내고 문구는 되묻기용으로 남긴다', () => {
  const env = pushEnv('2026-12-18T09:00:00+09:00');
  const phone = phoneKeys();
  env.w({ action: 'push_subscribe', endpoint: APPLE, keys: phone.keys });
  env.ctx.http = (url, opts) => { env.sent.push({ url, opts }); return Array.isArray(opts.payload) ? { code: 400, body: 'BadEncryption' } : { code: 201, body: '' }; };
  env.ingestAt('2026-12-18T09:10:00+09:00', hana('12/18 09:10', '4,500', '스타벅스'));
  assert.equal(env.sent.length, 2);
  assert.equal(env.sent[1].opts.payload, '');
  assert.equal(env.sent[1].opts.headers['Content-Encoding'], undefined);
  const log = plainLast(env.core.readJsonSetting_(env.repo, 'push_log', []));
  assert.equal(log.sent[0].status, 201);
  assert.equal(log.sent[0].enc, false);
  assert.match(log.sent[0].enc_error, /^rejected 400/);
  assert.equal(env.w({ action: 'push_note' }).note.text, '작성이 필요한 지출이 있습니다.');
});

test('구독 키: 잘못된 키는 거절, 키 없이 다시 올린 옛 앱은 저장된 키를 지우지 않음, 키가 없으면 본문 없이', () => {
  const env = pushEnv('2026-12-18T09:00:00+09:00');
  assert.equal(env.w({ action: 'push_subscribe', endpoint: APPLE, keys: { p256dh: 'abc', auth: 'def' } }).error, 'bad_keys');
  assert.equal(env.w({ action: 'push_subscribe', endpoint: APPLE }).keys, false);
  env.ingestAt('2026-12-18T09:10:00+09:00', hana('12/18 09:10', '4,500', '스타벅스'));
  assert.equal(env.sent[0].opts.payload, '');
  const phone = phoneKeys();
  assert.equal(env.w({ action: 'push_subscribe', endpoint: APPLE, keys: phone.keys }).keys, true);
  assert.equal(env.w({ action: 'push_subscribe', endpoint: APPLE }).keys, true, '옛 앱이 키 없이 올려도 그대로');
  const subs = plain(env.core.pushSubs_(env.repo));
  assert.equal(subs.length, 1);
  assert.equal(subs[0].p256dh, phone.keys.p256dh);
  env.ingestAt('2026-12-18T09:20:00+09:00', hana('12/18 09:20', '1,300', 'GS25'));
  assert.equal(decryptPush(env.sent[1].opts.payload, phone).data.k, 'payment');
});

test('밤사이 경계: 5시 59분은 미루고 6시 정각부터 바로, 묶음은 0~6시 것만', () => {
  const env = pushEnv('2026-12-18T00:00:00+09:00');
  subscribe(env);
  const a = env.ingestAt('2026-12-19T05:59:59+09:00', hana('12/19 05:59', '3,000', 'CU'));
  assert.equal(env.sent.length, 0);
  env.ingestAt('2026-12-19T06:00:00+09:00', hana('12/19 06:00', '2,000', 'GS25'));
  assert.equal(env.sent.length, 1, '6시 정각은 바로');
  env.w({ action: 'push_note' });
  env.clock.t = Date.parse('2026-12-19T06:05:00+09:00');
  assert.equal(env.core.pushMorningDue_(env.ctx), true);
  const m = plain(env.core.runMorningPush_(env.ctx));
  env.runJobs();
  assert.equal(m.count, 1);
  const n = env.w({ action: 'push_note' }).note;
  assert.equal(n.text, '밤사이 작성이 필요한 지출이 1건 있습니다.');
  assert.equal(n.url, `#/r/${a.id}?chain=1`);
});

test('밤사이 묶음은 6시 전이나 낮 12시 뒤에는 보내지 않는다', () => {
  const env = pushEnv('2026-12-18T00:00:00+09:00');
  subscribe(env);
  env.ingestAt('2026-12-19T03:00:00+09:00', hana('12/19 03:00', '3,000', 'CU'));
  env.clock.t = Date.parse('2026-12-19T05:50:00+09:00');
  assert.equal(env.core.pushMorningDue_(env.ctx), false);
  assert.equal(plain(env.core.runMorningPush_(env.ctx)).outside, true);
  env.clock.t = Date.parse('2026-12-19T12:10:00+09:00');
  assert.equal(env.core.pushMorningDue_(env.ctx), false);
  assert.equal(plain(env.core.runMorningPush_(env.ctx)).outside, true);
  env.runJobs();
  assert.equal(env.sent.length, 0);
});

test('Apps Script가 바이트 본문을 못 보내 예외가 나도 본문 없이 다시 보낸다', () => {
  const env = pushEnv('2026-12-18T09:00:00+09:00');
  env.w({ action: 'push_subscribe', endpoint: APPLE, keys: phoneKeys().keys });
  env.ctx.http = (url, opts) => { env.sent.push({ url, opts }); if (Array.isArray(opts.payload)) throw new Error('Invalid argument: payload'); return { code: 201, body: '' }; };
  env.ingestAt('2026-12-18T09:10:00+09:00', hana('12/18 09:10', '4,500', '스타벅스'));
  assert.equal(env.sent.length, 3, '암호화 두 번 (0이라 한 번 더), 본문 없이 한 번');
  const log = plainLast(env.core.readJsonSetting_(env.repo, 'push_log', []));
  assert.equal(log.sent[0].status, 201);
  assert.equal(log.sent[0].enc, false);
  assert.match(log.sent[0].enc_error, /Invalid argument/);
});

test('암호화 스위치: 끄면 키가 있어도 내용 없는 푸시를 보내고 폰이 되묻는다', () => {
  const env = pushEnv('2026-12-18T09:00:00+09:00');
  env.ctx.pushEncrypt = false;
  env.w({ action: 'push_subscribe', endpoint: APPLE, keys: phoneKeys().keys });
  env.ingestAt('2026-12-18T09:10:00+09:00', hana('12/18 09:10', '4,500', '스타벅스'));
  assert.equal(env.sent.length, 1);
  assert.equal(env.sent[0].opts.payload, '');
  assert.equal(env.sent[0].opts.headers['Content-Encoding'], undefined);
  assert.equal(plainLast(env.core.readJsonSetting_(env.repo, 'push_log', [])).sent[0].enc, false);
  assert.equal(env.w({ action: 'push_note' }).note.text, '작성이 필요한 지출이 있습니다.');
});

test('push_probe: 보고 토큰으로만, 시험 키로 암호화한 본문을 두 방식으로 보내고 Node가 푼다', () => {
  const env = pushEnv('2026-12-18T13:00:00+09:00');
  const phone = phoneKeys();
  const got = [];
  env.ctx.http = (url, opts) => { got.push({ url, opts }); return { code: 200, body: '{"data":"x"}' }; };
  assert.equal(env.post({ token: env.tokens.read, action: 'push_probe', keys: phone.keys }).error, 'forbidden');
  const report = env.w({ action: 'report_token' }).token;
  const r = env.post({ token: report, action: 'push_probe', keys: phone.keys });
  assert.equal(r.ok, true);
  assert.deepEqual(r.results.map((x) => x.mode), ['blob', 'array']);
  assert.equal(got.length, 2);
  assert.equal(got[0].url, 'https://httpbin.org/anything');
  assert.equal(got[0].opts.headers.Authorization, undefined, '서명은 보내지 않음');
  assert.equal(got[1].opts.rawArray, true);
  assert.equal(decryptPush(got[0].opts.payload, phone).data.id, 'PROBE');
  assert.equal(env.post({ token: report, action: 'push_probe', keys: { p256dh: 'x', auth: 'y' } }).error, 'bad_keys');
});

test('기본값: 시험 알림과 결제 알림 모두 암호화 (사용자 결정 「다시 켜」), push_ack는 쓰기 토큰으로 push_log에 남는다', () => {
  const env = pushEnv('2026-12-18T16:00:00+09:00');
  delete env.ctx.pushEncrypt;
  assert.equal(env.core.PUSH_ENCRYPT_, true);
  const phone = phoneKeys();
  env.w({ action: 'push_subscribe', endpoint: APPLE, keys: phone.keys });
  env.w({ action: 'push_test' });
  assert.equal(decryptPush(env.sent[0].opts.payload, phone).data.k, 'test');
  env.ingestAt('2026-12-18T16:10:00+09:00', hana('12/18 16:10', '4,500', '스타벅스'));
  assert.equal(decryptPush(env.sent[1].opts.payload, phone).data.k, 'payment');
  const a = env.w({ action: 'push_ack', note_id: 'N1', path: 'enc', ver: 'v55', ms: 120, len: 300, err: '' });
  assert.equal(a.ok, true);
  const last = plainLast(env.core.readJsonSetting_(env.repo, 'push_log', []));
  assert.deepEqual([last.kind, last.note_id, last.path, last.ver, last.ms, last.len], ['ack', 'N1', 'enc', 'v55', 120, 300]);
  assert.equal(env.post({ token: env.tokens.read, action: 'push_ack', path: 'enc' }).error, 'forbidden');
});
