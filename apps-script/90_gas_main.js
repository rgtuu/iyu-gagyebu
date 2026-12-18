/**
 * Apps Script 전용 파일. Node 테스트는 이 파일을 불러오지 않는다.
 * 시트 저장소, 웹 앱 입구(doPost, doGet), 처음 한 번 실행할 설치 함수가 들어 있다.
 *
 * 편집기에서 직접 실행하는 함수 (README 배포 절차 참고):
 *   setupAll()                  아래 세 가지를 한 번에 한다. 따로 만든 스크립트면 시트도 새로 만든다
 *   setupSheets()               탭 네 개와 머리글, 카테고리 초기값을 만든다 (settings 탭은 서버가 처음 쓸 때도 만든다)
 *   initTokens()                쓰기 토큰, 읽기 토큰, 보고 토큰을 스크립트 속성에 만든다 (없을 때만)
 *   initReportToken()           보고 토큰만 만든다 (없을 때만). 앱 설정의 「보고 토큰 복사」도 같은 일을 한다
 *   installDailyPurgeTrigger()  7일 지난 raw_signals를 매일 지우는 트리거를 건다
 *   installCoupangMailTrigger() 쿠팡 주문 메일을 10분마다 지메일에서 읽는 트리거를 건다
 *   pollCoupangMail()           위 트리거가 부른다. 손으로 실행해도 된다
 *   installPushTriggers()       웹 푸시용 밤 10시, 아침 8시 트리거를 건다 (처음 실행할 때 외부 요청 권한을 묻는다)
 */

// ---- 실행 환경 함수 (Node 테스트에서는 test/helpers.js가 대신한다) ----

function sha256Hex_(text) {
  var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(text), Utilities.Charset.UTF_8);
  return bytes.map(function (b) {
    var v = (b + 256) % 256;
    return (v < 16 ? '0' : '') + v.toString(16);
  }).join('');
}

/** UUID(v4)의 무작위 부분에서 바이트를 모은다. 버전과 변형 자리는 건너뛴다. */
function randomBytes_(n) {
  var out = [];
  while (out.length < n) {
    var hex = Utilities.getUuid().replace(/-/g, '');
    hex = hex.slice(0, 12) + hex.slice(13, 16) + hex.slice(17);
    for (var i = 0; i + 1 < hex.length && out.length < n; i += 2) {
      out.push(parseInt(hex.substr(i, 2), 16));
    }
  }
  return out;
}

function toUnsignedBytes_(bytes) {
  return bytes.map(function (b) { return (b + 256) % 256; });
}
function toSignedBytes_(bytes) {
  return bytes.map(function (b) { return b > 127 ? b - 256 : b; });
}
/**
 * 실제로 나갈 요청을 UrlFetchApp.getRequest로 받아 본문이 보낸 바이트와 같은지 본다 (보내지는 않음, 2026-12-18).
 * push_log에 남겨 Apps Script가 본문이나 Content-Encoding을 바꾸는지 가린다.
 * arr: v15처럼 바이트 배열을 그대로 넘겼다면 어떻게 나갔을지 (그때 보낸 알림이 깨졌는지 가리려고).
 */
function wireCheck_(url, o, want) {
  var out = wireOf_(url, o, want);
  var o2 = {};
  Object.keys(o).forEach(function (k) { o2[k] = o[k]; });
  o2.payload = toSignedBytes_(want);
  out.arr = wireOf_(url, o2, want);
  delete out.arr.ce; delete out.arr.ct;
  return out;
}
function wireOf_(url, o, want) {
  try {
    var rq = UrlFetchApp.getRequest(url, o);
    var p = rq.payload;
    var got = typeof p === 'string' ? p.split('').map(function (c) { return c.charCodeAt(0) & 255; })
      : (p && typeof p.length === 'number') ? toUnsignedBytes_(Array.prototype.slice.call(p)) : null;
    var same = !!got && got.length === want.length && got.every(function (b, i) { return b === want[i]; });
    var h = rq.headers || {};
    var ce = '';
    Object.keys(h).forEach(function (k) { if (k.toLowerCase() === 'content-encoding') ce = String(h[k]); });
    return { type: typeof p, len: got ? got.length : -1, same: same, ce: ce, ct: String(rq.contentType || '') };
  } catch (e) {
    return { error: String(e && e.message || e).slice(0, 80) };
  }
}
function sha256Bytes_(bytes) {
  return toUnsignedBytes_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, toSignedBytes_(bytes)));
}
function hmacSha256Bytes_(keyBytes, msgBytes) {
  return toUnsignedBytes_(Utilities.computeHmacSignature(Utilities.MacAlgorithm.HMAC_SHA_256, toSignedBytes_(msgBytes), toSignedBytes_(keyBytes)));
}

