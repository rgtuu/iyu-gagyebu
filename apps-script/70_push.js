/**
 * 웹 푸시 (FR-I10, FR-I13~I16, 사용자 결정 2026-12-15).
 *
 * 방식 (2026-12-18부터): 구독에 암호화 키가 있으면 문구, 열 주소, 기록 사본을 RFC 8291로 암호화해 담아 보낸다
 * (72_push_crypto.js). 서비스 워커는 받자마자 문구 한 줄로 알림을 띄우고 되묻지 않는다.
 * 키가 없거나 푸시 서비스가 암호화한 푸시를 거절하면 예전처럼 본문 없이 보내고 서비스 워커가 push_note로 되묻는다.
 * 잠금 화면 문구(가맹점, 금액 없음)는 서버가 정한다.
 *
 * Apps Script에는 타원곡선 서명이 없어서 P-256 ECDSA를 BigInt로 직접 계산한다.
 * BigInt 글자(0n)는 쓰지 않는다. 문법을 모르는 실행 환경에서도 다른 파일까지 깨지지 않게 하려고.
 * 서명 난수는 RFC 6979(HMAC-SHA256)로 정해서 난수원에 기대지 않는다.
 *
 * 실행 환경 함수 (Apps Script는 90_gas_main.js, 테스트는 test/helpers.js):
 *   sha256Bytes_(bytes) -> bytes, hmacSha256Bytes_(keyBytes, msgBytes) -> bytes, randomBytes_(n) -> bytes
 *
 * ctx에 더 받는 것 (없으면 푸시만 꺼진다):
 *   ctx.vapid: { get() -> 비밀키 hex 또는 null, set(hex) }   (스크립트 속성, 시트에 두지 않는다)
 *   ctx.http(url, { method, headers, payload }) -> { code, body }   (UrlFetchApp, payload는 문자열 또는 0~255 바이트 배열)
 *   ctx.after(fn)   응답을 보낸 뒤가 아니라 잠금을 푼 뒤에 할 일 (기록 저장을 먼저 끝내려고)
 */

// ---- 문구 (사용자 결정 2026-12-15: 한 줄, 「~다.」로 끝남, 가맹점과 금액 없음) ----

var PUSH_TEXT_ = {
  payment: function () { return '작성이 필요한 지출이 있습니다.'; },
  evening: function (n) { return '오늘 작성하지 않은 지출이 ' + n + '건 있습니다.'; },
  report: function () { return '이번 주 보고가 도착했습니다.'; },
  night: function (n) { return '밤사이 작성이 필요한 지출이 ' + n + '건 있습니다.'; },
  test: function () { return '알림이 켜졌습니다.'; }
};

var PUSH_SUBS_MAX_ = 5;
var PUSH_NOTES_MAX_ = 20;
var PUSH_LOG_MAX_ = 30;
var PUSH_NOTE_FRESH_MS_ = 24 * 60 * 60 * 1000;
var PUSH_JWT_TTL_SEC_ = 60 * 60;
// 밤사이 묶음: 0시부터 이 시각 전까지 받은 결제 (사용자 결정 2026-12-18: 0~6시, 전에는 0~8시).
var PUSH_MORNING_HOUR_ = 6;
// 묶음을 보내는 마지막 시각. 이 뒤에는 밤사이 알림을 보내지 않는다.
var PUSH_MORNING_LAST_HOUR_ = 12;
// 내용을 암호화해 담을지 (FR-I13). 12-18 13:12 알림이 안 떠 잠시 껐다가 워커 v55에서 뜨는 것을 확인하고 다시 켬 (사용자 결정 「다시 켜」).
// 끄면 내용 없는 푸시를 보내고 서비스 워커가 push_note로 문구를 받아 온다. ctx.pushEncrypt로 바꿀 수 있다(시험용).
var PUSH_ENCRYPT_ = true;
// 시험 알림은 암호화해 보낸다. 결제 알림을 건드리지 않고 폰 쪽을 가려 보려고 (2026-12-18).
var PUSH_ENCRYPT_TEST_ = true;
var PUSH_SUBJECT_ = 'https://rgtuu.github.io/iyu-gagyebu/';
// 서버가 요청을 보내는 곳이라 알려진 푸시 서비스만 받는다.
var PUSH_HOSTS_ = [/^web\.push\.apple\.com$/, /^fcm\.googleapis\.com$/, /^updates\.push\.services\.mozilla\.com$/, /^[a-z0-9-]+\.notify\.windows\.com$/];

// ---- 바이트 도구 ----

function utf8Bytes_(s) {
  var out = [];
  var str = unescape(encodeURIComponent(String(s)));
  for (var i = 0; i < str.length; i++) out.push(str.charCodeAt(i));
  return out;
}

var B64URL_ = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

function b64url_(bytes) {
  var out = '';
  for (var i = 0; i < bytes.length; i += 3) {
    var a = bytes[i], b = bytes[i + 1], c = bytes[i + 2];
    var n = (a << 16) | ((b || 0) << 8) | (c || 0);
    out += B64URL_[(n >> 18) & 63] + B64URL_[(n >> 12) & 63];
    if (i + 1 < bytes.length) out += B64URL_[(n >> 6) & 63];
    if (i + 2 < bytes.length) out += B64URL_[n & 63];
  }
  return out;
}

