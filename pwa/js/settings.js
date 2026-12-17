// 설정 화면 (S3). 설정을 열 때만 받는다 (첫 로드 JS 100KB, NFR-C02). 화면 도우미는 app.js가 setup으로 넘긴다.

import { QUICK_ICONS, QUICK_MAX, QUICK_REASON_MAX, quickIcon, moveItem } from './logic.js';
import { call, getConfig, setConfig, isConfigured } from './api.js';
import { pushSupported, isStandalone, syncSwConfig, pushState, fetchPushKey, enablePush, disablePush, testPush } from './push.js';
import { saveFontFile, removeFont, hasFont } from './font.js';

let ui;
export function setup(u) { ui = u; }
const h = (...a) => ui.h(...a);
const go = (...a) => ui.go(...a);
const loadList = (...a) => ui.loadList(...a);
const flush = (...a) => ui.flush(...a);
const topbar = (...a) => ui.topbar(...a);
const backBtn = (...a) => ui.backBtn(...a);
const labeled = (...a) => ui.labeled(...a);
const toast = (...a) => ui.toast(...a);
const quickWaiting = (...a) => ui.quickWaiting(...a);
const reportModule = (...a) => ui.reportModule(...a);
const has = (...a) => ui.has(...a);
const loadQuick = (...a) => ui.loadQuick(...a);
const saveQuick = (...a) => ui.saveQuick(...a);
const quickFace = (...a) => ui.quickFace(...a);
const quickImg = (...a) => ui.quickImg(...a);
const quickDirty = (...a) => ui.quickDirty(...a);
const render = (...a) => ui.render(...a);
const S = () => ui.state;

export function renderSettings() {
  const cfg = getConfig();
  const urlIn = h('input', { class: 'field', type: 'url', value: cfg.url, autocapitalize: 'off', spellcheck: false });
  const tokIn = h('input', { class: 'field', type: 'password', value: cfg.token, autocapitalize: 'off', spellcheck: false, autocomplete: 'off' });
  const result = h('p', { class: 'hint', 'aria-live': 'polite' });
  const host = location.origin + location.pathname;

  const check = async () => {
    result.textContent = '확인 중…';
    const t0 = performance.now();
    try {
      const r = await call('categories');
      result.textContent = `연결됐어요 (${Math.round(performance.now() - t0)}ms, 카테고리 ${r.categories.length}개)`;
      S().cats = r.categories;
      localStorage.setItem(ui.KEY_CATS, JSON.stringify(r.categories));
      loadList();
      flush();
    } catch (e) {
      result.textContent = `연결 실패: ${e.code}`;
    }
  };

  return h('main', { class: 'page' },
    topbar('설정', backBtn()),
    h('section', { class: 'box' },
      labeled('저장소 주소', urlIn),
      labeled('쓰기 토큰', tokIn),
      h('div', { class: 'actions' },
        h('button', { class: 'btn', onclick: () => { setConfig({ url: urlIn.value, token: tokIn.value }); syncSwConfig(); toast('저장했어요'); } }, '저장'),
        h('button', { class: 'btn primary', onclick: () => { setConfig({ url: urlIn.value, token: tokIn.value }); syncSwConfig(); check(); } }, '연결 점검')),
      result),
    quickBox(),
    notifyBox(),
    reportHolder(),
    h('section', { class: 'box' },
      h('h2', { class: 'sec', text: '단축어가 여는 주소' }),
      h('code', { class: 'code', text: `${host}#/r/<id>` })),
    fontBox(),
    h('section', { class: 'box' },
      h('h2', { class: 'sec', text: '전송 대기' }),
      h('p', { text: (() => { const n = S().ops.length + (quickWaiting() ? 1 : 0); return n ? `${n}건 대기 중` : '대기 중인 작업 없음'; })() }),
      h('button', { class: 'btn', onclick: () => { flush(); toast('보내는 중이에요'); } }, '지금 보내기')));
}

/** 설정의 보고 칸(보고 설정, 보고 토큰)은 보고 코드와 함께 나중에 받는다. */
function reportHolder() {
  const box = h('div');
  reportModule().then((m) => box.replaceChildren(...m.settingsBoxes())).catch(() => {});
  return box;
}

/**
 * 설정 > 알림 (FR-I13~I16): 켜기, 끄기, 시험 알림. 서버가 푸시를 모르면 숨긴다.
 * iPhone은 홈 화면에 추가한 앱에서만 켤 수 있다.
 */
