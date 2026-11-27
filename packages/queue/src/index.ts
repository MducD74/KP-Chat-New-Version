// Hàng đợi BullMQ dùng chung của KP Chat: tên hàng đợi, dạng payload, ai được gửi vào hàng đợi nào,
// và hàm tạo Queue/Worker có bọc phong bì có chữ ký (xem @kp/service-auth).
import { Queue, Worker, QueueEvents, UnrecoverableError, type ConnectionOptions, type Job, type JobsOptions, type WorkerOptions } from "bullmq";
import type { ServiceAuth } from "@kp/service-auth";
import type { Attachment, ChannelKind, InboundEvent } from "@kp/shared/types";

export { UnrecoverableError, type Job };

// ---------- Tên hàng đợi ----------
export const Q = {
  inbound: "kp-inbound", // integration -> backend: tin nhận được (webhook, tải lịch sử, khôi phục tin lỡ)
  outboundFb: "kp-outbound-fb", // backend -> integration-fb
  outboundZalo: "kp-outbound-zalo", // backend -> integration-zalo
  outboundTiktok: "kp-outbound-tiktok", // backend -> integration-tiktok
  bot: "kp-bot", // backend -> backend: soạn nháp chatbot (gom tin dồn dập)
  cron: "kp-cron", // việc định kỳ của backend
} as const;
export type QueueName = (typeof Q)[keyof typeof Q];

export type OutboundQueue = typeof Q.outboundFb | typeof Q.outboundZalo | typeof Q.outboundTiktok;
export const OUTBOUND_OF: Record<"integration-fb" | "integration-zalo" | "integration-tiktok", OutboundQueue> = {
  "integration-fb": Q.outboundFb,
  "integration-zalo": Q.outboundZalo,
  "integration-tiktok": Q.outboundTiktok,
};

const INTEGRATIONS = ["integration-fb", "integration-zalo", "integration-tiktok"] as const;
// Ai được gửi vào hàng đợi nào (bên nhận kiểm khi mở phong bì)
export const PRODUCERS: Record<QueueName, readonly string[]> = {
  [Q.inbound]: [...INTEGRATIONS, "backend"],
  [Q.outboundFb]: ["backend"],
  [Q.outboundZalo]: ["backend"],
  [Q.outboundTiktok]: ["backend"],
  [Q.bot]: ["backend"],
  [Q.cron]: ["backend"],
};

// ---------- Payload ----------
// Tin nhận được. Hồ sơ khách (tên, ảnh) backend tự hỏi integration qua /internal/profile sau khi ghi tin, như 2.0.
export interface InboundJob { type: "messages"; kind: ChannelKind; events: InboundEvent[]; opts?: { history?: boolean; catchUp?: boolean } }

export interface OutboundJob {
  sendId: string;
  channelId: string;
  kind: ChannelKind;
  channelExternalId: string;
  channelMeta?: Record<string, string>;
  contactExternalId: string;
  conversationExternalId?: string;
  text?: string;
  attachments?: Attachment[]; // url là địa chỉ công khai (backend /api/media/...)
  lastInboundAt?: number;
  messageTag?: "HUMAN_AGENT";
  now?: number;
}

// Kết quả gửi tin: worker của integration trả về làm giá trị của job (job.returnvalue); backend chờ bằng waitUntilFinished
export interface SendResultJob {
  sendId: string;
  channelId: string;
  ok: boolean;
  externalId?: string;
  error?: string;
  parts?: Array<{ externalId: string; text?: string; attachment?: Attachment }>;
}

export type OutboundReturn = SendResultJob;

export interface BotJob { conversationId: string }
export type CronJob = { task: "escalations" | "alerts" | "doc-refresh" | "cleanup" };

export interface PayloadOf {
  [Q.inbound]: InboundJob;
  [Q.outboundFb]: OutboundJob;
  [Q.outboundZalo]: OutboundJob;
  [Q.outboundTiktok]: OutboundJob;
  [Q.bot]: BotJob;
  [Q.cron]: CronJob;
}

// ---------- Kết nối Redis ----------
// REDIS_URL dạng redis://:mật-khẩu@host:6379 (Render Key Value cho chuỗi này qua fromService)
export function redisConnection(url = process.env.REDIS_URL ?? "redis://localhost:6379"): ConnectionOptions {
  const u = new URL(url);
  return {
    host: u.hostname,
    port: Number(u.port || 6379),
    username: u.username ? decodeURIComponent(u.username) : undefined,
    password: u.password ? decodeURIComponent(u.password) : undefined,
    db: u.pathname.length > 1 ? Number(u.pathname.slice(1)) : undefined,
    tls: u.protocol === "rediss:" ? {} : undefined,
    maxRetriesPerRequest: null, // BullMQ yêu cầu cho Worker
  };
}

// ---------- Queue/Worker có chữ ký ----------
const DEFAULT_JOB: JobsOptions = {
  attempts: 5,
  backoff: { type: "exponential", delay: 2000 },
  removeOnComplete: { age: 24 * 3600, count: 5000 },
  removeOnFail: { age: 7 * 24 * 3600 },
};

export class KpQueue<N extends QueueName> {
  readonly queue: Queue;
  constructor(readonly name: N, private auth: ServiceAuth, connection: ConnectionOptions, defaults: JobsOptions = {}) {
    this.queue = new Queue(name, { connection, defaultJobOptions: { ...DEFAULT_JOB, ...defaults } });
  }
  add(jobName: string, data: PayloadOf[N], opts?: JobsOptions) {
    return this.queue.add(jobName, this.auth.signEnvelope(this.name, data), opts);
  }
  close() { return this.queue.close(); }
}

export type Handler<N extends QueueName> = (data: PayloadOf[N], job: Job) => Promise<unknown>;

// Worker chỉ chạy handler khi phong bì hợp lệ. Phong bì sai: job hỏng ngay, không thử lại (UnrecoverableError).
export function kpWorker<N extends QueueName>(name: N, auth: ServiceAuth, connection: ConnectionOptions, handler: Handler<N>, opts: Partial<WorkerOptions> = {}): Worker {
  return new Worker(
    name,
    async (job) => {
      let data: PayloadOf[N];
      try {
        data = auth.openEnvelope<PayloadOf[N]>(name, job.data, PRODUCERS[name]);
      } catch (e) {
        throw new UnrecoverableError(`Từ chối job ${job.id}: ${(e as Error).message}`);
      }
      return handler(data, job);
    },
    { connection, concurrency: 4, ...opts },
  );
}

export const queueEvents = (name: QueueName, connection: ConnectionOptions) => new QueueEvents(name, { connection });