// ---- 시트 저장소 ----

function getSpreadsheet_() {
  var id = PropertiesService.getScriptProperties().getProperty('SPREADSHEET_ID');
  return id ? SpreadsheetApp.openById(id) : SpreadsheetApp.getActiveSpreadsheet();
}

function SheetRepo_(ss) {
  this.ss = ss;
}

SheetRepo_.prototype.sheet_ = function (name) {
  var sh = this.ss.getSheetByName(name);
  if (!sh) throw new Error('missing sheet: ' + name);
  return sh;
};

/** 열 전체에서 값이 정확히 같은 칸을 찾아 행 번호를 돌려준다. 없으면 0. */
SheetRepo_.prototype.findRow_ = function (table, field, value) {
  if (value === '' || value === null || value === undefined) return 0;
  var sh = this.sheet_(table);
  var last = sh.getLastRow();
  if (last < 2) return 0;
  var col = SCHEMA_[table].indexOf(field) + 1;
  var cell = sh.getRange(2, col, last - 1, 1)
    .createTextFinder(String(value)).matchEntireCell(true).matchCase(true).findNext();
  return cell ? cell.getRow() : 0;
};

SheetRepo_.prototype.readRow_ = function (table, row) {
  var n = SCHEMA_[table].length;
  return deserializeRow_(table, this.sheet_(table).getRange(row, 1, 1, n).getValues()[0]);
};

/** 칸 서식을 일반 텍스트(@)로 바꾼 뒤 값을 쓴다. 그래서 "="로 시작하는 글자도 수식이 되지 않는다. */
SheetRepo_.prototype.writeRow_ = function (table, row, obj) {
  var sh = this.sheet_(table);
  if (row > sh.getMaxRows()) sh.insertRowsAfter(sh.getMaxRows(), 100);
  var range = sh.getRange(row, 1, 1, SCHEMA_[table].length);
  range.setNumberFormat('@');
  range.setValues([serializeRow_(table, obj)]);
};

SheetRepo_.prototype.readAll_ = function (table) {
  var sh = this.sheet_(table);
  var last = sh.getLastRow();
  if (last < 2) return [];
  return sh.getRange(2, 1, last - 1, SCHEMA_[table].length).getValues().map(function (v) {
    return deserializeRow_(table, v);
  });
};

SheetRepo_.prototype.findTransactionById = function (id) {
  var row = this.findRow_('transactions', 'id', id);
  return row ? this.readRow_('transactions', row) : null;
};
SheetRepo_.prototype.findTransactionByDedupeKey = function (key) {
  var row = this.findRow_('transactions', 'dedupe_key', key);
  return row ? this.readRow_('transactions', row) : null;
};
SheetRepo_.prototype.findRawSignalByHash = function (hash) {
  var row = this.findRow_('raw_signals', 'raw_hash', hash);
  return row ? this.readRow_('raw_signals', row) : null;
};
SheetRepo_.prototype.insertTransaction = function (tx) {
  this.writeRow_('transactions', this.sheet_('transactions').getLastRow() + 1, tx);
};
SheetRepo_.prototype.updateTransaction = function (tx) {
  var row = this.findRow_('transactions', 'id', tx.id);
  if (!row) throw new Error('missing transaction');
  this.writeRow_('transactions', row, tx);
};
SheetRepo_.prototype.insertRawSignal = function (rs) {
  this.writeRow_('raw_signals', this.sheet_('raw_signals').getLastRow() + 1, rs);
};
SheetRepo_.prototype.allTransactions = function () {
  return this.readAll_('transactions');
};
SheetRepo_.prototype.listCategories = function () {
  return this.readAll_('categories');
};