function hexToBytes_(hex) {
  var out = [];
  for (var i = 0; i < hex.length; i += 2) out.push(parseInt(hex.substr(i, 2), 16));
  return out;
}

function bytesToHex_(bytes) {
  return bytes.map(function (b) { return (b < 16 ? '0' : '') + b.toString(16); }).join('');
}

// ---- P-256 ----

var EC_ = null;

function ec_() {
  if (EC_) return EC_;
  if (typeof BigInt !== 'function') throw new Error('no BigInt');
  var B = function (h) { return BigInt('0x' + h); };
  EC_ = {
    p: B('ffffffff00000001000000000000000000000000ffffffffffffffffffffffff'),
    n: B('ffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551'),
    gx: B('6b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296'),
    gy: B('4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5'),
    zero: BigInt(0), one: BigInt(1), two: BigInt(2), three: BigInt(3), four: BigInt(4), eight: BigInt(8)
  };
  return EC_;
}

function modN_(x, m) {
  var r = x % m;
  return r < ec_().zero ? r + m : r;
}

function modPow_(base, exp, m) {
  var e = ec_();
  var result = e.one;
  base = modN_(base, m);
  while (exp > e.zero) {
    if (exp & e.one) result = (result * base) % m;
    base = (base * base) % m;
    exp = exp >> e.one;
  }
  return result;
}

/** 소수 법에서 역원 (페르마). */
function modInv_(x, m) {
  return modPow_(x, m - ec_().two, m);
}

/** 야코비 좌표 [X, Y, Z]. Z = 0이면 무한원점. a = -3인 곡선의 두 배 공식. */
function jDouble_(P) {
  var e = ec_(), p = e.p;
  if (P[2] === e.zero || P[1] === e.zero) return [e.one, e.one, e.zero];
  var delta = (P[2] * P[2]) % p;
  var gamma = (P[1] * P[1]) % p;
  var beta = (P[0] * gamma) % p;
  var alpha = (e.three * modN_(P[0] - delta, p) * (P[0] + delta)) % p;
  var x3 = modN_(alpha * alpha - e.eight * beta, p);
  var z3 = modN_((P[1] + P[2]) * (P[1] + P[2]) - gamma - delta, p);
  var y3 = modN_(alpha * (e.four * beta - x3) - e.eight * gamma * gamma, p);
  return [x3, y3, z3];
}

function jAdd_(P, Q) {
  var e = ec_(), p = e.p;
  if (P[2] === e.zero) return Q;
  if (Q[2] === e.zero) return P;
  var z1z1 = (P[2] * P[2]) % p;
  var z2z2 = (Q[2] * Q[2]) % p;
  var u1 = (P[0] * z2z2) % p;
  var u2 = (Q[0] * z1z1) % p;
  var s1 = (P[1] * Q[2] * z2z2) % p;
  var s2 = (Q[1] * P[2] * z1z1) % p;
  if (u1 === u2) return s1 === s2 ? jDouble_(P) : [e.one, e.one, e.zero];
  var h = modN_(u2 - u1, p);
  var r = modN_(s2 - s1, p);
  var hh = (h * h) % p;
  var hhh = (hh * h) % p;
  var x3 = modN_(r * r - hhh - e.two * u1 * hh, p);
  var y3 = modN_(r * (u1 * hh - x3) - s1 * hhh, p);
  var z3 = (h * P[2] * Q[2]) % p;
  return [x3, y3, z3];
}

/** k·G를 계산해 아핀 좌표 [x, y]로 돌려준다. */
function ecMulG_(k) {
  var e = ec_();
  var R = [e.one, e.one, e.zero];
  var bits = k.toString(2);
  var G = [e.gx, e.gy, e.one];
  for (var i = 0; i < bits.length; i++) {
    R = jDouble_(R);
    if (bits[i] === '1') R = jAdd_(R, G);
  }
  if (R[2] === e.zero) throw new Error('point at infinity');
  var zi = modInv_(R[2], e.p);
  var zi2 = (zi * zi) % e.p;
  return [(R[0] * zi2) % e.p, (R[1] * zi2 % e.p) * zi % e.p];
}

function bigToBytes32_(x) {
  var hex = x.toString(16);
  while (hex.length < 64) hex = '0' + hex;
  return hexToBytes_(hex);
}

function bytesToBig_(bytes) {
  return BigInt('0x' + (bytesToHex_(bytes) || '0'));
}

/** 공개키: 0x04 || X || Y (65바이트). */
function ecPublicKey_(dHex) {
  var pt = ecMulG_(BigInt('0x' + dHex));
  return [4].concat(bigToBytes32_(pt[0]), bigToBytes32_(pt[1]));
}

/** ES256 서명: r || s (64바이트). k는 RFC 6979로 정한다. */
function ecdsaSign_(dHex, msgBytes) {
  var e = ec_();
  var d = BigInt('0x' + dHex);
  var h1 = sha256Bytes_(msgBytes);
  var z = modN_(bytesToBig_(h1), e.n);
  var x = bigToBytes32_(d);
  var hb = bigToBytes32_(z);
  var V = [], K = [];
  for (var i = 0; i < 32; i++) { V.push(1); K.push(0); }
  K = hmacSha256Bytes_(K, V.concat([0], x, hb));
  V = hmacSha256Bytes_(K, V);
  K = hmacSha256Bytes_(K, V.concat([1], x, hb));
  V = hmacSha256Bytes_(K, V);
  for (var tries = 0; tries < 100; tries++) {
    V = hmacSha256Bytes_(K, V);
    var k = bytesToBig_(V);
    if (k >= e.one && k < e.n) {
      var r = modN_(ecMulG_(k)[0], e.n);
      if (r !== e.zero) {
        var s = modN_(modInv_(k, e.n) * (z + r * d), e.n);
        if (s !== e.zero) return bigToBytes32_(r).concat(bigToBytes32_(s));
      }
    }
    K = hmacSha256Bytes_(K, V.concat([0]));
    V = hmacSha256Bytes_(K, V);
  }
  throw new Error('sign failed');
}

