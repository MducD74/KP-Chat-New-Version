// Kênh: tạo/gỡ kênh, tình trạng kết nối (do integration báo về), phân quyền theo kênh, SLA, chế độ chia khách.
// Chuyển từ connect.ts của 2.0 và phần kênh của service.ts của 2.0 sang truy vấn thẳng model.
import { randomBytes } from "node:crypto";
import { Op, fn, col, type Transaction } from "sequelize";
import type { Channel as ChannelT, ChannelConn, ChannelKind, RoutingCfg, SlaCfg } from "@kp/shared/types";
import { cleanRouting } from "../lib/routing";
import { cleanSla } from "../lib/sla";
import { agentUids, STAFF } from "../lib/staff";
import { Channel, ChannelMember, Conversation } from "../models";
import { toChannel } from "./mappers";
import { isOnlineIn, presence } from "./staff.service";
import { tx } from "../utils/db";

// Kênh thêm tay. Zalo cá nhân không có ở đây (chỉ tạo bằng quét QR, và đang tắt theo guardrails).
export const SUPPORTED_KINDS: ChannelKind[] = ["facebook", "instagram", "zalo_oa", "tiktok"];
const rand = (n: number) => randomBytes(n).toString("hex");
type Fail = { ok: false; error: string };

// Việc cần làm khi gỡ kênh ở integration (xóa token, ngắt phiên). Đặt ở integration.service.ts; test không đặt.
type RemovedHook = (ch: ChannelT) => Promise<void>;
let onRemoved: RemovedHook | null = null;
export const setChannelRemovedHook = (f: RemovedHook | null) => void (onRemoved = f);

// ---------- Đọc ----------
async function membersOf(ids: string[], t?: Transaction) {
  const rows = ids.length ? await ChannelMember.findAll({ where: { channelId: ids }, transaction: t }) : [];
  const by = new Map<string, ChannelMember[]>();
  for (const r of rows) (by.get(r.channelId) ?? by.set(r.channelId, []).get(r.channelId)!).push(r);
  return by;
}

export async function getChannel(id: string, t?: Transaction): Promise<ChannelT | null> {
  const row = await Channel.findByPk(id, { transaction: t });
  if (!row) return null;
  return toChannel(row, (await membersOf([id], t)).get(id));
}

export async function listChannels(where: { kind?: string | string[]; ids?: string[] } = {}, t?: Transaction): Promise<ChannelT[]> {
  const rows = await Channel.findAll({ where: { ...(where.kind ? { kind: where.kind } : {}), ...(where.ids ? { id: where.ids } : {}) }, order: [["name", "ASC"]], transaction: t });
  const m = await membersOf(rows.map((r) => r.id), t);
  return rows.map((r) => toChannel(r, m.get(r.id)));
}

export async function channelMap(t?: Transaction): Promise<Record<string, ChannelT>> {
  return Object.fromEntries((await listChannels({}, t)).map((c) => [c.id, c]));
}

// ---------- Tạo, nối lại, gỡ ----------
export async function createChannel(input: { kind: ChannelKind; name: string; externalId?: string; pageId?: string; companyId?: string }): Promise<{ ok: true; channel: ChannelT } | Fail> {
  if (!SUPPORTED_KINDS.includes(input.kind)) return { ok: false, error: "Loại kênh chưa hỗ trợ" };
  const name = String(input.name ?? "").trim();
  if (!name) return { ok: false, error: "Thiếu tên kênh" };
  const externalId = String(input.externalId ?? "").trim();
  const pageId = String(input.pageId ?? "").trim();
  if ((input.kind === "facebook" || input.kind === "instagram") && !externalId) {
    return { ok: false, error: input.kind === "facebook" ? "Thiếu Page ID" : "Thiếu ID tài khoản Instagram" };
  }
  if (input.kind === "instagram" && !pageId) return { ok: false, error: "Thiếu Page ID của Page liên kết với Instagram" };
  return tx(async (t) => {
    if (externalId && (await Channel.count({ where: { kind: input.kind, externalId, off: false }, transaction: t }))) return { ok: false, error: "Kênh này đã được thêm" };
    const row = await Channel.create({
      id: `${input.kind}-${rand(4)}`, companyId: input.companyId ?? "default", kind: input.kind, externalId, name, sendEnabled: false, off: false,
      meta: input.kind === "instagram" ? { pageId } : null, sla: null, routing: null, conn: null,
    }, { transaction: t });
    return { ok: true as const, channel: toChannel(row) };
  });
}

