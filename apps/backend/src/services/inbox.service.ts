// Hộp thư (chuyển từ listConversations, searchConversations, unreadCount của service.ts của 2.0) bằng truy vấn SQL thay cho quét toàn kho.
// Quyền xem: quản trị thấy hết; nhân viên chỉ thấy kênh mình được thêm (channel_members), trong kênh đó chỉ hội thoại của mình
// và hội thoại chưa ai nhận. Thứ tự: cần người (chờ lâu nhất trước), chưa đọc, mới nhất.
import { QueryTypes } from "sequelize";
import type { ConvStatus } from "@kp/shared/types";
import { waitState, type SlaState } from "../lib/sla";
import { isAdmin } from "../lib/policy";
import type { Actor } from "../lib/staff";
import { sequelize } from "../config/database";
import { channelMap } from "./channel.service";
import { botHandlers, botStateOf, needHumanMap, type BotHandling, type NeedHuman } from "./botstatus.service";
import { fold } from "./mappers";

export interface ConvListItem {
  id: string;
  channel: { id: string; name: string; kind: import("@kp/shared/types").ChannelKind };
  contactName: string;
  contactAvatar?: string;
  lastText: string;
  lastDirection?: "in" | "out";
  lastMessageAt: number;
  status: ConvStatus;
  assigneeUid?: string;
  labels: string[];
  unread: boolean;
  waitingSince?: number;
  sla?: { state: SlaState; limitMin: number };
  stage?: string;
  bot?: BotHandling;
  botState: import("@kp/shared/botfilter").BotState;
  hasPhone?: boolean;
  needHuman?: NeedHuman;
  snippet?: string;
}

export interface ListFilter {
  status?: string;
  channelId?: string;
  q?: string;
  assignee?: "me" | "none" | "all";
  actor: Actor;
  limit?: number;
}

const UNREAD = `(c.last_inbound_at IS NOT NULL AND c.last_inbound_history IS NOT TRUE AND COALESCE(r.read_at, 0) < c.last_inbound_at)`;

// Điều kiện xem và lọc (dùng chung cho danh sách, đếm chưa đọc, tìm kiếm)
export function whereOf(f: Omit<ListFilter, "q" | "limit">, rep: Record<string, unknown>): string {
  const w: string[] = [];
  rep.uid = f.actor.uid;
  if (!isAdmin(f.actor)) w.push(`EXISTS (SELECT 1 FROM channel_members cm WHERE cm.channel_id = c.channel_id AND cm.uid = :uid) AND (c.assignee_uid IS NULL OR c.assignee_uid = :uid)`);
  if (f.status === "active") w.push(`c.status <> 'resolved'`);
  else if (f.status && f.status !== "all") { w.push(`c.status = :status`); rep.status = f.status; }
  if (f.channelId) { w.push(`c.channel_id = :channelId`); rep.channelId = f.channelId; }
  if (f.assignee === "me") w.push(`c.assignee_uid = :uid`);
  if (f.assignee === "none") w.push(`c.assignee_uid IS NULL`);
  return w.length ? w.join(" AND ") : "TRUE";
}

type Row = {
  id: string; channel_id: string; status: ConvStatus; assignee_uid: string | null; auto_assigned: boolean | null; labels: string[]; stage: string | null;
  last_message_at: number | null; bot_ctl: { off?: boolean } | null; bot_sel: { botId?: string; none?: boolean; withStaff?: boolean } | null;
  contact_name: string; avatar_url: string | null; phone: string | null; lm_text: string | null; lm_dir: "in" | "out" | null; lm_at: number | null; lm_natt: number | null; unread: boolean;
};

const SELECT = `
  SELECT c.id, c.channel_id, c.status, c.assignee_uid, c.auto_assigned, c.labels, c.stage, c.last_message_at, c.bot_ctl, c.bot_sel,
    ct.name AS contact_name, ct.avatar_url, ct.phone, lm.text AS lm_text, lm.direction AS lm_dir, lm.at AS lm_at, lm.natt AS lm_natt,
    ${UNREAD} AS unread
  FROM conversations c
  JOIN contacts ct ON ct.id = c.contact_id
  LEFT JOIN conversation_reads r ON r.conversation_id = c.id AND r.uid = :uid
  LEFT JOIN LATERAL (SELECT m.text, m.direction, m.at, jsonb_array_length(m.attachments) AS natt FROM messages m
    WHERE m.conversation_id = c.id AND m.internal IS NOT TRUE ORDER BY m.at DESC, m.id DESC LIMIT 1) lm ON TRUE`;

