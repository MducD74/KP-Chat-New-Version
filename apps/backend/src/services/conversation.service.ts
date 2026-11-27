// Thao tác trên một hội thoại (chuyển từ service.ts của 2.0): xem, đánh dấu đã đọc, ghi chú nội bộ, đổi tình trạng / người phụ trách /
// nhãn / giai đoạn CRM, sửa thông tin khách, việc cần làm. Mỗi thao tác chạy trong một giao dịch, khóa dòng hội thoại.
import { Op, type Transaction } from "sequelize";
import type { ConvStatus, TaskPriority } from "@kp/shared/types";
import { LOST_REASONS, stageOf, TASK_LIMITS } from "@kp/shared/convmeta";
import { hostProfile } from "../lib/hostprofile";
import { canAct, canAssign, canView } from "../lib/policy";
import { STAFF, type Actor } from "../lib/staff";
import { Contact, Conversation, ConversationLog, ConversationRead, ConversationTask, Message } from "../models";
import { getChannel } from "./channel.service";
import { auditConv, auditDenied } from "./audit.service";
import { pickBot } from "./botpick.service";
import { fold, toContact, toConversation, toMessage } from "./mappers";
import { tx } from "../utils/db";
import { NO } from "./send.service";

type Fail = { ok: false; error: string; code?: number };
const can = (c: Conversation) => ({ assigneeUid: c.assigneeUid ?? undefined });

// Hội thoại kèm đã đọc, việc cần làm, lịch sử thao tác (dạng nghiệp vụ như 2.0)
export async function loadConversation(id: string, t?: Transaction) {
  const c = await Conversation.findByPk(id, { transaction: t });
  if (!c) return null;
  const [reads, tasks, logs] = await Promise.all([
    ConversationRead.findAll({ where: { conversationId: id }, transaction: t }),
    ConversationTask.findAll({ where: { conversationId: id }, order: [["at", "ASC"], ["id", "ASC"]], transaction: t }),
    ConversationLog.findAll({ where: { conversationId: id }, order: [["at", "ASC"], ["id", "ASC"]], transaction: t }),
  ]);
  return toConversation(c, { reads, tasks, logs });
}

export async function getThread(id: string, actor: Actor) {
  const c = await Conversation.findByPk(id);
  const channel = c && (await getChannel(c.channelId));
  if (!c || !channel || !canView(actor, can(c), channel)) return null;
  const [conversation, ct, msgs] = await Promise.all([
    loadConversation(id),
    Contact.findByPk(c.contactId),
    Message.findAll({ where: { conversationId: id }, order: [["at", "ASC"], ["id", "ASC"]] }),
  ]);
  const contact = ct ? toContact(ct) : undefined;
  return { conversation: conversation!, contact, channel, messages: msgs.map(toMessage), profile: hostProfile(conversation!, contact!) };
}

export async function markRead(id: string, actor: Actor, now = Date.now()): Promise<boolean> {
  const c = await Conversation.findByPk(id);
  const ch = c && (await getChannel(c.channelId));
  if (!c || !canView(actor, can(c), ch ?? undefined)) return false;
  await ConversationRead.upsert({ conversationId: id, uid: actor.uid, readAt: now });
  return true;
}

// Ghi chú nội bộ: lưu trong hội thoại, không gửi qua kênh.
export async function addNote(id: string, text: string, actor: Actor): Promise<{ ok: true } | Fail> {
  const clean = text.trim();
  if (!clean) return { ok: false, error: "Ghi chú rỗng" };
  return tx(async (t) => {
    const c = await Conversation.findByPk(id, { transaction: t, lock: t.LOCK.UPDATE });
    if (!c) return { ok: false as const, error: "Không thấy hội thoại" };
    if (!canAct(actor, can(c), (await getChannel(c.channelId, t)) ?? undefined)) { await auditDenied(actor, "ghi chú", id, t); return NO; }
    const at = Date.now();
    await auditConv(actor, "Ghi chú nội bộ", id, undefined, at, t);
    const mid = `note:${id}:${at}:${Math.random().toString(36).slice(2, 6)}`;
    await Message.create({ id: mid, companyId: c.companyId, conversationId: id, externalId: mid, direction: "out", text: clean, attachments: [], at, senderUid: actor.uid, internal: true, history: null, bot: null, textFold: fold(clean) }, { transaction: t });
    return { ok: true as const };
  });
}

// Ghi một dòng vào lịch sử thao tác của hội thoại (giữ TASK_LIMITS.log dòng mới nhất), cùng dòng đó vào Nhật ký chung
async function logTo(actor: Actor, convId: string, text: string, at: number, t: Transaction) {
  await ConversationLog.create({ conversationId: convId, at, by: actor.uid, text }, { transaction: t });
  const extra = await ConversationLog.findAll({ where: { conversationId: convId }, order: [["at", "DESC"], ["id", "DESC"]], offset: TASK_LIMITS.log, attributes: ["id"], transaction: t });
  if (extra.length) await ConversationLog.destroy({ where: { id: extra.map((x) => x.id) }, transaction: t });
  await auditConv(actor, text, convId, undefined, at, t);
}
const statusName: Record<ConvStatus, string> = { open: "Đang mở", pending: "Chờ", snoozed: "Hoãn", resolved: "Đã xong" };