// Kênh do integration tạo sau khi cấp quyền (Meta chọn Page): kênh đang nối thì giữ nguyên (chỉ cập nhật tình trạng kết nối);
// từng gỡ thì mở lại kênh cũ (giữ lịch sử, tắt gửi tin, đổi tên); chưa có thì tạo (tắt gửi tin).
export async function upsertChannel(input: { kind: ChannelKind; externalId: string; name: string; meta?: Record<string, string>; companyId?: string; conn?: Omit<ChannelConn, "at"> }): Promise<{ channel: ChannelT; created: boolean; revived: boolean }> {
  return tx(async (t) => {
    const same = await Channel.findAll({ where: { kind: input.kind, externalId: input.externalId }, order: [["id", "ASC"]], transaction: t, lock: t.LOCK.UPDATE });
    const conn = input.conn ? { ...input.conn, at: Date.now() } : undefined;
    const ex = same.find((c) => !c.off);
    if (ex) {
      if (conn) await ex.update({ conn }, { transaction: t });
      return { channel: (await getChannel(ex.id, t))!, created: false, revived: false };
    }
    const old = same[0];
    if (old) {
      await old.update({ off: false, sendEnabled: false, name: input.name || old.name, ...(input.meta ? { meta: { ...old.meta, ...input.meta } } : {}), ...(conn ? { conn } : {}) }, { transaction: t });
      return { channel: (await getChannel(old.id, t))!, created: false, revived: true };
    }
    const row = await Channel.create({
      id: `${input.kind}-${rand(4)}`, companyId: input.companyId ?? "default", kind: input.kind, externalId: input.externalId, name: input.name,
      sendEnabled: false, off: false, meta: input.meta ?? null, sla: null, routing: null, conn: conn ?? null,
    }, { transaction: t });
    return { channel: toChannel(row), created: true, revived: false };
  });
}

// Integration báo tình trạng kết nối (sau khi cấp quyền, làm mới token, mất phiên...)
export async function setChannelConn(channelId: string, conn: Omit<ChannelConn, "at">, externalId?: string): Promise<boolean> {
  const [n] = await Channel.update({ conn: { ...conn, at: Date.now() }, ...(externalId ? { externalId, off: false } : {}) }, { where: { id: channelId } });
  return n > 0;
}

export async function setChannelExternalId(channelId: string, externalId: string): Promise<boolean> {
  const [n] = await Channel.update({ externalId, off: false }, { where: { id: channelId } });
  return n > 0;
}

// Gỡ kết nối: xóa token (ở integration), tắt kênh, giữ lại lịch sử hội thoại. Kênh chưa có hội thoại thì xóa hẳn.
// Integration không xóa được token thì không gỡ (báo lỗi để quản trị thử lại).
export async function removeChannel(id: string): Promise<"removed" | "disconnected" | null> {
  const ch = await getChannel(id);
  if (!ch) return null;
  if (onRemoved) await onRemoved(ch);
  return tx(async (t) => {
    const used = await Conversation.count({ where: { channelId: id }, transaction: t });
    if (used) {
      await Channel.update({ off: true, sendEnabled: false, conn: { status: "pending", at: Date.now() } }, { where: { id }, transaction: t });
      return "disconnected" as const;
    }
    await ChannelMember.destroy({ where: { channelId: id }, transaction: t });
    await Channel.destroy({ where: { id }, transaction: t });
    return "removed" as const;
  });
}