export async function listConversations(f: ListFilter): Promise<{ items: ConvListItem[]; total: number; needHuman: number }> {
  const now = Date.now();
  const s = sequelize();
  const rep: Record<string, unknown> = {};
  let where = whereOf(f, rep);
  // Tìm kiếm: theo tên, số điện thoại, nhãn và MỌI tin của hội thoại
  const hits = f.q?.trim() ? new Map((await searchConversations(f.actor, f.q, 500)).map((h) => [h.id, h])) : null;
  if (hits) { where += ` AND c.id IN (:hitIds)`; rep.hitIds = hits.size ? [...hits.keys()] : [""]; }
  const limit = f.limit ?? 300;
  const [need, channels] = await Promise.all([needHumanMap(now), channelMap()]);
  // Hội thoại cần người (thường ít) luôn lên đầu, lấy riêng; phần còn lại theo chưa đọc rồi mới nhất, có LIMIT
  const needIds = [...need.keys()];
  // Chọn trang trước (chỉ mã, sắp theo chưa đọc rồi mới nhất), rồi mới lấy chi tiết và tin cuối cho đúng các dòng đó:
  // tin cuối (LATERAL) chỉ tính cho tối đa `limit` hội thoại thay vì mọi hội thoại khớp bộ lọc
  const pageIds = async () => (await s.query<{ id: string }>(`
    SELECT c.id FROM conversations c LEFT JOIN conversation_reads r ON r.conversation_id = c.id AND r.uid = :uid
    WHERE ${where} ${needIds.length ? "AND c.id NOT IN (:needIds)" : ""} ORDER BY ${UNREAD} DESC, c.last_message_at DESC NULLS LAST, c.id LIMIT :limit`,
    { type: QueryTypes.SELECT, replacements: { ...rep, needIds, limit } })).map((r) => r.id);
  const pageRows = async () => {
    const ids = await pageIds();
    if (!ids.length) return [] as Row[];
    const order = new Map(ids.map((id, i) => [id, i]));
    const got = await s.query<Row>(`${SELECT} WHERE c.id IN (:ids)`, { type: QueryTypes.SELECT, replacements: { uid: rep.uid, ids } });
    return got.sort((a, b) => order.get(a.id)! - order.get(b.id)!);
  };
  const [needRows, rows, [{ total }]] = await Promise.all([
    needIds.length ? s.query<Row>(`${SELECT} WHERE ${where} AND c.id IN (:needIds)`, { type: QueryTypes.SELECT, replacements: { ...rep, needIds } }) : Promise.resolve([] as Row[]),
    pageRows(),
    s.query<{ total: number }>(`SELECT COUNT(*)::int AS total FROM conversations c WHERE ${where}`, { type: QueryTypes.SELECT, replacements: rep }),
  ]);
  needRows.sort((a, b) => need.get(a.id)!.since - need.get(b.id)!.since);
  const all = [...needRows, ...rows].slice(0, limit);
  const off = new Set(Object.values(channels).filter((c) => c.off).map((c) => c.id));
  const bots = await botHandlers(all.map((r) => ({ id: r.id, channelId: r.channel_id, status: r.status, assigneeUid: r.assignee_uid, autoAssigned: r.auto_assigned, botCtl: r.bot_ctl, botSel: r.bot_sel, stage: r.stage })), off, now);
  const items = all.flatMap((r): ConvListItem[] => {
    const ch = channels[r.channel_id];
    if (!ch) return [];
    const waiting = r.lm_dir === "in" && r.status !== "resolved" ? r.lm_at ?? undefined : undefined;
    const w = waiting != null ? waitState(ch, r.assignee_uid ?? undefined, waiting, now) : undefined;
    const hit = hits?.get(r.id);
    return [{
      id: r.id,
      channel: { id: ch.id, name: ch.name, kind: ch.kind },
      contactName: r.contact_name,
      ...(r.avatar_url ? { contactAvatar: r.avatar_url } : {}),
      hasPhone: !!r.phone,
      ...(r.stage ? { stage: r.stage } : {}),
      ...(bots.get(r.id) ? { bot: bots.get(r.id) } : {}),
      botState: botStateOf(r.id, need, bots),
      lastText: r.lm_text || (r.lm_natt ? "[tệp đính kèm]" : ""),
      ...(r.lm_dir ? { lastDirection: r.lm_dir } : {}),
      lastMessageAt: r.last_message_at ?? 0,
      status: r.status,
      ...(r.assignee_uid ? { assigneeUid: r.assignee_uid } : {}),
      labels: r.labels ?? [],
      unread: !!r.unread,
      ...(waiting != null ? { waitingSince: waiting } : {}),
      ...(w ? { sla: { state: w.state, limitMin: w.limitMin } } : {}),
      ...(need.get(r.id) ? { needHuman: need.get(r.id) } : {}),
      ...(hit?.snippet ? { snippet: hit.snippet } : {}),
    }];
  });
  return { items, total, needHuman: needRows.filter((r) => r.status !== "resolved").length };
}

