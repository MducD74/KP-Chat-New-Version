// Khung chung của một integration: Express, dữ liệu riêng (Sequelize, schema riêng), client backend, hàng đợi.
// Mỗi integration có:
//   /api/webhook/:kind     (công khai) nhận webhook của nền tảng, kiểm chữ ký, đẩy vào kp-inbound, trả 200 ngay
//   /internal/*            (chỉ backend gọi, token service) cấp quyền, hồ sơ khách, gỡ kênh, sức khỏe, cấu hình
//   worker kp-outbound-*   gửi tin backend đưa vào hàng đợi, trả kết quả làm giá trị của job
import type { Express, Request } from "express";
import type { Server } from "node:http";
import type { Redis } from "ioredis";
import type { Worker } from "bullmq";
import { closeServer, createServer, finalHandlers, handle, listen, onShutdown, portOf, protectInternal, publicBaseOf, rawQuery, redisClient, requestLog, serviceAuthFromEnv } from "@kp/server-kit";
import { KpQueue, Q, OUTBOUND_OF, kpWorker, queueEvents, redisConnection, type OutboundJob, type OutboundReturn } from "@kp/queue";
import type { QueueEvents } from "bullmq";
import type { ServiceAuth } from "@kp/service-auth";
import type { Channel, ChannelKind, InboundEvent } from "@kp/shared/types";
import { getAdapter, type SendResult } from "./adapter";
import { backendClient, type BackendClient } from "./backend";
import { sqlCtx, type IntegrationCtx } from "./ctx";
import { connect, migrateUp } from "./db";

export type IntegrationName = "integration-fb" | "integration-zalo" | "integration-tiktok";

export interface Integration {
  name: IntegrationName;
  app: Express;
  ctx: IntegrationCtx & { invalidateChannels(): void };
  backend: BackendClient;
  auth: ServiceAuth;
  redis: Redis;
  publicBase: (req?: Request) => string;
  publishInbound(kind: ChannelKind, events: InboundEvent[], opts?: { history?: boolean; catchUp?: boolean }): Promise<void>;
  // Đưa tin vào và chờ backend ghi xong (tải lịch sử cần đếm tin mới / tin đã có)
  publishInboundWait(kind: ChannelKind, events: InboundEvent[], opts?: { history?: boolean; catchUp?: boolean }, timeoutMs?: number): Promise<{ stored: number; duplicates: number }>;
  markWebhook(kind: string): Promise<void>;
  webhookSeen(): Promise<Record<string, number>>;
  startOutbound(): Worker;
  listen(defaultPort: number, onClose?: () => Promise<unknown>): Promise<void>;
}

// Kênh dựng lại từ job gửi tin (backend gửi kèm đủ thông tin, không cần hỏi lại)
export const channelOfJob = (j: OutboundJob): Channel => ({
  id: j.channelId, companyId: "default", kind: j.kind, externalId: j.channelExternalId, name: "", sendEnabled: true, ...(j.channelMeta ? { meta: j.channelMeta } : {}),
});

