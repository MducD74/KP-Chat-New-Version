// Khung chat trên website (công khai, không cần đăng nhập). CORS do từng route đặt theo danh sách website của kênh.
import type { Request, Response } from "express";
import { allowedOrigin, newSid, rateHit, validSid, webCfg, webUpload } from "../lib/webchat";
import { webChannel, webHandoff, webMessages, webSend } from "../services/webchat.service";
import { widgetScript } from "../lib/webwidget";
import { MAX_VISITOR_IMAGE } from "@kp/storage";
import { baseUrl, formOf, query } from "../utils/http";

const PREFLIGHT = { "access-control-allow-origin": "*", "access-control-allow-methods": "POST, GET, OPTIONS", "access-control-allow-headers": "content-type", "access-control-max-age": "86400" };

// Nội dung gửi dạng text/plain (chuỗi JSON) để trình duyệt không cần hỏi trước (preflight)
const jsonText = <T>(req: Request): T => {
  const b = req.body;
  if (typeof b === "string") { try { return JSON.parse(b) as T; } catch { return {} as T; } }
  return (b && typeof b === "object" ? b : {}) as T;
};
const ipOf = (req: Request) => String(req.headers["x-forwarded-for"] ?? "").split(",")[0].trim() || req.ip || "";
const withOrigin = (res: Response, origin: string) => res.set({ "access-control-allow-origin": origin, vary: "origin" });

// Trình duyệt hỏi trước (preflight) cho các API của khung chat
export function preflight(_req: Request, res: Response) {
  res.status(204).set(PREFLIGHT).end();
}

// Khóa phiên khách: nhận { key, sid? }. Có sid hợp lệ thì dùng lại, không thì cấp mới.

export async function session(req: Request, res: Response) {
  const b = jsonText<{ key?: string; sid?: string }>(req);
  const ch = await webChannel(b.key);
  if (!ch || !b.key) return res.status(404).json({ ok: false, error: "Khung chat không tồn tại" });
  const origin = allowedOrigin(ch, req.headers.origin ?? null);
  if (!origin) return res.status(403).json({ ok: false, error: "Website này chưa được phép dùng khung chat" });
  const sid = validSid(b.key, b.sid) ? b.sid! : newSid(b.key);
  return withOrigin(res, origin).json({ ok: true, sid, config: webCfg(ch), messages: await webMessages(ch, sid), handoff: await webHandoff(ch, sid) });
}

export async function send(req: Request, res: Response) {
  const b = jsonText<{ key?: string; sid?: string; text?: unknown; name?: unknown; lang?: unknown; images?: unknown }>(req);
  const ch = await webChannel(b.key);
  if (!ch || !b.key || !validSid(b.key, b.sid)) return res.status(404).json({ ok: false, error: "Phiên không hợp lệ" });
  const origin = allowedOrigin(ch, req.headers.origin ?? null);
  if (!origin) return res.status(403).json({ ok: false, error: "Website này chưa được phép" });
  const r = await webSend(ch, b.sid as string, b, ipOf(req), Date.now(), baseUrl(req));
  return withOrigin(res, origin).status(r.ok ? 200 : r.status ?? 400).json(r.ok ? { ok: true, message: r.message } : { ok: false, error: r.error });
}

export async function messages(req: Request, res: Response) {
  const q = query(req);
  const key = q.key ?? null, sid = q.sid ?? null;
  const ch = await webChannel(key);
  if (!ch || !key || !validSid(key, sid)) return res.status(404).json({ ok: false, error: "Phiên không hợp lệ" });
  const origin = allowedOrigin(ch, req.headers.origin ?? null);
  if (!origin) return res.status(403).json({ ok: false, error: "Website này chưa được phép" });
  if (!rateHit(`poll:${sid}`, 60, 60_000)) return res.status(429).json({ ok: false, error: "Hỏi quá nhanh" });
  const after = Math.max(0, Number(q.after) || 0);
  return withOrigin(res, origin).json({ ok: true, messages: await webMessages(ch, sid!, after), handoff: await webHandoff(ch, sid!) });
}

export async function upload(req: Request, res: Response) {
  if (Number(req.headers["content-length"]) > MAX_VISITOR_IMAGE + 64 * 1024) return res.status(413).json({ ok: false, error: "Ảnh lớn hơn 5MB" });
  const form = formOf(req);
  const key = form.fields.key, sid = form.fields.sid, file = form.files.find((f) => f.field === "file");
  const ch = await webChannel(key);
  if (!ch || !key || !validSid(key, sid)) return res.status(404).json({ ok: false, error: "Phiên không hợp lệ" });
  const origin = allowedOrigin(ch, req.headers.origin ?? null);
  if (!origin) return res.status(403).json({ ok: false, error: "Website này chưa được phép" });
  if (!file) return res.status(400).json({ ok: false, error: "Chưa chọn ảnh" });
  const r = await webUpload(sid as string, file.bytes, baseUrl(req), ipOf(req));
  return withOrigin(res, origin).status(r.ok ? 200 : r.status ?? 400).json(r.ok ? { ok: true, url: r.url } : { ok: false, error: r.error });
}

export async function widget(req: Request, res: Response) {
  const key = query(req).key ?? null;
  const ch = await webChannel(key);
  res.set({ "content-type": "application/javascript; charset=utf-8", "access-control-allow-origin": "*", "cache-control": "public, max-age=300" });
  if (!ch || !key) return res.status(404).send("/* KP Chat: khung chat không tồn tại hoặc đã tắt */");
  return res.send(widgetScript(baseUrl(req), key));
}
