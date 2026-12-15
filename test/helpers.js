// 테스트 도우미: apps-script 폴더의 파일을 Apps Script처럼 한 전역 공간에 불러온다.
// 90_gas_main.js(시트, 웹 앱 입구)는 Apps Script 전용이라 불러오지 않는다.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');

const ROOT = path.join(__dirname, '..');
const SRC = path.join(ROOT, 'apps-script');

function loadCore() {
  const sandbox = {
    console,
    sha256Hex_: (s) => crypto.createHash('sha256').update(String(s), 'utf8').digest('hex'),
    randomBytes_: (n) => Array.from(crypto.randomBytes(n)),
    sha256Bytes_: (b) => Array.from(crypto.createHash('sha256').update(Buffer.from(b)).digest()),
    hmacSha256Bytes_: (k, m) => Array.from(crypto.createHmac('sha256', Buffer.from(k)).update(Buffer.from(m)).digest()),
    BigInt,
  };
  vm.createContext(sandbox);
  const files = fs.readdirSync(SRC).filter((f) => f.endsWith('.js') && !f.startsWith('90_')).sort();
  for (const f of files) {
    vm.runInContext(fs.readFileSync(path.join(SRC, f), 'utf8'), sandbox, { filename: f });
  }
  return sandbox;
}

// vm 안에서 만든 객체를 일반 객체로 바꾼다 (assert.deepStrictEqual 비교용).
const plain = (x) => JSON.parse(JSON.stringify(x));

const fixture = (rel) => fs.readFileSync(path.join(ROOT, 'fixtures', rel), 'utf8');

// 금액(숫자 + 원)을 뺀 뒤 4자리 이상 연속 숫자가 남아 있으면 true.
function hasLongDigitsOutsideAmounts(text) {
  return /\d{4,}/.test(String(text).replace(/\d[\d,]*\s*원/g, ''));
}

// 시트 저장소를 흉내 낸다. 시트처럼 모든 값을 글자 한 줄로 저장한다.
class MemoryRepo {
  constructor(core) {
    this.core = core;
    this.rows = { transactions: [], categories: [], raw_signals: [], settings: [], reports: [] };
    // 지금 쓰는 시트처럼 처음 설치 때의 카테고리 11개로 시작한다. 새 서버가 8개로 옮긴다 (ensureCategorySet_).
    for (const c of core.legacyCategoryRows_()) this.rows.categories.push(core.serializeRow_('categories', c));
    this.writes = 0;
  }
  col(table, field) { return this.core.SCHEMA_[table].indexOf(field); }
  find(table, field, value) {
    const i = this.col(table, field);
    const row = this.rows[table].find((r) => r[i] === String(value));
    return row ? this.core.deserializeRow_(table, row) : null;
  }
  findTransactionById(id) { return this.find('transactions', 'id', id); }
  findTransactionByDedupeKey(key) { return this.find('transactions', 'dedupe_key', key); }
  findRawSignalByHash(hash) { return this.find('raw_signals', 'raw_hash', hash); }
  insertTransaction(tx) { this.rows.transactions.push(this.core.serializeRow_('transactions', tx)); }
  updateTransactions(txs) { for (const t of txs) this.updateTransaction(t); }
  updateTransaction(tx) {
    this.writes += 1;
    const i = this.col('transactions', 'id');
    const idx = this.rows.transactions.findIndex((r) => r[i] === tx.id);
    if (idx < 0) throw new Error('missing transaction');
    this.rows.transactions[idx] = this.core.serializeRow_('transactions', tx);
  }
  insertRawSignal(rs) { this.rows.raw_signals.push(this.core.serializeRow_('raw_signals', rs)); }
  allTransactions() { return this.rows.transactions.map((r) => this.core.deserializeRow_('transactions', r)); }
  listCategories() { return this.rows.categories.map((r) => this.core.deserializeRow_('categories', r)); }
  insertCategory(c) { this.rows.categories.push(this.core.serializeRow_('categories', c)); }
  updateCategory(c) {
    const i = this.col('categories', 'id');
    const idx = this.rows.categories.findIndex((r) => r[i] === c.id);
    if (idx < 0) throw new Error('missing category');
    this.rows.categories[idx] = this.core.serializeRow_('categories', c);
  }
  listReports() { return this.rows.reports.map((r) => this.core.deserializeRow_('reports', r)); }
  putReport(obj) {
    const i = this.col('reports', 'week');
    const idx = this.rows.reports.findIndex((r) => r[i] === obj.week);
    const row = this.core.serializeRow_('reports', obj);
    if (idx < 0) this.rows.reports.push(row); else this.rows.reports[idx] = row;
  }
  getSetting(key) { return this.find('settings', 'key', key); }
  putSetting(obj) {
    const i = this.col('settings', 'key');
    const idx = this.rows.settings.findIndex((r) => r[i] === obj.key);
    const row = this.core.serializeRow_('settings', obj);
    if (idx < 0) this.rows.settings.push(row); else this.rows.settings[idx] = row;
  }
  rawSignals() { return this.rows.raw_signals.map((r) => this.core.deserializeRow_('raw_signals', r)); }
}

class MemoryKv {
  constructor() { this.m = new Map(); }
  get(k) { return this.m.has(k) ? this.m.get(k) : null; }
  put(k, v) { this.m.set(k, String(v)); }
  remove(k) { this.m.delete(k); }
}

// API 테스트용 환경: 가짜 시계, 메모리 저장소, 무작위 토큰.
function makeEnv(startIso = '2026-12-14T14:20:00+09:00') {
  const core = loadCore();
  const clock = { t: Date.parse(startIso) };
  const tokens = {
    write: crypto.randomBytes(32).toString('hex'),
    read: crypto.randomBytes(32).toString('hex'),
    report: null,
  };
  const repo = new MemoryRepo(core);
  const kv = new MemoryKv();
  const ctx = { repo, kv, tokens, now: () => clock.t, setReportToken: (v) => { tokens.report = v; } };
  return {
    core, clock, tokens, repo, kv, ctx,
    post: (body) => plain(core.handlePost_(JSON.stringify(body), ctx)),
    postRaw: (text) => plain(core.handlePost_(text, ctx)),
    get: (params) => plain(core.handleGet_(params, ctx)),
    tick: (ms) => { clock.t += ms; },
  };
}

module.exports = { loadCore, plain, fixture, hasLongDigitsOutsideAmounts, MemoryRepo, MemoryKv, makeEnv };