// ---- VAPID ----

/** 비밀키(hex). 없으면 만들어 스크립트 속성에 둔다. */
function vapidKey_(ctx) {
  if (!ctx.vapid) return null;
  var hex = ctx.vapid.get();
  if (hex && /^[0-9a-f]{64}$/.test(hex)) return hex;
  var e = ec_();
  for (var i = 0; i < 10; i++) {
    var d = bytesToBig_(randomBytes_(32));
    if (d >= e.one && d < e.n) {
      hex = bytesToHex_(bigToBytes32_(d));
      ctx.vapid.set(hex);
      return hex;
    }
  }
  throw new Error('key failed');
}

function vapidPublic_(ctx) {
  var hex = vapidKey_(ctx);
  if (!hex) return null;
  var cached = ctx.kv && ctx.kv.get('vapid_pub');
  if (cached && cached.indexOf(hex.slice(0, 8) + ':') === 0) return cached.slice(9);
  var pub = b64url_(ecPublicKey_(hex));
  if (ctx.kv) ctx.kv.put('vapid_pub', hex.slice(0, 8) + ':' + pub, 21600);
  return pub;
}

/** 푸시 서비스(주소의 출처)마다 1시간짜리 JWT. 50분 동안 다시 쓴다. */
function vapidJwt_(ctx, audience) {
  var hex = vapidKey_(ctx);
  var cacheKey = 'vapid_jwt:' + audience;
  var cached = ctx.kv && ctx.kv.get(cacheKey);
  if (cached && cached.indexOf(hex.slice(0, 8) + ':') === 0) return cached.slice(9);
  var exp = Math.floor(ctx.now() / 1000) + PUSH_JWT_TTL_SEC_;
  var head = b64url_(utf8Bytes_(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  var body = b64url_(utf8Bytes_(JSON.stringify({ aud: audience, exp: exp, sub: PUSH_SUBJECT_ })));
  var input = head + '.' + body;
  var jwt = input + '.' + b64url_(ecdsaSign_(hex, utf8Bytes_(input)));
  if (ctx.kv) ctx.kv.put(cacheKey, hex.slice(0, 8) + ':' + jwt, 50 * 60);
  return jwt;
}

function pushEndpointOk_(endpoint) {
  if (typeof endpoint !== 'string' || endpoint.length > 1000) return false;
  var m = /^https:\/\/([a-z0-9.-]+)(\/[A-Za-z0-9._~:\/?#\[\]@!$&'()*+,;=%-]*)?$/.exec(endpoint);
  if (!m) return false;
  return PUSH_HOSTS_.some(function (re) { return re.test(m[1]); });
}

function pushOrigin_(endpoint) {
  return /^https:\/\/[^\/]+/.exec(endpoint)[0];
}

/** 푸시 요청. body(암호화한 바이트)가 없으면 본문 없는 푸시. Urgency high: 잠금 화면에서도 바로 오게. */
function buildPushRequest_(ctx, endpoint, body) {
  var jwt = vapidJwt_(ctx, pushOrigin_(endpoint));
  var headers = {
    TTL: '86400',
    Urgency: 'high',
    Authorization: 'vapid t=' + jwt + ', k=' + vapidPublic_(ctx)
  };
  if (body && body.length) {
    headers['Content-Encoding'] = 'aes128gcm';
    headers['Content-Type'] = 'application/octet-stream';
  }
  return { url: endpoint, method: 'post', headers: headers, payload: body && body.length ? body : '' };
}

// ---- 저장 (settings 탭: push_subs, push_notes, push_state) ----

function readJsonSetting_(repo, key, fallback) {
  var row = repo.getSetting(key);
  if (!row || !row.value) return fallback;
  try {
    var v = JSON.parse(row.value);
    return v === null || v === undefined ? fallback : v;
  } catch (e) {
    return fallback;
  }
}

function writeJsonSetting_(ctx, key, value) {
  ctx.repo.putSetting({ key: key, value: JSON.stringify(value), updated_at: kstIso_(ctx.now(), true) });
}

function pushSubs_(repo) {
  var list = readJsonSetting_(repo, 'push_subs', []);
  return Array.isArray(list) ? list.filter(function (s) { return s && pushEndpointOk_(s.endpoint); }) : [];
}

function pushState_(repo) {
  var st = readJsonSetting_(repo, 'push_state', {});
  return st && typeof st === 'object' && !Array.isArray(st) ? st : {};
}

/** 알림 한 건을 적어 두고, 잠금을 푼 뒤 보낼 일을 건다. */
function queuePush_(ctx, kind, extra, snap) {
  if (!ctx.vapid || !ctx.http || !pushSubs_(ctx.repo).length) return null;
  var notes = readJsonSetting_(ctx.repo, 'push_notes', []);
  if (!Array.isArray(notes)) notes = [];
  var note = { id: ulid_(ctx.now()), kind: kind, at: ctx.now(), shown: false };
  Object.keys(extra || {}).forEach(function (k) { note[k] = extra[k]; });
  notes.push(note);
  writeJsonSetting_(ctx, 'push_notes', notes.slice(-PUSH_NOTES_MAX_));
  var info = pushInfo_(ctx, note, snap);
  if (ctx.after) ctx.after(function () { return sendPushAll_(ctx, false, info); });
  else sendPushAll_(ctx, true, info);
  return note;
}

/** 결제 알림에 담을 기록 사본. 기록 화면이 서버를 다시 부르지 않고 그릴 만큼만. */
function pushSnap_(tx) {
  return {
    id: tx.id, merchant: tx.merchant, amount: tx.amount, amount_parsed: tx.amount_parsed,
    kind: tx.kind, source: tx.source, status: tx.status, occurred_at: tx.occurred_at
  };
}

/** 보낼 일에 넘기는 것: 기록용 정보와 암호화해 담을 내용. */
function pushInfo_(ctx, note, snap) {
  var out = noteOut_(note);
  var content = { v: 1, id: out.id, k: out.kind, t: out.text, u: out.url };
  if (snap) content.tx = snap;
  var info = {
    kind: note.kind, tx_id: note.tx_id || note.first_id || '', note_id: note.id,
    content: JSON.stringify(content), queued: Date.now()
  };
  if (ctx.started) info.ingest_ms = Date.now() - ctx.started;
  return info;
}

function pushSendOnce_(ctx, endpoint, body) {
  try {
    var req = buildPushRequest_(ctx, endpoint, body);
    return ctx.http(req.url, { method: req.method, headers: req.headers, payload: req.payload });
  } catch (e) {
    console.error('push send: ' + e);
    return { code: 0, body: 'error: ' + String(e && e.message || e).slice(0, 100) };
  }
}

/** 암호화한 푸시를 푸시 서비스가 거절한 것(구독이 없어진 404, 410은 빼고). 이때는 본문 없이 다시 보낸다. */
function pushEncRejected_(code) {
  return code >= 400 && code < 500 && code !== 404 && code !== 410 && code !== 429;
}

/**
 * 한 구독에 보낸다. 키가 있으면 암호화해 담고, 거절되거나 암호화가 실패하면 본문 없이 보낸다.
 * 0, 429, 5xx면 같은 방식으로 한 번 더. 돌려주는 것: { res, tries, enc, enc_ms, enc_error }
 */
function pushSendSub_(ctx, s, info) {
  var body = null, encMs = null, encError = '';
  var encOn = ctx.pushEncrypt !== undefined ? !!ctx.pushEncrypt : (PUSH_ENCRYPT_ || (PUSH_ENCRYPT_TEST_ && info && info.kind === 'test'));
  if (encOn && info && info.content && s.p256dh && s.auth) {
    var t0 = Date.now();
    try {
      body = encryptPushPayload_(s.p256dh, s.auth, info.content);
    } catch (e) {
      encError = 'encrypt: ' + String(e && e.message || e).slice(0, 60);
      console.error('push encrypt: ' + e);
    }
    encMs = Date.now() - t0;
  }
  var tries = 1;
  var res = pushSendOnce_(ctx, s.endpoint, body);
  if (pushRetryable_(res.code)) { res = pushSendOnce_(ctx, s.endpoint, body); tries++; }
  var enc = !!body;
  var wire = res.wire || null; // 암호화 본문이 그대로 나갔는지 (90_gas_main.js wireCheck_)
  // 0: Apps Script가 바이트 본문이나 헤더를 받지 않아 예외가 난 경우도 여기로 (본문 없이는 지금까지 늘 됐다).
  if (body && (pushEncRejected_(res.code) || res.code === 0)) {
    encError = 'rejected ' + res.code + ': ' + String(res.body || '').slice(0, 60);
    enc = false;
    res = pushSendOnce_(ctx, s.endpoint, null);
    tries++;
    if (pushRetryable_(res.code)) { res = pushSendOnce_(ctx, s.endpoint, null); tries++; }
  }
  return { res: res, tries: tries, enc: enc, enc_ms: encMs, enc_error: encError, wire: wire };
}

/** 답을 못 받았거나(0) 429, 5xx면 한 번 더 보낸다. */
function pushRetryable_(code) {
  return code === 0 || code === 429 || code >= 500;
}

/** settings 탭 push_log에 한 줄 더한다 (최근 PUSH_LOG_MAX_건). 잠금 안에서 부른다. */
function appendPushLog_(ctx, entry) {
  var log = readJsonSetting_(ctx.repo, 'push_log', []);
  if (!Array.isArray(log)) log = [];
  log.push(entry);
  writeJsonSetting_(ctx, 'push_log', log.slice(-PUSH_LOG_MAX_));
}

/**
 * 모든 구독에 보낸다. 없어진 구독(404, 410)은 지운다. insideLock: 이미 잠금 안이면 true.
 * 결과(호스트와 상태 코드만, 구독 주소 전체는 빼고)를 push_log에 남긴다 (FR-I13, 2026-12-17).
 */
function sendPushAll_(ctx, insideLock, info) {
  var sent = sendToSubs_(ctx, pushSubs_(ctx.repo), info);
  var save = function () { savePushResult_(ctx, info, sent, true); };
  try {
    if (insideLock) save(); else runLocked_(ctx, save);
  } catch (e) {
    console.error('push log: ' + e);
  }
  return sent.results;
}

/** 보내기만 한다 (시트에 쓰지 않음). 돌려주는 것: { results, gone, entry, allEnc } */
function sendToSubs_(ctx, subs, info) {
  var results = [];
  var gone = {};
  var encMs = null;
  subs.forEach(function (s) {
    var r = pushSendSub_(ctx, s, info);
    var res = r.res;
    if (res.code === 404 || res.code === 410) gone[s.endpoint] = true;
    if (r.enc_ms !== null) encMs = Math.max(encMs || 0, r.enc_ms);
    results.push({ host: /^https:\/\/([^\/]+)/.exec(s.endpoint)[1], status: res.code, body: String(res.body || '').slice(0, 200), tries: r.tries, enc: r.enc, enc_error: r.enc_error, wire: r.wire });
  });
  var entry = {
    at: kstIso_(ctx.now(), true),
    kind: (info && info.kind) || '',
    tx_id: (info && info.tx_id) || '',
    subs: subs.length,
    sent: results.map(function (r) {
      var o = { host: r.host, status: r.status, tries: r.tries, enc: r.enc };
      if (r.enc_error) o.enc_error = r.enc_error;
      if (r.wire) o.wire = r.wire;
      if (r.status < 200 || r.status >= 300) o.reason = r.body.slice(0, 80);
      return o;
    }),
    dropped: Object.keys(gone).length
  };
  if (encMs !== null) entry.enc_ms = encMs;
  if (info && info.ingest_ms !== undefined) entry.ingest_ms = info.ingest_ms;
  if (info && info.queued) entry.send_ms = Date.now() - info.queued;
  if (ctx.started) entry.total_ms = Date.now() - ctx.started;
  // 모든 구독에 암호화로 갔으면 폰이 되묻지 않으므로 받아 감으로 표시 (나중의 되묻기가 이 문구를 받아 가지 않게).
  var allEnc = results.length > 0 && results.every(function (r) { return r.enc && r.status >= 200 && r.status < 300; });
  return { results: results, gone: gone, entry: entry, allEnc: allEnc };
}

/** 보낸 결과를 시트에 남긴다. 잠금 안에서 부른다. markNote: 이미 적어 둔 알림 문구를 받아 감으로 표시할지. */
function savePushResult_(ctx, info, sent, markNote) {
  if (sent.entry.dropped) {
    writeJsonSetting_(ctx, 'push_subs', pushSubs_(ctx.repo).filter(function (s) { return !sent.gone[s.endpoint]; }));
  }
  if (markNote && sent.allEnc && info && info.note_id) {
    var notes = readJsonSetting_(ctx.repo, 'push_notes', []);
    if (Array.isArray(notes)) {
      var hit = false;
      notes.forEach(function (n) { if (n.id === info.note_id && !n.shown) { n.shown = true; n.via = 'push'; hit = true; } });
      if (hit) writeJsonSetting_(ctx, 'push_notes', notes);
    }
  }
  appendPushLog_(ctx, sent.entry);
}

/**
 * 결제 알림을 먼저 보낸다 (사용자 결정 2026-12-18: 「알림 먼저 보내게 해」). ingest가 잠금 안에서
 * 같은 원문 확인과 문자 읽기를 끝낸 뒤, 시트에 쓰기 전에 부른다. 보내지 않으면 null.
 * 알림 문구와 push_log는 기록을 쓴 뒤 pushAfterSave_가 남긴다. 폰의 되묻기는 같은 잠금을 기다리므로 그 뒤에 받아 간다.
 */
function pushBeforeSave_(ctx, tx) {
  if (!isPushPayment_(tx) || pushDeferred_(ctx)) return null;
  if (!ctx.vapid || !ctx.http) return null;
  var subs = pushSubs_(ctx.repo);
  if (!subs.length) return null;
  var note = { id: ulid_(ctx.now()), kind: 'payment', at: ctx.now(), shown: false, tx_id: tx.id };
  var info = pushInfo_(ctx, note, pushSnap_(tx));
  return { note: note, info: info, sent: sendToSubs_(ctx, subs, info) };
}

/** 기록을 쓴 뒤: 알림 문구(암호화로 다 갔으면 받아 감)와 결과를 남긴다. saveError면 기록을 못 쓴 것. */
function pushAfterSave_(ctx, pushed, saveError) {
  if (saveError) {
    pushed.sent.entry.save_error = String(saveError && saveError.message || saveError).slice(0, 80);
  } else {
    var notes = readJsonSetting_(ctx.repo, 'push_notes', []);
    if (!Array.isArray(notes)) notes = [];
    if (pushed.sent.allEnc) { pushed.note.shown = true; pushed.note.via = 'push'; }
    notes.push(pushed.note);
    writeJsonSetting_(ctx, 'push_notes', notes.slice(-PUSH_NOTES_MAX_));
  }
  // 요청이 서버에 닿고 시트 일을 다 끝내기까지 (단축어가 기다리는 서버 쪽 시간, 이 뒤로는 로그 한 줄과 응답만 남음)
  if (ctx.started) pushed.sent.entry.saved_ms = Date.now() - ctx.started;
  savePushResult_(ctx, pushed.info, pushed.sent, false);
}

/** 무엇에 대한 알림인지와 누르면 열 주소. */
function noteOut_(note) {
  var text = note.kind === 'payment' ? PUSH_TEXT_.payment()
    : note.kind === 'evening' ? PUSH_TEXT_.evening(note.count)
      : note.kind === 'night' ? PUSH_TEXT_.night(note.count)
        : note.kind === 'report' ? PUSH_TEXT_.report()
          : PUSH_TEXT_.test();
  var url = '#/';
  if (note.kind === 'payment' && note.tx_id) url = '#/r/' + note.tx_id + '?push=1';
  else if ((note.kind === 'evening' || note.kind === 'night') && note.first_id) url = '#/r/' + note.first_id + '?chain=1';
  else if (note.kind === 'report') url = '#/report';
  return { id: note.id, kind: note.kind, text: text, url: url };
}

// ---- 언제 보내나 ----

/** 바로 알림 대상: 하나 카드나 계좌로 나간 결제 중 이유를 적어야 하는 것 (금액을 못 읽은 것 포함). */
function isPushPayment_(tx) {
  return !!tx && !tx.deleted && tx.kind === 'PAYMENT'
    && (tx.source === 'HANA_BANK' || tx.source === 'HANA_CARD')
    && tx.status !== 'DONE';
}

function kstDayKey_(ms) {
  var p = kstParts_(ms);
  return p.y + '-' + (p.mo < 10 ? '0' : '') + p.mo + '-' + (p.d < 10 ? '0' : '') + p.d;
}

/** 서버가 받은 시각이 밤 12시~아침 6시이고 오늘 아침 묶음을 아직 안 보냈으면 미룬다. 6시 정각부터는 바로 보낸다. */
function pushDeferred_(ctx) {
  var now = ctx.now();
  return kstParts_(now).h < PUSH_MORNING_HOUR_ && pushState_(ctx.repo).morning_done !== kstDayKey_(now);
}

/** 밤사이 묶음을 보낼 시간대인지 (시트를 읽지 않고 시각만 본다). */
function pushMorningDue_(ctx) {
  var h = kstParts_(ctx.now()).h;
  return h >= PUSH_MORNING_HOUR_ && h < PUSH_MORNING_LAST_HOUR_;
}

/** 문자 기록을 저장한 뒤 알림을 건다 (ingest는 pushBeforeSave_로 먼저 보낸다. 시험과 다른 곳에서 쓸 때를 위해 둔다). */
function onIngestedForPush_(ctx, tx) {
  if (!isPushPayment_(tx) || pushDeferred_(ctx)) return;
  queuePush_(ctx, 'payment', { tx_id: tx.id }, pushSnap_(tx));
}

/** 주간 보고를 저장한 뒤 부른다. 같은 주는 한 번만. */
function onReportSavedForPush_(ctx, week) {
  var st = pushState_(ctx.repo);
  if (st.report_week === week) return;
  if (!queuePush_(ctx, 'report', { week: week })) return;
  st.report_week = week;
  writeJsonSetting_(ctx, 'push_state', st);
}

function pendingToday_(ctx, fromMs, toMs, field, filter) {
  return liveTransactions_(ctx.repo).filter(function (t) {
    var at = Date.parse(t[field]);
    return (t.status === 'PENDING_REASON' || t.status === 'PARSE_FAILED') && at >= fromMs && at < toMs && (!filter || filter(t));
  }).sort(function (a, b) { return Date.parse(a.occurred_at) - Date.parse(b.occurred_at); });
}

function kstDayStart_(ms) {
  var p = kstParts_(ms);
  return Date.UTC(p.y, p.mo - 1, p.d) - KST_OFFSET_MS_;
}

/** 세기 전에 구독 기록을 고친다 (FR-H12). 실패해도 알림은 그대로 보낸다. */
function healSubscriptionsSafe_(ctx) {
  try { healSubscriptions_(ctx); } catch (e) { console.error('subscription heal: ' + e); }
}

/** 밤 10시 트리거: 오늘 이유가 빈 결제가 있으면 한 번. */
function runEveningPush_(ctx) {
  var now = ctx.now();
  var day = kstDayKey_(now);
  var st = pushState_(ctx.repo);
  if (st.evening_done === day) return { ok: true, sent: false };
  healSubscriptionsSafe_(ctx);
  var start = kstDayStart_(now);
  var list = pendingToday_(ctx, start, start + DAY_MS_, 'occurred_at');
  st.evening_done = day;
  writeJsonSetting_(ctx, 'push_state', st);
  if (!list.length) return { ok: true, sent: false, count: 0 };
  queuePush_(ctx, 'evening', { count: list.length, first_id: list[0].id });
  return { ok: true, sent: true, count: list.length };
}

/** 아침 묶음: 밤사이(서버가 받은 시각 0~6시) 들어와 아직 이유가 빈 결제를 묶어서 한 번. 6시 뒤 첫 10분 트리거가 부르고 8시 트리거는 예비다. */
function runMorningPush_(ctx) {
  var now = ctx.now();
  var day = kstDayKey_(now);
  var st = pushState_(ctx.repo);
  if (st.morning_done === day) return { ok: true, sent: false };
  // 6시 전에는 아직 밤사이다. 낮 12시가 넘었으면 밤사이 알림을 보내지 않는다 (10분 트리거가 부르므로).
  var hour = kstParts_(now).h;
  if (hour < PUSH_MORNING_HOUR_ || hour >= PUSH_MORNING_LAST_HOUR_) return { ok: true, sent: false, outside: true };
  healSubscriptionsSafe_(ctx);
  var start = kstDayStart_(now);
  var end = Math.min(now + 1, start + PUSH_MORNING_HOUR_ * 60 * 60 * 1000);
  var list = pendingToday_(ctx, start, end, 'received_at', isPushPayment_);
  st.morning_done = day;
  writeJsonSetting_(ctx, 'push_state', st);
  if (!list.length) return { ok: true, sent: false, count: 0 };
  queuePush_(ctx, 'night', { count: list.length, first_id: list[0].id });
  return { ok: true, sent: true, count: list.length };
}

// ---- API 동작 ----

/** push_key (읽기): 구독에 쓰는 공개키. */
function actionPushKey_(req, ctx) {
  if (!ctx.vapid) return fail_('push_unavailable');
  return { ok: true, key: vapidPublic_(ctx) };
}

/** push_subscribe (쓰기): { endpoint, keys: { p256dh, auth } }. 키는 v53 앱부터 보낸다. 없으면 본문 없이 보낸다. */
function actionPushSubscribe_(req, ctx) {
  if (!ctx.vapid) return fail_('push_unavailable');
  if (!pushEndpointOk_(req.endpoint)) return fail_('bad_endpoint');
  var keys = null;
  if (req.keys !== undefined && req.keys !== null) {
    keys = pushKeysOk_(req.keys);
    if (!keys) return fail_('bad_keys');
  }
  var before = pushSubs_(ctx.repo);
  var old = before.filter(function (s) { return s.endpoint === req.endpoint; })[0];
  var added = !old;
  var subs = before.filter(function (s) { return s.endpoint !== req.endpoint; });
  var sub = { endpoint: req.endpoint, at: kstIso_(ctx.now(), true) };
  // 키를 안 보낸 옛 앱이면 저장된 키를 그대로 둔다.
  if (keys) { sub.p256dh = keys.p256dh; sub.auth = keys.auth; } else if (old && old.p256dh && old.auth) { sub.p256dh = old.p256dh; sub.auth = old.auth; }
  var keysNew = !!keys && !(old && old.p256dh === keys.p256dh && old.auth === keys.auth);
  subs.push(sub);
  writeJsonSetting_(ctx, 'push_subs', subs.slice(-PUSH_SUBS_MAX_));
  var count = Math.min(subs.length, PUSH_SUBS_MAX_);
  // 서버에 없던 주소가 들어오면 남긴다: 앱이 켜질 때 되살린 것인지 알 수 있게 (FR-I13, 2026-12-17).
  if (added || keysNew) appendPushLog_(ctx, { at: kstIso_(ctx.now(), true), kind: 'subscribe', host: /^https:\/\/([^\/]+)/.exec(req.endpoint)[1], subs: count, added: added, keys: !!sub.p256dh });
  return { ok: true, count: count, added: added, keys: !!sub.p256dh };
}

/** 구독 키: p256dh는 65바이트(0x04로 시작), auth는 16바이트. 맞으면 base64url 그대로 돌려준다. */
function pushKeysOk_(k) {
  if (!k || typeof k !== 'object' || typeof k.p256dh !== 'string' || typeof k.auth !== 'string') return null;
  if (k.p256dh.length > 120 || k.auth.length > 40) return null;
  var p = b64urlToBytes_(k.p256dh), a = b64urlToBytes_(k.auth);
  if (!p || p.length !== 65 || p[0] !== 4 || !a || a.length !== 16) return null;
  return { p256dh: k.p256dh.replace(/=+$/, ''), auth: k.auth.replace(/=+$/, '') };
}

/** push_unsubscribe (쓰기): { endpoint }. 없어도 성공. */
function actionPushUnsubscribe_(req, ctx) {
  if (typeof req.endpoint !== 'string') return fail_('bad_endpoint');
  var subs = pushSubs_(ctx.repo);
  var left = subs.filter(function (s) { return s.endpoint !== req.endpoint; });
  if (left.length !== subs.length) writeJsonSetting_(ctx, 'push_subs', left);
  return { ok: true, count: left.length };
}

/** push_test (쓰기): 「알림이 켜졌습니다.」를 바로 보내고 푸시 서비스의 답(상태 코드)을 돌려준다. */
function actionPushTest_(req, ctx) {
  if (!ctx.vapid || !ctx.http) return fail_('push_unavailable');
  if (!pushSubs_(ctx.repo).length) return fail_('no_subscription');
  var notes = readJsonSetting_(ctx.repo, 'push_notes', []);
  if (!Array.isArray(notes)) notes = [];
  var note = { id: ulid_(ctx.now()), kind: 'test', at: ctx.now(), shown: false };
  notes.push(note);
  writeJsonSetting_(ctx, 'push_notes', notes.slice(-PUSH_NOTES_MAX_));
  var t0 = Date.now();
  var results = sendPushAll_(ctx, true, pushInfo_(ctx, note, null));
  return { ok: true, results: results, ms: Date.now() - t0 };
}

/**
 * push_note (쓰기): 서비스 워커가 푸시를 받으면 부른다.
 * 아직 안 띄운 알림 중 가장 오래된 것을 돌려주고 띄운 것으로 표시한다.
 * 없으면 가장 최근 것을 다시 준다 (푸시가 두 번 와도 빈 알림이 뜨지 않게).
 */
/**
 * push_log (쓰기 또는 보고 토큰): 알림이 서버에서 나갔는지 보는 것 (FR-I13, 2026-12-17).
 * -> { subs: 구독 수, hosts, log: 최근 전송과 되살린 구독, notes: 최근 알림 문구 목록(폰이 받아 갔으면 shown) }
 * 구독 주소 전체와 토큰은 돌려주지 않는다.
 */
function actionPushLog_(req, ctx) {
  var subs = pushSubs_(ctx.repo);
  var log = readJsonSetting_(ctx.repo, 'push_log', []);
  var notes = readJsonSetting_(ctx.repo, 'push_notes', []);
  return {
    ok: true,
    subs: subs.length,
    hosts: subs.map(function (s) { return { host: /^https:\/\/([^\/]+)/.exec(s.endpoint)[1], at: s.at || '' }; }),
    log: Array.isArray(log) ? log : [],
    notes: (Array.isArray(notes) ? notes : []).map(function (n) {
      var o = { kind: n.kind, at: kstIso_(Number(n.at), true), tx_id: n.tx_id || n.first_id || '', shown: !!n.shown };
      if (n.stale) o.stale = true;
      return o;
    })
  };
}

/**
 * 결제 알림인데 그 기록에 이미 이유를 적었거나 지웠으면 늦은 알림이다.
 * 폰이 받아 가지 못한 알림이 남아 다음 알림(밤 10시 등)의 문구와 주소를 가로채지 않게 건너뛴다 (2026-12-17).
 */
function pushNoteStale_(repo, note) {
  if (note.kind !== 'payment' || !note.tx_id) return false;
  var tx = repo.findTransactionById(note.tx_id);
  return !tx || !!tx.deleted || tx.status === 'DONE';
}

function actionPushNote_(req, ctx) {
  var notes = readJsonSetting_(ctx.repo, 'push_notes', []);
  if (!Array.isArray(notes) || !notes.length) return { ok: true, note: null };
  var now = ctx.now();
  var pick = null;
  var changed = false;
  for (var i = 0; i < notes.length; i++) {
    if (notes[i].shown || now - Number(notes[i].at) >= PUSH_NOTE_FRESH_MS_) continue;
    if (pushNoteStale_(ctx.repo, notes[i])) { notes[i].shown = true; notes[i].stale = true; changed = true; continue; }
    pick = notes[i];
    break;
  }
  if (pick) {
    pick.shown = true;
    changed = true;
  }
  if (changed) writeJsonSetting_(ctx, 'push_notes', notes);
  if (!pick) {
    pick = notes[notes.length - 1];
  }
  return { ok: true, note: noteOut_(pick) };
}

// ---- 암호화 본문 점검 (2026-12-18) ----

var PUSH_PROBE_URL_ = 'https://httpbin.org/anything';

/**
 * push_probe (보고 토큰): 집 PC가 만든 시험용 키로 꾸민 본문을 암호화해 되돌려 주는 서비스(httpbin)로 보낸다.
 * Apps Script가 실제로 보낸 바이트를 PC가 받아 풀어 본다. Blob으로 넘길 때와 바이트 배열로 넘길 때를 둘 다 보낸다.
 * 사용자 기록과 구독 주소와 서명은 담지 않는다.
 */
function actionPushProbe_(req, ctx) {
  if (!ctx.http) return fail_('push_unavailable');
  var keys = pushKeysOk_(req.keys);
  if (!keys) return fail_('bad_keys');
  var text = JSON.stringify({ v: 1, id: 'PROBE', k: 'payment', t: '작성이 필요한 지출이 있습니다.', u: '#/r/PROBE?push=1',
    tx: { id: 'PROBE', merchant: '시험가맹점', amount: -4500, amount_parsed: 4500, kind: 'PAYMENT', source: 'HANA_BANK', status: 'PENDING_REASON', occurred_at: '2026-12-18T00:00:00+09:00' } });
  var body = encryptPushPayload_(keys.p256dh, keys.auth, text);
  var results = ['blob', 'array'].map(function (mode) {
    var r = ctx.http(PUSH_PROBE_URL_, {
      method: 'post',
      headers: { 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', TTL: '60' },
      payload: body, rawArray: mode === 'array'
    });
    return { mode: mode, code: r.code, echo: String(r.body || '').slice(0, 6000) };
  });
  return { ok: true, len: body.length, results: results };
}

/** push_ack (쓰기): 서비스 워커가 알림을 띄운 뒤 알린다. { note_id, path(enc|fetch|fallback|error), ver, ms, len, err } */
function actionPushAck_(req, ctx) {
  var s = function (v, n) { return typeof v === 'string' ? v.slice(0, n) : ''; };
  var num = function (v) { var x = Number(v); return isFinite(x) ? Math.max(0, Math.min(x, 600000)) : 0; };
  var entry = { at: kstIso_(ctx.now(), true), kind: 'ack', note_id: s(req.note_id, 40), path: s(req.path, 12), ver: s(req.ver, 8), ms: num(req.ms), len: num(req.len) };
  if (req.err) entry.err = s(req.err, 80);
  appendPushLog_(ctx, entry);
  return { ok: true };
}
