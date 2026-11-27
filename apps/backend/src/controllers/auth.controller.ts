// Đăng nhập nhân viên và quản lý nhân viên (mới ở 3.0).
import type { Request, Response } from "express";
import * as auth from "../services/auth.service";
import { actorOf, body, param } from "../utils/http";

const COOKIE = "kp_rt";
// Giao diện và API cùng site (chat.example.com + api.chat.example.com): Lax. Khác site (*.onrender.com): đặt AUTH_COOKIE_SAMESITE=none.
const sameSite = () => (process.env.AUTH_COOKIE_SAMESITE === "none" ? "none" : "lax") as "none" | "lax";
const secure = () => process.env.NODE_ENV === "production" || sameSite() === "none";

// Refresh token chỉ gửi tới /api/auth, httpOnly. maxAge của Express tính bằng mili giây.
const setRefresh = (res: Response, token: string) =>
  res.cookie(COOKIE, token, { httpOnly: true, secure: secure(), sameSite: sameSite(), path: "/api/auth", maxAge: auth.REFRESH_TTL_DAYS * 86400_000 });
const clearRefresh = (res: Response) => res.clearCookie(COOKIE, { path: "/api/auth", secure: secure(), sameSite: sameSite() });
const ua = (req: Request) => String(req.headers["user-agent"] ?? "");
const cookieOf = (req: Request): string | undefined => (req.cookies as Record<string, string> | undefined)?.[COOKIE];

export async function login(req: Request, res: Response) {
  const b = body<{ email?: string; password?: string }>(req);
  const r = await auth.login(String(b.email ?? ""), String(b.password ?? ""), ua(req));
  if (!r.ok) return res.status(r.status).json({ ok: false, error: r.error });
  setRefresh(res, r.refreshToken);
  return { ok: true, accessToken: r.accessToken, expiresIn: r.expiresIn, me: r.me };
}

export async function refresh(req: Request, res: Response) {
  const r = await auth.refresh(cookieOf(req), ua(req));
  if (!r.ok) { clearRefresh(res); return res.status(r.status).json({ ok: false, error: r.error }); }
  setRefresh(res, r.refreshToken);
  return { ok: true, accessToken: r.accessToken, expiresIn: r.expiresIn, me: r.me };
}

export async function logout(req: Request, res: Response) {
  await auth.logout(cookieOf(req));
  clearRefresh(res);
  return { ok: true };
}

// Tự đổi mật khẩu (kiểm mật khẩu hiện tại bằng chính luồng đăng nhập)
export async function changePassword(req: Request, res: Response) {
  const me = actorOf(req);
  const b = body<{ current?: string; password?: string }>(req);
  const email = await auth.staffEmail(me.uid);
  const check = await auth.login(email, String(b.current ?? ""), ua(req));
  if (!check.ok) return res.status(400).json({ ok: false, error: "Mật khẩu hiện tại không đúng" });
  await auth.logout(check.refreshToken);
  const r = await auth.updateStaff(me.uid, { password: b.password }, me);
  return res.status(r.ok ? 200 : r.status).json(r.ok ? { ok: true } : { ok: false, error: r.error });
}

// ---------- Nhân viên (quản trị) ----------
export async function listStaff() {
  return { ok: true, staff: await auth.listStaff() };
}

export async function createStaff(req: Request, res: Response) {
  const r = await auth.createStaff(body(req), actorOf(req));
  return res.status(r.ok ? 200 : r.status).json(r.ok ? r : { ok: false, error: r.error });
}

export async function updateStaff(req: Request, res: Response) {
  const r = await auth.updateStaff(param(req, "uid"), body(req), actorOf(req));
  return res.status(r.ok ? 200 : r.status).json(r.ok ? r : { ok: false, error: r.error });
}