// ---------- Màn hình Kênh ----------
export interface ChannelView {
  id: string;
  kind: ChannelKind;
  name: string;
  externalId: string;
  pageId?: string;
  sendEnabled: boolean;
  off: boolean;
  access: Record<string, "send" | "view">;
  sla?: SlaCfg;
  routing?: RoutingCfg;
  people: Record<string, { open: number; online: boolean; away: boolean }>;
  unassigned: number;
  status: "pending" | "connected" | "expired" | "no_token";
  note?: string;
  accessExpiresAt?: number;
  refreshExpiresAt?: number;
}

// Tình trạng kết nối theo báo cáo của integration. Token có hạn (Zalo OA, TikTok): quá hạn làm mới thì tính là hết hạn.
export function connStatus(c: Pick<ChannelT, "kind" | "conn" | "externalId">, now = Date.now()): ChannelView["status"] {
  if (c.kind === "web") return "connected";
  const s = c.conn;
  if (!s) return c.externalId || c.kind === "facebook" || c.kind === "instagram" ? "no_token" : "pending";
  if (s.status === "connected" && s.refreshExpiresAt && s.refreshExpiresAt <= now) return "expired";
  return s.status;
}

export async function channelViews(now = Date.now()): Promise<ChannelView[]> {
  const [channels, p, open, unassigned] = await Promise.all([
    listChannels(),
    presence(),
    // Số hội thoại đang mở theo (kênh, người phụ trách)
    Conversation.findAll({ attributes: ["channelId", "assigneeUid", [fn("COUNT", col("id")), "n"]], where: { status: { [Op.ne]: "resolved" }, assigneeUid: { [Op.ne]: null } }, group: ["channelId", "assigneeUid"], raw: true }) as unknown as Promise<Array<{ channelId: string; assigneeUid: string; n: string }>>,
    Conversation.findAll({ attributes: ["channelId", [fn("COUNT", col("id")), "n"]], where: { status: { [Op.ne]: "resolved" }, assigneeUid: null }, group: ["channelId"], raw: true }) as unknown as Promise<Array<{ channelId: string; n: string }>>,
  ]);
  const openOf = new Map(open.map((r) => [`${r.channelId}|${r.assigneeUid}`, Number(r.n)]));
  const unOf = new Map(unassigned.map((r) => [r.channelId, Number(r.n)]));
  return channels.map((c): ChannelView => {
    const access = c.access ?? {};
    const people: ChannelView["people"] = {};
    for (const uid of Object.keys(access)) people[uid] = { open: openOf.get(`${c.id}|${uid}`) ?? 0, online: isOnlineIn(p, uid, now), away: !!p.away[uid] };
    return {
      id: c.id, kind: c.kind, name: c.name, externalId: c.externalId, pageId: c.meta?.pageId,
      sendEnabled: c.sendEnabled, off: !!c.off, access, sla: c.sla, routing: c.routing, people, unassigned: unOf.get(c.id) ?? 0,
      status: connStatus(c, now),
      ...(c.conn?.note ? { note: c.conn.note } : {}),
      ...(c.conn?.accessExpiresAt ? { accessExpiresAt: c.conn.accessExpiresAt } : {}),
      ...(c.conn?.refreshExpiresAt ? { refreshExpiresAt: c.conn.refreshExpiresAt } : {}),
    };
  }).sort((a, b) => a.name.localeCompare(b.name));
}

// ---------- Cài đặt kênh (quản trị) ----------
// Bật gửi tin chỉ được khi kênh đã kết nối. Kênh mẫu "demo-" được miễn để thử giao diện.
export async function setChannelSend(id: string, on: boolean): Promise<{ ok: true } | Fail> {
  const ch = await getChannel(id);
  if (!ch) return { ok: false, error: "Không thấy kênh" };
  if (on && !id.startsWith("demo-") && connStatus(ch) !== "connected") return { ok: false, error: "Kênh chưa kết nối xong nên chưa bật gửi tin được" };
  await Channel.update({ sendEnabled: on }, { where: { id } });
  return { ok: true };
}

