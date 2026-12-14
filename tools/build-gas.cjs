// apps-script 폴더의 .js 파일을 한 파일로 합쳐 pwa/setup/에 둔다.
// 폰에서 Apps Script 편집기에 복사 한 번, 붙여넣기 한 번으로 올리기 위한 것이다 (pwa/setup/index.html).
// apps-script를 고치면 `node tools/build-gas.cjs`를 다시 실행한다. 테스트가 최신인지 확인한다.
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const SRC = path.join(ROOT, 'apps-script');
const OUT = path.join(ROOT, 'pwa', 'setup');

function buildCode() {
  const files = fs.readdirSync(SRC).filter((f) => f.endsWith('.js')).sort();
  const head = '// 이유 가계부 서버 코드 (한 파일). 저장소 apps-script 폴더의 파일을 합친 것이라 여기서 고치지 않는다.\n';
  return head + files.map((f) => `\n// ===== ${f} =====\n\n` + fs.readFileSync(path.join(SRC, f), 'utf8').trimEnd() + '\n').join('');
}

function buildManifest() {
  return fs.readFileSync(path.join(SRC, 'appsscript.json'), 'utf8');
}

const outputs = () => ({
  'Code.gs.txt': buildCode(),
  'appsscript.json.txt': buildManifest(),
});

if (require.main === module) {
  fs.mkdirSync(OUT, { recursive: true });
  for (const [name, text] of Object.entries(outputs())) fs.writeFileSync(path.join(OUT, name), text);
  console.log('pwa/setup/에 썼다');
}

module.exports = { outputs, OUT };