/** 나중에 생긴 탭(settings, reports). 없으면 create=true일 때만 머리글과 함께 만든다 (setupSheets를 다시 돌리지 않아도 되게). */
SheetRepo_.prototype.lazySheet_ = function (name, create) {
  var sh = this.ss.getSheetByName(name);
  if (sh || !create) return sh;
  var cols = SCHEMA_[name];
  sh = this.ss.insertSheet(name);
  sh.getRange(1, 1, 1, cols.length).setNumberFormat('@').setValues([cols]);
  sh.setFrozenRows(1);
  return sh;
};
SheetRepo_.prototype.settingsSheet_ = function (create) {
  return this.lazySheet_('settings', create);
};
SheetRepo_.prototype.getSetting = function (key) {
  if (!this.settingsSheet_(false)) return null;
  var row = this.findRow_('settings', 'key', key);
  return row ? this.readRow_('settings', row) : null;
};
SheetRepo_.prototype.putSetting = function (obj) {
  var sh = this.settingsSheet_(true);
  var row = this.findRow_('settings', 'key', obj.key);
  this.writeRow_('settings', row || sh.getLastRow() + 1, obj);
};

SheetRepo_.prototype.insertCategory = function (c) {
  this.writeRow_('categories', this.sheet_('categories').getLastRow() + 1, c);
};
SheetRepo_.prototype.updateCategory = function (c) {
  var row = this.findRow_('categories', 'id', c.id);
  if (!row) throw new Error('missing category');
  this.writeRow_('categories', row, c);
};

/** reports 탭. 없으면 빈 목록. */
SheetRepo_.prototype.listReports = function () {
  if (!this.lazySheet_('reports', false)) return [];
  return this.readAll_('reports');
};
SheetRepo_.prototype.putReport = function (obj) {
  var sh = this.lazySheet_('reports', true);
  // 나중에 붙은 칸(source, rule_cats)의 머리글이 없으면 채운다.
  var cols = SCHEMA_.reports;
  if (sh.getLastColumn() < cols.length) sh.getRange(1, 1, 1, cols.length).setNumberFormat('@').setValues([cols]);
  var row = this.findRow_('reports', 'week', obj.week);
  this.writeRow_('reports', row || sh.getLastRow() + 1, obj);
};

/** 여러 건 쓰기: id 열을 한 번만 읽어 행을 찾는다 (카테고리 한꺼번에 쓰기용). */
SheetRepo_.prototype.updateTransactions = function (txs) {
  if (!txs.length) return;
  var sh = this.sheet_('transactions');
  var last = sh.getLastRow();
  var col = SCHEMA_.transactions.indexOf('id') + 1;
  var ids = last < 2 ? [] : sh.getRange(2, col, last - 1, 1).getValues();
  var rowById = {};
  for (var i = 0; i < ids.length; i++) rowById[String(ids[i][0])] = i + 2;
  var self = this;
  txs.forEach(function (tx) {
    var row = rowById[tx.id];
    if (!row) throw new Error('missing transaction');
    self.writeRow_('transactions', row, tx);
  });
};

// ---- 웹 앱 입구 ----

function cacheKv_() {
  var cache = CacheService.getScriptCache();
  return {
    get: function (k) { return cache.get(k); },
    put: function (k, v, ttl) { cache.put(k, String(v), Math.min(Math.max(ttl || 60, 1), 21600)); },
    remove: function (k) { cache.remove(k); }
  };
}

function scriptLock_(fn) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return fail_('busy');
  try {
    return fn();
  } finally {
    lock.releaseLock();
  }
}

