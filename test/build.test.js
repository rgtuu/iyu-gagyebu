const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { outputs, OUT } = require('../tools/build-gas.cjs');

test('pwa/setup의 한 파일 코드가 apps-script와 같음 (다르면 node tools/build-gas.cjs)', () => {
  for (const [name, text] of Object.entries(outputs())) {
    assert.equal(fs.readFileSync(path.join(OUT, name), 'utf8'), text, name);
  }
});

test('한 파일 코드가 문법 오류 없이 읽힘', () => {
  const code = outputs()['Code.gs.txt'];
  assert.doesNotThrow(() => new vm.Script(code, { filename: 'Code.gs' }));
  for (const fn of ['setupAll', 'doPost', 'doGet', 'pollCoupangMail', 'installCoupangMailTrigger']) {
    assert.ok(new RegExp(`function ${fn}\\(`).test(code), fn);
  }
  JSON.parse(outputs()['appsscript.json.txt']);
});
