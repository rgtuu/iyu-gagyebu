/**
 * 하나은행 입출금 문자 파서 (발신 1599-1111).
 *
 * 형식 (다섯 줄 고정, 잔액 없음):
 *   1 [Web발신]
 *   2 하나,MM/DD HH:MM
 *   3 가린 계좌번호          → 어디에도 남기지 않는다
 *   4 출금10,000원 / 입금100원
 *   5 상대 정보              → 출금은 첫 공백 앞만 가맹점으로, 이름은 버린다
 */

var HANA_BANK_PARSER_VERSION_ = 'hana_bank@1';
var HANA_TIME_RE_ = /^하나,(\d{2})\/(\d{2}) (\d{2}):(\d{2})$/;
var HANA_AMOUNT_RE_ = /^(출금|입금)([0-9,]+)원$/;

function parseHanaBank_(rawText, receivedAtMs) {
  var lines = normalizeRaw_(rawText).split('\n')
    .map(function (l) { return l.trim(); })
    .filter(function (l) { return l !== ''; });

  // 「하나,」로 시작하는 줄이 없으면 하나은행 문자가 아니다. 기록을 만들지 않는다.
  var isHana = lines.some(function (l) { return l.indexOf('하나,') === 0; });
  if (!isHana) return { recognized: false };

  // [Web발신] 줄과 「잔액」으로 시작하는 줄은 버린다. 잔액은 읽지도 남기지도 않는다.
  var body = lines.filter(function (l) {
    return !/^\[web발신\]$/i.test(l) && l.indexOf('잔액') !== 0;
  });

  var res = {
    recognized: true,
    parsed_ok: false,
    parser_version: HANA_BANK_PARSER_VERSION_,
    kind: 'PAYMENT',
    source: 'HANA_BANK',
    amount: null,
    occurred_at: null,
    merchant: '',
    skip: false,
    amount_check: false,
    topup_candidate: false,
    raw_masked: ''
  };

  // [Web발신]을 빼면 정확히 네 줄이고 첫 줄이 「하나,」여야 한다.
  var shapeOk = body.length === 4 && body[0].indexOf('하나,') === 0;
  // 시각 줄은 형식이 깨진 문자에서도 찾는다. 읽을 수 있으면 실패 기록에도 받은 시각 대신 문자 시각을 쓴다.
  var timeLine = body.filter(function (l) { return l.indexOf('하나,') === 0; })[0] || '';
  var tm = HANA_TIME_RE_.exec(timeLine);
  var am = shapeOk ? HANA_AMOUNT_RE_.exec(body[2]) : null;
  var amount = am ? parseAmount_(am[2]) : null;
  var occurred = tm ? hanaOccurredAt_(tm, receivedAtMs) : null;
  var party = shapeOk ? body[3] : '';

  if (!shapeOk || !tm || !am || amount === null || !occurred || party === '') {
    res.occurred_at = occurred;
    res.raw_masked = maskHanaFailed_(body);
    return res;
  }

  var isOut = am[1] === '출금';
  var firstWord = party.split(/\s+/)[0];
  res.parsed_ok = true;
  res.amount = amount;
  res.occurred_at = occurred;
  res.kind = isOut ? 'PAYMENT' : 'DEPOSIT';
  if (party === '카카오페이') res.source = 'KAKAOPAY';
  if (isOut) res.merchant = truncate_(firstWord, MERCHANT_MAX_);
  if (isOut && res.source === 'KAKAOPAY' && amount === 10000) res.amount_check = true;

  // 쿠페이 머니 충전 출금은 소비가 아니다. 10,000원 단위가 아니면 확실하지 않으니 일반 기록으로 연다.
  if (isOut) {
    var key = party.replace(/\s+/g, '').toLowerCase();
    if (key.indexOf('쿠팡') >= 0 || key.indexOf('쿠페이') >= 0) {
      if (amount % 10000 === 0) {
        res.kind = 'TOPUP';
        res.source = 'COUPANG';
        res.skip = true;
      } else {
        res.topup_candidate = true;
      }
    }
  }

  var partyMasked = !isOut ? '***' : (party === firstWord ? party : firstWord + ' ***');
  res.raw_masked = maskBalance_(maskLongDigits_([body[0], '***', body[2], partyMasked].join('\n')));
  return res;
}

/** 수신 연도를 쓰되 1월에 받은 12월 거래는 전년도로 본다. */
function hanaOccurredAt_(tm, receivedAtMs) {
  var rec = kstParts_(receivedAtMs);
  var mo = Number(tm[1]);
  var year = (rec.mo === 1 && mo === 12) ? rec.y - 1 : rec.y;
  return kstIsoFromParts_(year, mo, Number(tm[2]), Number(tm[3]), Number(tm[4]));
}

/** 형식이 맞지 않을 때: 「하나,」 줄과 금액 줄만 남기고 나머지 줄은 통째로 가린다. */
function maskHanaFailed_(body) {
  var kept = body.map(function (l) {
    return (l.indexOf('하나,') === 0 || HANA_AMOUNT_RE_.test(l)) ? l : '***';
  });
  return maskBalance_(maskLongDigits_(kept.join('\n')));
}

/** 줄 중간에 잔액이 섞여 와도 금액을 지운다. */
function maskBalance_(text) {
  return text.replace(/잔액\s*[:：]?\s*[0-9,]+\s*원?/g, '잔액 ***');
}
