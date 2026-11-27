// Hộp thư và thao tác trên một hội thoại. Dạng trả về giữ nguyên như 2.0 (src/app/api/inbox/**).
import { createHash } from "node:crypto";
import type { Request, Response } from "express";
import { humanAgentEnabled } from "@kp/shared/metahuman";
import { STAFF } from "../lib/staff";
import { canView } from "../lib/policy";
import type { Attachment } from "@kp/shared/types";
import { Channel, Conversation } from "../models";
import { callIntegration } from "../services/integration.service";
import { listConversations, searchConversations, unreadCount } from "../services/inbox.service";
import { addNote, changeTask, getThread, markRead, updateContactInfo, updateConversation } from "../services/conversation.service";
import { sendReply } from "../services/send.service";
import { runEscalations } from "../services/routing.service";
import { touchSeen } from "../services/staff.service";
import { getChannel } from "../services/channel.service";
import { botList } from "../services/chatbot.service";
import { askBot, botAssignInfo, getLiveDraft, handBack, markTyping, reviewDraft, setBotAssign, takeOver } from "../services/botreview.service";
import { logOpen } from "../services/audit.service";
import { refreshProfile } from "../services/profile.service";
import { actorOf, baseUrl, body, out, param, query } from "../utils/http";

const DEFAULT_LIMIT = 300;

export async function list(req: Request, res: Response) {
  const sp = query(req);
  const actor = actorOf(req);
  if (actor.role === "agent") await touchSeen(actor.uid); // đang mở KP Chat = trực tuyến
  await runEscalations();
  const assignee = sp.assignee;
  const limit = Math.min(Math.max(Number(sp.limit) || DEFAULT_LIMIT, 50), 5000);
  const [r, channels, unread, bots] = await Promise.all([
    listConversations({ status: sp.status, channelId: sp.channel, q: sp.q, assignee: assignee === "me" || assignee === "none" ? assignee : "all", actor, limit }),
    Channel.findAll({ attributes: ["id", "name", "kind", "sendEnabled", "off"] }),
    unreadCount(actor),
    botList(),
  ]);
  const text = JSON.stringify({
    items: r.items,
    total: r.total,
    channels: channels.map((c) => ({ id: c.id, name: c.name, kind: c.kind, sendEnabled: c.sendEnabled, off: !!c.off })),
    unread,
    bots: bots.map((b) => ({ id: b.id, name: b.name, type: b.type, channelIds: b.channelIds })),
    needHuman: r.needHuman,
    humanAgent: humanAgentEnabled(),
    me: actor,
    staff: STAFF,
  });
  // Danh sách không đổi từ lần hỏi trước: trả 304, không gửi lại cả danh sách
  const etag = `W/"${createHash("sha1").update(text).digest("base64url")}"`;
  res.set({ etag, "cache-control": "no-cache" });
  if (req.headers["if-none-match"] === etag) return void res.status(304).end();
  res.type("application/json; charset=utf-8").send(text);
}

export async function search(req: Request) {
  return { hits: await searchConversations(actorOf(req), String(query(req).q ?? "").slice(0, 100)) };
}

// Ảnh TikTok khách gửi chỉ có media_id: integration-tiktok lấy link tải tạm, backend tải và chuyển tiếp
export async function tiktokMedia(req: Request, res: Response) {
  const sp = query(req);
  const ch = await getChannel(sp.channel ?? "");
  if (!ch || ch.kind !== "tiktok" || !canView(actorOf(req), { assigneeUid: undefined }, ch)) return void res.status(404).json({ error: "không hỗ trợ" });
  const r = await callIntegration<{ ok: boolean; url?: string; headers?: Record<string, string> }>("integration-tiktok", "POST", "/internal/media/resolve", { channel: { id: ch.id, kind: ch.kind, externalId: ch.externalId, meta: ch.meta }, ref: sp.ref ?? "" });
  if (r.status !== 200 || !r.body.url) return void res.status(502).json({ error: "không lấy được ảnh" });
  const f = await fetch(r.body.url, { headers: r.body.headers, signal: AbortSignal.timeout(20_000) });
  if (!f.ok) return void res.status(502).json({ error: "tải ảnh lỗi" });
  res.set({ "content-type": f.headers.get("content-type") ?? "image/jpeg", "cache-control": "private, max-age=3600" }).send(Buffer.from(await f.arrayBuffer()));
}

