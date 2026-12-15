// 당겨서 새로고침 (FR-L15): 홈 맨 위에서 아래로 당기면 노란 얼굴이 나오고, 놓으면 꿈뻑이며 목록을 새로 불러온다.
import { makeFace, startBlinking } from './face.js';

// 글자 안내는 넣지 않는다 (사용자 결정: 화면에 설명 글을 두지 않는다).
// body가 overscroll-behavior: none 이라 iOS 고무줄 효과가 없으므로 터치로 직접 그린다.

export const PULL_MAX = 96; // 화면이 내려가는 최대 거리(px)
export const PULL_TRIGGER = 64; // 이만큼 내려가면 놓았을 때 새로고침
export const PULL_HOLD = 52; // 새로고침하는 동안 머무는 거리
const MIN_SPIN_MS = 1000; // 너무 빨리 끝나도 꿈뻑 한 번(1초)은 보인다
// 표시는 직접 그린 노란 얼굴 (js/face.js): 당길 때 눈 뜨고, 놓으면 불러오는 동안 꿈뻑꿈뻑 (사용자 결정 2026-12-16).

/** 손가락이 움직인 거리(dy)를 화면이 내려가는 거리로 바꾼다. 당길수록 무거워진다. */
export function pullDistance(dy) {
  if (!(dy > 0)) return 0;
  return Math.round(PULL_MAX * (1 - Math.exp(-dy / PULL_MAX)));
}

/**
 * @param {object} o
 * @param {HTMLElement} o.target 함께 내려갈 요소 (#app)
 * @param {() => boolean} o.enabled 지금 당길 수 있는지 (홈 화면이고 시트가 닫혀 있을 때)
 * @param {() => Promise<void>} o.onRefresh 새로 불러오기
 */
export function setupPull({ target, enabled, onRefresh }) {
  const ind = document.createElement('div');
  ind.className = 'ptr';
  ind.setAttribute('aria-hidden', 'true');
  const ring = document.createElement('span');
  const face = makeFace();
  ind.classList.add('face');
  ring.append(face);
  ind.append(ring);
  let stopBlink = null;
  document.body.append(ind);
  target.style.position = 'relative';

  let startX = 0, startY = 0, tracking = false, pulling = false, dist = 0, busy = false, suppressClick = false;

  const paint = (d, animate) => {
    const cls = animate ? 'add' : 'remove';
    target.classList[cls]('ptr-anim');
    ind.classList[cls]('ptr-anim');
    // transform 대신 top: 조상에 transform이 있으면 안의 고정 버튼([+ 직접 입력])이 화면 밖으로 튄다.
    target.style.top = d ? `${d}px` : '';
    ind.style.opacity = String(Math.min(1, d / PULL_TRIGGER));
    ind.style.transform = `translate3d(-50%, ${d - 44}px, 0)`;
    if (busy) return;
    // 얼굴은 눈을 뜬 채 작게 시작해 당기는 만큼 커진다.
    ring.style.transform = `scale(${0.5 + 0.5 * Math.min(1, d / PULL_TRIGGER)})`;
  };

  const reset = () => { busy = false; if (stopBlink) stopBlink(); stopBlink = null; paint(0, true); };
  const startBusy = () => { busy = true; ring.style.transform = ''; stopBlink = startBlinking(face); };

  window.addEventListener('touchstart', (e) => {
    tracking = false; pulling = false;
    if (busy || e.touches.length !== 1 || window.scrollY > 0 || !enabled()) return;
    tracking = true;
    startX = e.touches[0].clientX;
    startY = e.touches[0].clientY;
  }, { passive: true });

  window.addEventListener('touchmove', (e) => {
    if (!tracking) return;
    const dx = e.touches[0].clientX - startX;
    const dy = e.touches[0].clientY - startY;
    if (!pulling) {
      // 위로 밀거나 옆으로 먼저 움직이면 보통 스크롤로 둔다.
      if (dy <= 0 || Math.abs(dx) > dy || window.scrollY > 0) { if (Math.abs(dy) > 8 || Math.abs(dx) > 8) tracking = false; return; }
      if (dy < 6) return;
      pulling = true;
    }
    if (e.cancelable) e.preventDefault();
    dist = pullDistance(dy);
    paint(dist, false);
  }, { passive: false });

  const end = async () => {
    if (!tracking) return;
    tracking = false;
    if (!pulling) return;
    pulling = false;
    suppressClick = true;
    setTimeout(() => { suppressClick = false; }, 350);
    if (dist < PULL_TRIGGER) { paint(0, true); return; }
    startBusy();
    paint(PULL_HOLD, true);
    const t0 = Date.now();
    try { await onRefresh(); } catch (err) { /* 실패해도 화면은 되돌린다 */ }
    const left = MIN_SPIN_MS - (Date.now() - t0);
    if (left > 0) await new Promise((r) => setTimeout(r, left));
    reset();
  };
  window.addEventListener('touchend', end, { passive: true });
  window.addEventListener('touchcancel', end, { passive: true });

  // 당긴 손가락을 뗄 때 목록 줄이 눌리지 않게 한다.
  window.addEventListener('click', (e) => {
    if (suppressClick) { e.preventDefault(); e.stopPropagation(); suppressClick = false; }
  }, true);
}

