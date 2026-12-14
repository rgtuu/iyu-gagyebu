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

/** POST text/plain이라 CORS 사전 요청이 없다. 5초 안에 답이 없으면 network 오류로 본다. */
export async function call(action, body = {}, timeoutMs = 5000) {
  const { url, token } = getConfig();
  if (!url || !token) throw new ApiError('not_set_up');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  let res;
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
    throw new ApiError('network');
  } finally {
    clearTimeout(timer);
  }
  let data;
  try {
    data = await res.json();
  } catch (e) {
    throw new ApiError('bad_response');
  }
  if (!data || data.ok !== true) throw new ApiError((data && data.error) || 'bad_response');
  return data;
}
