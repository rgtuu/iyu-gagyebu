/**
 * 쿠팡 주문 확인 메일 파서.
 *
 * 처리하는 메일: 보낸 사람 noreply@e.coupang.com, 제목(공백 제거)이 [쿠팡]으로 시작하고 「주문하신내역」 포함.
 * 같은 주문의 「쿠팡(주)에서 ... 결제하신 내역입니다.」 메일은 건너뛴다.
 * 본문은 HTML 표가 줄바꿈 글자로 풀려 올 수 있으므로 표 구조가 아닌 글자를 기준으로 찾는다.
 * 받으시는 분(이름, 연락처, 주소) 부분은 맨 먼저 잘라 내고 그 뒤로는 읽지 않는다.
 *
 * 보낸 사람과 제목은 ingest 요청의 from, subject로 받거나
 * 본문 맨 위의 「From: / Subject: / 보낸 사람: / 제목:」 줄에서 읽는다.
 */

var COUPANG_PARSER_VERSION_ = 'coupang_email@1';
var COUPANG_SENDER_ = 'noreply@e.coupang.com';
var COUPANG_MERCHANT_ = '쿠팡';
var EMAIL_HEADER_RE_ = /^(from|to|cc|subject|date|보낸\s*사람|받는\s*사람|참조|제목|날짜)\s*[:：]\s*(.*)$/i;
var RECIPIENT_START_RE_ = /받으시는\s*분|받는\s*분|수령인|배송지/;
var AFTER_RECIPIENT_RE_ = /결제\s*정보|주문\s*상품|구매\s*상세\s*내역|상품\s*명|상품\s*가격|총\s*결제\s*금액|결제\s*수단/g;
var RECIPIENT_MARK_ = '[배송 정보 삭제]';
var PRODUCT_HEADER_CELLS_ = ['쿠팡가', '수량', '구매금액', '판매자'];
var PRODUCT_TABLE_END_RE_ = /^(결제정보|상품가격|배송비|총결제금액|\[배송정보삭제\])/;
var PAY_LABEL_RE_ = /^(상품가격|배송비|총결제금액)/;
var AMOUNT_ONLY_RE_ = /^[0-9][0-9,]*원$/;

function parseCoupangEmail_(rawText, meta, receivedAtMs) {
  var mail = splitEmailHeaders_(normalizeRaw_(rawText));
  var from = (meta && meta.from) || mail.headers.from || '';
  var subject = (meta && meta.subject) || mail.headers.subject || '';
  if (emailAddress_(from) !== COUPANG_SENDER_) return { recognized: false };
  var subj = String(subject).replace(/\s+/g, '');
  if (subj.indexOf('[쿠팡]') !== 0 || subj.indexOf('주문하신내역') < 0) return { recognized: false };

  var body = removeRecipient_(mail.body);

  var res = {
    recognized: true,
    parsed_ok: false,
    parser_version: COUPANG_PARSER_VERSION_,
    kind: 'PAYMENT',
    source: 'COUPANG',
    merchant: COUPANG_MERCHANT_,
    amount: null,
    occurred_at: kstIso_(receivedAtMs, false),
    pay_method: 'OTHER',
    pay_lines: [],
    memo_hint: null,
    memo: '',
    dedupe_key: null,
    skip: false,
    amount_check: false,
    topup_candidate: false,
    raw_masked: ''
  };

  var order = /주문\s*번호\s*[:：]?\s*([0-9][0-9-]{4,}[0-9])/.exec(body);
  if (order) res.dedupe_key = 'coupang:' + order[1].replace(/-/g, '');

  var names = coupangProductNames_(body);
  if (names.length) {
    res.memo_hint = truncate_(names[0], MERCHANT_MAX_) + (names.length > 1 ? ' 외 ' + (names.length - 1) + '건' : '');
  }

  var pay = coupangPayment_(body);
  res.pay_method = pay.method;
  res.pay_lines = pay.lines;

  // memo 열에 자동으로 넣는 글자: 「첫 상품명 외 N건 / 결제: 결제수단」
  var memoParts = [];
  if (res.memo_hint) memoParts.push(res.memo_hint);
  if (pay.lines.length) memoParts.push('결제: ' + pay.lines.map(function (l) { return l.name; }).join(' + '));
  res.memo = truncate_(memoParts.join(' / '), MEMO_MAX_);

  var total = /총\s*결제\s*금액\s*[:：]?\s*([0-9][0-9,]*)\s*원/.exec(body);
  var amount = total ? parseAmount_(total[1]) : null;
  if (amount !== null) {
    res.amount = amount;
    res.parsed_ok = true;
  }

  res.raw_masked = truncate_(maskLongDigits_(body), 20000);
  return res;
}

/** 맨 위의 머리글 줄을 떼어 낸다. 머리글은 raw_masked에 남기지 않는다 (제목에 이름이 들어 있다). */
function splitEmailHeaders_(text) {
  var lines = text.split('\n');
  var headers = {};
  var i = 0;
  for (; i < lines.length; i++) {
    var l = lines[i].trim();
    if (l === '') {
      if (Object.keys(headers).length) { i++; break; }
      continue;
    }
    var m = EMAIL_HEADER_RE_.exec(l);
    if (!m) break;
    var key = m[1].replace(/\s+/g, '').toLowerCase();
    if (key === 'from' || key === '보낸사람') headers.from = m[2];
    if (key === 'subject' || key === '제목') headers.subject = m[2];
  }
  return { headers: headers, body: lines.slice(i).join('\n') };
}