export async function updateConversation(
  id: string,
  patch: { status?: ConvStatus; assigneeUid?: string | null; labels?: string[]; stage?: string | null; lostReason?: string },
  actor: Actor,
): Promise<{ ok: true } | Fail> {
  return tx(async (t): Promise<{ ok: true } | Fail> => {
    const c = await Conversation.findByPk(id, { transaction: t, lock: t.LOCK.UPDATE });
    if (!c) return { ok: false, error: "Không thấy hội thoại" };
    const chn = (await getChannel(c.channelId, t)) ?? undefined;
    if (!canAct(actor, can(c), chn)) { await auditDenied(actor, "sửa hội thoại", id, t); return NO; }
    if (patch.assigneeUid !== undefined && !canAssign(actor, can(c), chn, patch.assigneeUid, STAFF.find((s) => s.uid === patch.assigneeUid)?.role === "admin")) {
      await auditDenied(actor, "giao hội thoại", id, t);
      return { ok: false, error: "Bạn không được giao hội thoại này cho người khác" };
    }
    // Kiểm tra giai đoạn trước khi ghi bất cứ thứ gì
    let stage: ReturnType<typeof stageOf> | undefined;
    if (patch.stage) {
      stage = stageOf(patch.stage);
      if (!stage) return { ok: false, error: "Giai đoạn không hợp lệ", code: 400 };
      if (stage.core === "lost" && !LOST_REASONS.includes(patch.lostReason ?? "")) return { ok: false, error: "Chọn lý do mất đơn", code: 400 };
    }
    const at = Date.now();
    if (patch.status && patch.status !== c.status) { await logTo(actor, id, `Đổi tình trạng: ${statusName[c.status]} → ${statusName[patch.status]}`, at, t); c.status = patch.status; }
    if (patch.assigneeUid !== undefined) {
      const old = c.assigneeUid ?? undefined;
      const name = (uid?: string) => (uid ? STAFF.find((x) => x.uid === uid)?.name ?? uid : "chưa nhận");
      if ((patch.assigneeUid ?? undefined) !== old) await logTo(actor, id, patch.assigneeUid ? (patch.assigneeUid === actor.uid ? "Nhận khách" : `Giao khách cho ${name(patch.assigneeUid)}`) : "Bỏ phụ trách", at, t);
      if (patch.assigneeUid && patch.assigneeUid !== c.assigneeUid) { c.assignedAt = Date.now(); c.autoAssigned = false; }
      if (!patch.assigneeUid && c.assigneeUid) c.lastAssigneeUid = c.assigneeUid;
      c.assigneeUid = patch.assigneeUid ?? null;
      if (!patch.assigneeUid) { c.assignedAt = null; c.autoAssigned = null; }
    }
    if (patch.labels) {
      const next = patch.labels.map((l) => l.trim()).filter(Boolean);
      const cur = c.labels ?? [];
      const added = next.filter((l) => !cur.includes(l)), removed = cur.filter((l) => !next.includes(l));
      if (added.length) await logTo(actor, id, `Gắn nhãn: ${added.join(", ")}`, at, t);
      if (removed.length) await logTo(actor, id, `Bỏ nhãn: ${removed.join(", ")}`, at, t);
      c.labels = next;
    }
    if (patch.stage !== undefined) {
      await c.save({ transaction: t }); // để pickBot thấy giai đoạn cũ và mới đúng thứ tự
      const botBefore = (await pickBot(id, at, {}, t))?.name; // chatbot trước khi đổi giai đoạn
      const from = stageOf(c.stage ?? undefined)?.name ?? "chưa có";
      if (!patch.stage) {
        if (c.stage) await logTo(actor, id, `Bỏ giai đoạn CRM (trước đó: ${from})`, at, t);
        c.stage = null; c.stageAt = null; c.lostReason = null;
      } else if (patch.stage !== c.stage) {
        await logTo(actor, id, `Đổi giai đoạn CRM: ${from} → ${stage!.name}${stage!.core === "lost" ? ` (${patch.lostReason})` : ""}`, at, t);
        c.stage = stage!.key; c.stageAt = at; c.lostReason = stage!.core === "lost" ? patch.lostReason ?? null : null;
      }
      await c.save({ transaction: t });
      const botAfter = (await pickBot(id, at, {}, t))?.name;
      if (botBefore !== botAfter) await logTo(actor, id, `Chatbot: ${botBefore ?? "chưa có"} → ${botAfter ?? "chưa có"} (theo giai đoạn CRM)`, at, t);
    }
    await c.save({ transaction: t });
    return { ok: true };
  });
}

