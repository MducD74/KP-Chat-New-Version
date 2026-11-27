// Cài đặt > Kênh và cấp quyền kênh (chỉ quản trị: route đặt requireAdmin). Phần cần token kênh chuyển tiếp sang integration.
import type { Request, Response } from "express";
import { agentUids } from "../lib/staff";
import { ZALO_PERSONAL_ENABLED, ZALO_PERSONAL_OFF } from "@kp/shared/guardrails";
import type { Channel } from "@kp/shared/types";
import type { IntegrationName } from "@kp/shared/channelrules";
import {
  channelViews, createChannel, getChannel, listChannels, removeChannel, setChannelAccess, setChannelName, setChannelRouting, setChannelSend, setChannelSla,
} from "../services/channel.service";
import { routeUnassigned } from "../services/routing.service";
import { baseUrl, body, out, param, query } from "../utils/http";
import { IntegrationError, callIntegration, connectConfig } from "../services/integration.service";

// Chuyển tiếp sang integration và trả nguyên kết quả (mã lỗi, nội dung) cho giao diện
async function relay(res: Response, name: IntegrationName, method: string, path: string, json?: unknown) {
  try {
    const r = await callIntegration(name, method, path, json);
    return res.status(r.status).json(r.body);
  } catch (e) {
    const status = e instanceof IntegrationError ? e.status : 502;
    return res.status(status).json({ ok: false, error: (e as Error).message });
  }
}

export const channelRef = (c: Channel) => ({ id: c.id, kind: c.kind, externalId: c.externalId, name: c.name, meta: c.meta, off: !!c.off });
const isMeta = (c?: Channel) => c?.kind === "facebook" || c?.kind === "instagram";

export async function list(req: Request, res: Response) {
  const [channels, config] = await Promise.all([channelViews(), connectConfig(baseUrl(req))]);
  return { channels, config };
}

export async function create(req: Request, res: Response) {
  return out(res, await createChannel(body(req) as never));
}

export async function patch(req: Request, res: Response) {
  const { id, sendEnabled, name } = body<{ id?: string; sendEnabled?: boolean; name?: string }>(req);
  if (!id || (typeof sendEnabled !== "boolean" && typeof name !== "string")) return res.status(400).json({ error: "thiếu dữ liệu" });
  return out(res, typeof name === "string" ? await setChannelName(id, name) : await setChannelSend(id, sendEnabled as boolean));
}

export async function remove(req: Request, res: Response) {
  try {
    const r = await removeChannel(param(req));
    return r ? { ok: true, result: r } : res.status(404).json({ ok: false });
  } catch (e) {
    return res.status(502).json({ ok: false, error: (e as Error).message });
  }
}

export async function access(req: Request, res: Response) {
  const { access } = body<{ access?: Record<string, "send" | "view"> }>(req);
  if (!access || typeof access !== "object") return res.status(400).json({ ok: false, error: "Thiếu dữ liệu" });
  return out(res, await setChannelAccess(param(req), access, agentUids()));
}

export async function sla(req: Request, res: Response) {
  const b = body<{ sla?: unknown }>(req);
  if (!("sla" in b)) return res.status(400).json({ ok: false, error: "Thiếu dữ liệu" });
  return out(res, await setChannelSla(param(req), b.sla ?? null, agentUids()));
}

export async function routing(req: Request, res: Response) {
  const b = body<{ routing?: unknown }>(req);
  if (!("routing" in b)) return res.status(400).json({ ok: false, error: "Thiếu dữ liệu" });
  return out(res, await setChannelRouting(param(req), b.routing ?? null));
}

export async function routeNow(req: Request, res: Response) {
  return out(res, await routeUnassigned(param(req)));
}

export async function meta(req: Request, res: Response) {
  const ch = (await getChannel(param(req))) ?? undefined;
  if (!isMeta(ch)) return res.status(404).json({ ok: false, error: "Không phải kênh Meta" });
  const b = body<{ token?: string; subscribe?: boolean }>(req);
  return relay(res, "integration-fb", "POST", `/internal/channels/${encodeURIComponent(ch!.id)}/meta`, { channel: channelRef(ch!), token: b.token, subscribe: b.subscribe });
}

export async function historyGet(req: Request, res: Response) {
  const ch = (await getChannel(param(req))) ?? undefined;
  if (!isMeta(ch)) return { job: null };
  return relay(res, "integration-fb", "GET", `/internal/history/${encodeURIComponent(ch!.id)}`);
}

