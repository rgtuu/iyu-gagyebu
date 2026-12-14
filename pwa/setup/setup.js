// 설치 안내 페이지: 서버 코드와 설정 파일을 미리 받아 두고, 버튼을 누르면 클립보드에 복사한다.
// iOS 사파리는 버튼을 누른 순간에만 복사를 허락하므로 누르기 전에 글자를 받아 둔다.
'use strict';

document.getElementById('open-url').textContent = new URL('../#/r/', location.href).href;

function setup(btnId, msgId, areaId, file, label) {
  const btn = document.getElementById(btnId);
  const msg = document.getElementById(msgId);
  const area = document.getElementById(areaId);
  fetch(file, { cache: 'no-store' })
    .then((r) => { if (!r.ok) throw new Error(r.status); return r.text(); })
    .then((text) => {
      area.value = text;
      btn.disabled = false;
      msg.textContent = '';
    })
    .catch(() => { msg.textContent = '불러오지 못했습니다. 새로고침해 주세요.'; });

  btn.addEventListener('click', () => {
    const text = area.value;
    const done = () => { msg.textContent = `${label} 복사했습니다 (${text.split('\n').length}줄)`; };
    const fallback = () => {
      area.style.display = 'block';
      area.focus();
      area.setSelectionRange(0, text.length);
      const ok = document.execCommand && document.execCommand('copy');
      if (ok) done();
      else msg.textContent = '아래 칸을 길게 눌러 전체 선택 후 복사해 주세요.';
    };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, fallback);
    else fallback();
  });
}

setup('copy-code', 'code-msg', 'code', 'Code.gs.txt', '서버 코드를');
setup('copy-manifest', 'manifest-msg', 'manifest', 'appsscript.json.txt', '설정 파일을');
