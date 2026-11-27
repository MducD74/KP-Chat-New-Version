// Nhân viên trả lời khách (chuyển từ sendReply, recordSent của service.ts của 2.0). Luật gửi (công tắc gửi tin, cửa sổ trả lời,
// hạn mức số tin) ở lib/send.ts; tin được đưa vào hàng đợi của integration rồi ghi lại với đúng mã tin của kênh.
import { Op, type Transaction } from "sequelize";
import type { Attachment } from "@kp/shared/types";
import { sendMessage } from "../lib/send";
import { canAct } from "../lib/policy";
import type { Actor } from "../lib/staff";
import { Contact, Conversation, ConversationRead, Message } from "../models";
import { getChannel } from "./channel.service";
import { auditConv, auditDenied } from "./audit.service";
import { fold } from "./mappers";
import { tx } from "../utils/db";

export const NO = { ok: false as const, error: "Bạn không có quyền với hội thoại này" };

export async function sendReply(id: string, input: { text?: string; attachments?: Attachment[] }, actor: Actor) {
  const uid = actor.uid;
  const clean = (input.text ?? "").trim();
  const atts = input.attachments ?? [];
  if (!clean && !atts.length) return { ok: false as const, error: "Tin rỗng" };
  const conv = await Conversation.findByPk(id);
  const ch = conv && (await getChannel(conv.channelId));
  const ct = conv && (await Contact.findByPk(conv.contactId));
  if (!conv || !ch || !ct) return { ok: false as const, error: "Không thấy hội thoại" };
  if (!canAct(actor, { assigneeUid: conv.assigneeUid ?? undefined }, ch)) { await auditDenied(actor, "gửi tin", id); return NO; }
  const since = conv.lastInboundAt ?? 0;
  const repliesSinceInbound = await Message.count({ where: { conversationId: id, direction: "out", internal: { [Op.not]: true }, at: { [Op.gt]: since } } });
  const r = await sendMessage({
    channel: ch,
    contactExternalId: ct.externalId,
    conversationExternalId: conv.externalId ?? undefined,
    text: clean || undefined,
    attachments: atts,
    lastInboundAt: conv.lastInboundAt ?? undefined,
    repliesSinceInbound,
  });
  if (!r.ok && !r.parts?.length) return { ok: false as const, error: r.error ?? "Gửi lỗi" };
  // Ghi lại tin đã gửi (cả khi chỉ gửi được một phần). Mỗi phần lưu với đúng mã của kênh để echo về sau bị chặn trùng.
  const at = Date.now();
  const parts = r.parts?.length
    ? r.parts.map((p) => ({ externalId: p.externalId as string | undefined, text: p.text ?? "", attachments: p.attachment ? [p.attachment] : [] }))
    : [{ externalId: r.externalId, text: clean, attachments: atts }];
  await tx(async (t) => {
    const c = await Conversation.findByPk(id, { transaction: t, lock: t.LOCK.UPDATE });
    if (!c) return;
    for (let i = 0; i < parts.length; i++) await recordSent(ch.id, c, parts[i], uid, at + i, t);
    const nImg = atts.filter((a) => a.type === "image").length;
    if (nImg) await auditConv(actor, "Gửi ảnh", id, `${nImg} ảnh`, at, t);
    if (clean || nImg < atts.length) await auditConv(actor, "Gửi tin", id, undefined, at, t);
    await c.update({ lastMessageAt: at, ...(!c.assigneeUid ? { assigneeUid: uid, assignedAt: at, autoAssigned: false } : {}) }, { transaction: t });
    await ConversationRead.upsert({ conversationId: id, uid, readAt: at }, { transaction: t });
  });
  return r.ok ? { ok: true as const } : { ok: false as const, error: r.error ?? "Gửi lỗi" };
}

// Lưu một tin nhân viên vừa gửi. Echo của chính tin này có thể đã về trước (Meta gửi echo rất nhanh, có khi trước cả lúc
// lời gọi gửi trả về): khi đó không tạo bản thứ hai, chỉ ghi thêm người gửi.
export async function recordSent(channelId: string, c: Pick<Conversation, "id" | "companyId">, p: { externalId?: string; text: string; attachments: Attachment[] }, uid: string | undefined, at: number, t: Transaction) {
  const base = `${channelId}:${p.externalId ?? "out-" + at}`;
  const echoed = p.externalId ? await Message.findByPk(base, { transaction: t, lock: t.LOCK.UPDATE }) : null;
  if (echoed && echoed.conversationId === c.id) {
    await echoed.update({ ...(uid ? { senderUid: uid } : {}), ...(!echoed.text && p.text ? { text: p.text, textFold: fold(p.text) } : {}) }, { transaction: t });
    return echoed;
  }
  const exists = await Message.findByPk(base, { attributes: ["id"], transaction: t });
  const mid = exists ? `${base}-${at}` : base;
  return Message.create({
    id: mid, companyId: c.companyId, conversationId: c.id, externalId: p.externalId ?? `out-${at}`, direction: "out", text: p.text,
    attachments: p.attachments, at, senderUid: uid ?? null, internal: null, history: null, bot: null, textFold: fold(p.text),
  }, { transaction: t });
}
