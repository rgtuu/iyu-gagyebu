/**
 * 지메일에서 읽은 메일 본문을 파서가 읽는 글자로 바꾼다.
 * 쿠팡 주문 메일은 HTML 표라서 칸마다 한 줄이 되게 푼다 (파서는 글자 기준으로 찾는다).
 */

var MAIL_BLOCK_TAG_RE_ = /<\s*\/?\s*(br|p|div|tr|td|th|li|ul|ol|table|tbody|thead|tfoot|h[1-6]|section|article|header|footer|center|blockquote)\b[^>]*>/gi;

/** HTML을 줄 단위 글자로. 태그는 지우고, 칸과 문단은 줄바꿈으로, 빈 줄과 겹친 공백은 줄인다. */
function htmlToText_(html) {
  var s = String(html || '');
  s = s.replace(/<!--[\s\S]*?-->/g, '');
  s = s.replace(/<\s*(head|style|script|title)\b[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, '');
  s = s.replace(MAIL_BLOCK_TAG_RE_, '\n');
  s = s.replace(/<[^>]*>/g, '');
  s = decodeHtmlEntities_(s);
  return s.split(/\r?\n/)
    .map(function (l) { return l.replace(/[\s ​]+/g, ' ').trim(); })
    .filter(function (l) { return l !== ''; })
    .join('\n');
}

function decodeHtmlEntities_(s) {
  var named = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", middot: '·', times: '×', won: '₩' };
  return s.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, function (m, e) {
    if (e.charAt(0) === '#') {
      var code = e.charAt(1).toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return (code > 0 && code < 0x110000) ? String.fromCodePoint(code) : '';
    }
    var v = named[e.toLowerCase()];
    return v === undefined ? m : v;
  });
}
