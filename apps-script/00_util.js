/**
 * 공통 도구.
 * Apps Script와 Node 테스트가 이 폴더의 파일을 그대로 함께 쓴다.
 * Apps Script는 모든 파일이 전역을 공유하므로 모듈 문법 없이 전역 함수만 둔다.
 * sha256Hex_(text)와 randomBytes_(n)는 실행 환경이 따로 넣어 준다
 * (Apps Script는 90_gas_main.js, Node는 test/helpers.js).
 */

var KST_OFFSET_MS_ = 9 * 60 * 60 * 1000;
var DAY_MS_ = 24 * 60 * 60 * 1000;
var CROCKFORD_ = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

function pad_(n, width) {
  var s = String(n);
  while (s.length < (width || 2)) s = '0' + s;
  return s;
}

/** 밀리초 시각을 한국 시각의 연월일시분초로 나눈다. */
function kstParts_(ms) {
  var d = new Date(ms + KST_OFFSET_MS_);
  return {
    y: d.getUTCFullYear(), mo: d.getUTCMonth() + 1, d: d.getUTCDate(),
    h: d.getUTCHours(), mi: d.getUTCMinutes(), s: d.getUTCSeconds(), ms: d.getUTCMilliseconds()
  };
}

/** 밀리초 시각을 +09:00 ISO 8601 문자열로 바꾼다. withMs면 밀리초까지 쓴다. */
function kstIso_(ms, withMs) {
  var p = kstParts_(ms);
  return p.y + '-' + pad_(p.mo) + '-' + pad_(p.d) + 'T' + pad_(p.h) + ':' + pad_(p.mi) + ':' + pad_(p.s) +
    (withMs ? '.' + pad_(p.ms, 3) : '') + '+09:00';
}

/** 한국 시각 연월일시분이 실제로 있는 날짜면 ISO 문자열을, 아니면 null을 돌려준다. */
function kstIsoFromParts_(y, mo, d, h, mi) {
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59) return null;
  var ms = Date.UTC(y, mo - 1, d, h, mi) - KST_OFFSET_MS_;
  var p = kstParts_(ms);
  if (p.y !== y || p.mo !== mo || p.d !== d) return null;
  return kstIso_(ms, false);
}

/** 시간대가 붙은 ISO 8601 문자열만 받는다. 아니면 NaN. */
function parseIsoMs_(s) {
  if (typeof s !== 'string') return NaN;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/.test(s)) return NaN;
  return Date.parse(s);
}

/** 줄바꿈을 \n으로 맞추고 보이지 않는 문자와 앞뒤 공백을 지운다. */
function normalizeRaw_(text) {
  return String(text).replace(/\r\n?/g, '\n').replace(/[​﻿]/g, '').trim();
}

/** "1,234" 또는 "1234" 꼴만 정수로 바꾼다. 아니면 null. */
function parseAmount_(s) {
  if (!/^(\d{1,3}(,\d{3})+|\d+)$/.test(String(s))) return null;
  var n = Number(String(s).replace(/,/g, ''));
  return n <= 1e12 ? n : null;
}

function isValidAmount_(n) {
  return typeof n === 'number' && Number.isInteger(n) && Math.abs(n) <= 1e12;
}

/** 금액(숫자 뒤에 원)이 아닌 4자리 이상 연속 숫자를 ***로 가린다. */
function maskLongDigits_(text) {
  return String(text).replace(/\d[\d,]*\s*원|\d{4,}/g, function (m) {
    return /원$/.test(m) ? m : '***';
  });
}

function truncate_(s, n) {
  s = s === null || s === undefined ? '' : String(s);
  return s.length > n ? s.slice(0, n) : s;
}

/** 길이가 달라도 끝까지 비교하는 상수 시간 문자열 비교. */
function safeEqual_(a, b) {
  a = typeof a === 'string' ? a : '';
  b = typeof b === 'string' ? b : '';
  var len = Math.max(a.length, b.length);
  var diff = a.length ^ b.length;
  for (var i = 0; i < len; i++) {
    diff |= (a.charCodeAt(i) | 0) ^ (b.charCodeAt(i) | 0);
  }
  return diff === 0 && a.length > 0;
}

/** ULID: 앞 10자는 밀리초 시각, 뒤 16자는 80비트 무작위 값. 시간순으로 정렬된다. */
function ulid_(ms) {
  var t = Math.floor(ms);
  var timePart = '';
  for (var i = 0; i < 10; i++) {
    timePart = CROCKFORD_.charAt(t % 32) + timePart;
    t = Math.floor(t / 32);
  }
  var bytes = randomBytes_(10);
  var out = '';
  var acc = 0;
  var bits = 0;
  for (var j = 0; j < bytes.length; j++) {
    acc = (acc << 8) | (bytes[j] & 255);
    bits += 8;
    while (bits >= 5) {
      out += CROCKFORD_.charAt((acc >>> (bits - 5)) & 31);
      bits -= 5;
    }
    acc &= (1 << bits) - 1;
  }
  return timePart + out;
}

function fail_(code) {
  return { ok: false, error: code };
}
