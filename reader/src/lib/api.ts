/**
 * Engine connection. Locally the engine runs on 127.0.0.1:8000; in a deployment set
 * NEXT_PUBLIC_API_BASE (e.g. https://panelprose-engine.onrender.com) at build time.
 *
 * When the engine is started with PANELPROSE_ACCESS_TOKEN, every request must carry that
 * key. The reader asks for it once and keeps it in this browser's localStorage only.
 */
export const API_BASE = (process.env.NEXT_PUBLIC_API_BASE ?? "http://127.0.0.1:8000").replace(/\/+$/, "");

const TOKEN_KEY = "panelprose:access-token";

export function getAccessToken(): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setAccessToken(token: string | null): void {
  try {
    if (token) window.localStorage.setItem(TOKEN_KEY, token);
    else window.localStorage.removeItem(TOKEN_KEY);
  } catch {
    // Storage disabled: the key lasts for this page only
  }
}

/** fetch() against the engine, adding the access key when one is saved. */
export function apiFetch(url: string, init: RequestInit = {}): Promise<Response> {
  const full = url.startsWith("http") ? url : `${API_BASE}${url}`;
  const token = getAccessToken();
  if (!token) return fetch(full, init);
  const headers = new Headers(init.headers);
  headers.set("Authorization", `Bearer ${token}`);
  return fetch(full, { ...init, headers });
}

/** EventSource cannot send headers, so the key travels as a query parameter instead. */
export function eventsUrl(url: string): string {
  const token = getAccessToken();
  if (!token) return url;
  return `${url}${url.includes("?") ? "&" : "?"}token=${encodeURIComponent(token)}`;
}
