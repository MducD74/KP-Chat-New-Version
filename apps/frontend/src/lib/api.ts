// Nối giao diện với backend. Mọi lời gọi fetch("/api/...") trong các component (giữ nguyên như 2.0) đi qua đây:
// - thêm địa chỉ backend (VITE_API_URL; trống khi chạy local vì Vite chuyển tiếp /api sang backend)
// - gắn access token (giữ trong bộ nhớ, không lưu localStorage) và gửi cookie làm mới phiên
// - gặp 401 thì làm mới token một lần rồi gọi lại; không làm mới được thì báo đăng xuất (hiện màn hình đăng nhập)
import type { Actor } from "@/core/staff";

// import.meta.env chỉ có khi chạy qua Vite (test chạy bằng Node thì không có)
export const API_BASE = ((import.meta.env?.VITE_API_URL as string | undefined) ?? "").replace(/\/+$/, "");

let token: string | null = null;
let me: Actor | null = null;
let refreshing: Promise<boolean> | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
const lost = new Set<() => void>();
const rawFetch: typeof fetch = typeof window !== "undefined" ? window.fetch.bind(window) : (...a) => fetch(...a);

export const currentUser = () => me;
export const onAuthLost = (fn: () => void) => { lost.add(fn); return () => void lost.delete(fn); };

function setSession(j: { accessToken?: string; expiresIn?: number; me?: Actor } | null) {
  token = j?.accessToken ?? null;
  me = j?.me ?? null;
  clearTimeout(timer);
  // Làm mới trước khi hết hạn 1 phút để không gặp 401 giữa chừng
  if (token && j?.expiresIn) timer = setTimeout(() => void refreshSession(), Math.max(30, j.expiresIn - 60) * 1000);
}

export async function refreshSession(): Promise<boolean> {
  refreshing ??= rawFetch(`${API_BASE}/api/auth/refresh`, { method: "POST", credentials: "include" })
    .then(async (r) => (r.ok ? r.json() : null))
    .then((j) => { setSession(j); return !!token; })
    .catch(() => false)
    .finally(() => { refreshing = null; });
  return refreshing;
}

export async function login(email: string, password: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const r = await rawFetch(`${API_BASE}/api/auth/login`, {
    method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password }),
  }).catch(() => null);
  const j = r ? await r.json().catch(() => ({})) : { error: "Không kết nối được máy chủ" };
  if (!r?.ok) return { ok: false, error: j.error ?? "Đăng nhập không được" };
  setSession(j);
  return { ok: true };
}

export async function logout() {
  await rawFetch(`${API_BASE}/api/auth/logout`, { method: "POST", credentials: "include" }).catch(() => undefined);
  setSession(null);
  for (const fn of lost) fn();
}

// Ảnh cần đăng nhập mà thẻ <img> không gửi được header (ảnh TikTok khách gửi): đưa token vào địa chỉ
export const authedSrc = (path: string) => `${API_BASE}${path}${path.includes("?") ? "&" : "?"}at=${encodeURIComponent(token ?? "")}`;

export function installApiFetch() {
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (!url.startsWith("/api/")) return rawFetch(input, init);
    const go = () => {
      const h = new Headers(init?.headers);
      if (token) h.set("authorization", `Bearer ${token}`);
      return rawFetch(API_BASE + url, { ...init, headers: h, credentials: "include" });
    };
    let r = await go();
    if (r.status === 401 && !url.startsWith("/api/auth/")) {
      if (await refreshSession()) r = await go();
      else { setSession(null); for (const fn of lost) fn(); }
    }
    return r;
  };
}