function buildCtx_() {
  var started = Date.now(); // 요청이 서버에 닿은 때 (시트를 열기 전)
  var props = PropertiesService.getScriptProperties();
  return {
    repo: new SheetRepo_(getSpreadsheet_()),
    tokens: { write: props.getProperty('WRITE_TOKEN'), read: props.getProperty('READ_TOKEN'), report: props.getProperty('REPORT_TOKEN') },
    kv: cacheKv_(),
    now: function () { return Date.now(); },
    lock: scriptLock_,
    setReportToken: function (v) { props.setProperty('REPORT_TOKEN', v); },
    // 웹 푸시: VAPID 비밀키는 스크립트 속성에만 둔다. 전송은 잠금을 푼 뒤 (doPost가 afterJobs를 돈다).
    vapid: {
      get: function () { return props.getProperty('VAPID_PRIVATE_KEY'); },
      set: function (v) { props.setProperty('VAPID_PRIVATE_KEY', v); }
    },
    http: function (url, opts) {
      var o = { method: opts.method, muteHttpExceptions: true, followRedirects: false };
      var headers = {};
      Object.keys(opts.headers || {}).forEach(function (k) {
        if (k.toLowerCase() === 'content-type') o.contentType = opts.headers[k]; else headers[k] = opts.headers[k];
      });
      o.headers = headers;
      var wire = null;
      if (Array.isArray(opts.payload)) {
        // 암호화한 푸시 본문: 바이트 그대로 가도록 Blob으로 넘긴다 (Apps Script 바이트는 -128~127).
        o.payload = Utilities.newBlob(toSignedBytes_(opts.payload), o.contentType || 'application/octet-stream');
        wire = wireCheck_(url, o, opts.payload);
      } else {
        o.payload = opts.payload;
      }
      var res = UrlFetchApp.fetch(url, o);
      var out = { code: res.getResponseCode(), body: res.getContentText() };
      if (wire) out.wire = wire;
      return out;
    },
    started: started, // push_log의 ingest_ms
    afterJobs: [],
    after: function (fn) { this.afterJobs.push(fn); }
  };
}

/** 잠금을 푼 뒤의 일 (푸시 전송). 실패해도 이미 만든 응답은 그대로다. */
function runAfterJobs_(ctx) {
  (ctx.afterJobs || []).splice(0).forEach(function (fn) {
    try { fn(); } catch (e) { console.error('after job: ' + (e && e.stack ? e.stack : e)); }
  });
}

function jsonOut_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

/** 예외 내용(원문이 섞일 수 있음)은 응답에 넣지 않고 실행 기록에만 남긴다. */
function safeRun_(fn) {
  try {
    return fn();
  } catch (e) {
    console.error('internal error: ' + (e && e.stack ? e.stack : e));
    return fail_('internal');
  }
}

function doPost(e) {
  var body = e && e.postData ? e.postData.contents : '';
  var ctx = null;
  var out = safeRun_(function () { ctx = buildCtx_(); return handlePost_(body, ctx); });
  if (ctx) runAfterJobs_(ctx);
  return jsonOut_(out);
}

function doGet(e) {
  var params = (e && e.parameter) || {};
  return jsonOut_(safeRun_(function () { return handleGet_(params, buildCtx_()); }));
}

// ---- 설치 함수 (편집기에서 한 번씩 실행) ----

/**
 * 처음 한 번 실행한다. 시트 준비, 토큰 만들기, 청소 트리거 걸기를 한 번에 한다.
 * 시트에 묶이지 않은 스크립트(script.google.com에서 새로 만든 것)면 「이유 가계부 DB」 시트를 새로 만든다.
 * 여러 번 실행해도 시트와 토큰을 새로 만들지 않는다.
 */
function setupAll() {
  var props = PropertiesService.getScriptProperties();
  var id = props.getProperty('SPREADSHEET_ID');
  var ss = id ? SpreadsheetApp.openById(id) : SpreadsheetApp.getActiveSpreadsheet();
  var created = false;
  if (!ss) {
    ss = SpreadsheetApp.create('이유 가계부 DB');
    created = true;
  }
  setupSheetsIn_(ss);
  if (created) removeEmptyDefaultSheet_(ss);
  initTokens();
  installDailyPurgeTrigger();
  installCoupangMailTrigger();
  installPushTriggers();
  console.log('준비 끝. 시트 주소: ' + ss.getUrl());
}

