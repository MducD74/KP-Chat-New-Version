// Khởi động các worker BullMQ của backend và đặt lịch việc định kỳ.
import { kpWorker, Q } from "@kp/queue";
import type { Worker } from "bullmq";
import { bootstrap } from "../config/bootstrap";
import { connection, queue, serviceAuth } from "../config/runtime";
import { inboundJob } from "./inbound.job";
import { botJob } from "./bot.job";
import { CRON_SCHEDULE, cronJob } from "./cron.job";

export function startWorkers(): () => Promise<void> {
  bootstrap();
  const auth = serviceAuth();
  const conn = connection();
  const workers: Worker[] = [
    // Một luồng ghi tin để giữ đúng thứ tự tin của khách
    kpWorker(Q.inbound, auth, conn, inboundJob, { concurrency: Number(process.env.INBOUND_CONCURRENCY ?? 1) }),
    kpWorker(Q.bot, auth, conn, botJob, { concurrency: 2 }),
    kpWorker(Q.cron, auth, conn, cronJob, { concurrency: 1 }),
  ];
  for (const w of workers) {
    w.on("failed", (job, err) => console.error(`[${w.name}] job ${job?.id} lỗi: ${err.message}`));
    w.on("error", (err) => console.error(`[${w.name}] ${err.message}`));
  }
  const cronQ = queue(Q.cron);
  void Promise.all(CRON_SCHEDULE.filter((c) => c.enabled?.() ?? true).map((c) =>
    cronQ.queue.upsertJobScheduler(c.task, { every: c.every }, { name: c.task, data: auth.signEnvelope(Q.cron, { task: c.task }), opts: { removeOnComplete: { count: 50 }, removeOnFail: { count: 50 } } }),
  )).catch((e) => console.error("[cron] không đặt được lịch:", (e as Error).message));
  console.info("[worker] đang chạy: kp-inbound, kp-bot, kp-cron");
  return async () => { await Promise.all(workers.map((w) => w.close())); };
}
