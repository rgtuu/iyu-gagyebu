// 표시 형식: 금액은 ₩12,000, 시각은 한국 시각 24시간제.
// 브라우저와 Node 테스트가 함께 쓴다.

const KST = 9 * 60 * 60 * 1000;
const DAY = 24 * 60 * 60 * 1000;
const p2 = (n) => String(n).padStart(2, '0');

export function won(n) {
  if (n === null || n === undefined || n === '' || Number.isNaN(Number(n))) return '₩–';
  const v = Math.trunc(Number(n));
  const s = '₩' + String(Math.abs(v)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return v < 0 ? '-' + s : s;
}

export function kst(ms) {
  const d = new Date(ms + KST);
  return { y: d.getUTCFullYear(), mo: d.getUTCMonth() + 1, d: d.getUTCDate(), h: d.getUTCHours(), mi: d.getUTCMinutes(), s: d.getUTCSeconds() };
}

/** 「오늘 14:09」, 「어제 14:09」, 「12/14 14:09」, 「2025/12/14 14:09」 */
export function timeLabel(iso, nowMs) {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return '';
  const a = kst(ms);
  const hm = `${p2(a.h)}:${p2(a.mi)}`;
  const dayA = Math.floor((ms + KST) / DAY);
  const dayN = Math.floor((nowMs + KST) / DAY);
  if (dayA === dayN) return `오늘 ${hm}`;
  if (dayA === dayN - 1) return `어제 ${hm}`;
  if (a.y === kst(nowMs).y) return `${a.mo}/${a.d} ${hm}`;
  return `${a.y}/${a.mo}/${a.d} ${hm}`;
}

/** 밀리초 시각을 +09:00 ISO 문자열(초까지)로. */
export function isoKst(ms) {
  const a = kst(ms);
  return `${a.y}-${p2(a.mo)}-${p2(a.d)}T${p2(a.h)}:${p2(a.mi)}:${p2(a.s)}+09:00`;
}

/** datetime-local 입력칸 값 (한국 시각). */
export function toInputValue(ms) {
  const a = kst(ms);
  return `${a.y}-${p2(a.mo)}-${p2(a.d)}T${p2(a.h)}:${p2(a.mi)}`;
}

export function fromInputValue(v) {
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(String(v)) ? `${v}:00+09:00` : null;
}

/** 「12,000」, 「₩12000」, 「12000원」 모두 12000. 숫자가 없으면 null. */
export function parseWonInput(s) {
  const digits = String(s ?? '').replace(/[^\d]/g, '');
  if (!digits) return null;
  const n = Number(digits);
  return n <= 1e12 ? n : null;
}

/** 화면에 보일 메모: 쿠팡 메모 끝의 「 / 결제: …」는 빼고 상품명만 (사용자 결정 2026-12-14). 시트에는 그대로 둔다. */
export function memoText(memo) {
  return String(memo || '').replace(/(^|\s*\/\s*)결제\s*:.*$/s, '').trim();
}
