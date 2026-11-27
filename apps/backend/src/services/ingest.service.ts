// Nhận sự kiện đã chuẩn hóa (webhook, tải lịch sử, khôi phục tin lỡ, khung chat web) và ghi vào DB.
// Chuyển từ ingest.ts của 2.0. Chống trùng theo khóa chính của tin (`${channelId}:${mã tin của kênh}`), nên nền tảng gửi lại
// webhook hay worker chạy lại job cũng không tạo tin trùng.
import { Op, type Transaction } from "sequelize";
import type { InboundEvent } from "@kp/shared/types";
import { Brand, Channel, Contact, Conversation, Message } from "../models";
import { applyRouting } from "./routing.service";
import { fold } from "./mappers";
import { tx } from "../utils/db";

export interface IngestResult {
  stored: number;
  duplicates: number;
  unknownChannel: number;
  // Khách chưa có tên (chỉ có mã của kênh): cần lấy hồ sơ sau khi ghi tin
  needProfile: Array<{ contactId: string; channelId: string; externalId: string }>;
  // Ảnh vừa nhận còn nằm ở máy chủ của kênh (Meta): cần tải về kho ảnh của KP Chat
  newMedia: Array<{ messageId: string; index: number; url: string }>;
}

// history: tin cũ tải về từ kênh. Không chia khách, không mở lại hội thoại đã xong, không tính SLA, không báo chưa đọc.
// catchUp: khôi phục tin bị lỡ (webhook ngắt). Ghi như tin mới nhưng KHÔNG đánh thức chatbot (tin đã cũ).
export interface IngestOpts { history?: boolean; catchUp?: boolean }

const PROFILE_RETRY_MS = 3600_000;
// Link ảnh đại diện của Meta hết hạn sau vài ngày: lấy lại hồ sơ khi khách nhắn tiếp và lần lấy trước đã quá hạn này
const PROFILE_REFRESH_MS = 3 * 86400_000;

// Bên nghe tin khách mới (chatbot đăng ký ở đây): nhận danh sách hội thoại có tin khách mới, sau khi đã ghi xong.
type InboundListener = (conversationIds: string[]) => void;
const listeners = new Map<string, InboundListener>();
export const onInbound = (name: string, f: InboundListener) => void listeners.set(name, f);

export async function ingest(channelKind: string, events: InboundEvent[], opts: IngestOpts = {}): Promise<IngestResult> {
  const touched = new Set<string>();
  const res = await tx((t) => ingestInto(channelKind, events, opts, touched, t));
  if (touched.size) for (const f of listeners.values()) {
    try { f([...touched]); } catch { /* bên nghe lỗi không được làm hỏng việc nhận tin */ }
  }
  return res;
}