export function createIntegration(o: { name: IntegrationName; kinds: ChannelKind[]; dbSchema: string }): Integration {
  const redis = redisClient();
  const auth = serviceAuthFromEnv(redis);
  const backend = backendClient(auth);
  const { sequelize, schema } = connect(process.env.DATABASE_URL ?? `postgresql://kp:kp@localhost:5433/kpchat?schema=${o.dbSchema}`);
  const ctx = sqlCtx(backend, o.kinds);
  const conn = redisConnection();
  const inbound = new KpQueue(Q.inbound, auth, conn, { attempts: 10, backoff: { type: "exponential", delay: 3000 } });
  let inboundEvents: QueueEvents | undefined;
  const app = createServer({ name: o.name, bodyLimit: "5mb" });
  app.use(requestLog(o.name));
  const publicBase = (req?: Request) =>
    (process.env.PUBLIC_URL ?? "").replace(/\/+$/, "") || (req ? publicBaseOf(req) : `http://localhost:${process.env.PORT ?? ""}`);

  // Chỉ backend được gọi /internal/* của integration
  app.use(protectInternal(auth, { backend: ["* /internal/*"] }));

  const it: Integration = {
    name: o.name, app, ctx, backend, auth, redis, publicBase,
    async publishInbound(kind, events, opts) {
      if (!events.length) return;
      await inbound.add("messages", { type: "messages", kind, events, ...(opts ? { opts } : {}) });
    },
    async publishInboundWait(kind, events, opts, timeoutMs = 120_000) {
      if (!events.length) return { stored: 0, duplicates: 0 };
      inboundEvents ??= queueEvents(Q.inbound, conn);
      const job = await inbound.add("messages", { type: "messages", kind, events, ...(opts ? { opts } : {}) });
      const r = (await job.waitUntilFinished(inboundEvents, timeoutMs)) as { stored?: number; duplicates?: number } | undefined;
      return { stored: r?.stored ?? 0, duplicates: r?.duplicates ?? 0 };
    },
    async markWebhook(kind) { await redis.hset("kp:webhook:seen", kind, String(Date.now())).catch(() => undefined); },
    async webhookSeen() {
      const all = await redis.hgetall("kp:webhook:seen").catch(() => ({} as Record<string, string>));
      return Object.fromEntries(Object.entries(all).filter(([k]) => o.kinds.includes(k as ChannelKind)).map(([k, v]) => [k, Number(v)]));
    },
    startOutbound() {
      const qname = OUTBOUND_OF[o.name];
      const w = kpWorker(qname, auth, conn, async (job): Promise<OutboundReturn> => {
        const adapter = getAdapter(job.kind);
        if (!adapter) return { sendId: job.sendId, channelId: job.channelId, ok: false, error: `Chưa có adapter cho ${job.kind} (thiếu cấu hình ở ${o.name})` };
        const r: SendResult = await adapter.send({
          channel: channelOfJob(job), contactExternalId: job.contactExternalId, conversationExternalId: job.conversationExternalId,
          text: job.text, attachments: job.attachments, lastInboundAt: job.lastInboundAt, messageTag: job.messageTag, now: job.now,
        });
        return { sendId: job.sendId, channelId: job.channelId, ...r };
      }, { concurrency: Number(process.env.OUTBOUND_CONCURRENCY ?? 4) });
      w.on("failed", (job, err) => console.error(`[${qname}] job ${job?.id} lỗi: ${err.message}`));
      w.on("error", (err) => console.error(`[${qname}] ${err.message}`));
      return w;
    },
    async listen(defaultPort, onClose) {
      await migrateUp(sequelize, schema); // tạo bảng của integration nếu chưa có
      finalHandlers(app); // sau mọi route của integration: 404 và xử lý lỗi
      const server: Server = await listen(app, portOf(defaultPort));
      console.info(`[${o.name}] đang chạy ở cổng ${portOf(defaultPort)}`);
      onShutdown(async () => {
        await closeServer(server);
        await onClose?.();
        await inbound.close();
        await inboundEvents?.close();
        await sequelize.close().catch(() => undefined);
        await redis.quit().catch(() => undefined);
      });
    },
  };

  app.get("/health", handle(() => ({ ok: true, service: o.name })));

  // ---------- Webhook ----------
  app.get("/api/webhook/:kind", handle((req, res) => {
    const kind = String(req.params.kind);
    const adapter = o.kinds.includes(kind as ChannelKind) ? getAdapter(kind) : undefined;
    if (!adapter?.challenge) return res.status(404).json({ error: "kênh không hỗ trợ" });
    const body = adapter.challenge(new URLSearchParams(rawQuery(req)));
    return body === null ? res.status(403).type("text/plain").send("forbidden") : res.type("text/plain").send(body);
  }));
  app.post("/api/webhook/:kind", handle(async (req, res) => {
    const kind = String(req.params.kind) as ChannelKind;
    const adapter = o.kinds.includes(kind) ? getAdapter(kind) : undefined;
    if (!adapter) return res.status(404).json({ error: "kênh không hỗ trợ" });
    const raw = req.rawBody || (typeof req.body === "string" ? req.body : JSON.stringify(req.body ?? {}));
    const headers = new Headers(Object.entries(req.headers).flatMap(([k, v]) => (v === undefined ? [] : [[k, Array.isArray(v) ? v.join(", ") : String(v)]])) as [string, string][]);
    if (!adapter.verify(headers, raw)) {
      console.warn(`[webhook:${kind}] bỏ tin vì sai chữ ký: kiểm khóa bí mật của ứng dụng (${o.name})`);
      return res.status(401).json({ error: "sai chữ ký" });
    }
    let payload: unknown;
    try { payload = JSON.parse(raw); } catch { return res.status(400).json({ error: "JSON lỗi" }); }
    await it.markWebhook(kind);
    const events = adapter.parse(payload);
    // Đưa vào hàng đợi rồi mới trả 200: Redis lỗi thì trả 500 để nền tảng gửi lại (không mất tin)
    await it.publishInbound(kind, events);
    return { ok: true, queued: events.length };
  }));

  // ---------- Nội bộ dùng chung ----------
  // Hồ sơ khách (tên, ảnh) theo yêu cầu của backend
  app.post("/internal/profile", handle(async (req, res) => {
    const b = (req.body ?? {}) as { channel?: Channel; contactExternalId?: string };
    const adapter = b.channel ? getAdapter(b.channel.kind) : undefined;
    if (!b.channel || !b.contactExternalId || !adapter?.fetchProfile) return res.status(400).json({ error: "Kênh này không hỗ trợ lấy hồ sơ khách" });
    const p = await adapter.fetchProfile(b.channel, b.contactExternalId).catch((e) => ({ error: (e as Error).message }));
    return p ?? {};
  }));
  // Gỡ kênh: xóa token và bí mật của kênh
  app.delete("/internal/channels/:id", handle(async (req) => {
    await ctx.tokens.removeChannel(String(req.params.id));
    ctx.invalidateChannels();
    return { ok: true };
  }));

  return it;
}
