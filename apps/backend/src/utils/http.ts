// Tiện ích cho controller: người đang dùng, đọc body/query/params, trả kết quả { ok } của service, địa chỉ công khai, form tải tệp.
import type { Request, Response } from "express";
import { HttpError, publicBaseOf } from "@kp/server-kit";
import type { Actor } from "../lib/staff";

export { handle } from "@kp/server-kit";

// Người đang dùng (middleware đăng nhập đã gắn). Không có thì 401.
export const actorOf = (req: Request): Actor => {
  if (!req.actor) throw new HttpError(401, "Cần đăng nhập");
  return req.actor;
};

export const body = <T = Record<string, unknown>>(req: Request): T => ((req.body && typeof req.body === "object" ? req.body : {}) as T);
export const query = (req: Request) => {
  const out: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(req.query ?? {})) out[k] = Array.isArray(v) ? String(v[0]) : v === undefined ? undefined : String(v);
  return out;
};
export const param = (req: Request, k = "id") => String(req.params[k] ?? "");

// Kết quả { ok } của service: ok thì 200, không thì r.code nếu có, hoặc failStatus (mặc định 400)
export function out<T extends { ok: boolean }>(res: Response, r: T, failStatus = 400) {
  const code = (r as { code?: number }).code;
  return res.status(r.ok ? 200 : code ?? failStatus).json(r);
}

// Địa chỉ công khai của backend (ảnh, mã nhúng web chat). KPCHAT_PUBLIC_URL nếu có, không thì theo Host/X-Forwarded-*.
export const baseUrl = (req: Request) => publicBaseOf(req, process.env.KPCHAT_PUBLIC_URL);

// Form multipart đã được multer đọc (middlewares/upload.middleware.ts)
export interface FormFile { field: string; name: string; mime: string; bytes: Uint8Array }
export function formOf(req: Request): { fields: Record<string, string>; files: FormFile[] } {
  const files = ((req.files as Express.Multer.File[] | undefined) ?? []).map((f) => ({ field: f.fieldname, name: f.originalname, mime: f.mimetype, bytes: new Uint8Array(f.buffer) }));
  const fields: Record<string, string> = {};
  for (const [k, v] of Object.entries((req.body ?? {}) as Record<string, unknown>)) fields[k] = Array.isArray(v) ? String(v[0]) : String(v ?? "");
  return { fields, files };
}
