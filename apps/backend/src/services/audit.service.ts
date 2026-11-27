// Nhật ký thao tác (như tab Nhật ký của KP Chat 1): ai làm gì, lúc nào, trên hội thoại nào. Chỉ quản trị xem.
// Chuyển từ audit.ts của 2.0: mỗi dòng một bản ghi ở bảng audit_logs (không còn mảng 5000 dòng trong kho).
import { Op, type Transaction } from "sequelize";
import { DENIED, type AuditRow } from "@kp/shared/auditrow";
import type { Actor } from "../lib/staff";
import { isAdmin } from "../lib/policy";
import { AuditLog, Channel, Contact, Conversation } from "../models";

export { DENIED, type AuditRow };
export const AUDIT_KEEP = 5000; // giữ bấy nhiêu dòng mới nhất (việc dọn định kỳ xóa phần cũ hơn)
export const AUDIT_SHOW = 400; // tab Nhật ký hiện bấy nhiêu dòng gần nhất
export const OPEN_DEDUPE_MS = 60_000; // mở lại cùng một hội thoại trong vòng này thì không ghi thêm

export async function addAudit(actor: Actor, action: string, target?: string, at = Date.now(), t?: Transaction) {
  await AuditLog.create({ at, uid: actor.uid, who: actor.name, action, target: target ?? null }, { transaction: t });
}

// Tên dễ đọc của hội thoại: "kênh · tên khách"
export async function convTarget(convId: string, t?: Transaction): Promise<string> {
  const c = await Conversation.findByPk(convId, { attributes: ["channelId", "contactId"], transaction: t });
  if (!c) return convId;
  const [ch, ct] = await Promise.all([
    Channel.findByPk(c.channelId, { attributes: ["name"], transaction: t }),
    Contact.findByPk(c.contactId, { attributes: ["name"], transaction: t }),
  ]);
  return `${ch?.name ?? "Kênh"} · ${ct?.name || "Khách"}`;
}

export async function auditConv(actor: Actor, action: string, convId: string, extra?: string, at = Date.now(), t?: Transaction) {
  await addAudit(actor, action, `${await convTarget(convId, t)}${extra ? ` (${extra})` : ""}`, at, t);
}

export async function auditDenied(actor: Actor, what: string, convId?: string, t?: Transaction) {
  await addAudit(actor, `${DENIED} (không đủ quyền)`, convId ? `${what}: ${await convTarget(convId, t)}` : what, Date.now(), t);
}

// Mở hội thoại: ghi một dòng, bỏ qua nếu cùng người mở lại cùng hội thoại trong OPEN_DEDUPE_MS
export async function logOpen(convId: string, actor: Actor, now = Date.now()): Promise<boolean> {
  const c = await Conversation.findByPk(convId, { attributes: ["contactId"] });
  if (!c) return false;
  const phone = (await Contact.findByPk(c.contactId, { attributes: ["phone"] }))?.phone;
  const target = `${await convTarget(convId)}${phone ? " (xem SĐT)" : ""}`;
  const last = await AuditLog.findOne({ where: { uid: actor.uid, action: "Mở hội thoại", target }, order: [["at", "DESC"]] });
  if (last && now - last.at < OPEN_DEDUPE_MS) return false;
  await addAudit(actor, "Mở hội thoại", target, now);
  return true;
}

export async function getAudit(actor: Actor): Promise<AuditRow[]> {
  if (!isAdmin(actor)) return [];
  const rows = await AuditLog.findAll({ order: [["at", "DESC"], ["id", "DESC"]], limit: AUDIT_SHOW });
  return rows.map((r) => ({ at: r.at, uid: r.uid, who: r.who, action: r.action, ...(r.target ? { target: r.target } : {}) }));
}

// Dọn định kỳ: chỉ giữ AUDIT_KEEP dòng mới nhất
export async function pruneAudit(keep = AUDIT_KEEP): Promise<number> {
  const cut = await AuditLog.findOne({ order: [["at", "DESC"], ["id", "DESC"]], offset: keep, attributes: ["id", "at"] });
  if (!cut) return 0;
  return AuditLog.destroy({ where: { [Op.or]: [{ at: { [Op.lt]: cut.at } }, { at: cut.at, id: { [Op.lte]: cut.id } }] } });
}