export async function thread(req: Request, res: Response) {
  const id = param(req);
  const t = await getThread(id, actorOf(req));
  if (!t) return void res.status(404).json({ error: "không thấy hoặc không có quyền" });
  res.json({ ...t, botAssign: await botAssignInfo(id, Date.now()) });
}

export async function update(req: Request, res: Response) {
  const r = await updateConversation(param(req), body(req), actorOf(req));
  res.status(r.ok ? 200 : ("code" in r && r.code) || 403).json(r);
}

// POST { action: "takeover" | "handback" | "assign", bot?, withStaff? }
export async function bot(req: Request, res: Response) {
  const id = param(req);
  const b = body<{ action?: string; bot?: unknown; withStaff?: unknown }>(req);
  const actor = actorOf(req);
  const r = b.action === "takeover" ? await takeOver(id, actor) : b.action === "handback" ? await handBack(id, actor) : b.action === "assign" ? await setBotAssign(id, b, actor) : ({ ok: false, error: "Thao tác không hợp lệ" } as const);
  out(res, r);
}

export async function getDraft(req: Request) {
  return getLiveDraft(param(req), actorOf(req));
}

// POST { action: "use" | "edit" | "discard" | "ask" }
export async function postDraft(req: Request, res: Response) {
  const id = param(req);
  const { action } = body<{ action?: string }>(req);
  const actor = actorOf(req);
  const r = action === "ask" ? await askBot(id, actor)
    : action === "use" || action === "edit" || action === "discard" ? await reviewDraft(id, action, actor)
    : ({ ok: false, error: "Thao tác không hợp lệ" } as const);
  out(res, r);
}

export async function info(req: Request, res: Response) {
  const r = await updateContactInfo(param(req), body(req), actorOf(req));
  res.status(r.ok ? 200 : r.code ?? 403).json(r);
}

export async function note(req: Request, res: Response) {
  out(res, await addNote(param(req), String(body(req).text ?? ""), actorOf(req)));
}

export async function open(req: Request, res: Response) {
  const id = param(req);
  const actor = actorOf(req);
  const c = await Conversation.findByPk(id, { attributes: ["channelId", "assigneeUid"] });
  const ch = c && (await getChannel(c.channelId));
  if (!c || !canView(actor, { assigneeUid: c.assigneeUid ?? undefined }, ch ?? undefined)) return void res.status(404).json({ ok: false });
  res.json({ ok: await logOpen(id, actor) });
}

export async function profile(req: Request, res: Response) {
  out(res, await refreshProfile(param(req), actorOf(req)));
}

export async function read(req: Request, res: Response) {
  const ok = await markRead(param(req), actorOf(req));
  res.status(ok ? 200 : 404).json({ ok });
}

export async function send(req: Request, res: Response) {
  const b = body<{ text?: string; attachments?: Attachment[] }>(req);
  // Chỉ nhận ảnh đã tải lên chính KP Chat (tránh bắt máy chủ tải địa chỉ tùy ý).
  const prefix = `${baseUrl(req)}/api/media/`;
  const atts = (b.attachments ?? []).filter((a) => a?.type === "image" && typeof a.url === "string" && a.url.startsWith(prefix)).map((a) => ({ type: "image" as const, url: a.url, name: a.name }));
  if ((b.attachments?.length ?? 0) !== atts.length) return void res.status(400).json({ ok: false, error: "Ảnh đính kèm không hợp lệ" });
  if (atts.length > 10) return void res.status(400).json({ ok: false, error: "Tối đa 10 ảnh một lần gửi" });
  out(res, await sendReply(param(req), { text: b.text, attachments: atts }, actorOf(req)));
}

// Việc cần làm của hội thoại: POST thêm, PATCH đánh dấu xong, DELETE xóa
const task = (op: (b: Record<string, unknown>) => Parameters<typeof changeTask>[1]) => async (req: Request, res: Response) => {
  const r = await changeTask(param(req), op(body(req)), actorOf(req));
  res.status(r.ok ? 200 : r.code ?? 403).json(r);
};
export const addTask = task((b) => ({ add: { text: b.text, due: b.due, time: b.time, priority: b.priority, owner: b.owner, note: b.note } }));
export const doneTask = task((b) => ({ done: { taskId: String(b.taskId ?? ""), value: !!b.done } }));
export const removeTask = task((b) => ({ remove: String(b.taskId ?? "") }));

export async function typing(req: Request, res: Response) {
  out(res, await markTyping(param(req), actorOf(req)), 403);
}
