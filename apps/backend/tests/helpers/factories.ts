// Tạo dữ liệu mẫu cho test bằng model (thay cách gán thẳng s.db.channels[...] của test 2.0).
import type { ChannelKind, ConvStatus } from "@kp/shared/types";
import { Channel, ChannelMember, Contact, Conversation, Message, Staff } from "../../src/models";
import { refreshStaff } from "../../src/services/staff.service";
import { fold } from "../../src/services/mappers";
import type { Actor } from "../../src/lib/staff";

// Ba người dùng thử như 2.0: admin, lan, hai
export const ADMIN: Actor = { uid: "admin", name: "Quản trị (thử)", role: "admin" };
export const LAN: Actor = { uid: "lan", name: "Lan", role: "agent" };
export const HAI: Actor = { uid: "hai", name: "Hải", role: "agent" };

export async function staff(list: Actor[] = [ADMIN, LAN, HAI], extra: Partial<{ away: string[]; seen: Record<string, number> }> = {}) {
  const t0 = Date.now();
  for (const [i, a] of list.entries()) {
    await Staff.create({ uid: a.uid, email: `${a.uid}@kp.test`, name: a.name, role: a.role, active: true, passwordHash: "x", lockedUntil: null,
      away: extra.away?.includes(a.uid) ?? false, seenAt: extra.seen?.[a.uid] ?? null, at: t0 + i });
  }
  return refreshStaff(true);
}

export async function channel(o: { id: string; kind?: ChannelKind; externalId?: string; name?: string; sendEnabled?: boolean; off?: boolean; access?: Record<string, "send" | "view">; meta?: Record<string, string>; routing?: object; sla?: object; conn?: object }) {
  const row = await Channel.create({
    id: o.id, companyId: "co", kind: o.kind ?? "facebook", externalId: o.externalId ?? `EXT-${o.id}`, name: o.name ?? o.id,
    sendEnabled: o.sendEnabled ?? false, off: o.off ?? false, meta: o.meta ?? null, sla: (o.sla as never) ?? null, routing: (o.routing as never) ?? null, conn: (o.conn as never) ?? null,
  });
  for (const [uid, level] of Object.entries(o.access ?? {})) await ChannelMember.create({ channelId: o.id, uid, level });
  return row;
}

export async function conversation(o: { channelId: string; user: string; name?: string; phone?: string; status?: ConvStatus; assigneeUid?: string; labels?: string[]; lastInboundAt?: number; lastMessageAt?: number }) {
  const contactId = `${o.channelId}:${o.user}`;
  await Contact.create({ id: contactId, companyId: "co", channelId: o.channelId, externalId: o.user, name: o.name ?? o.user, phone: o.phone ?? null, address: null, area: null, avatarUrl: null, lang: null, profileAt: null });
  return Conversation.create({
    id: `${o.channelId}:conv:${o.user}`, companyId: "co", channelId: o.channelId, contactId, externalId: null, brandId: null,
    status: o.status ?? "open", assigneeUid: o.assigneeUid ?? null, autoAssigned: null, lastAssigneeUid: null, assignedAt: null,
    labels: o.labels ?? [], stage: null, stageAt: null, lostReason: null, lastInboundAt: o.lastInboundAt ?? null, lastInboundHistory: null,
    lastMessageAt: o.lastMessageAt ?? null, escalatedFor: null, typingAt: null, botCtl: null, botSel: null,
  });
}

export async function message(o: { convId: string; ext: string; direction?: "in" | "out"; text?: string; at: number; internal?: boolean; bot?: boolean; history?: boolean; senderUid?: string }) {
  const channelId = o.convId.split(":conv:")[0];
  return Message.create({
    id: `${channelId}:${o.ext}`, companyId: "co", conversationId: o.convId, externalId: o.ext, direction: o.direction ?? "in", text: o.text ?? "",
    attachments: [], at: o.at, senderUid: o.senderUid ?? null, internal: o.internal ?? null, history: o.history ?? null, bot: o.bot ?? null, textFold: fold(o.text ?? ""),
  });
}
