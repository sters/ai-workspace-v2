/**
 * Shared fetch helpers for client-side API calls.
 */

export type ApiResult<T = unknown> =
  | { ok: true; data: T }
  | { ok: false; error: string };

/** SWR-compatible fetcher that returns parsed JSON. */
export const fetcher = (url: string) =>
  fetch(url).then((r) => {
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.json();
  });

export async function putJson<TResponse = unknown, TBody extends object = Record<string, unknown>>(
  url: string,
  body: TBody,
): Promise<ApiResult<TResponse>> {
  return sendJson("PUT", url, body);
}

export async function postJson<TResponse = unknown, TBody extends object = Record<string, unknown>>(
  url: string,
  body: TBody,
): Promise<ApiResult<TResponse>> {
  return sendJson("POST", url, body);
}

async function sendJson<TResponse>(method: "POST" | "PUT", url: string, body: object): Promise<ApiResult<TResponse>> {
  const res = await fetch(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => `HTTP ${res.status}`);
    return { ok: false, error: text };
  }
  const data: TResponse = await res.json();
  return { ok: true, data };
}

/** The routes answer a refusal with `{ error }`; anything else is shown as it came. */
export function refusalReason(raw: string): string {
  try {
    const parsed: unknown = JSON.parse(raw);
    const error = (parsed as { error?: unknown } | null)?.error;
    if (typeof error === "string" && error.trim()) return error;
  } catch {
    // Not JSON — the text is the best answer there is.
  }
  return raw;
}