// Sửa thông tin khách ở ô bên phải: số điện thoại, địa chỉ, phường/khu vực
export async function updateContactInfo(id: string, input: { phone?: unknown; address?: unknown; area?: unknown }, actor: Actor): Promise<{ ok: true } | Fail> {
  const phone = String(input.phone ?? "").replace(/[\s.-]/g, "");
  const address = String(input.address ?? "").replace(/\s+/g, " ").trim();
  const area = String(input.area ?? "").replace(/\s+/g, " ").trim();
  if (phone && !/^\+?\d{8,15}$/.test(phone)) return { ok: false, error: "Số điện thoại không hợp lệ (8 đến 15 chữ số)", code: 400 };
  if (address.length > 200 || area.length > 80) return { ok: false, error: "Địa chỉ tối đa 200 ký tự, khu vực tối đa 80", code: 400 };
  return tx(async (t): Promise<{ ok: true } | Fail> => {
    const c = await Conversation.findByPk(id, { transaction: t, lock: t.LOCK.UPDATE });
    if (!c) return { ok: false, error: "Không thấy hội thoại" };
    if (!canAct(actor, can(c), (await getChannel(c.channelId, t)) ?? undefined)) { await auditDenied(actor, "sửa thông tin khách", id, t); return NO; }
    const ct = await Contact.findByPk(c.contactId, { transaction: t });
    if (!ct) return { ok: false, error: "Không thấy khách" };
    await ct.update({ phone: phone || null, address: address || null, area: area || null }, { transaction: t });
    await logTo(actor, id, "Sửa thông tin khách", Date.now(), t);
    return { ok: true };
  });
}

// Việc cần làm của hội thoại: thêm, đánh dấu xong, xóa
export async function changeTask(id: string, op: { add?: { text?: unknown; due?: unknown; time?: unknown; priority?: unknown; owner?: unknown; note?: unknown }; done?: { taskId: string; value: boolean }; remove?: string }, actor: Actor): Promise<{ ok: true } | Fail> {
  return tx(async (t): Promise<{ ok: true } | Fail> => {
    const c = await Conversation.findByPk(id, { transaction: t, lock: t.LOCK.UPDATE });
    if (!c) return { ok: false, error: "Không thấy hội thoại" };
    if (!canAct(actor, can(c), (await getChannel(c.channelId, t)) ?? undefined)) { await auditDenied(actor, "việc cần làm", id, t); return NO; }
    const at = Date.now();
    if (op.add) {
      const text = String(op.add.text ?? "").replace(/\s+/g, " ").trim();
      const due = String(op.add.due ?? "").trim();
      if (!text) return { ok: false, error: "Nhập nội dung việc cần làm", code: 400 };
      if (text.length > TASK_LIMITS.text) return { ok: false, error: `Tối đa ${TASK_LIMITS.text} ký tự`, code: 400 };
      if (due && !/^\d{4}-\d{2}-\d{2}$/.test(due)) return { ok: false, error: "Ngày hạn không hợp lệ", code: 400 };
      if ((await ConversationTask.count({ where: { conversationId: id }, transaction: t })) >= TASK_LIMITS.perConv) return { ok: false, error: `Mỗi hội thoại tối đa ${TASK_LIMITS.perConv} việc`, code: 400 };
      const time = String(op.add.time ?? "").trim();
      if (time && !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return { ok: false, error: "Giờ không hợp lệ", code: 400 };
      const pr = String(op.add.priority ?? "").trim();
      if (pr && !["high", "med", "low"].includes(pr)) return { ok: false, error: "Mức ưu tiên không hợp lệ", code: 400 };
      const owner = String(op.add.owner ?? "").trim();
      if (owner && !STAFF.some((x) => x.uid === owner)) return { ok: false, error: "Người thực hiện không hợp lệ", code: 400 };
      const note = String(op.add.note ?? "").replace(/\s+/g, " ").trim();
      if (note.length > TASK_LIMITS.note) return { ok: false, error: `Ghi chú tối đa ${TASK_LIMITS.note} ký tự`, code: 400 };
      await ConversationTask.create({ id: `t${at.toString(36)}${Math.random().toString(36).slice(2, 5)}`, conversationId: id, text, due: due || null, time: time || null, priority: (pr || null) as TaskPriority | null, owner: owner || null, note: note || null, done: null, by: actor.uid, at }, { transaction: t });
      await logTo(actor, id, `Thêm việc: ${text}`, at, t);
    } else if (op.done) {
      const task = await ConversationTask.findOne({ where: { id: op.done.taskId, conversationId: id }, transaction: t });
      if (!task) return { ok: false, error: "Không thấy việc này", code: 404 };
      await task.update({ done: op.done.value || null }, { transaction: t });
      await logTo(actor, id, `${op.done.value ? "Xong việc" : "Mở lại việc"}: ${task.text}`, at, t);
    } else if (op.remove) {
      const task = await ConversationTask.findOne({ where: { id: op.remove, conversationId: id }, transaction: t });
      if (!task) return { ok: false, error: "Không thấy việc này", code: 404 };
      await logTo(actor, id, `Xóa việc: ${task.text}`, at, t);
      await task.destroy({ transaction: t });
    } else return { ok: false, error: "Thiếu thao tác", code: 400 };
    return { ok: true };
  });
}

// Đếm tin đi (không tính ghi chú) kể từ một mốc
export const outCountSince = (convId: string, since: number) =>
  Message.count({ where: { conversationId: convId, direction: "out", internal: { [Op.not]: true }, at: { [Op.gt]: since } } });
