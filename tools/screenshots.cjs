'use strict';
/**
 * 가짜 데이터로 PWA를 로컬에서 띄워 아이폰 크기 스크린샷을 찍고, 저장과 직접 입력이 서버까지 가는지 확인한다.
 * 저장소 API는 진짜 1단계 코드(apps-script)를 메모리 저장소로 돌린다. 인터넷에는 아무것도 보내지 않는다.
 *
 *   PW_CORE=<playwright-core 경로> CHROME=<chrome.exe 경로> node tools/screenshots.cjs
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { makeEnv, fixture } = require('../test/helpers');

const { chromium } = require(process.env.PW_CORE || 'playwright-core');
const CHROME = process.env.CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const ROOT = path.join(__dirname, '..');
const PWA = path.join(ROOT, 'pwa');
const OUT = path.join(ROOT, '스크린샷');
const HOST = 'https://gagyebu.example';
const API = 'https://script.google.com/macros/s/FAKE_DEPLOYMENT/exec';
const NOW_ISO = '2026-12-14T20:30:00+09:00';
const TYPES = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.webmanifest': 'application/manifest+json', '.png': 'image/png' };

function sms(md, hm, line4, party) {
  return `[Web발신]\n하나,${md} ${hm}\n999-******-00000\n${line4}\n${party}`;
}

/** 가짜 기록을 서버 코드로 넣는다. */
function seed(env) {
  const W = env.tokens.write;
  const post = (body, at) => {
    if (at) env.clock.t = Date.parse(at);
    const r = env.post({ token: W, ...body });
    assert.equal(r.ok, true, JSON.stringify(r));
    return r;
  };
  const ingest = (raw, at, hint = 'hana_bank', extra = {}) => post({ action: 'ingest', source_hint: hint, raw_text: raw, received_at: at, ...extra }, at);
  const done = (r, reason, category_id, at) => post({ action: 'update', id: r.id, reason }, at); // 카테고리는 주간 보고 때 채운다

  // 지난 며칠: 이유를 적은 기록 (자주 쓴 이유와 추천 카테고리의 재료)
  done(ingest(sms('12/11', '12:31', '출금9,000원', '김밥천국'), '2026-12-11T12:31:05+09:00'), '점심', 'meal', '2026-12-11T12:40:00+09:00');
  done(ingest(sms('12/12', '08:52', '출금4,500원', '메가커피'), '2026-12-12T08:52:03+09:00'), '출근길 커피', 'cafe_snack', '2026-12-12T09:00:00+09:00');
  done(ingest(sms('12/12', '12:20', '출금8,500원', '김밥천국'), '2026-12-12T12:20:02+09:00'), '점심', 'meal', '2026-12-12T12:30:00+09:00');
  done(ingest(sms('12/13', '19:05', '출금23,000원', '배달의민족'), '2026-12-13T19:05:02+09:00'), '야식', 'delivery', '2026-12-13T19:30:00+09:00');
  done(ingest(sms('12/14', '08:49', '출금4,500원', '메가커피'), '2026-12-14T08:49:02+09:00'), '출근길 커피', 'cafe_snack', '2026-12-14T09:00:00+09:00');
  post({ action: 'create', client_id: 'seed-cash-0001', amount: 6000, merchant: '시장 떡집', reason: '간식', occurred_at: '2026-12-13T16:10:00+09:00' }, '2026-12-13T16:12:00+09:00');

  // 오늘: 이유가 비어 있는 기록
  ingest(fixture('hana_bank/withdraw_100.txt'), '2026-12-14T14:09:04+09:00');
  ingest(fixture('hana_bank/deposit_100.txt'), '2026-12-14T14:12:02+09:00');
  const kakao = ingest(fixture('hana_bank/kakaopay_topup_10000.txt'), '2026-12-14T14:15:05+09:00');
  ingest(fixture('coupang_email/order_coupay_money_11610.txt'), '2026-12-14T14:55:01+09:00', 'coupang_email',
    { from: 'noreply@e.coupang.com', subject: '[쿠팡] 김*명님 주문하신 내역을 확인해 주세요.' });
  ingest(sms('12/14', '15:00', '출금100,000원', '쿠팡 (쿠페이)'), '2026-12-14T15:00:03+09:00');
  const coffee = ingest(sms('12/14', '17:42', '출금4,800원', '메가커피'), '2026-12-14T17:42:02+09:00');
  ingest(sms('12/14', '18:30', '출금 삼천원', '편의점 김가명'), '2026-12-14T18:31:01+09:00');
  env.clock.t = Date.parse(NOW_ISO);
  return { kakaoId: kakao.id, coffeeId: coffee.id };
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const env = makeEnv(NOW_ISO);
  const ids = seed(env);
  const calls = [];
  let offline = false;

  const browser = await chromium.launch({ executablePath: CHROME, headless: true });

  // 아이콘: 같은 브라우저로 그려서 PNG로 저장한다.
  fs.mkdirSync(path.join(PWA, 'icons'), { recursive: true });
  for (const size of [180, 512]) {
    const p = await browser.newPage({ viewport: { width: size, height: size } });
    await p.setContent(`<html><body style="margin:0"><div style="width:${size}px;height:${size}px;background:#2f6b4f;display:flex;align-items:center;justify-content:center;flex-direction:column;font-family:'Malgun Gothic',sans-serif;color:#fff">
      <div style="font-size:${size * 0.36}px;font-weight:800;letter-spacing:-${size * 0.01}px;line-height:1">이유</div>
      <div style="font-size:${size * 0.13}px;font-weight:600;opacity:.85;margin-top:${size * 0.04}px">₩</div></div></body></html>`);
    await p.screenshot({ path: path.join(PWA, 'icons', `icon-${size}.png`) });
    await p.close();
  }

  const context = await browser.newContext({
    viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true,
    locale: 'ko-KR', timezoneId: 'Asia/Seoul', serviceWorkers: 'block',
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
  });
  await context.route(`${HOST}/**`, (route) => {
    let rel = new URL(route.request().url()).pathname.replace(/^\/+/, '') || 'index.html';
    const file = path.join(PWA, rel);
    if (!file.startsWith(PWA) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) return route.fulfill({ status: 404, body: 'not found' });
    route.fulfill({ status: 200, contentType: TYPES[path.extname(file)] || 'application/octet-stream', body: fs.readFileSync(file) });
  });
  await context.route(`${API}**`, (route) => {
    if (offline) return route.abort('internetdisconnected');
    const req = route.request();
    const text = req.postData() || '';
    env.clock.t += 1000;
    const res = env.core.handlePost_(text, env.ctx);
    let action = '?';
    try { action = JSON.parse(text).action; } catch (e) { /* 그대로 */ }
    calls.push({ action, ok: res.ok, error: res.error });
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(res) });
  });
  await context.addInitScript(([url, token]) => {
    if (!localStorage.getItem('gb.api_url')) {
      localStorage.setItem('gb.api_url', url);
      localStorage.setItem('gb.write_token', token);
    }
  }, [API, env.tokens.write]);

  const page = await context.newPage();
  await page.clock.setFixedTime(new Date(NOW_ISO));
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });

  const shot = async (name) => {
    await page.waitForTimeout(300);
    const p = path.join(OUT, name);
    await page.screenshot({ path: p });
    return p;
  };
  const saved = [];

  // 1. 홈 (목록)
  await page.goto(`${HOST}/#/`);
  await page.waitForSelector('.card.pending');
  saved.push(await shot('1-홈-목록.png'));
  await page.screenshot({ path: path.join(OUT, '1-홈-목록-전체.png'), fullPage: true });
  saved.push(path.join(OUT, '1-홈-목록-전체.png'));

  // 2. 입력 (카카오페이 10,000원: 금액 확인)
  await page.goto(`${HOST}/#/r/${ids.kakaoId}`);
  await page.waitForSelector('.amount-input');
  await page.waitForFunction(() => document.activeElement && document.activeElement.className === 'amount-input', null, { timeout: 3000 }); // 금액 칸에 포커스
  saved.push(await shot('2-입력-카카오페이-금액확인.png'));

  // 3. 입력 (보통 건: 이유 칸 포커스, 추천 카테고리)
  await page.goto(`${HOST}/#/r/${ids.coffeeId}`);
  await page.waitForSelector('.field.reason');
  await page.waitForFunction(() => document.activeElement && document.activeElement.getAttribute('aria-label') === '이유', null, { timeout: 3000 }); // 이유 칸에 포커스
  assert.equal(await page.$('.chip'), null, '칩 없음');
  assert.equal(await page.getAttribute('.field.reason', 'placeholder'), null, '안내 문구 없음');
  saved.push(await shot('3-입력-이유적기.png'));

  // 4. 직접 입력
  await page.goto(`${HOST}/#/new`);
  await page.waitForSelector('.amount-input');
  await page.fill('.amount-input', '12000');
  await page.fill('.field.reason', '세탁소 겨울 외투');
  await page.click('.amount-input');
  saved.push(await shot('4-직접입력.png'));

  // 5. 설정
  await page.goto(`${HOST}/#/settings`);
  await page.waitForSelector('.box');
  saved.push(await shot('5-설정.png'));

  /* ---------- 동작 확인 (화면에서 저장한 것이 서버에 들어가는지) ---------- */
  const W = env.tokens.write;
  const getTx = (id) => env.post({ action: 'get', token: W, id }).transaction;
  const until = async (fn, what) => {
    for (let i = 0; i < 50; i += 1) { if (fn()) return; await page.waitForTimeout(100); }
    throw new Error('기다려도 안 됨: ' + what);
  };

  // 카카오페이: 금액 4,500으로 고치고 이유와 카테고리를 넣어 저장
  await page.goto(`${HOST}/#/r/${ids.kakaoId}`);
  await page.waitForSelector('.amount-input');
  await page.fill('.amount-input', '4500');
  await page.fill('.field.reason', '친구랑 커피');
  await page.click('button[type=submit]');
  await page.waitForSelector('.saved');
  await page.waitForFunction(() => location.hash === '#/');
  await until(() => getTx(ids.kakaoId).reason !== '', '카카오페이 저장');
  let k = getTx(ids.kakaoId);
  assert.equal(k.amount, 4500);
  assert.equal(k.amount_parsed, 10000);
  assert.equal(k.reason, '친구랑 커피');
  assert.equal(k.category_id, '');
  assert.equal(k.status, 'DONE');

  // 직접 입력 저장
  const before = env.post({ action: 'list', token: W }).recent.length;
  await page.goto(`${HOST}/#/new`);
  await page.waitForSelector('.amount-input');
  await page.fill('.amount-input', '12000');
  await page.fill('.field.reason', '세탁소 겨울 외투');
  await page.click('button[type=submit]');
  await page.waitForFunction(() => location.hash === '#/');
  await until(() => env.post({ action: 'list', token: W }).recent.some((t) => t.reason === '세탁소 겨울 외투'), '직접 입력 저장');
  const list = env.post({ action: 'list', token: W });
  const m = list.recent.find((t) => t.reason === '세탁소 겨울 외투');
  assert.ok(m, '직접 입력이 서버에 생겼다');
  assert.equal(m.source, 'MANUAL');
  assert.equal(m.amount, 12000);
  assert.equal(m.status, 'DONE');
  assert.equal(list.recent.length, Math.min(30, before + 1));

  // 고정 버튼: 「담배」 한 번 누르면 이유가 들어가고 저장된다
  const tobacco = env.post({ action: 'ingest', token: W, source_hint: 'hana_bank', raw_text: '[Web발신]\n하나,12/14 19:50\n999-******-00000\n출금4,500원\nGS25', received_at: '2026-12-14T19:50:02+09:00' });
  await page.evaluate((id) => { location.hash = `#/r/${id}`; }, tobacco.id);
  await page.waitForSelector('.quick-btn');
  await page.click('.quick-btn >> text=담배');
  await page.waitForFunction(() => location.hash === '#/');
  await until(() => getTx(tobacco.id).reason === '담배', '담배 버튼 저장');
  assert.equal(getTx(tobacco.id).status, 'DONE');

  // 오프라인: 저장하면 대기 건수가 보이고, 다시 연결되면 보낸다
  offline = true;
  await page.evaluate((id) => { location.hash = `#/r/${id}`; }, ids.coffeeId);
  await page.waitForSelector('.field.reason');
  await page.fill('.field.reason', '퇴근길 커피');
  await page.click('button[type=submit]');
  await page.waitForFunction(() => location.hash === '#/');
  await page.waitForSelector('.banner.wait');
  const waitText = await page.textContent('.banner.wait');
  saved.push(await shot('6-오프라인-전송대기.png'));
  assert.equal(getTx(ids.coffeeId).reason, '', '오프라인 동안은 서버에 안 갔다');
  offline = false;
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await until(() => getTx(ids.coffeeId).reason !== '', '재전송');
  await page.waitForFunction(() => !document.querySelector('.banner.wait'), null, { timeout: 5000 });
  assert.equal(getTx(ids.coffeeId).reason, '퇴근길 커피', '다시 연결되자 보냈다');

  // 악성 글자는 글자로만 보인다
  const evil = env.post({ action: 'create', token: W, client_id: 'evil-000001', amount: 1, reason: '<img src=x onerror=alert(1)>', merchant: '<b>굵게</b>' });
  await page.goto(`${HOST}/#/r/${evil.transaction.id}`);
  await page.waitForSelector('.field.reason');
  assert.equal(await page.$('img[src=x]'), null);
  assert.equal(await page.$('dd b'), null);
  assert.equal(await page.inputValue('.field.reason'), '<img src=x onerror=alert(1)>');

  await browser.close();
  assert.deepEqual(errors.filter((e) => !e.includes('ERR_INTERNET_DISCONNECTED')), [], '브라우저 오류 없음 (일부러 끊은 연결 제외)');
  console.log(JSON.stringify({ saved, waitText, apiCalls: calls.length, apiErrors: calls.filter((c) => !c.ok) }, null, 2));
}

main().catch((e) => { console.error(e); process.exit(1); });
