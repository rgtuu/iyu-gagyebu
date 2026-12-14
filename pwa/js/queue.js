// 오프라인 큐 (IndexedDB). 저장한 작업은 먼저 여기에 넣고, 보낸 뒤에 지운다.
// 연결이 없거나 서버가 멈춰도 입력한 내용이 사라지지 않는다.

const DB = 'iyu-gagyebu';
const STORE = 'queue';
let dbPromise = null;

function open() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'qid', autoIncrement: true });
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
    const out = fn(tx.objectStore(STORE));
    tx.oncomplete = () => resolve(out && 'result' in out ? out.result : undefined);
    tx.onerror = () => reject(tx.error);
  });
}

export const queueStore = {
  add: (op) => run('readwrite', (s) => s.add({ ...op, created: Date.now() })),
  all: () => run('readonly', (s) => s.getAll()),
  remove: (qid) => run('readwrite', (s) => s.delete(qid)),
};
