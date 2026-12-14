/**
 * Apps Script 전용 파일. Node 테스트는 이 파일을 불러오지 않는다.
 * 시트 저장소, 웹 앱 입구(doPost, doGet), 처음 한 번 실행할 설치 함수가 들어 있다.
 *
 * 편집기에서 직접 실행하는 함수 (README 배포 절차 참고):
 *   setupSheets()               탭 세 개와 머리글, 카테고리 초기값을 만든다
 *   initTokens()                쓰기 토큰과 읽기 토큰을 스크립트 속성에 만든다 (없을 때만)
 *   installDailyPurgeTrigger()  7일 지난 raw_signals를 매일 지우는 트리거를 건다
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
  var props = PropertiesService.getScriptProperties();
  return {
    repo: new SheetRepo_(getSpreadsheet_()),
    tokens: { write: props.getProperty('WRITE_TOKEN'), read: props.getProperty('READ_TOKEN') },
    kv: cacheKv_(),
    now: function () { return Date.now(); },
    lock: scriptLock_
  };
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
  return jsonOut_(safeRun_(function () { return handlePost_(body, buildCtx_()); }));
}

function doGet(e) {
  var params = (e && e.parameter) || {};
  return jsonOut_(safeRun_(function () { return handleGet_(params, buildCtx_()); }));
}

// ---- 설치 함수 (편집기에서 한 번씩 실행) ----

function setupSheets() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) throw new Error('시트에 묶인 스크립트에서 실행하세요.');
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
  ['WRITE_TOKEN', 'READ_TOKEN'].forEach(function (key) {
    if (!props.getProperty(key)) {
      props.setProperty(key, randomBytes_(32).map(function (b) { return (b < 16 ? '0' : '') + b.toString(16); }).join(''));
    }
  });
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
