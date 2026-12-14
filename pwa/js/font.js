// 머니그라피 글꼴은 저장소에 두지 않는다 (재배포 금지, 사용자 결정 2026-12-14).
// 사용자가 설정에서 자기 휴대폰의 글꼴 파일을 한 번 고르면 이 기기의 IndexedDB에만 저장하고 FontFace로 입힌다.
// 없으면 CSS의 다음 글꼴(프리텐다드)로 보인다.

export const FONT_FAMILY = 'Moneygraphy Rounded';
const DB = 'iyu-gagyebu-font';
const STORE = 'font';
const KEY = 'main';
let dbPromise = null;
let current = null;

function open() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return dbPromise;
}

async function run(mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const req = fn(tx.objectStore(STORE));
    tx.oncomplete = () => resolve(req ? req.result : undefined);
    tx.onerror = () => reject(tx.error);
  });
}

async function apply(buf) {
  const face = new FontFace(FONT_FAMILY, buf, { weight: '400', style: 'normal' });
  await face.load();
  if (current) document.fonts.delete(current);
  document.fonts.add(face);
  current = face;
}

/** 저장해 둔 글꼴이 있으면 입힌다. 실패해도 화면은 다음 글꼴로 그냥 보인다. */
export async function loadSavedFont() {
  try {
    const rec = await run('readonly', (s) => s.get(KEY));
    if (rec && rec.buf) await apply(rec.buf);
    return !!(rec && rec.buf);
  } catch (e) {
    return false;
  }
}

/** 고른 파일을 글꼴로 읽어 보고, 되면 저장한다. 글꼴이 아니면 예외. */
export async function saveFontFile(file) {
  const buf = await file.arrayBuffer();
  await apply(buf);
  await run('readwrite', (s) => s.put({ buf, name: file.name, saved: Date.now() }, KEY));
}

export async function removeFont() {
  if (current) { document.fonts.delete(current); current = null; }
  await run('readwrite', (s) => s.delete(KEY));
}

export function hasFont() {
  return !!current;
}