function emailAddress_(s) {
  var m = /<([^>]+)>/.exec(String(s || ''));
  return (m ? m[1] : String(s || '')).trim().toLowerCase();
}

/** 받으시는 분 부분을 다음 구역 제목 앞까지 통째로 지운다. 다음 구역이 없으면 끝까지 지운다. */
function removeRecipient_(text) {
  var out = '';
  var rest = text;
  for (var guard = 0; guard < 20; guard++) {
    var m = RECIPIENT_START_RE_.exec(rest);
    if (!m) break;
    AFTER_RECIPIENT_RE_.lastIndex = m.index + m[0].length;
    var next = AFTER_RECIPIENT_RE_.exec(rest);
    var end = next ? next.index : rest.length;
    out += rest.slice(0, m.index) + RECIPIENT_MARK_ + '\n';
    rest = rest.slice(end);
  }
  return out + rest;
}

function nonEmptyLines_(text) {
  return text.split('\n').map(function (l) { return l.trim(); }).filter(function (l) { return l !== ''; });
}

/**
 * 상품 표에서 상품명을 뽑는다.
 * 표가 칸마다 한 줄로 풀린 경우: 「구매 상세내역 / 쿠팡가 / 수량 / 구매금액 / 판매자」 머리 칸 뒤로 다섯 칸씩 한 상품.
 * 표가 줄마다 풀린 경우: 머리 줄 뒤의 각 줄에서 첫 금액 앞까지가 상품명.
 * 실제 메일 샘플로 아직 확인하지 못했다 (README의 「확인할 것」 참고).
 */
function coupangProductNames_(body) {
  var lines = nonEmptyLines_(body);
  var compact = lines.map(function (l) { return l.replace(/\s+/g, ''); });
  var h = -1;
  for (var k = 0; k < compact.length; k++) {
    if (compact[k].indexOf('구매상세내역') === 0) { h = k; break; }
  }
  if (h < 0) return [];

  var i = h + 1;
  var cellMode = compact[h] === '구매상세내역';
  if (cellMode) {
    while (i < lines.length && PRODUCT_HEADER_CELLS_.indexOf(compact[i]) >= 0) i++;
  }
  var rows = [];
  for (; i < lines.length && !PRODUCT_TABLE_END_RE_.test(compact[i]); i++) rows.push(lines[i]);
  if (!rows.length) return [];

  if (cellMode) {
    if (rows.length >= 5 && rows.length % 5 === 0) {
      var names = [];
      for (var r = 0; r < rows.length; r += 5) names.push(rows[r]);
      return names;
    }
    return [rows[0]];
  }
  return rows.map(function (row) { return row.split(/\s+[0-9][0-9,]*\s*원/)[0].trim(); })
    .filter(function (n) { return n !== ''; });
}

/**
 * 결제 정보 구역에서 결제수단 줄을 찾는다.
 * 상품 가격, 배송비, 총 결제금액이 아닌 줄이 결제수단 줄이다. 총 결제금액 줄에서 멈춘다.
 */
function coupangPayment_(body) {
  var result = { method: 'OTHER', lines: [] };
  var lines = nonEmptyLines_(body);
  var compact = lines.map(function (l) { return l.replace(/\s+/g, ''); });
  var start = -1;
  for (var k = 0; k < compact.length; k++) {
    if (compact[k].indexOf('결제정보') === 0) { start = k + 1; break; }
  }
  if (start < 0) {
    for (var k2 = 0; k2 < compact.length; k2++) {
      if (compact[k2].indexOf('상품가격') === 0) { start = k2; break; }
    }
  }
  if (start < 0) return result;

  for (var i = start; i < lines.length; i++) {
    var c = compact[i];
    if (c.indexOf('[배송정보삭제]') === 0) break;
    var label = PAY_LABEL_RE_.exec(c);
    if (label) {
      if (c === label[1] && i + 1 < lines.length && AMOUNT_ONLY_RE_.test(compact[i + 1])) i++;
      if (label[1] === '총결제금액') break;
      continue;
    }
    if (AMOUNT_ONLY_RE_.test(c)) continue;

    var name;
    var amount = null;
    var m = /^(.*?)\s*([0-9][0-9,]*)\s*원$/.exec(lines[i]);
    if (m && m[1]) {
      name = m[1];
      amount = parseAmount_(m[2]);
    } else {
      name = lines[i];
      if (i + 1 < lines.length && AMOUNT_ONLY_RE_.test(compact[i + 1])) {
        amount = parseAmount_(compact[i + 1].replace(/원$/, ''));
        i++;
      }
    }
    result.lines.push({ name: truncate_(name, MERCHANT_MAX_), amount: amount });
    if (name.replace(/\s+/g, '').indexOf('쿠페이머니') >= 0) result.method = 'COUPAY_MONEY';
  }
  return result;
}