export async function historyStart(req: Request, res: Response) {
  const b = body<{ days?: number; hours?: number; mode?: string }>(req);
  const catchup = b.mode === "catchup";
  if (catchup) {
    if (typeof b.hours !== "number" || !Number.isFinite(b.hours) || b.hours < 1 || b.hours > 168) return res.status(400).json({ ok: false, error: "Số giờ khôi phục phải từ 1 đến 168" });
  } else if (typeof b.days !== "number" || !Number.isFinite(b.days) || b.days < 0 || b.days > 3650) return res.status(400).json({ ok: false, error: "Số ngày không hợp lệ" });
  const ch = (await getChannel(param(req))) ?? undefined;
  if (!ch || ch.off) return res.status(404).json({ ok: false, error: "Không tìm thấy kênh" });
  if (ch.kind === "zalo_personal" && !ZALO_PERSONAL_ENABLED) return res.status(403).json({ ok: false, error: ZALO_PERSONAL_OFF });
  if (!isMeta(ch)) return res.status(400).json({ ok: false, error: "Hiện chỉ tải được tin cũ của Messenger và Instagram" });
  return relay(res, "integration-fb", "POST", `/internal/history/${encodeURIComponent(ch.id)}`, { channel: channelRef(ch), days: catchup ? 0 : b.days, hours: catchup ? b.hours : undefined, mode: catchup ? "catchup" : "history" });
}

export async function historyStop(req: Request, res: Response) {
  return relay(res, "integration-fb", "DELETE", `/internal/history/${encodeURIComponent(param(req))}`);
}

export async function catchup(req: Request, res: Response) {
  const { hours } = body<{ hours?: number }>(req);
  if (typeof hours !== "number" || !Number.isFinite(hours) || hours < 1 || hours > 168) return res.status(400).json({ ok: false, error: "Số giờ khôi phục phải từ 1 đến 168" });
  const channels = (await listChannels({ kind: ["facebook", "instagram"] })).filter((c) => !c.off).map(channelRef);
  return relay(res, "integration-fb", "POST", "/internal/catchup", { hours, channels });
}

export async function health(req: Request, res: Response) {
  return relay(res, "integration-fb", "GET", "/internal/health");
}

export async function webhookStatus(req: Request, res: Response) {
  return relay(res, "integration-fb", "GET", "/internal/webhook-status");
}

export async function metaStart(req: Request, res: Response) {
  return relay(res, "integration-fb", "POST", "/internal/connect/meta/start", { rerequest: query(req).rerequest === "1" });
}

export async function metaPages(req: Request, res: Response) {
  return relay(res, "integration-fb", "GET", `/internal/connect/meta/pages?session=${encodeURIComponent(query(req).session ?? "")}`);
}

export async function metaConnectPages(req: Request, res: Response) {
  const b = body<{ session?: string; picks?: Array<{ pageId: string; instagram?: boolean }> }>(req);
  if (!b.session || !Array.isArray(b.picks) || !b.picks.length) return res.status(400).json({ ok: false, error: "Chưa chọn Page nào" });
  return relay(res, "integration-fb", "POST", "/internal/connect/meta/pages", { session: b.session, picks: b.picks });
}

export async function metaCheck(req: Request, res: Response) {
  return relay(res, "integration-fb", "GET", "/internal/connect/meta/check");
}

export async function metaConfigure(req: Request, res: Response) {
  return relay(res, "integration-fb", "POST", "/internal/connect/meta/check", {});
}

export async function zaloStart(req: Request, res: Response) {
  const ch = await getChannel(query(req).channel ?? "");
  if (!ch || ch.kind !== "zalo_oa") return res.status(404).json({ ok: false, error: "Không thấy kênh" });
  return relay(res, "integration-zalo", "POST", "/internal/connect/start", { channelId: ch.id });
}

export async function tiktokStart(req: Request, res: Response) {
  const ch = await getChannel(query(req).channel ?? "");
  if (!ch || ch.kind !== "tiktok") return res.status(404).json({ ok: false, error: "Không thấy kênh" });
  return relay(res, "integration-tiktok", "POST", "/internal/connect/start", { channelId: ch.id });
}

export async function tiktokWebhook(req: Request, res: Response) {
  return relay(res, "integration-tiktok", "POST", "/internal/webhook/subscribe", {});
}

// Zalo cá nhân (zca-js) tắt theo ràng buộc của dự án: mọi API đều từ chối
export async function zaloPersonal(req: Request, res: Response) {
  if (!ZALO_PERSONAL_ENABLED) return res.status(403).json({ ok: false, error: ZALO_PERSONAL_OFF });
  const sub = req.path.endsWith("/groups") ? "/groups" : "";
  const qs = req.originalUrl.includes("?") ? req.originalUrl.slice(req.originalUrl.indexOf("?")) : "";
  return relay(res, "integration-zalo", req.method, `/internal/zalo-personal${sub}${qs}`, req.method === "GET" ? undefined : body(req));
}
