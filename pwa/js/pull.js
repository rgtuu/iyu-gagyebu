// 당겨서 새로고침 (FR-L15): 홈 맨 위에서 아래로 당기면 작은 회전 표시가 돌고 목록을 새로 불러온다.
// 글자 안내는 넣지 않는다 (사용자 결정: 화면에 설명 글을 두지 않는다).
// body가 overscroll-behavior: none 이라 iOS 고무줄 효과가 없으므로 터치로 직접 그린다.

export const PULL_MAX = 96; // 화면이 내려가는 최대 거리(px)
export const PULL_TRIGGER = 64; // 이만큼 내려가면 놓았을 때 새로고침
export const PULL_HOLD = 52; // 새로고침하는 동안 머무는 거리
const MIN_SPIN_MS = 450; // 너무 빨리 끝나면 깜빡여 보이므로 최소한 이만큼은 돈다
// 당길 때 보이는 표시: 애플 「일그러진 얼굴」 이모지 (U+1FAEA, 유니코드 17, iOS 26.4부터). 사용자 결정 2026-12-16.
// 기기에 이 이모지가 없으면 예전 회전 원을 쓴다.
export const PULL_FACE = '\u{1FAEA}';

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
  const face = emojiSupported(PULL_FACE);
  const ring = document.createElement('span');
  if (face) { ind.classList.add('face'); ring.textContent = PULL_FACE; }
  ind.append(ring);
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
    // 원은 당기는 만큼 돌고, 얼굴은 작게 시작해 커지면서 살짝 기운다.
    const k = Math.min(1, d / PULL_TRIGGER);
    ring.style.transform = face ? `scale(${0.5 + 0.5 * k}) rotate(${-12 * k}deg)` : `rotate(${d * 4}deg)`;
  };

  const reset = () => { busy = false; ind.classList.remove('spin'); paint(0, true); };
  const startBusy = () => { busy = true; ring.style.transform = ''; ind.classList.add('spin'); };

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

/** 이 기기가 그 이모지를 색 그림으로 그리는지 본다. 없는 글자는 빈 네모나 검은 글자로 나온다. */
function emojiSupported(ch) {
  try {
    const c = document.createElement('canvas');
    c.width = c.height = 32;
    const g = c.getContext('2d', { willReadFrequently: true });
    if (!g) return false;
    g.fillStyle = '#000';
    g.textBaseline = 'top';
    g.font = '28px "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif';
    g.fillText(ch, 0, 0);
    const px = g.getImageData(0, 0, 32, 32).data;
    for (let i = 0; i < px.length; i += 4) {
      if (px[i + 3] > 0 && (Math.abs(px[i] - px[i + 1]) > 24 || Math.abs(px[i + 1] - px[i + 2]) > 24)) return true;
    }
  } catch (e) { /* 캔버스를 못 쓰면 원으로 */ }
  return false;
}