function setupSheets() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) throw new Error('시트에 묶인 스크립트에서 실행하세요. 따로 만든 스크립트면 setupAll을 실행하세요.');
  setupSheetsIn_(ss);
}

/** 새로 만든 시트에 딸려 온 빈 기본 탭(시트1, Sheet1)을 지운다. */
function removeEmptyDefaultSheet_(ss) {
  ss.getSheets().forEach(function (sh) {
    if (!SCHEMA_[sh.getName()] && sh.getLastRow() === 0 && ss.getSheets().length > 1) ss.deleteSheet(sh);
  });
}

function setupSheetsIn_(ss) {
  PropertiesService.getScriptProperties().setProperty('SPREADSHEET_ID', ss.getId());

  Object.keys(SCHEMA_).forEach(function (name) {
    var cols = SCHEMA_[name];
    var sh = ss.getSheetByName(name) || ss.insertSheet(name);
    if (sh.getMaxColumns() < cols.length) sh.insertColumnsAfter(sh.getMaxColumns(), cols.length - sh.getMaxColumns());
    sh.getRange(1, 1, sh.getMaxRows(), cols.length).setNumberFormat('@');
    if (sh.getLastRow() === 0) {
      sh.getRange(1, 1, 1, cols.length).setValues([cols]);
    } else {
      var head = sh.getRange(1, 1, 1, cols.length).getValues()[0].map(String);
      if (head.join(',') !== cols.join(',')) throw new Error(name + ' 탭의 머리글이 다릅니다: ' + head.join(','));
    }
    sh.setFrozenRows(1);
  });

  var cats = ss.getSheetByName('categories');
  if (cats.getLastRow() < 2) {
    var rows = categorySeedRows_().map(function (c) { return serializeRow_('categories', c); });
    cats.getRange(2, 1, rows.length, SCHEMA_.categories.length).setNumberFormat('@').setValues(rows);
  }
}

/** 32바이트 무작위 토큰을 만든다. 이미 있으면 바꾸지 않는다. 값은 프로젝트 설정의 스크립트 속성에서 본다. */
function initTokens() {
  var props = PropertiesService.getScriptProperties();
  ['WRITE_TOKEN', 'READ_TOKEN', 'REPORT_TOKEN'].forEach(function (key) {
    if (!props.getProperty(key)) {
      props.setProperty(key, randomBytes_(32).map(function (b) { return (b < 16 ? '0' : '') + b.toString(16); }).join(''));
    }
  });
}

/** 보고 토큰만 만든다 (없을 때만). 값은 프로젝트 설정의 스크립트 속성 REPORT_TOKEN에서 본다. */
function initReportToken() {
  var props = PropertiesService.getScriptProperties();
  if (!props.getProperty('REPORT_TOKEN')) {
    props.setProperty('REPORT_TOKEN', randomBytes_(32).map(function (b) { return (b < 16 ? '0' : '') + b.toString(16); }).join(''));
  }
}

function installDailyPurgeTrigger() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'purgeExpiredRawSignals') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('purgeExpiredRawSignals').timeBased().everyDays(1).atHour(4).create();
}

/** expires_at이 지난 raw_signals 행을 지운다. 매일 트리거가 부른다. */
function purgeExpiredRawSignals() {
  scriptLock_(function () {
    var sh = getSpreadsheet_().getSheetByName('raw_signals');
    var last = sh.getLastRow();
    if (last < 2) return;
    var col = SCHEMA_.raw_signals.indexOf('expires_at');
    var values = sh.getRange(2, 1, last - 1, SCHEMA_.raw_signals.length).getValues();
    var now = Date.now();
    // 아래에서 위로 연속 구간째 지운다.
    var r = values.length - 1;
    while (r >= 0) {
      var exp = parseIsoMs_(String(values[r][col]));
      if (!isNaN(exp) && exp <= now) {
        var end = r;
        while (r - 1 >= 0) {
          var prev = parseIsoMs_(String(values[r - 1][col]));
          if (isNaN(prev) || prev > now) break;
          r--;
        }
        sh.deleteRows(r + 2, end - r + 1);
      }
      r--;
    }
  });
}

