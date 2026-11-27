// Phần dùng chung của giao diện: người dùng, nhãn, nhóm kênh, mẫu trả lời, thư viện ảnh, ảnh, thống kê, nhật ký, cảnh báo.
import type { Request, Response } from "express";
import { STAFF } from "../lib/staff";
import { readUpload, saveUpload } from "@kp/storage";
import { getChannelGroups, getLabelCfg, setChannelGroups, setLabelCfg } from "../services/workspace.service";
import { awayMap, setAway, touchSeen } from "../services/staff.service";
import { getAudit } from "../services/audit.service";
import { collectAlerts } from "../services/alert.service";
import { overview as buildOverview, statistics } from "../services/stats.service";
import { createFolder, deleteFolder, deleteMedia, deleteTemplate, listLibrary, listTemplates, moveTemplate, renameFolder, saveTemplate, updateMedia, uploadToLibrary } from "../services/library.service";
import { seedDemo } from "../seeders/demo";
import { actorOf, baseUrl, body, formOf, out, param, query } from "../utils/http";

// ---------- Người dùng ----------
export async function me(req: Request) {
  return { me: actorOf(req), staff: STAFF, away: await awayMap() };
}
export async function ping(req: Request) {
  const a = actorOf(req);
  if (a.role === "agent") await touchSeen(a.uid);
  return { ok: true };
}
export async function away(req: Request, res: Response) {
  const actor = actorOf(req);
  const b = body<{ away?: boolean; uid?: string }>(req);
  if (typeof b.away !== "boolean") return void res.status(400).json({ ok: false, error: "Thiếu dữ liệu" });
  out(res, await setAway(actor, b.uid ?? actor.uid, b.away), 403);
}

// ---------- Nhãn, nhóm kênh ----------
export async function labels() {
  return { ok: true, cfg: await getLabelCfg() };
}
export async function saveLabels(req: Request, res: Response) {
  const r = await setLabelCfg(body(req), actorOf(req));
  res.status(r.ok ? 200 : r.code ?? 400).json(r);
}
export async function channelGroups(req: Request) {
  return { ok: true, groups: await getChannelGroups(actorOf(req).uid) };
}
export async function saveChannelGroups(req: Request, res: Response) {
  const r = await setChannelGroups(actorOf(req).uid, body(req).groups);
  res.status(r.ok ? 200 : r.code ?? 400).json(r);
}

// ---------- Mẫu trả lời nhanh ----------
export async function templates() {
  return { templates: await listTemplates() };
}
export async function saveTpl(req: Request, res: Response) {
  out(res, await saveTemplate(body(req) as never));
}
export async function deleteTpl(req: Request, res: Response) {
  const ok = await deleteTemplate(query(req).id ?? "");
  res.status(ok ? 200 : 404).json({ ok });
}
export async function moveTpl(req: Request, res: Response) {
  const { id, dir } = body<{ id?: string; dir?: number }>(req);
  if (!id || (dir !== -1 && dir !== 1)) return void res.status(400).json({ ok: false });
  res.json({ ok: await moveTemplate(id, dir) });
}

// ---------- Thư viện ảnh ----------
export async function library(req: Request) {
  return listLibrary(baseUrl(req));
}
// Tải ảnh lên thư viện: nhiều tệp một lần, kèm thư mục (không bắt buộc)
export async function uploadLibrary(req: Request, res: Response) {
  const form = formOf(req);
  const files = form.files.filter((f) => f.field === "file");
  if (!files.length) return void res.status(400).json({ ok: false, error: "Thiếu tệp" });
  const folder = form.fields.folder || undefined;
  const done: string[] = [], errors: string[] = [];
  for (const f of files) {
    const r = await uploadToLibrary({ bytes: f.bytes, mime: f.mime, name: f.name, folder });
    if (r.ok) done.push(r.item.id); else errors.push(`${f.name}: ${r.error}`);
  }
  res.status(errors.length && !done.length ? 400 : 200).json({ ok: errors.length === 0, done, error: errors.join("; ") || undefined });
}
export async function addFolder(req: Request, res: Response) {
  out(res, await createFolder(String(body(req).name ?? "")));
}
export async function renameFolderCtl(req: Request, res: Response) {
  const { from, to } = body<{ from?: string; to?: string }>(req);
  out(res, await renameFolder(from ?? "", to ?? ""));
}
export async function deleteFolderCtl(req: Request, res: Response) {
  out(res, await deleteFolder(query(req).name ?? ""), 404);
}
export async function updateItem(req: Request, res: Response) {
  out(res, await updateMedia(param(req), body(req)));
}
export async function deleteItem(req: Request, res: Response) {
  out(res, await deleteMedia(param(req)), 404);
}

// ---------- Ảnh ----------
export async function uploadMedia(req: Request, res: Response) {
  const file = formOf(req).files.find((f) => f.field === "file");
  if (!file) return void res.status(400).json({ ok: false, error: "Thiếu tệp" });
  const r = await saveUpload(file.bytes, file.mime);
  if (!r.ok) return void res.status(400).json(r);
  res.json({ ok: true, url: `${baseUrl(req)}/api/media/${r.id}`, name: file.name });
}
// Công khai: Messenger, Zalo, TikTok tải ảnh từ địa chỉ này. Tên tệp là mã ngẫu nhiên 128 bit.
export async function media(req: Request, res: Response) {
  const f = await readUpload(param(req));
  if (!f) return void res.status(404).type("text/plain").send("not found");
  res.set({ "content-type": f.mime, "cache-control": "public, max-age=31536000, immutable", "x-content-type-options": "nosniff" }).send(Buffer.from(f.bytes));
}

// ---------- Thống kê, nhật ký, cảnh báo ----------
export async function overview() {
  return buildOverview();
}
export async function stats(req: Request) {
  const sp = query(req);
  const now = Date.now();
  const num = (k: string, d: number) => { const v = Number(sp[k]); return Number.isFinite(v) && v > 0 ? v : d; };
  return statistics(actorOf(req), { from: num("from", now - 7 * 86400_000), to: num("to", now), channelId: sp.channel || undefined, staffUid: sp.staff || undefined }, now);
}
export async function audit(req: Request) {
  return { rows: await getAudit(actorOf(req)) };
}
export async function alerts(req: Request) {
  return { alerts: await collectAlerts(process.env, { force: query(req).fresh === "1" }) };
}

// Dữ liệu mẫu để xem giao diện (chỉ khi chạy local, hoặc bản demo có KPCHAT_DEMO=1 ở render.demo.yaml)
export async function seed(_req: Request, res: Response) {
  if (process.env.NODE_ENV === "production" && process.env.KPCHAT_DEMO !== "1") return void res.status(403).json({ error: "chỉ dùng khi dev" });
  res.json(await seedDemo());
}