async function ingestInto(channelKind: string, events: InboundEvent[], opts: IngestOpts, touched: Set<string>, t: Transaction): Promise<IngestResult> {
  const history = !!opts.history;
  const res: IngestResult = { stored: 0, duplicates: 0, unknownChannel: 0, needProfile: [], newMedia: [] };
  const all = await Channel.findAll({ where: { kind: channelKind }, order: [["id", "ASC"]], transaction: t });
  const now = Date.now();
  for (const ev of events) {
    // Ưu tiên kênh đang nối: một Page từng gỡ rồi nối lại có thể còn một kênh cũ (off) cùng mã, không được để nó chặn tin.
    // Instagram: webhook ghi id tài khoản Instagram; nếu Meta gửi id Page liên kết thì khớp theo meta.pageId.
    const ch =
      all.find((c) => c.externalId === ev.channelExternalId && !c.off) ??
      (channelKind === "instagram" ? all.find((c) => c.meta?.pageId === ev.channelExternalId && !c.off) : undefined) ??
      all.find((c) => c.externalId === ev.channelExternalId);
    if (!ch || ch.off) { res.unknownChannel++; continue; }
    const msgId = `${ch.id}:${ev.message.externalId}`;
    if (await Message.findByPk(msgId, { attributes: ["id"], transaction: t })) { res.duplicates++; continue; }

    // Khách
    const contactId = `${ch.id}:${ev.contact.externalId}`;
    const [ct] = await Contact.findOrCreate({
      where: { id: contactId },
      defaults: { id: contactId, companyId: ch.companyId, channelId: ch.id, externalId: ev.contact.externalId, name: ev.contact.name ?? ev.contact.externalId, phone: ev.contact.phone ?? null, address: null, area: null, avatarUrl: ev.contact.avatarUrl ?? null, lang: null, profileAt: null },
      transaction: t,
    });
    // Tin lịch sử có tên khách thật thì bổ sung cho khách chỉ có mã
    if (ev.contact.name && ct.name === ct.externalId) await ct.update({ name: ev.contact.name }, { transaction: t });
    // Cần lấy hồ sơ khi chưa có tên thật, chưa có ảnh, hoặc ảnh đã cũ. Thử lại tối đa mỗi giờ một lần cho mỗi khách.
    const since = now - (ct.profileAt ?? 0);
    const want = ct.name === ct.externalId || !ct.avatarUrl || since > PROFILE_REFRESH_MS;
    if (want && since > PROFILE_RETRY_MS && !res.needProfile.some((n) => n.contactId === contactId)) {
      res.needProfile.push({ contactId, channelId: ch.id, externalId: ct.externalId });
    }

    // Hội thoại (khóa dòng để hai lượt nhận tin cùng lúc không ghi đè nhau)
    const convId = `${ch.id}:conv:${ev.contact.externalId}`;
    let conv = await Conversation.findByPk(convId, { transaction: t, lock: t.LOCK.UPDATE });
    if (!conv) {
      const brand = await Brand.findOne({ where: { channelIds: { [Op.contains]: [ch.id] } }, attributes: ["id"], transaction: t });
      [conv] = await Conversation.findOrCreate({
        where: { id: convId },
        defaults: {
          id: convId, companyId: ch.companyId, channelId: ch.id, contactId, externalId: null, brandId: brand?.id ?? null,
          status: history ? "resolved" : "open", // hội thoại cũ tải về coi như đã xong, mở lại khi khách nhắn mới
          assigneeUid: null, autoAssigned: null, lastAssigneeUid: null, assignedAt: null, labels: [], stage: null, stageAt: null, lostReason: null,
          lastInboundAt: null, lastInboundHistory: null, lastMessageAt: null, escalatedFor: null, typingAt: null, botCtl: null, botSel: null,
        },
        transaction: t,
      });
      conv = (await Conversation.findByPk(convId, { transaction: t, lock: t.LOCK.UPDATE }))!;
    }
    if (ev.conversationExternalId && !conv.externalId) conv.externalId = ev.conversationExternalId;

    // Tin
    await Message.create({
      id: msgId, companyId: ch.companyId, conversationId: convId, externalId: ev.message.externalId, direction: ev.message.direction,
      text: ev.message.text, attachments: ev.message.attachments, at: ev.message.at, senderUid: null, internal: null,
      history: history ? true : null, bot: null, textFold: fold(ev.message.text ?? ""),
    }, { transaction: t });
    ev.message.attachments.forEach((a, index) => { if (a.type === "image" && /^https:\/\//.test(a.url)) res.newMedia.push({ messageId: msgId, index, url: a.url }); });

    conv.lastMessageAt = Math.max(conv.lastMessageAt ?? 0, ev.message.at);
    if (ev.message.direction === "in") {
      if (ev.message.at >= (conv.lastInboundAt ?? 0)) conv.lastInboundHistory = history ? true : null;
      conv.lastInboundAt = Math.max(conv.lastInboundAt ?? 0, ev.message.at);
      if (!history && conv.status === "resolved") conv.status = "open";
    }
    await conv.save({ transaction: t });
    if (ev.message.direction === "in" && !history) {
      // Chia khách tự động khi hội thoại chưa có người phụ trách (theo cấu hình của kênh)
      await applyRouting(conv, now, t);
      if (!opts.catchUp) touched.add(convId);
    }
    res.stored++;
  }
  return res;
}
