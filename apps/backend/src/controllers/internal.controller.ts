// API nội bộ cho các integration (chỉ gọi được bằng token service). Mỗi integration chỉ đụng kênh thuộc loại mình phụ trách.
import type { Request, Response } from "express";
import type { AllowList } from "@kp/service-auth";
import { INTEGRATION_OF } from "@kp/shared/channelrules";
import type { ChannelKind, ConnStatus } from "@kp/shared/types";
import { getChannel, listChannels, setChannelConn, upsertChannel } from "../services/channel.service";
import { body, param, query } from "../utils/http";
import { channelRef } from "./channel.controller";

const INTEGRATION_ROUTES = ["POST /internal/channels/upsert", "POST /internal/channels/:id/conn", "GET /internal/channels", "GET /internal/channels/:id"];
export const INTERNAL_ALLOW: AllowList = {
  "integration-fb": INTEGRATION_ROUTES,
  "integration-zalo": INTEGRATION_ROUTES,
  "integration-tiktok": INTEGRATION_ROUTES,
};

const owns = (req: Request, kind: string) => INTEGRATION_OF[kind as ChannelKind] === req.caller;
const deny = { ok: false, error: "Dịch vụ này không phụ trách loại kênh đó" };
const STATUSES: ConnStatus[] = ["pending", "connected", "expired", "no_token"];

// Tạo hoặc nối lại kênh sau khi cấp quyền (Meta chọn Page...). Trả mã kênh để integration lưu token theo mã này.

export async function upsert(req: Request, res: Response) {
  const b = body<{ kind?: string; externalId?: string; name?: string; meta?: Record<string, string>; conn?: { status: ConnStatus; note?: string; accessExpiresAt?: number; refreshExpiresAt?: number } }>(req);
  if (!b.kind || !b.externalId) return res.status(400).json({ ok: false, error: "Thiếu loại kênh hoặc mã kênh" });
  if (!owns(req, b.kind)) return res.status(403).json(deny);
  if (b.conn && !STATUSES.includes(b.conn.status)) return res.status(400).json({ ok: false, error: "Tình trạng không hợp lệ" });
  const r = await upsertChannel({ kind: b.kind as ChannelKind, externalId: String(b.externalId), name: String(b.name ?? b.externalId).slice(0, 80), meta: b.meta, conn: b.conn });
  return { ok: true, created: r.created, revived: r.revived, channel: channelRef(r.channel) };
}

export async function conn(req: Request, res: Response) {
  const ch = await getChannel(param(req));
  if (!ch) return res.status(404).json({ ok: false, error: "Không thấy kênh" });
  if (!owns(req, ch.kind)) return res.status(403).json(deny);
  const b = body<{ status?: ConnStatus; note?: string; accessExpiresAt?: number; refreshExpiresAt?: number; externalId?: string }>(req);
  if (!b.status || !STATUSES.includes(b.status)) return res.status(400).json({ ok: false, error: "Tình trạng không hợp lệ" });
  await setChannelConn(ch.id, { status: b.status, note: b.note, accessExpiresAt: b.accessExpiresAt, refreshExpiresAt: b.refreshExpiresAt }, b.externalId);
  return { ok: true };
}

export async function list(req: Request, res: Response) {
  const kinds = (query(req).kinds ?? "").split(",").filter(Boolean);
  const all = (await listChannels(kinds.length ? { kind: kinds } : {})).filter((c) => owns(req, c.kind));
  return { ok: true, channels: all.map(channelRef) };
}

export async function get(req: Request, res: Response) {
  const ch = await getChannel(param(req));
  if (!ch || !owns(req, ch.kind)) return res.status(404).json({ ok: false, error: "Không thấy kênh" });
  return { ok: true, channel: channelRef(ch) };
}
