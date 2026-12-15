/**
 * 토큰 검사.
 * 쓰기 토큰: 모든 POST 동작. 읽기 토큰: POST의 list, categories와 GET.
 * 보고 토큰(선택): 주간 보고 예약 작업용. report_data, report_categorize, report_save, report_get만.
 *   기록을 지우거나 이유, 금액 같은 다른 칸을 고칠 수 없다. 없으면 이 역할만 없는 것이다.
 * GET은 주소에 토큰이 들어가므로 읽기 토큰만 받는다 (쓰기 토큰은 주소에 넣지 않는다).
 * 틀린 토큰이 1분에 10회를 넘으면 10분 동안 모든 요청을 거절한다.
 * 웹 앱은 요청한 쪽을 구별할 수 없어서 이 잠금은 전체에 걸린다.
 */

var AUTH_WINDOW_MS_ = 60 * 1000;
var AUTH_MAX_FAILS_ = 10;
var AUTH_LOCK_MS_ = 10 * 60 * 1000;
var MIN_TOKEN_LEN_ = 32;

/**
 * need: 'write' = 쓰기 토큰만, 'read' = 쓰기와 읽기 토큰, 'read_only' = 읽기 토큰만,
 *       'report' = 쓰기와 보고 토큰, 'any' = 세 토큰 모두.
 * ctx.kv는 get(key), put(key, value, ttlSeconds), remove(key)를 가진 저장소다.
 */
function authorize_(token, need, ctx) {
  var now = ctx.now();
  var kv = ctx.kv;
  var w = ctx.tokens && ctx.tokens.write;
  var r = ctx.tokens && ctx.tokens.read;
  if (!w || !r || w.length < MIN_TOKEN_LEN_ || r.length < MIN_TOKEN_LEN_ || w === r) {
    return fail_('not_configured');
  }

  var lockedUntil = Number(kv.get('auth_locked_until') || 0);
  if (lockedUntil > now) return fail_('locked');

  var p = ctx.tokens.report;
  var hasReport = typeof p === 'string' && p.length >= MIN_TOKEN_LEN_ && p !== w && p !== r;

  var t = typeof token === 'string' ? token : '';
  var isWrite = safeEqual_(t, w);
  var isRead = safeEqual_(t, r);
  var isReport = hasReport && safeEqual_(t, p);
  if (!isWrite && !isRead && !isReport) {
    noteAuthFailure_(kv, now);
    return fail_('unauthorized');
  }
  var role = isWrite ? 'write' : isRead ? 'read' : 'report';
  var allowed = {
    write: { write: true },
    read: { write: true, read: true },
    read_only: { read: true },
    report: { write: true, report: true },
    any: { write: true, read: true, report: true }
  }[need] || { write: true };
  if (!allowed[role]) return fail_('forbidden');
  return { ok: true, role: role };
}

function noteAuthFailure_(kv, now) {
  var st = null;
  try { st = JSON.parse(kv.get('auth_fails') || 'null'); } catch (e) { st = null; }
  if (!st || now - st.start >= AUTH_WINDOW_MS_) st = { start: now, count: 0 };
  st.count += 1;
  if (st.count > AUTH_MAX_FAILS_) {
    kv.put('auth_locked_until', String(now + AUTH_LOCK_MS_), Math.ceil(AUTH_LOCK_MS_ / 1000) + 60);
    kv.remove('auth_fails');
  } else {
    kv.put('auth_fails', JSON.stringify(st), 120);
  }
}
