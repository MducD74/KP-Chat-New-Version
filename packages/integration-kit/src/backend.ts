// Gọi API nội bộ của backend (có token service): tạo/nối lại kênh, báo tình trạng kết nối, xem kênh.
import type { ServiceAuth } from "@kp/service-auth";
import type { Channel, ChannelKind, ConnStatus } from "@kp/shared/types";

export interface ConnReport { status: ConnStatus; note?: string; accessExpiresAt?: number; refreshExpiresAt?: number; externalId?: string }

export interface BackendClient {
  upsertChannel(input: { kind: ChannelKind; externalId: string; name: string; meta?: Record<string, string>; conn?: ConnReport }): Promise<{ channel: Channel; created: boolean; revived?: boolean }>;
  reportConn(channelId: string, conn: ConnReport): Promise<void>;
  listChannels(kinds?: string[]): Promise<Channel[]>;
  getChannel(id: string): Promise<Channel | null>;
}

export function backendClient(auth: ServiceAuth, raw = process.env.BACKEND_URL ?? "http://localhost:4000"): BackendClient {
  // host:port nội bộ của Render (fromService hostport) không có http://
  const baseUrl = /^https?:\/\//.test(raw) ? raw : `http://${raw}`;
  const call = async <T>(method: string, path: string, json?: unknown): Promise<T> => {
    const r = await auth.call<T & { ok?: boolean; error?: string }>("backend", baseUrl, path, { method, json });
    if (r.status >= 400) throw new Error(`Backend trả lỗi ${r.status}: ${r.body?.error ?? ""}`);
    return r.body;
  };
  return {
    async upsertChannel(input) {
      const b = await call<{ channel: Channel; created: boolean; revived?: boolean }>("POST", "/internal/channels/upsert", input);
      return { channel: b.channel, created: b.created, revived: b.revived };
    },
    async reportConn(channelId, conn) {
      await call("POST", `/internal/channels/${encodeURIComponent(channelId)}/conn`, conn);
    },
    async listChannels(kinds = []) {
      const b = await call<{ channels: Channel[] }>("GET", `/internal/channels${kinds.length ? `?kinds=${kinds.join(",")}` : ""}`);
      return b.channels;
    },
    async getChannel(id) {
      try { return (await call<{ channel: Channel }>("GET", `/internal/channels/${encodeURIComponent(id)}`)).channel; } catch { return null; }
    },
  };
}
