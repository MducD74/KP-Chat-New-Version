// Chép dữ liệu dạng kho cũ (đối tượng DB của PgStore, hay chat.json của 2.0) sang các bảng chuẩn hóa.
// Dùng ở migration 20261127-06-from-legacy (chép từ bảng PgStore khi deploy) và scripts/import-json.ts.
// Ghi bằng QueryInterface (câu SQL thô), không qua model: migration chạy được trên mọi kết nối (kể cả schema tạm của test).
// Chạy lại an toàn: dòng đã có (trùng khóa chính) thì bỏ qua, không ghi đè.
import type { QueryInterface, Transaction } from "sequelize";
import type { Channel, Contact, Conversation, Message } from "@kp/shared/types";
import type { BotState } from "../lib/chatbot";
import type { MediaItem, Template } from "../lib/content";
import { safeBotMode } from "@kp/shared/guardrails";
import { fold } from "../models/Conversation";

// Dạng dữ liệu của kho cũ (PgStore của 3.0 bản đầu, chat.json của 2.0)
export interface LegacyDB {
  channels: Record<string, Channel>;
  contacts: Record<string, Contact>;
  conversations: Record<string, Conversation>;
  messages: Record<string, Message>;
  // Token kênh đã mã hóa, theo channelId (xem token-store.ts)
  secrets?: Record<string, string>;
  // Mẫu trả lời nhanh
  templates?: Record<string, Template>;
  // Thư viện ảnh: thư mục và ảnh
  library?: { folders: string[]; items: Record<string, MediaItem> };
  // Nhân viên đang tạm nghỉ nhận khách tự động (true = tạm nghỉ)
  away?: Record<string, boolean>;
  // Lần cuối nhân viên mở KP Chat (ms), để biết ai đang trực tuyến
  seen?: Record<string, number>;
  // Nhóm kênh của từng người (gộp vài kênh để chọn một lần), theo mã nhân viên; xem channelgroups.ts
  channelGroups?: Record<string, import("@kp/shared/channelgroups").ChannelGroup[]>;
  // Danh mục nhãn (nhóm, màu, hay dùng...); chưa có thì dùng bản mặc định (labels.ts)
  labelCfg?: import("@kp/shared/labels").LabelCfg;
  // Chatbot: cài đặt chung (hướng dẫn, kiến thức) và các nháp của bot (xem chatbot.ts)
  bot?: BotState;
  // Nhật ký thao tác, dòng mới ở đầu (audit.ts)
  audit?: import("@kp/shared/auditrow").AuditRow[];
  // Nhân viên (3.0): mã, tên, vai trò, email. Mật khẩu nằm ở bảng riêng (auth), không nạp vào kho.
  staff?: Record<string, import("../lib/staff").StaffRecord>;
}

type Row = Record<string, unknown>;
const j = (v: unknown) => (v === undefined || v === null ? null : JSON.stringify(v)); // cột jsonb
// Cột text[]: viết dạng {"a","b"} để mảng rỗng cũng có kiểu
const arr = (a: unknown) => `{${(Array.isArray(a) ? a : []).map((x) => `"${String(x).replace(/["\\]/g, "\\$&")}"`).join(",")}}`;
const arrOrNull = (a: unknown) => (Array.isArray(a) && a.length ? arr(a) : null);
const n = <T>(v: T | undefined) => (v === undefined ? null : v);
const vals = <T>(o: Record<string, T> | undefined) => Object.values(o ?? {});