// Đổi tên hiển thị của kênh
export async function setChannelName(id: string, name: string): Promise<{ ok: true } | Fail> {
  const n = String(name ?? "").trim();
  if (!n) return { ok: false, error: "Tên kênh không được để trống" };
  if (n.length > 80) return { ok: false, error: "Tên kênh dài tối đa 80 ký tự" };
  const [c] = await Channel.update({ name: n }, { where: { id } });
  return c ? { ok: true } : { ok: false, error: "Không thấy kênh" };
}

// Phân quyền theo kênh. Người không còn mức Nhắn tin thì bỏ phụ trách các hội thoại đang mở của kênh (để hội thoại không bị kẹt).
export async function setChannelAccess(id: string, access: Record<string, "send" | "view">, staffUids: string[]): Promise<{ ok: true } | Fail> {
  const clean: Record<string, "send" | "view"> = {};
  for (const [uid, lv] of Object.entries(access)) {
    if (!staffUids.includes(uid)) return { ok: false, error: `Người dùng "${uid}" không hợp lệ` };
    if (lv !== "send" && lv !== "view") return { ok: false, error: "Mức quyền không hợp lệ" };
    clean[uid] = lv;
  }
  return tx(async (t) => {
    const ch = await Channel.findByPk(id, { transaction: t, lock: t.LOCK.UPDATE });
    if (!ch) return { ok: false as const, error: "Không thấy kênh" };
    await ChannelMember.destroy({ where: { channelId: id }, transaction: t });
    if (Object.keys(clean).length) await ChannelMember.bulkCreate(Object.entries(clean).map(([uid, level]) => ({ channelId: id, uid, level })), { transaction: t });
    const admins = STAFF.filter((s) => s.role === "admin").map((s) => s.uid);
    const keep = [...Object.entries(clean).filter(([, l]) => l === "send").map(([u]) => u), ...admins];
    const stuck = await Conversation.findAll({ where: { channelId: id, status: { [Op.ne]: "resolved" }, assigneeUid: { [Op.ne]: null, ...(keep.length ? { [Op.notIn]: keep } : {}) } }, transaction: t });
    for (const c of stuck) await c.update({ lastAssigneeUid: c.assigneeUid, assigneeUid: null, assignedAt: null, autoAssigned: null }, { transaction: t });
    return { ok: true as const };
  });
}

// SLA theo kênh. null = gỡ (kênh không còn đo).
export async function setChannelSla(id: string, input: unknown | null, agents: string[]): Promise<{ ok: true } | Fail> {
  let sla: SlaCfg | null = null;
  if (input !== null) {
    const c = cleanSla(input, agents);
    if (!c.ok) return c;
    sla = c.sla;
  }
  const [n] = await Channel.update({ sla }, { where: { id } });
  return n ? { ok: true } : { ok: false, error: "Không thấy kênh" };
}

// Chế độ chia khách. Giữ vị trí xoay vòng cũ nếu chế độ không đổi. null = gỡ (nhân viên tự bấm Nhận khách).
export async function setChannelRouting(id: string, input: unknown | null): Promise<{ ok: true } | Fail> {
  return tx(async (t) => {
    const ch = await Channel.findByPk(id, { transaction: t, lock: t.LOCK.UPDATE });
    if (!ch) return { ok: false as const, error: "Không thấy kênh" };
    if (input === null) { await ch.update({ routing: null }, { transaction: t }); return { ok: true as const }; }
    const send = await ChannelMember.findAll({ where: { channelId: id, level: "send" }, transaction: t });
    const withSend = agentUids().filter((u) => send.some((m) => m.uid === u));
    const c = cleanRouting(input, withSend);
    if (!c.ok) return c;
    if (ch.routing?.mode === c.routing.mode && c.routing.cursor === undefined) c.routing.cursor = ch.routing.cursor;
    await ch.update({ routing: c.routing }, { transaction: t });
    return { ok: true as const };
  });
}