// ---- 쿠팡 주문 메일: 지메일을 직접 읽는다 (사용자 결정 2026-12-14, 단축어 대신) ----
// 읽기 전용 권한(gmail.readonly)만 쓰려고 GmailApp 대신 고급 서비스 Gmail API를 쓴다 (appsscript.json에 켜 둠).

var COUPANG_MAIL_QUERY_ = 'from:' + COUPANG_SENDER_;
var COUPANG_MAIL_PROP_ = 'COUPANG_MAIL_AFTER';
var COUPANG_MAIL_OVERLAP_SEC_ = 60 * 60;
var COUPANG_MAIL_FIRST_SEC_ = 2 * 24 * 60 * 60;

function installCoupangMailTrigger() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'pollCoupangMail') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('pollCoupangMail').timeBased().everyMinutes(10).create();
}

/**
 * 지난번 확인 뒤(1시간 겹치게) 온 쿠팡 메일을 찾아 ingest와 같은 길로 기록한다.
 * 같은 주문은 주문번호로 한 건만 남고, 「결제하신 내역」 메일은 파서가 무시한다.
 */
function pollCoupangMail() {
  var props = PropertiesService.getScriptProperties();
  var nowSec = Math.floor(Date.now() / 1000);
  var last = Number(props.getProperty(COUPANG_MAIL_PROP_)) || (nowSec - COUPANG_MAIL_FIRST_SEC_);
  var q = COUPANG_MAIL_QUERY_ + ' after:' + (last - COUPANG_MAIL_OVERLAP_SEC_);
  var ctx = buildCtx_();
  // 밤사이 묶음 (FR-I16, 0~6시): 6시가 지난 뒤 처음 도는 이 10분 트리거가 보낸다. 새 트리거를 걸지 않으려고 여기에 얹는다.
  // 이미 보냈으면 runMorningPush_가 아무것도 안 한다. 아침 8시 트리거는 예비로 남는다.
  if (pushMorningDue_(ctx)) {
    safeRun_(function () { return runLocked_(ctx, function () { return runMorningPush_(ctx); }); });
    runAfterJobs_(ctx);
  }
  // 일요일 21:20부터: 이번 주 보고가 없으면 서버 규칙 보고를 쓴다 (FR-R21). 10분 트리거에 얹어 새 트리거가 필요 없다.
  weeklyReportFallbackWith_(ctx);
  // 구독 규칙이 생기기 전에 들어온 기록을 고친다 (FR-H12). 고칠 것이 없으면 읽기만 한다.
  safeRun_(function () { return runLocked_(ctx, function () { healSubscriptions_(ctx); return { ok: true }; }); });
  var pageToken = null;
  var done = 0;
  do {
    var opts = { q: q, maxResults: 50 };
    if (pageToken) opts.pageToken = pageToken;
    var list = Gmail.Users.Messages.list('me', opts);
    (list.messages || []).forEach(function (m) {
      var res = safeRun_(function () { return ingestGmailMessage_(m.id, ctx); });
      if (!res || res.ok === false) console.error('coupang mail ' + m.id + ': ' + (res && res.error));
      done++;
    });
    pageToken = list.nextPageToken;
  } while (pageToken && done < 200);
  props.setProperty(COUPANG_MAIL_PROP_, String(nowSec));
}