// Các bảng theo thứ tự ghi (bảng cha trước để không vướng khóa ngoại), mỗi bảng kèm các dòng
export function legacyRows(db: LegacyDB): Array<[string, Row[]]> {
  const channels = vals(db.channels);
  const chIds = new Set(channels.map((c) => c.id));
  const contacts = vals(db.contacts).filter((c) => chIds.has(c.channelId));
  const ctIds = new Set(contacts.map((c) => c.id));
  const convs = vals(db.conversations).filter((c) => chIds.has(c.channelId) && ctIds.has(c.contactId)); // bỏ hội thoại mồ côi
  const cvIds = new Set(convs.map((c) => c.id));
  const bot = db.bot;
  const out: Array<[string, Row[]]> = [
    ["channels", channels.map((c) => ({ id: c.id, company_id: c.companyId ?? "default", kind: c.kind, external_id: c.externalId ?? "", name: c.name, send_enabled: !!c.sendEnabled, off: !!c.off, meta: j(c.meta), sla: j(c.sla), routing: j(c.routing), conn: j(c.conn) }))],
    ["channel_members", channels.flatMap((c) => Object.entries(c.access ?? {}).filter(([, l]) => l === "send" || l === "view").map(([uid, level]) => ({ channel_id: c.id, uid, level })))],
    ["contacts", contacts.map((c) => ({ id: c.id, company_id: c.companyId ?? "default", channel_id: c.channelId, external_id: c.externalId, name: c.name ?? "", phone: n(c.phone), address: n(c.address), area: n(c.area), avatar_url: n(c.avatarUrl), lang: n(c.lang), profile_at: n(c.profileAt), name_fold: fold(c.name ?? "") }))],
    ["conversations", convs.map((c) => ({
      id: c.id, company_id: c.companyId ?? "default", channel_id: c.channelId, contact_id: c.contactId, external_id: n(c.externalId), brand_id: n(c.brandId), status: c.status,
      assignee_uid: n(c.assigneeUid), auto_assigned: n(c.autoAssigned), last_assignee_uid: n(c.lastAssigneeUid), assigned_at: n(c.assignedAt), labels: arr(c.labels),
      stage: n(c.stage), stage_at: n(c.stageAt), lost_reason: n(c.lostReason), last_inbound_at: n(c.lastInboundAt), last_inbound_history: n(c.lastInboundHistory),
      last_message_at: n(c.lastMessageAt), escalated_for: n(c.escalatedFor), typing_at: n(c.typingAt), bot_ctl: j(c.botCtl), bot_sel: j(c.botSel),
    }))],
    ["conversation_reads", convs.flatMap((c) => Object.entries(c.readBy ?? {}).map(([uid, at]) => ({ conversation_id: c.id, uid, read_at: at })))],
    ["conversation_tasks", convs.flatMap((c) => (c.tasks ?? []).map((t) => ({ id: t.id, conversation_id: c.id, text: t.text, due: n(t.due), time: n(t.time), priority: n(t.priority), owner: n(t.owner), note: n(t.note), done: n(t.done), by: t.by, at: t.at })))],
    ["conversation_logs", convs.flatMap((c) => (c.log ?? []).map((l) => ({ conversation_id: c.id, at: l.at, by: n(l.by), text: l.text })))],
    ["messages", vals(db.messages).filter((m) => cvIds.has(m.conversationId)).map((m) => ({
      id: m.id, company_id: m.companyId ?? "default", conversation_id: m.conversationId, external_id: m.externalId, direction: m.direction, text: m.text ?? "",
      attachments: j(m.attachments ?? []), at: m.at, sender_uid: n(m.senderUid), internal: n(m.internal), history: n(m.history), bot: n(m.bot), text_fold: fold(m.text ?? ""),
    }))],
    ["templates", vals(db.templates).map((t) => ({ id: t.id, key: t.key, blocks: j(t.blocks), order: t.order }))],
    ["library_folders", (db.library?.folders ?? []).map((name, order) => ({ name, order }))],
    ["media_items", vals(db.library?.items).map((m) => ({ id: m.id, file: m.file, name: m.name, folder: n(m.folder), fav: n(m.fav), size: m.size, at: m.at }))],
    ["channel_groups", Object.entries(db.channelGroups ?? {}).flatMap(([uid, gs]) => gs.map((g, order) => ({ id: g.id, uid, name: g.name, channel_ids: arr(g.channelIds), order })))],
    ["settings", [
      ...(db.labelCfg ? [{ key: "labelCfg", value: j(db.labelCfg) }] : []),
      ...(bot?.settings ? [{ key: "bot", value: j({ ...(bot.settings.paused ? { paused: true } : {}), ...(bot.settings.dailyCap ? { dailyCap: bot.settings.dailyCap } : {}) }) }] : []),
      ...(bot?.scripts ? [{ key: "botScriptsSeeded", value: "true" }] : []), // thư viện kịch bản đã có: không nạp mẫu lại
      ...(db.secrets?.["bot:anthropic"] ? [{ key: "secret:bot:anthropic", value: j(db.secrets["bot:anthropic"]) }] : []),
    ]],
    // Nhật ký: kho cũ để dòng mới ở đầu; ghi theo thứ tự thời gian để mã dòng tăng dần như lúc ghi thật
    ["audit_logs", [...(db.audit ?? [])].reverse().map((a) => ({ at: a.at, uid: a.uid, who: a.who, action: a.action, target: n(a.target) }))],
    ["bots", vals(bot?.bots).map((b) => ({
      id: b.id, name: b.name, description: n(b.description), brand_id: n(b.brandId), type: b.type, channel_ids: arr(b.channelIds), stages: arrOrNull(b.stages),
      mode: safeBotMode(b.mode), tone: b.tone ?? "", instructions: b.instructions ?? "", advice_inline: n(b.adviceInline), doc_ids: arr(b.docIds), use_templates: b.useTemplates !== false,
      model: b.model, handoff_msg: n(b.handoffMsg), intro: b.intro ?? "", at: b.at,
    }))],
    ["bot_drafts", vals(bot?.drafts).filter((d) => cvIds.has(d.conversationId)).map((d) => ({
      id: d.id, bot_id: n(d.botId), conversation_id: d.conversationId, channel_id: d.channelId, for_inbound_at: d.forInboundAt, kind: d.kind, text: d.text ?? "",
      note: n(d.note), unsure: n(d.unsure), reason: n(d.reason), status: d.status, asked: n(d.asked), shadow: !!d.shadow, model: n(d.model), usage: j(d.usage),
      at: d.at, decided_at: n(d.decidedAt), decided_by: n(d.decidedBy),
    }))],
    ["knowledge_docs", (bot?.settings?.docs ?? []).map((d, order) => ({ id: d.id, title: d.title, body: d.body, at: d.at, source: j(d.source), category: n(d.category), channel_ids: arrOrNull(d.channelIds), brand_id: n(d.brandId), order }))],
    ["bot_scripts", (bot?.scripts ?? []).map((s, order) => ({ id: s.id, lib: s.lib, title: s.title, when: s.when ?? "", body: s.body, at: s.at, seed: n(s.seed), bot_id: n(s.botId), from: n(s.from), order }))],
    ["brands", (bot?.brands ?? []).map((b, order) => ({ id: b.id, name: b.name, note: n(b.note), website: n(b.website), channel_ids: arr(b.channelIds), kind: n(b.kind), profile: j(b.profile), profile_at: n(b.profileAt), at: b.at, order }))],
    ["eval_sets", (bot?.evals?.sets ?? []).map((s, order) => ({ id: s.id, name: s.name, bot_id: s.botId, items: j(s.items), at: s.at, order }))],
    ["eval_runs", (bot?.evals?.runs ?? []).map((r) => ({
      id: r.id, set_id: r.setId, set_name: r.setName, bot_id: r.botId, bot_name: r.botName, model: r.model, at: r.at, judge: !!r.judge, status: r.status,
      total: r.total, results: j(r.results ?? []), error: n(r.error), finished_at: n(r.finishedAt), usage: j(r.usage ?? { input: 0, output: 0 }),
    }))],
  ];
  return out;
}

// Bảng có mã dòng tự tăng (không có khóa tự nhiên): chỉ chép khi bảng đang trống, để chạy lại không nhân đôi
const SERIAL = new Set(["conversation_logs", "audit_logs"]);
const CHUNK = 1000;

export async function importLegacy(q: QueryInterface, db: LegacyDB, t?: Transaction): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  for (const [table, rows] of legacyRows(db)) {
    counts[table] = rows.length;
    if (!rows.length) continue;
    if (SERIAL.has(table)) {
      const [[{ has }]] = (await q.sequelize.query(`SELECT EXISTS (SELECT 1 FROM ${table}) AS has`, { transaction: t })) as [Array<{ has: boolean }>, unknown];
      if (has) { counts[table] = 0; continue; }
    }
    for (let i = 0; i < rows.length; i += CHUNK) await q.bulkInsert(table, rows.slice(i, i + CHUNK), { transaction: t, ignoreDuplicates: true } as object); // ON CONFLICT DO NOTHING
  }
  return counts;
}
