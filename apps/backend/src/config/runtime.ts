// Điểm chung phía máy chủ của backend (thay src/server.ts của 2.0): Redis, xác thực service, hàng đợi. Dữ liệu ở config/database.ts.
// Dùng chung cho tiến trình API (api.ts) và worker (worker.ts).
import type { Redis } from "ioredis";
import { redisClient, serviceAuthFromEnv } from "@kp/server-kit";
import { KpQueue, Q, queueEvents, redisConnection, type QueueName } from "@kp/queue";
import type { QueueEvents } from "bullmq";
import type { ServiceAuth } from "@kp/service-auth";

let _redis: Redis | undefined;
let _auth: ServiceAuth | undefined;
const queues = new Map<QueueName, KpQueue<QueueName>>();
const events = new Map<QueueName, QueueEvents>();

export const redis = (): Redis => (_redis ??= redisClient());

export const serviceAuth = (): ServiceAuth => (_auth ??= serviceAuthFromEnv(redis()));

export const connection = () => redisConnection();

export function queue<N extends QueueName>(name: N): KpQueue<N> {
  let q = queues.get(name);
  if (!q) queues.set(name, (q = new KpQueue(name, serviceAuth(), connection()) as KpQueue<QueueName>));
  return q as unknown as KpQueue<N>;
}

export function eventsOf(name: QueueName): QueueEvents {
  let e = events.get(name);
  if (!e) events.set(name, (e = queueEvents(name, connection())));
  return e;
}

export async function closeRuntime() {
  for (const q of queues.values()) await q.close().catch(() => undefined);
  for (const e of events.values()) await e.close().catch(() => undefined);
  await _redis?.quit().catch(() => undefined);
}

export { Q };

// Địa chỉ công khai của backend (ảnh /api/media/... gửi cho Meta, Zalo, TikTok tải về; mã nhúng khung chat web)
export const publicUrl = () => (process.env.KPCHAT_PUBLIC_URL ?? "").replace(/\/+$/, "");
// Địa chỉ giao diện (frontend) để chuyển hướng sau khi cấp quyền kênh
export const frontendUrl = () => (process.env.FRONTEND_URL ?? "http://localhost:5173").replace(/\/+$/, "");
