// Nối backend với các integration (integration-fb, -zalo, -tiktok).
// - Gửi tin: adapter "từ xa" cho từng loại kênh. sendMessage (send.ts của 2.0, gọi từ send.service.ts) vẫn kiểm luật như 2.0 rồi gọi adapter.send;
//   adapter đưa job vào hàng đợi kp-outbound-* và chờ integration gửi xong (job.waitUntilFinished).
// - Lấy hồ sơ khách, gỡ kênh, sức khỏe kênh, cấu hình kết nối: gọi HTTP /internal/* có token service.
import { randomUUID } from "node:crypto";
import { Q, OUTBOUND_OF, type OutboundJob, type OutboundReturn } from "@kp/queue";
import { CHANNEL_RULES, INTEGRATION_OF, type IntegrationName } from "@kp/shared/channelrules";
import type { ChannelHealth, IntegrationHealth, WebhookProbe } from "@kp/shared/health";
import type { ConnectConfig } from "@kp/shared/api";
import type { ChannelKind } from "@kp/shared/types";
import { registerAdapter, type ChannelAdapter, type SendInput, type SendResult } from "../lib/adapter";
import { setChannelRemovedHook } from "./channel.service";
import { setAlertSource } from "./alert.service";
import { eventsOf, queue, serviceAuth } from "../config/runtime";