function notifyBox() {
  if (!isConfigured() || !has('push')) return null;
  const box = h('section', { class: 'box' }, h('h2', { class: 'sec', text: '알림' }));
  const msg = h('p', { class: 'hint', 'aria-live': 'polite' });
  if (!pushSupported() || !isStandalone()) {
    box.append(h('p', { class: 'hint', text: '홈 화면에 추가한 앱에서 켤 수 있어요' }));
    return box;
  }
  const row = h('div', { class: 'actions' });
  let key = null;
  const keyReady = fetchPushKey().then((k) => { key = k; }).catch(() => {});
  const fail = (e) => {
    const code = (e && e.code) || (e && e.name) || 'error';
    msg.textContent = code === 'denied' ? '아이폰 설정 > 알림에서 이 앱을 허용해 주세요' : `안 됐어요 (${code})`;
  };
  const draw = async () => {
    const st = await pushState().catch(() => 'off');
    if (st === 'on') {
      row.replaceChildren(
        h('button', { class: 'btn', onclick: async () => { try { await disablePush(); msg.textContent = '껐어요'; draw(); } catch (e) { fail(e); } } }, '끄기'),
        h('button', { class: 'btn primary', onclick: async () => {
          msg.textContent = '보내는 중…';
          try {
            const r = await testPush();
            const ok = r.some((x) => x.status >= 200 && x.status < 300);
            msg.textContent = ok ? '보냈어요' : `보내지 못했어요 (${r.map((x) => x.status).join(', ') || '없음'})`;
          } catch (e) { fail(e); }
        } }, '시험 알림'));
    } else {
      row.replaceChildren(h('button', { class: 'btn primary', onclick: async () => {
        // 누른 순간 바로 권한을 묻는다 (iPhone). 키를 아직 못 받았으면 기다린다.
        try {
          if (!key) await keyReady;
          await enablePush(key);
          msg.textContent = '켰어요';
          draw();
        } catch (e) { fail(e); }
      } }, '켜기'));
      row.className = 'actions one';
      return;
    }
    row.className = 'actions';
  };
  draw();
  box.append(row, msg);
  return box;
}

/** 설정 > 빠른 버튼: 줄을 누르면 고치기 판, ≡를 끌면 순서, + 추가. */
function quickBox() {
  const box = h('section', { class: 'box qbox' });
  const draw = () => {
    const list = loadQuick();
    const ul = h('ul', { class: 'ql' });
    list.forEach((q, i) => {
      const li = h('li', { class: 'qr' });
      const handle = h('button', { type: 'button', class: 'handle', 'aria-label': `${q.reason} 순서 옮기기`, text: '≡' });
      handle.addEventListener('pointerdown', (e) => dragRow(e, li, ul, i, (to) => { saveQuick(moveItem(loadQuick(), i, to)); draw(); }));
      li.append(
        h('button', { type: 'button', class: 'qr-main', onclick: () => quickSheet(i, draw) },
          h('span', { class: 'chipv' + (q.mode === 'icon' && quickIcon(q.icon) ? '' : ' txt') }, quickFace(q)),
          h('span', { class: 'qr-name', text: q.reason })),
        handle);
      ul.append(li);
    });
    // replaceChildren는 null을 글자 "null"로 넣으므로 빈 칸은 걸러 낸다
    box.replaceChildren(...[h('h2', { class: 'sec', text: '빠른 버튼' }), ul,
      list.length < QUICK_MAX
        ? h('button', { type: 'button', class: 'add', onclick: () => quickSheet(-1, draw) }, h('span', { class: 'plus', 'aria-hidden': 'true', text: '+' }), '추가')
        : null,
      S().quickOld && quickDirty()
        ? h('p', { class: 'qhint', text: '아직 이 기기에만 있어요. 서버 코드를 새 버전으로 올리면 단축어 화면에도 보여요.' })
        : null].filter(Boolean));
  };
  draw();
  // 서버 목록이 늦게 오면 목록만 다시 그린다. 고치기 판이 열려 있으면 건드리지 않는다.
  S().redrawQuick.push(() => { if (!document.querySelector('.sheet-wrap:not(.closing)')) draw(); });
  return box;
}

/** 줄 끌기: 손가락을 따라 줄이 움직이고, 놓은 자리로 순서를 바꾼다. */
function dragRow(e, li, ul, from, done) {
  e.preventDefault();
  const rows = [...ul.children];
  const rowH = li.offsetHeight || 60;
  const y0 = e.clientY;
  let to = from;
  li.classList.add('drag');
  const move = (ev) => {
    const dy = ev.clientY - y0;
    li.style.transform = `translateY(${dy}px)`;
    to = Math.max(0, Math.min(rows.length - 1, from + Math.round(dy / rowH)));
    rows.forEach((r, i) => {
      if (r === li) return;
      const shift = from < to && i > from && i <= to ? -rowH : from > to && i < from && i >= to ? rowH : 0;
      r.style.transform = shift ? `translateY(${shift}px)` : '';
    });
  };
  const end = () => {
    removeEventListener('pointermove', move);
    removeEventListener('pointerup', end);
    removeEventListener('pointercancel', end);
    if (to !== from) done(to);
    else { li.classList.remove('drag'); li.style.transform = ''; }
  };
  addEventListener('pointermove', move);
  addEventListener('pointerup', end);
  addEventListener('pointercancel', end);
}

