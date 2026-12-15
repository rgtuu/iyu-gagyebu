// 당겨서 새로고침 얼굴 (FR-L15): 직접 그린 노란 얼굴. 당길 때는 눈을 뜨고, 놓으면 불러오는 동안 꿈뻑꿈뻑한다.
// 사용자 결정 2026-12-16. 애플 그림을 베끼지 않고 같은 느낌(아주 큰 멍한 눈, 볼 홍조, 작은 일자 입)으로 새로 그렸다.

const NS = 'http://www.w3.org/2000/svg';
// 「어라...?」 하는 멍한 얼굴: 아주 큰 눈이 거의 맞닿고, 작은 눈동자가 서로 조금 다르게 바깥으로 쏠린다.
const EYES = [{ cx: 20.5, cy: 28, rx: 11.3, ry: 12.6, px: -2.6, py: 0.6 }, { cx: 43.5, cy: 27.4, rx: 11.3, ry: 12.6, px: 2.2, py: -0.6 }];

// 꿈뻑 한 번(감았다 뜨기) 1초: 감기 500ms, 뜨기 500ms, 쉬지 않고 되풀이 (사용자 결정 2026-12-16).
// 실제 움직임은 app.css @keyframes face-lid.
export const BLINK_MS = 1000;

function el(name, attrs, kids = []) {
  const n = document.createElementNS(NS, name);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
  for (const k of kids) n.append(k);
  return n;
}

/** 얼굴 SVG. 한 화면에 하나만 둔다 (그라데이션 id가 고정, 미리보기에서는 id 앞머리를 바꾼다). */
export function makeFace(id = 'ff') {
  const defs = el('defs', {}, [
    el('radialGradient', { id: `${id}-skin`, gradientUnits: 'userSpaceOnUse', cx: 28, cy: 18, r: 42 }, [
      el('stop', { offset: '0', 'stop-color': '#ffe866' }),
      el('stop', { offset: '0.55', 'stop-color': '#fdc935' }),
      el('stop', { offset: '1', 'stop-color': '#ee9a1a' }),
    ]),
    el('radialGradient', { id: `${id}-shine`, cx: 0.5, cy: 0.5, r: 0.5 }, [
      el('stop', { offset: '0', 'stop-color': '#fff', 'stop-opacity': '0.7' }),
      el('stop', { offset: '1', 'stop-color': '#fff', 'stop-opacity': '0' }),
    ]),
    el('radialGradient', { id: `${id}-blush` }, [
      el('stop', { offset: '0', 'stop-color': '#ff5a3c', 'stop-opacity': '0.5' }),
      el('stop', { offset: '1', 'stop-color': '#ff5a3c', 'stop-opacity': '0' }),
    ]),
    // 흰자 안쪽 그림자: 가운데는 하얗고 가장자리로 갈수록 회색이라 볼록 튀어나와 보인다.
    el('radialGradient', { id: `${id}-white`, cx: 0.45, cy: 0.4, r: 0.62 }, [
      el('stop', { offset: '0.55', 'stop-color': '#ffffff' }),
      el('stop', { offset: '0.9', 'stop-color': '#e3e3e3' }),
      el('stop', { offset: '1', 'stop-color': '#c9c9c9' }),
    ]),
    ...EYES.map((e, i) => el('clipPath', { id: `${id}-eye${i}` }, [el('ellipse', { cx: e.cx, cy: e.cy, rx: e.rx, ry: e.ry })])),
  ]);
  const parts = [
    defs,
    el('circle', { cx: 32, cy: 32, r: 30, fill: `url(#${id}-skin)` }),
    el('ellipse', { cx: 32, cy: 9.5, rx: 15, ry: 5, fill: `url(#${id}-shine)` }),
    el('ellipse', { cx: 12.5, cy: 46, rx: 8, ry: 5, fill: `url(#${id}-blush)` }),
    el('ellipse', { cx: 51.5, cy: 46, rx: 8, ry: 5, fill: `url(#${id}-blush)` }),
    // 높이 올라간 가는 눈썹
    el('path', { d: 'M11.5 12.5 Q18 8 25.5 10.6', class: 'ff-line', 'stroke-width': 1.8 }),
    el('path', { d: 'M38.5 10 Q46 7.2 52.5 11.8', class: 'ff-line', 'stroke-width': 1.8 }),
    // 아래쪽에 작고 짧은 일자 입
    el('rect', { x: 28.2, y: 49.5, width: 7.6, height: 2.8, rx: 1.4, fill: '#7a3f0e' }),
  ];
  EYES.forEach((e, i) => {
    parts.push(
      el('ellipse', { cx: e.cx, cy: e.cy, rx: e.rx, ry: e.ry, fill: `url(#${id}-white)`, stroke: '#c98a12', 'stroke-width': 0.8 }),
      el('circle', { cx: e.cx + e.px, cy: e.cy + e.py, r: 3.5, fill: '#161616' }),
      el('circle', { cx: e.cx + e.px - 1.1, cy: e.cy + e.py - 1.2, r: 1, fill: '#fff' }),
      // 눈꺼풀: 얼굴색 판이 위에서 내려온다. 다 감으면 두툼한 아래 선이 보인다.
      el('g', { 'clip-path': `url(#${id}-eye${i})` }, [
        el('rect', { class: 'ff-lid', x: e.cx - e.rx - 1, y: e.cy - e.ry - 1, width: e.rx * 2 + 2, height: e.ry * 2 + 2, fill: `url(#${id}-skin)` }),
      ]),
      el('path', { class: 'ff-lash', d: `M${e.cx - e.rx + 1.5} ${e.cy + 4} Q${e.cx} ${e.cy + 8.5} ${e.cx + e.rx - 1.5} ${e.cy + 4}`, 'stroke-width': 2.6 }),
    );
  });
  return el('svg', { class: 'face-svg', viewBox: '0 0 64 64', width: 32, height: 32, 'aria-hidden': 'true' }, parts);
}

/** 꿈뻑꿈뻑 시작. 멈추는 함수를 돌려준다. */
export function startBlinking(svg) {
  svg.classList.add('blink');
  return () => svg.classList.remove('blink');
}