const URL_ENV: Record<IntegrationName, string> = {
  "integration-fb": "INTEGRATION_FB_URL",
  "integration-zalo": "INTEGRATION_ZALO_URL",
  "integration-tiktok": "INTEGRATION_TIKTOK_URL",
};
// Giá trị có thể là host:port nội bộ của Render (fromService hostport) nên tự thêm http:// khi thiếu
const withScheme = (u: string) => (u && !/^https?:\/\//.test(u) ? `http://${u}` : u);
export const integrationUrl = (name: IntegrationName) => withScheme(process.env[URL_ENV[name]]?.replace(/\/+$/, "") || "");
export const integrationOf = (kind: string) => INTEGRATION_OF[kind as ChannelKind];

export class IntegrationError extends Error {
  constructor(message: string, readonly status = 502) { super(message); }
}

// Gọi /internal/* của một integration. Lỗi mạng: ném IntegrationError (502) để route trả lời rõ ràng.
export async function callIntegration<T = Record<string, unknown>>(name: IntegrationName, method: string, path: string, json?: unknown, timeoutMs = 20_000): Promise<{ status: number; body: T }> {
  const base = integrationUrl(name);
  if (!base) throw new IntegrationError(`Chưa cấu hình ${URL_ENV[name]} (địa chỉ dịch vụ ${name})`, 503);
  try {
    return await serviceAuth().call<T>(name, base, path, { method, json, timeoutMs });
  } catch (e) {
    throw new IntegrationError(`Không gọi được dịch vụ ${name}: ${(e as Error).message}`);
  }
}

// Gửi tin chờ tối đa bấy nhiêu (integration tự thử lại khi lỗi mạng). Quá hạn mà job chưa chạy thì hủy để không gửi muộn.
const SEND_WAIT_MS = () => Number(process.env.KPCHAT_SEND_WAIT_MS ?? 30_000);

async function sendViaQueue(input: SendInput): Promise<SendResult> {
  const name = integrationOf(input.channel.kind);
  if (!name) return { ok: false, error: `Không có dịch vụ gửi tin cho ${input.channel.kind}` };
  const sendId = randomUUID();
  const data: OutboundJob = {
    sendId,
    channelId: input.channel.id,
    kind: input.channel.kind,
    channelExternalId: input.channel.externalId,
    channelMeta: input.channel.meta,
    contactExternalId: input.contactExternalId,
    conversationExternalId: input.conversationExternalId,
    text: input.text,
    attachments: input.attachments,
    lastInboundAt: input.lastInboundAt,
    messageTag: input.messageTag,
    now: input.now,
  };
  const qname = OUTBOUND_OF[name];
  const job = await queue(qname).add("send", data, { jobId: sendId, attempts: 3, backoff: { type: "exponential", delay: 1000 } });
  try {
    const r = (await job.waitUntilFinished(eventsOf(qname), SEND_WAIT_MS())) as OutboundReturn;
    return { ok: r.ok, externalId: r.externalId, error: r.error, parts: r.parts };
  } catch (e) {
    const msg = (e as Error).message ?? "";
    if (/timed out|timeout/i.test(msg)) {
      // Job chưa ai nhận (dịch vụ tắt): hủy hẳn. Đang gửi dở thì để chạy tiếp (Meta sẽ gửi echo về).
      const state = await job.getState().catch(() => "unknown");
      if (state === "waiting" || state === "delayed" || state === "prioritized") {
        await job.remove().catch(() => undefined);
        return { ok: false, error: `Dịch vụ ${name} không phản hồi, tin chưa được gửi. Thử lại sau.` };
      }
      return { ok: false, error: "Kênh phản hồi chậm, tin có thể vẫn đang được gửi. Tải lại hội thoại sau ít phút trước khi gửi lại." };
    }
    // Job hỏng hẳn sau các lần thử: lý do do integration trả
    return { ok: false, error: msg.replace(/^Error:\s*/, "") || "Gửi lỗi" };
  }
}

async function fetchProfileRemote(kind: ChannelKind, ch: SendInput["channel"], contactExternalId: string) {
  const name = integrationOf(kind)!;
  const r = await callIntegration<{ name?: string; avatarUrl?: string; error?: string } | null>(name, "POST", "/internal/profile", {
    channel: { id: ch.id, kind: ch.kind, externalId: ch.externalId, meta: ch.meta },
    contactExternalId,
  });
  return r.status === 200 ? r.body : { error: (r.body as { error?: string } | null)?.error ?? `Lỗi ${r.status}` };
}

function remoteAdapter(kind: ChannelKind): ChannelAdapter {
  const rule = CHANNEL_RULES[kind];
  return {
    id: kind,
    replyWindowMs: rule.replyWindowMs,
    ...(rule.extendedWindowMs ? { extendedWindowMs: () => rule.extendedWindowMs!(process.env) } : {}),
    ...(rule.maxRepliesPerWindow ? { maxRepliesPerWindow: rule.maxRepliesPerWindow } : {}),
    verify: () => false, // webhook nhận ở integration
    parse: () => [],
    send: sendViaQueue,
    ...(kind !== "zalo_personal" ? { fetchProfile: (ch, ext) => fetchProfileRemote(kind, ch, ext) } : {}),
  };
}

const ALL: IntegrationName[] = ["integration-fb", "integration-zalo", "integration-tiktok"];

export function initIntegrations() {
  // Kênh nào có integration được cấu hình thì đăng ký adapter từ xa (Zalo cá nhân vẫn tắt theo guardrails ở integration-zalo)
  for (const [kind, name] of Object.entries(INTEGRATION_OF) as Array<[ChannelKind, IntegrationName]>) {
    if (integrationUrl(name)) registerAdapter(remoteAdapter(kind));
  }
  // Gỡ kênh: integration xóa token, ngắt phiên
  setChannelRemovedHook(async (ch) => {
    const name = integrationOf(ch.kind);
    if (!name || !integrationUrl(name)) return;
    const r = await callIntegration(name, "DELETE", `/internal/channels/${encodeURIComponent(ch.id)}`);
    if (r.status >= 400) throw new IntegrationError(`Dịch vụ ${name} không xóa được token kênh: ${(r.body as { error?: string }).error ?? r.status}`);
  });
  // Cảnh báo vận hành: hỏi sức khỏe từng integration
  setAlertSource(async () => {
    const health: Record<string, ChannelHealth> = {};
    let webhook: WebhookProbe = { configured: false };
    const down: string[] = [];
    await Promise.all(ALL.filter((n) => integrationUrl(n)).map(async (n) => {
      try {
        const r = await callIntegration<IntegrationHealth>(n, "GET", "/internal/health", undefined, 15_000);
        if (r.status !== 200) { down.push(n); return; }
        Object.assign(health, r.body.health ?? {});
        if (n === "integration-fb" && r.body.webhook) webhook = r.body.webhook;
      } catch {
        down.push(n);
      }
    }));
    return { health, webhook, down };
  });
}

// Cấu hình kết nối hiển thị ở Cài đặt > Kênh (giống connectConfig của 2.0): ghép từ các integration
export async function connectConfig(backendBase: string): Promise<ConnectConfig> {
  const out: ConnectConfig = {
    publicUrl: backendBase,
    isLocal: /^https?:\/\/(localhost|127\.|\[::1\])/.test(backendBase),
    secretKeySet: !!process.env.KPCHAT_SECRET_KEY,
    meta: { configured: false, loginReady: false, usesConfigId: false },
    zalo: { configured: false },
    tiktok: { configured: false, authUrlSet: false },
    webhooks: {} as Record<string, string>,
    redirects: {} as Record<string, string>,
    services: {} as Record<string, { url: string; up: boolean }>,
  };
  await Promise.all(ALL.map(async (n) => {
    const url = integrationUrl(n);
    out.services[n] = { url, up: false };
    if (!url) return;
    try {
      const r = await callIntegration<{ config: Record<string, unknown>; webhooks: Record<string, string>; redirects: Record<string, string> }>(n, "GET", "/internal/config", undefined, 8000);
      if (r.status !== 200) return;
      out.services[n].up = true;
      Object.assign(out.webhooks, r.body.webhooks);
      Object.assign(out.redirects, r.body.redirects);
      if (n === "integration-fb") out.meta = r.body.config as typeof out.meta;
      if (n === "integration-zalo") out.zalo = r.body.config as typeof out.zalo;
      if (n === "integration-tiktok") out.tiktok = r.body.config as typeof out.tiktok;
    } catch { /* dịch vụ tắt: hiện là chưa cấu hình */ }
  }));
  return out;
}

export { Q };
