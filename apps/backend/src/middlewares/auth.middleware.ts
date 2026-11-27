// Đăng nhập: mọi /api/* trừ đường công khai cần access token của nhân viên. Quản trị: requireAdmin.
import type { NextFunction, Request, Response } from "express";
import { actorFromAccess } from "../services/auth.service";
import { isAdmin } from "../lib/policy";
import { isPublicPath } from "./public-paths";

export async function authenticate(req: Request, res: Response, next: NextFunction) {
  const path = req.originalUrl.split("?")[0];
  if (!path.startsWith("/api/") || isPublicPath(path) || req.method === "OPTIONS") return next();
  // Ảnh TikTok hiện bằng thẻ <img> (không gửi được header): nhận token ở ?at= chỉ cho đường này
  const at = path === "/api/inbox/media" && !req.headers.authorization && typeof req.query.at === "string" ? req.query.at : undefined;
  const actor = await actorFromAccess(at ? `Bearer ${at}` : req.headers.authorization);
  if (!actor) return void res.status(401).json({ ok: false, error: "Cần đăng nhập", code: "auth" });
  req.actor = actor;
  next();
}

export const FORBIDDEN = { ok: false, error: "Chỉ quản trị mới dùng được chức năng này" };

export function requireAdmin(req: Request, res: Response, next: NextFunction) {
  if (!req.actor) return void res.status(401).json({ ok: false, error: "Cần đăng nhập", code: "auth" });
  if (!isAdmin(req.actor)) return void res.status(403).json(FORBIDDEN);
  next();
}
