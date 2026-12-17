/**
 * 첫 보고 뒤 고친 것 (2026-12-16 사용자 결정, FR-R25~R30).
 *
 * FR-R25 담배 섞인 결제: 이유에 「담배」가 있으면 담뱃값 × 갑 수를 담배로, 나머지는 restCategory_로 센다
 *   (이유의 다른 낱말, 없으면 그 기록의 카테고리, 그것도 담배나 미분류면 편의점. 2026-12-17).
 *   기록 칸과 이유는 그대로 두고 합계를 계산할 때만 나눈다.
 *   결제가 담뱃값과 같으면 전부 담배, 적으면 나누지 않고 확인 목록에 올린다.
 * FR-R26 내 계좌 이동: 이유가 비어도 넘어간다. 나간 이동인데 받는 사람이 설정의 「내 이름」과 다르면 확인 목록에 올린다.
 * FR-R27 확인 목록: 이유가 없는 결제(이유가 필요 없는 쿠팡, 구독은 빠짐) + 위 두 가지. 앱 보고 화면에 한 줄씩.
 * FR-R30 보고 설정: settings 탭 tobacco_price, owner_name. 담뱃값은 코드에 박지 않는다 (없으면 기본값).
 */

var TOBACCO_PRICE_DEFAULT_ = 4800;
var TOBACCO_PRICE_MAX_ = 100000;
var OWNER_NAME_MAX_ = 40;
var CHECK_LIST_MAX_ = 50;
var PACK_WORDS_ = { '한': 1, '두': 2, '세': 3, '네': 4, '다섯': 5 };

/** 보고 설정. 줄이 없거나 깨졌으면 기본값. */
function readReportSettings_(repo) {
  var out = { tobacco_price: TOBACCO_PRICE_DEFAULT_, owner_name: '' };
  try {
    var p = repo.getSetting('tobacco_price');
    var n = p ? Number(String(p.value).replace(/,/g, '')) : NaN;
    if (Number.isInteger(n) && n > 0 && n <= TOBACCO_PRICE_MAX_) out.tobacco_price = n;
    var o = repo.getSetting('owner_name');
    if (o && typeof o.value === 'string') out.owner_name = o.value.trim().slice(0, OWNER_NAME_MAX_);
  } catch (e) { console.error('report settings read: ' + e); }
  return out;
}

/** 이유에서 담배 갑 수. 「담배」가 없으면 0. 「담배 2갑」, 「담배2」, 「담배 두 갑」. 그냥 「담배」는 1. */
function tobaccoPacks_(reason) {
  var s = String(reason || '');
  if (s.indexOf('담배') < 0) return 0;
  var m = /담배\s*(\d{1,2})/.exec(s);
  if (m && Number(m[1]) > 0) return Number(m[1]);
  m = /담배\s*(한|두|세|네|다섯)\s*갑/.exec(s);
  if (m) return PACK_WORDS_[m[1]];
  return 1;
}

/**
 * 소비 기록 한 건을 카테고리별 금액으로. [{ cat, amount }] 한두 개.
 * cat은 resolveCategory_가 고른 카테고리. env.tobaccoPrice, env.activeIds.
 */
function categoryParts_(t, cat, env) {
  var amount = Number(t.amount) || 0;
  var tb = tobaccoPart_(t, env);
  if (!tb || amount < tb) return [{ cat: cat, amount: amount }];
  if (amount === tb) return [{ cat: 'tobacco', amount: amount }];
  var rest = restCategory_(t, cat, env);
  return [{ cat: 'tobacco', amount: tb }, { cat: rest, amount: amount - tb }];
}

/** 나눌 담배 금액. 나눌 수 없는 기록이면 0. */
function tobaccoPart_(t, env) {
  if (t.kind !== 'PAYMENT' || !env.activeIds.tobacco || !env.activeIds.cvs) return 0;
  var packs = tobaccoPacks_(t.reason);
  return packs ? packs * (env.tobaccoPrice || TOBACCO_PRICE_DEFAULT_) : 0;
}

/** 받는 사람이 내 이름인지. 이름을 안 적었으면 true (확인하지 않는다). 쉼표로 여러 이름. */
function isOwnName_(who, ownerName) {
  var names = String(ownerName || '').split(',').map(function (x) { return x.replace(/\s+/g, ''); }).filter(Boolean);
  if (!names.length) return true;
  var w = String(who || '').replace(/\s+/g, '');
  if (!w) return true;
  return names.some(function (n) { return w === n || w.indexOf(n) >= 0 || (w.length >= 2 && n.indexOf(w) >= 0); });
}

/**
 * 그 주의 확인 목록 (시각 순). why: reason(이유 없음) | tobacco(담뱃값보다 적음) | transfer(남에게 간 이동).
 * weekTxs는 그 주 기록 (지운 것 제외).
 */
function reportCheckList_(weekTxs, env) {
  var out = [];
  weekTxs.forEach(function (t) {
    var why = '';
    var empty = !String(t.reason || '').trim();
    if (t.kind === 'PAYMENT' && empty && t.status !== 'DONE') why = 'reason';
    else if (t.kind === 'PAYMENT' && tobaccoPart_(t, env) > (Number(t.amount) || 0)) why = 'tobacco';
    else if (t.kind === 'TRANSFER' && empty && transferOut_(t) && !isOwnName_(t.merchant, env.ownerName)) why = 'transfer';
    if (why) out.push({ id: t.id, occurred_at: t.occurred_at, amount: t.amount, merchant: t.merchant, why: why });
  });
  out.sort(function (a, b) { return Date.parse(a.occurred_at) - Date.parse(b.occurred_at); });
  return out.slice(0, CHECK_LIST_MAX_);
}

/** 나간 내 계좌 이동 (들어온 돈을 이동으로 바꾼 것은 아님). 서버가 related_id에 'kind:DEPOSIT'처럼 원래 종류를 적어 둔다. */
function transferOut_(t) {
  return String(t.related_id || '') !== 'kind:DEPOSIT';
}

/**
 * report_settings_set (쓰기 토큰): { tobacco_price?: 정수 1~100000, owner_name?: 글자 (빈 글자는 지움) }
 * -> { ok, report_settings }
 */
function actionReportSettingsSet_(req, ctx) {
  var stamp = kstIso_(ctx.now(), true);
  var has = function (k) { return req[k] !== undefined; };
  if (!has('tobacco_price') && !has('owner_name')) return fail_('bad_request');
  if (has('tobacco_price')) {
    var n = req.tobacco_price;
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > TOBACCO_PRICE_MAX_) return fail_('bad_tobacco_price');
  }
  if (has('owner_name') && (typeof req.owner_name !== 'string' || req.owner_name.trim().length > OWNER_NAME_MAX_)) return fail_('bad_owner_name');
  if (has('tobacco_price')) ctx.repo.putSetting({ key: 'tobacco_price', value: String(req.tobacco_price), updated_at: stamp });
  if (has('owner_name')) ctx.repo.putSetting({ key: 'owner_name', value: req.owner_name.trim(), updated_at: stamp });
  return { ok: true, report_settings: readReportSettings_(ctx.repo) };
}