// Tìm khách và nội dung tin: tên khách, số điện thoại, nhãn và MỌI tin của hội thoại (kể cả ghi chú nội bộ). Không phân biệt dấu.
// Chỉ hội thoại người này được xem. Mỗi kết quả theo nội dung tin kèm đoạn trích có chữ cần tìm (tin mới nhất khớp).
export interface SearchHit { id: string; snippet?: string; at?: number }
const digits = (s: string) => s.replace(/\D/g, "");
const likeEsc = (s: string) => s.replace(/[\\%_]/g, (m) => `\\${m}`);

export async function searchConversations(actor: Actor, q: string, limit = 200): Promise<SearchHit[]> {
  const needle = fold(q.trim());
  if (needle.length < 2) return [];
  const phone = digits(q).length >= 4 ? digits(q) : "";
  const rep: Record<string, unknown> = { pat: `%${likeEsc(needle)}%`, phone: `%${phone}%`, limit };
  const where = whereOf({ actor }, rep);
  const s = sequelize();
  // Theo khách và nhãn (nhãn ít: so khớp bỏ dấu ở đây)
  const byContact = await s.query<{ id: string; labels: string[]; hit: boolean }>(`
    SELECT c.id, c.labels, (ct.name_fold LIKE :pat ${phone ? "OR regexp_replace(COALESCE(ct.phone, ''), '\\D', '', 'g') LIKE :phone" : ""}) AS hit
    FROM conversations c JOIN contacts ct ON ct.id = c.contact_id
    WHERE ${where} AND (ct.name_fold LIKE :pat ${phone ? "OR regexp_replace(COALESCE(ct.phone, ''), '\\D', '', 'g') LIKE :phone" : ""} OR cardinality(c.labels) > 0)`,
    { type: QueryTypes.SELECT, replacements: rep });
  const out: SearchHit[] = [];
  const seen = new Set<string>();
  for (const r of byContact) {
    if (r.hit || (r.labels ?? []).some((l) => fold(l).includes(needle))) { out.push({ id: r.id }); seen.add(r.id); }
  }
  if (out.length >= limit) return out.slice(0, limit);
  // Theo nội dung tin: tin mới nhất khớp của mỗi hội thoại
  // Chọn trong SQL các hội thoại có tin khớp mới nhất (đã giới hạn số dòng), rồi mới lấy chữ của tin đó để cắt đoạn trích
  const byText = await s.query<{ id: string; text: string; at: number; text_fold: string }>(`
    WITH hit AS (
      SELECT m.conversation_id AS id, max(m.at) AS at FROM messages m JOIN conversations c ON c.id = m.conversation_id
      WHERE ${where} AND m.text_fold LIKE :pat GROUP BY m.conversation_id ORDER BY max(m.at) DESC LIMIT :lim)
    SELECT DISTINCT ON (h.id) h.id, m.text, m.at, m.text_fold
    FROM hit h JOIN messages m ON m.conversation_id = h.id AND m.at = h.at AND m.text_fold LIKE :pat
    ORDER BY h.id, m.id DESC`, { type: QueryTypes.SELECT, replacements: { ...rep, lim: limit + seen.size } });
  byText.sort((a, b) => b.at - a.at);
  for (const r of byText) {
    if (seen.has(r.id)) continue;
    // Chữ dựng sẵn (NFC) sau khi bỏ dấu giữ nguyên độ dài, nên vị trí tìm được dùng cắt đoạn trích trên chữ gốc
    const k = r.text_fold.indexOf(needle);
    const from = Math.max(0, k - 30);
    out.push({ id: r.id, snippet: (from > 0 ? "…" : "") + r.text.slice(from, from + 90) + (from + 90 < r.text.length ? "…" : ""), at: r.at });
    if (out.length >= limit) break;
  }
  return out;
}

export async function unreadCount(actor: Actor): Promise<number> {
  const rep: Record<string, unknown> = {};
  const where = whereOf({ actor, status: "active" }, rep);
  const [{ n }] = await sequelize().query<{ n: number }>(`
    SELECT COUNT(*)::int AS n FROM conversations c LEFT JOIN conversation_reads r ON r.conversation_id = c.id AND r.uid = :uid
    WHERE ${where} AND ${UNREAD}`, { type: QueryTypes.SELECT, replacements: rep });
  return n;
}