/** 아래에서 올라오는 고치기 판. index -1이면 새 버튼. */
function quickSheet(index, onDone) {
  const list = loadQuick();
  const cur = index >= 0 ? list[index] : null;
  let mode = cur ? cur.mode : 'icon';
  let icon = cur ? cur.icon : null;

  const reasonIn = h('input', { class: 'field', maxLength: QUICK_REASON_MAX, value: cur ? cur.reason : '', enterkeyhint: 'done', 'aria-label': '이유' });
  const prev = h('div', { class: 'qs-prev' });
  const showPrev = () => {
    const q = { mode, icon, reason: reasonIn.value.trim() || '이유' };
    prev.replaceChildren(h('span', { class: 'chipv big' + (q.mode === 'icon' && quickIcon(icon) ? '' : ' txt') }, quickFace(q)));
  };
  const tiles = [];
  const pickBox = h('div', { class: 'pick' },
    [...new Set(QUICK_ICONS.map((i) => i.group))].flatMap((g) => [
      h('p', { class: 'pg', text: g }),
      h('div', { class: 'pgrid' }, QUICK_ICONS.filter((i) => i.group === g).map((ic) => {
        const b = h('button', {
          type: 'button', class: 'pi', 'aria-label': ic.name,
          onclick: () => { icon = ic.id; if (!reasonIn.value.trim()) reasonIn.value = ic.name; mark(); showPrev(); },
        }, quickImg(ic.id));
        b.dataset.id = ic.id;
        tiles.push(b);
        return b;
      })),
    ]));
  const pickLab = h('div', { class: 'lab' }, h('span', { class: 'label', text: '그림' }), pickBox);
  const mark = () => tiles.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.id === icon)));
  const segBtns = [['icon', '그림'], ['text', '글자']].map(([m, label]) => h('button', {
    type: 'button', onclick: () => { mode = m; setMode(); },
  }, label));
  const setMode = () => {
    segBtns.forEach((b, i) => b.setAttribute('aria-pressed', String((i === 0 ? 'icon' : 'text') === mode)));
    pickLab.hidden = mode !== 'icon';
    showPrev();
  };
  reasonIn.addEventListener('input', showPrev);

  const close = () => {
    wrap.classList.add('closing');
    wrap.classList.remove('open');
    document.documentElement.classList.remove('sheet-open');
    setTimeout(() => wrap.remove(), 220);
  };
  const save = () => {
    const reason = reasonIn.value.trim();
    if (!reason) { reasonIn.focus(); return; }
    const q = { mode: mode === 'icon' && !quickIcon(icon) ? 'text' : mode, icon, reason };
    const next = loadQuick();
    const dup = next.findIndex((x, i) => x.reason === reason && i !== index);
    if (dup >= 0) { toast('같은 이유의 버튼이 있어요'); return; }
    if (index >= 0) next[index] = q; else next.push(q);
    saveQuick(next);
    close();
    onDone();
  };
  reasonIn.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' && !ev.isComposing) { ev.preventDefault(); save(); } });

  const sheet = h('div', { class: 'sheet', role: 'dialog', 'aria-modal': 'true', 'aria-label': cur ? '빠른 버튼 고치기' : '빠른 버튼 추가' },
    h('div', { class: 'grab', 'aria-hidden': 'true' }),
    prev,
    h('div', { class: 'seg' }, segBtns),
    pickLab,
    h('div', { class: 'lab' }, h('span', { class: 'label', text: '이유' }), reasonIn),
    h('div', { class: 'qs-acts' },
      h('button', { type: 'button', class: 'btn primary', onclick: save }, '저장'),
      cur ? h('button', {
        type: 'button', class: 'btn danger',
        onclick: () => {
          if (!confirm(`「${cur.reason}」 버튼을 지울까요?`)) return;
          saveQuick(loadQuick().filter((_, i) => i !== index));
          close();
          onDone();
        },
      }, '삭제') : null));
  const wrap = h('div', { class: 'sheet-wrap' }, h('div', { class: 'sheet-bg', onclick: close }), sheet);
  mark();
  setMode();
  document.body.append(wrap);
  document.documentElement.classList.add('sheet-open');
  requestAnimationFrame(() => requestAnimationFrame(() => { if (!wrap.classList.contains('closing')) wrap.classList.add('open'); }));
}

/** 글꼴: 머니그라피 파일을 이 기기에만 넣는다 (js/font.js). */
function fontBox() {
  const has = hasFont();
  const input = h('input', {
    type: 'file', 'aria-label': '글꼴 파일',
    onchange: async () => {
      const f = input.files && input.files[0];
      input.value = '';
      if (!f) return;
      try {
        await saveFontFile(f);
        toast('글꼴을 넣었어요');
      } catch (e) {
        toast('글꼴 파일이 아니에요');
      }
      render();
    },
  });
  return h('section', { class: 'box' },
    h('h2', { class: 'sec', text: '글꼴' }),
    h('p', { text: has ? '머니그라피' : '기본 글꼴' }),
    h('div', { class: 'actions' + (has ? '' : ' one') },
      h('label', { class: 'btn file-pick' }, has ? '다른 파일로 바꾸기' : '글꼴 파일 넣기', input),
      has ? h('button', { class: 'btn', onclick: async () => { await removeFont(); toast('글꼴을 뺐어요'); render(); } }, '빼기') : null));
}