function ingestGmailMessage_(messageId, ctx) {
  var msg = Gmail.Users.Messages.get('me', messageId, { format: 'full' });
  var headers = {};
  ((msg.payload && msg.payload.headers) || []).forEach(function (h) {
    headers[String(h.name).toLowerCase()] = h.value;
  });
  var text = gmailBodyText_(msg.payload);
  if (!text) return fail_('bad_raw_text');
  var req = {
    action: 'ingest',
    source_hint: 'coupang_email',
    raw_text: text.slice(0, MAX_RAW_CHARS_),
    received_at: new Date(Number(msg.internalDate)).toISOString(),
    from: headers.from || '',
    subject: headers.subject || ''
  };
  return runLocked_(ctx, function () { return actionIngest_(req, ctx); });
}

/** 메일 본문: text/plain이 있으면 그것을, 없으면 text/html을 글자로 바꿔 쓴다. */
function gmailBodyText_(payload) {
  var plain = null;
  var html = null;
  (function walk(part) {
    if (!part) return;
    var type = String(part.mimeType || '').toLowerCase();
    if (part.body && part.body.data && !(part.filename)) {
      if (type === 'text/plain' && plain === null) plain = decodeGmailPart_(part);
      if (type === 'text/html' && html === null) html = decodeGmailPart_(part);
    }
    (part.parts || []).forEach(walk);
  })(payload);
  if (plain && plain.trim()) return plain;
  return html ? htmlToText_(html) : '';
}

function decodeGmailPart_(part) {
  var data = part.body.data;
  var bytes = typeof data === 'string' ? Utilities.base64DecodeWebSafe(data) : data;
  var charset = 'UTF-8';
  (part.headers || []).forEach(function (h) {
    if (String(h.name).toLowerCase() !== 'content-type') return;
    var m = /charset="?([^";\s]+)"?/i.exec(String(h.value));
    if (m) charset = m[1];
  });
  try {
    return Utilities.newBlob(bytes).getDataAsString(charset);
  } catch (e) {
    return Utilities.newBlob(bytes).getDataAsString('UTF-8');
  }
}

// ---- 주간 보고 대비 (FR-R21) ----

/** 편집기에서 직접 돌려 볼 수도 있다. 보고가 이미 있거나 시간이 아니면 아무것도 하지 않는다. */
function weeklyReportFallback() {
  return weeklyReportFallbackWith_(buildCtx_());
}

function weeklyReportFallbackWith_(ctx) {
  var res = safeRun_(function () { return runLocked_(ctx, function () { return reportFallbackTick_(ctx); }); });
  runAfterJobs_(ctx); // 알림 전송은 잠금을 푼 뒤
  ctx.afterJobs = [];
  if (res && res.ran) console.log('weekly report fallback: ' + JSON.stringify(res));
  if (res && res.ok === false) console.error('weekly report fallback: ' + res.error);
  return res;
}

// ---- 웹 푸시 트리거 (FR-I14, FR-I16). 시간 트리거는 정한 시각 앞뒤 15분 안에 돈다 ----

function installPushTriggers() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    var f = t.getHandlerFunction();
    if (f === 'pushEvening' || f === 'pushMorning') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('pushEvening').timeBased().atHour(22).nearMinute(0).everyDays(1).inTimezone('Asia/Seoul').create();
  ScriptApp.newTrigger('pushMorning').timeBased().atHour(8).nearMinute(0).everyDays(1).inTimezone('Asia/Seoul').create();
  // 외부 요청 권한을 여기서 한 번 묻게 한다 (푸시 서비스로 보내는 데 필요).
  UrlFetchApp.getRequest('https://web.push.apple.com/');
}

function runPushJob_(fn) {
  var ctx = buildCtx_();
  var res = safeRun_(function () { return scriptLock_(function () { return fn(ctx); }); });
  runAfterJobs_(ctx); // 전송은 잠금을 푼 뒤
  console.log(JSON.stringify(res));
  return res;
}

/** 밤 10시: 오늘 이유가 빈 결제가 있으면 한 번. */
function pushEvening() {
  return runPushJob_(runEveningPush_);
}

/** 아침 8시 (예비): 6시 뒤 10분 트리거가 이미 보냈으면 아무것도 안 한다. */
function pushMorning() {
  return runPushJob_(runMorningPush_);
}
