/**
 * 极简 HTTP 助手：UA / 超时 / 重试。
 *
 * 本质优先：不做缓存、不做目录、不读配置——端点与 UA 在调用方（netease.ts / titan.ts）内联。
 */
export const UA_WIN =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";
export const UA_IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15";

export interface RequestOpts {
  headers?: Record<string, string>;
  timeoutMs?: number;
  retries?: number;
}

/** 发起请求，失败按 retries 重试；返回文本 */
export async function request(
  url: string,
  init: RequestInit,
  opts: RequestOpts = {}
): Promise<string> {
  const { timeoutMs = 20000, retries = 2 } = opts;
  let lastErr: unknown = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const resp = await fetch(url, { ...init, signal: ctrl.signal });
      if (!resp.ok) throw new Error(`HTTP ${resp.status} ${resp.statusText}`);
      return await resp.text();
    } catch (e) {
      lastErr = e;
    } finally {
      clearTimeout(timer);
    }
  }
  throw new Error(`请求失败（已重试 ${retries} 次）：${(lastErr as Error)?.message}`);
}

/** GET → 文本 */
export function get(url: string, opts: RequestOpts = {}): Promise<string> {
  return request(
    url,
    { method: "GET", headers: { "User-Agent": UA_WIN, Accept: "*/*", ...opts.headers } },
    opts
  );
}

/** POST（application/x-www-form-urlencoded，body 传 "" 以带 Content-Length）→ 文本 */
export function post(
  url: string,
  body: string,
  opts: RequestOpts = {}
): Promise<string> {
  return request(
    url,
    {
      method: "POST",
      headers: {
        "User-Agent": UA_WIN,
        "Content-Type": "application/x-www-form-urlencoded",
        ...opts.headers,
      },
      body,
    },
    opts
  );
}
