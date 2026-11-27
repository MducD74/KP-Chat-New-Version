// Đổi dòng Sequelize sang kiểu nghiệp vụ dùng chung với 2.0 (packages/shared/src/types.ts), để API trả về đúng dạng cũ.
import type { Channel as ChannelT, Contact as ContactT, ConvLog, ConvTask, Conversation as ConversationT, Message as MessageT } from "@kp/shared/types";
import type { Channel, ChannelMember, Contact, Conversation, ConversationLog, ConversationRead, ConversationTask, Message } from "../models";
import { compact } from "../utils/db";

export function toChannel(row: Channel, members: Array<Pick<ChannelMember, "uid" | "level">> = []): ChannelT {
  const access = Object.fromEntries(members.map((m) => [m.uid, m.level]));
  return compact({
    id: row.id, companyId: row.companyId, kind: row.kind, externalId: row.externalId, name: row.name,
    sendEnabled: row.sendEnabled, off: row.off || undefined,
    meta: row.meta ?? undefined, access: Object.keys(access).length ? access : undefined,
    sla: row.sla ?? undefined, routing: row.routing ?? undefined, conn: row.conn ?? undefined,
  }) as ChannelT;
}

export function toContact(row: Contact): ContactT {
  return compact({
    id: row.id, companyId: row.companyId, channelId: row.channelId, externalId: row.externalId, name: row.name,
    phone: row.phone, address: row.address, area: row.area, avatarUrl: row.avatarUrl, lang: row.lang, profileAt: row.profileAt,
  }) as ContactT;
}

export const toTask = (t: ConversationTask): ConvTask => compact({ id: t.id, text: t.text, due: t.due, time: t.time, priority: t.priority, owner: t.owner, note: t.note, done: t.done || undefined, by: t.by, at: t.at }) as ConvTask;
export const toLog = (l: ConversationLog): ConvLog => compact({ at: l.at, by: l.by, text: l.text }) as ConvLog;

export function toConversation(row: Conversation, extra: { reads?: ConversationRead[]; tasks?: ConversationTask[]; logs?: ConversationLog[] } = {}): ConversationT {
  const readBy = extra.reads?.length ? Object.fromEntries(extra.reads.map((r) => [r.uid, r.readAt])) : undefined;
  return compact({
    id: row.id, companyId: row.companyId, channelId: row.channelId, contactId: row.contactId, brandId: row.brandId,
    assigneeUid: row.assigneeUid, status: row.status, labels: row.labels ?? [], escalatedFor: row.escalatedFor,
    autoAssigned: row.autoAssigned ?? undefined, lastAssigneeUid: row.lastAssigneeUid, assignedAt: row.assignedAt, readBy,
    externalId: row.externalId, lastInboundAt: row.lastInboundAt, lastInboundHistory: row.lastInboundHistory || undefined,
    botCtl: row.botCtl, lastMessageAt: row.lastMessageAt, typingAt: row.typingAt, botSel: row.botSel,
    stage: row.stage, stageAt: row.stageAt, lostReason: row.lostReason,
    tasks: extra.tasks?.length ? extra.tasks.map(toTask) : undefined,
    log: extra.logs?.length ? extra.logs.map(toLog) : undefined,
  }) as ConversationT;
}

export function toMessage(row: Message): MessageT {
  return compact({
    id: row.id, companyId: row.companyId, conversationId: row.conversationId, externalId: row.externalId, direction: row.direction,
    text: row.text, attachments: row.attachments ?? [], at: row.at, senderUid: row.senderUid,
    internal: row.internal || undefined, history: row.history || undefined, bot: row.bot || undefined,
  }) as MessageT;
}

export { fold } from "../models/Conversation";

import type { BotCfg } from "../lib/chatbot";
import type { Bot } from "../models";
import { safeBotMode } from "@kp/shared/guardrails";

// Cấu hình chatbot. Chế độ "auto" cũ luôn đọc thành "draft" (ràng buộc dự án: chatbot không tự gửi).
export function toBotCfg(b: Bot): BotCfg {
  return compact({
    id: b.id, name: b.name, description: b.description, brandId: b.brandId, type: b.type, channelIds: b.channelIds ?? [],
    stages: b.stages ?? undefined, mode: safeBotMode(b.mode), tone: b.tone, instructions: b.instructions, adviceInline: b.adviceInline ?? undefined,
    docIds: b.docIds ?? [], useTemplates: b.useTemplates, model: b.model, handoffMsg: b.handoffMsg, intro: b.intro, at: b.at,
  }) as BotCfg;
}
