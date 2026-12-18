/**
 * 내용을 담은 웹 푸시: RFC 8291 (aes128gcm) 암호화 (FR-I13, 사용자 결정 2026-12-18).
 *
 * Apps Script에는 ECDH와 AES가 없어서 직접 계산한다.
 *   ECDH P-256: 70_push.js의 곡선 계산(jDouble_, jAdd_, modInv_)을 그대로 쓴다.
 *   HKDF-SHA256: hmacSha256Bytes_ (실행 환경 함수)로 만든다.
 *   AES-128-GCM: 아래에 블록 암호화와 GHASH를 짰다. 시험은 FIPS-197 시험값과 Node crypto로 풀기.
 * 바이트는 0~255 숫자 배열이다. BigInt 글자(0n)는 쓰지 않는다 (70_push.js와 같은 이유).
 */

var PUSH_RECORD_SIZE_ = 4096;

/** base64url 글자 -> 바이트. 틀린 글자가 있으면 null. */
function b64urlToBytes_(s) {
  if (typeof s !== 'string' || !/^[A-Za-z0-9_-]*={0,2}$/.test(s)) return null;
  var A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  var str = s.replace(/=+$/, '');
  var out = [];
  var buf = 0, bits = 0;
  for (var i = 0; i < str.length; i++) {
    buf = (buf << 6) | A.indexOf(str.charAt(i));
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out.push((buf >> bits) & 255);
    }
  }
  return out;
}

/** k·P (P는 아핀 [x, y]). ecMulG_와 같은 방식. */
function ecMulPoint_(k, P) {
  var e = ec_();
  var R = [e.one, e.one, e.zero];
  var Q = [P[0], P[1], e.one];
  var bits = k.toString(2);
  for (var i = 0; i < bits.length; i++) {
    R = jDouble_(R);
    if (bits.charAt(i) === '1') R = jAdd_(R, Q);
  }
  if (R[2] === e.zero) throw new Error('point at infinity');
  var zi = modInv_(R[2], e.p);
  var zi2 = (zi * zi) % e.p;
  return [(R[0] * zi2) % e.p, (R[1] * zi2 % e.p) * zi % e.p];
}

/** 받은 공개키(65바이트, 0x04 X Y)가 곡선 위의 점인지. */
function ecOnCurve_(x, y) {
  var e = ec_(), p = e.p;
  if (x <= e.zero || x >= p || y <= e.zero || y >= p) return false;
  var b = BigInt('0x5ac635d8aa3a93e7b3ebbd55769886bc651d06b0cc53b0f63bce3c3e27d2604b');
  var lhs = (y * y) % p;
  var rhs = modN_(x * x % p * x - e.three * x + b, p);
  return lhs === rhs;
}

// ---- AES-128 (암호화 방향만) ----

var AES_SBOX_ = null;

function aesSbox_() {
  if (AES_SBOX_) return AES_SBOX_;
  var s = [];
  var p = 1, q = 1;
  do {
    p = p ^ ((p << 1) & 255) ^ (p & 128 ? 0x1b : 0);
    q ^= q << 1; q ^= q << 2; q ^= q << 4; q &= 255;
    if (q & 128) q ^= 0x09;
    var x = q ^ (((q << 1) | (q >> 7)) & 255) ^ (((q << 2) | (q >> 6)) & 255) ^ (((q << 3) | (q >> 5)) & 255) ^ (((q << 4) | (q >> 4)) & 255);
    s[p] = (x ^ 0x63) & 255;
  } while (p !== 1);
  s[0] = 0x63;
  AES_SBOX_ = s;
  return s;
}

function aesXtime_(a) {
  return ((a << 1) ^ (a & 128 ? 0x1b : 0)) & 255;
}

function aesExpandKey_(key) {
  var S = aesSbox_();
  var w = key.slice();
  var rcon = 1;
  for (var i = 16; i < 176; i += 4) {
    var t = w.slice(i - 4, i);
    if (i % 16 === 0) {
      t = [S[t[1]] ^ rcon, S[t[2]], S[t[3]], S[t[0]]];
      rcon = aesXtime_(rcon);
    }
    for (var j = 0; j < 4; j++) w.push(w[i - 16 + j] ^ t[j]);
  }
  return w;
}

var AES_SHIFT_ = [0, 5, 10, 15, 4, 9, 14, 3, 8, 13, 2, 7, 12, 1, 6, 11];

function aesBlock_(w, input) {
  var S = aesSbox_();
  var s = [], i, r, c, j;
  for (i = 0; i < 16; i++) s.push(input[i] ^ w[i]);
  for (r = 1; r <= 10; r++) {
    var t = [];
    for (i = 0; i < 16; i++) t.push(S[s[AES_SHIFT_[i]]]);
    if (r < 10) {
      var m = [];
      for (c = 0; c < 4; c++) {
        var a = t.slice(c * 4, c * 4 + 4);
        var all = a[0] ^ a[1] ^ a[2] ^ a[3];
        for (j = 0; j < 4; j++) m.push(a[j] ^ all ^ aesXtime_(a[j] ^ a[(j + 1) % 4]));
      }
      t = m;
    }
    for (i = 0; i < 16; i++) t[i] ^= w[r * 16 + i];
    s = t;
  }
  return s;
}

