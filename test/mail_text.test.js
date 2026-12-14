const test = require('node:test');
const assert = require('node:assert/strict');
const { loadCore, plain, fixture } = require('./helpers');

const core = loadCore();

// 예시 메일(글자)을 HTML 표로 바꿔 지메일에서 읽은 것처럼 만든다.
function asHtml(text) {
  const body = text.split('\n\n').slice(1).join('\n\n');
  const esc = (x) => x.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const rows = body.split('\n').map((l) => (l ? `<tr><td style="padding:4px">&nbsp;${esc(l)}</td></tr>` : '<tr><td>&nbsp;</td></tr>'));
  return `<html><head><style>td{color:red}</style><title>쿠팡</title></head><body><!-- 주석 --><table>${rows.join('')}</table></body></html>`;
}

test('HTML 표 메일도 파서가 같은 값을 읽음', () => {
  const order = fixture('coupang_email/order_coupay_money_11610.txt');
  const text = core.htmlToText_(asHtml(order));
  assert.ok(!/[<>]/.test(text));
  assert.ok(!text.includes('color:red'));
  const meta = { from: '쿠팡 <noreply@e.coupang.com>', subject: '[쿠팡] 김*명님 주문하신 내역을 확인해주세요.' };
  const r = plain(core.parseCoupangEmail_(text, meta, Date.parse('2026-12-14T14:40:00+09:00')));
  assert.equal(r.parsed_ok, true);
  assert.equal(r.amount, 11610);
  assert.equal(r.pay_method, 'COUPAY_MONEY');
  assert.equal(r.memo, '가짜 생수 2L x 12 외 1건 / 결제: 쿠페이(쿠페이 머니)');
  assert.equal(r.dedupe_key, 'coupang:2100012345678');
});

test('엔티티와 공백 정리', () => {
  assert.equal(core.htmlToText_('a&amp;b&#44;c&#x41;<br>  d&nbsp;&nbsp;e  <p></p>'), 'a&b,cA\nd e');
  assert.equal(core.htmlToText_(''), '');
});
