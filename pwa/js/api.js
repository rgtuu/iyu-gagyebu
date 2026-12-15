// 저장소 API 호출. 웹 앱 주소와 쓰기 토큰은 설정 화면에서 넣고 이 기기에만 저장한다.
// 토큰은 요청 본문에만 넣는다 (주소에 넣지 않는다).

const KEY_URL = 'gb.api_url';
const KEY_TOKEN = 'gb.write_token';

export function getConfig() {
  return { url: localStorage.getItem(KEY_URL) || '', token: localStorage.getItem(KEY_TOKEN) || '' };
}

export function setConfig({ url, token }) {
  if (url !== undefined) localStorage.setItem(KEY_URL, url.trim());
  if (token !== undefined) localStorage.setItem(KEY_TOKEN, token.trim());
}

export function isConfigured() {
  const c = getConfig();
  return Boolean(c.url && c.token);
}

export class ApiError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

// 서버(Apps Script)는 오래 쉬었다 깨면 첫 응답이 5초를 넘길 때가 있다 (평소 2~3초).
// 그래서 15초까지 기다리고, 읽기만 하는 요청은 안 되면 1초 쉬고 한 번 더 부른다.
// 쓰기(update, create, delete, quick_set 등)는 여기서 다시 부르지 않는다. 실패하면 큐에 남아 다음에 다시 간다.
// 쓰기를 두 번 보내도 결과는 한 번과 같다 (같은 값으로 고침, create는 client_id, 지운 기록을 또 지워도 ok).
export const DEFAULT_TIMEOUT_MS = 15000;
export const READ_ACTIONS = new Set(['list', 'categories', 'get', 'report_get', 'push_key']);
const RETRY_ON = new Set(['network', 'bad_response']);

/** POST text/plain이라 CORS 사전 요청이 없다. timeoutMs 안에 답이 없으면 network 오류로 본다. */
export async function call(action, body = {}, timeoutMs = DEFAULT_TIMEOUT_MS, opts = {}) {
  const retries = opts.retries !== undefined ? opts.retries : (READ_ACTIONS.has(action) ? 1 : 0);
  const wait = opts.retryDelayMs !== undefined ? opts.retryDelayMs : 1000;
  for (let n = 0; ; n += 1) {
    try {
      return await callOnce(action, body, timeoutMs);
    } catch (e) {
      if (n >= retries || !RETRY_ON.has(e.code)) throw e;
      await new Promise((r) => setTimeout(r, wait));
    }
  }
}

async function callOnce(action, body, timeoutMs) {
  const { url, token } = getConfig();
  if (!url || !token) throw new ApiError('not_set_up');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  let res;
  let data;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ ...body, action, token }),
      signal: ctrl.signal,
      redirect: 'follow',
      cache: 'no-store',
    });
  } catch (e) {
    clearTimeout(timer);
    throw new ApiError('network');
  }
  try {
    data = await res.json();
  } catch (e) {
    // 본문을 읽다 시간이 다 되면 abort로 끊긴다. 그것도 network로 본다.
    throw new ApiError(ctrl.signal.aborted ? 'network' : 'bad_response');
  } finally {
    clearTimeout(timer);
  }
  if (!data || data.ok !== true) throw new ApiError((data && data.error) || 'bad_response');
  return data;
}