// ---- GCM ----

/** GF(2^128) 곱 (바이트 16개씩). */
function gcmMul_(X, Y) {
  var Z = [], V = Y.slice(), i, j;
  for (i = 0; i < 16; i++) Z.push(0);
  for (i = 0; i < 128; i++) {
    if ((X[i >> 3] >> (7 - (i & 7))) & 1) {
      for (j = 0; j < 16; j++) Z[j] ^= V[j];
    }
    var lsb = V[15] & 1;
    for (j = 15; j > 0; j--) V[j] = ((V[j] >> 1) | ((V[j - 1] & 1) << 7)) & 255;
    V[0] >>= 1;
    if (lsb) V[0] ^= 0xe1;
  }
  return Z;
}

/** AES-128-GCM 암호화 (추가 인증 데이터 없음). 암호문 뒤에 태그 16바이트를 붙여 돌려준다. */
function aesGcmEncrypt_(key, iv12, pt) {
  var w = aesExpandKey_(key);
  var zero = [], i, j;
  for (i = 0; i < 16; i++) zero.push(0);
  var H = aesBlock_(w, zero);
  var J0 = iv12.concat([0, 0, 0, 1]);
  var ctr = J0.slice();
  var ct = [];
  for (i = 0; i < pt.length; i += 16) {
    for (j = 15; j >= 12; j--) { ctr[j] = (ctr[j] + 1) & 255; if (ctr[j]) break; }
    var ks = aesBlock_(w, ctr);
    for (j = 0; j < 16 && i + j < pt.length; j++) ct.push(pt[i + j] ^ ks[j]);
  }
  var X = zero.slice();
  for (i = 0; i < ct.length; i += 16) {
    for (j = 0; j < 16; j++) X[j] ^= (i + j < ct.length ? ct[i + j] : 0);
    X = gcmMul_(X, H);
  }
  var bitsLen = ct.length * 8;
  var len = zero.slice();
  for (i = 0; i < 4; i++) len[15 - i] = (bitsLen >>> (8 * i)) & 255;
  for (j = 0; j < 16; j++) X[j] ^= len[j];
  X = gcmMul_(X, H);
  var e0 = aesBlock_(w, J0);
  var tag = [];
  for (j = 0; j < 16; j++) tag.push(e0[j] ^ X[j]);
  return ct.concat(tag);
}

// ---- RFC 8291 ----

/**
 * 구독 키(p256dh 65바이트, auth 16바이트)로 글자를 암호화해 푸시 본문(바이트)을 만든다.
 * 본문 = salt(16) || 레코드 크기(4) || 키 길이(1) || 서버 임시 공개키(65) || 암호문과 태그.
 */
function encryptPushPayload_(p256dh, auth, text) {
  var e = ec_();
  var ua = b64urlToBytes_(p256dh);
  var authBytes = b64urlToBytes_(auth);
  if (!ua || ua.length !== 65 || ua[0] !== 4 || !authBytes || authBytes.length !== 16) throw new Error('bad subscription keys');
  var uaPt = [bytesToBig_(ua.slice(1, 33)), bytesToBig_(ua.slice(33, 65))];
  if (!ecOnCurve_(uaPt[0], uaPt[1])) throw new Error('bad subscription keys');
  var asPriv = null;
  for (var i = 0; i < 10 && !asPriv; i++) {
    var d = bytesToBig_(randomBytes_(32));
    if (d >= e.one && d < e.n) asPriv = d;
  }
  if (!asPriv) throw new Error('key failed');
  var asPt = ecMulG_(asPriv);
  var asPublic = [4].concat(bigToBytes32_(asPt[0]), bigToBytes32_(asPt[1]));
  var shared = bigToBytes32_(ecMulPoint_(asPriv, uaPt)[0]);
  var prkKey = hmacSha256Bytes_(authBytes, shared);
  var ikm = hmacSha256Bytes_(prkKey, utf8Bytes_('WebPush: info\u0000').concat(ua, asPublic, [1]));
  var salt = randomBytes_(16);
  var prk = hmacSha256Bytes_(salt, ikm);
  var cek = hmacSha256Bytes_(prk, utf8Bytes_('Content-Encoding: aes128gcm\u0000').concat([1])).slice(0, 16);
  var nonce = hmacSha256Bytes_(prk, utf8Bytes_('Content-Encoding: nonce\u0000').concat([1])).slice(0, 12);
  var body = aesGcmEncrypt_(cek, nonce, utf8Bytes_(text).concat([2]));
  var rs = PUSH_RECORD_SIZE_;
  var header = salt.concat([(rs >>> 24) & 255, (rs >>> 16) & 255, (rs >>> 8) & 255, rs & 255], [65], asPublic);
  return header.concat(body);
}
