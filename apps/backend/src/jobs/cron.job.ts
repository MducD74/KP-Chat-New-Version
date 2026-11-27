// kp-cron: việc định kỳ. Lịch đặt ở jobs/index.ts (upsertJobScheduler: nhiều bản worker cùng đặt cũng chỉ một lịch).
import type { CronJob } from "@kp/queue";
import { runEscalations } from "../services/routing.service";
import { collectAlerts } from "../services/alert.service";
import { pruneAudit } from "../services/audit.service";
import { refreshStaff } from "../services/staff.service";

export const CRON_SCHEDULE: Array<{ task: CronJob["task"]; every: number; enabled?: () => boolean }> = [
  { task: "escalations", every: 60_000 }, // chuyển tiếp khách chờ quá lâu
  { task: "alerts", every: 5 * 60_000, enabled: () => process.env.KPCHAT_ALERT_MONITOR !== "0" }, // cảnh báo vận hành
  { task: "cleanup", every: 24 * 3600_000 }, // dọn nhật ký thao tác cũ (giữ AUDIT_KEEP dòng mới nhất)
];

let lastAlerts = new Set<string>();

export async function cronJob(job: CronJob) {
  await refreshStaff(); // danh sách nhân viên mới nhất cho luật chia khách, chatbot
  if (job.task === "escalations") return { moved: await runEscalations() };
  if (job.task === "alerts") {
    // Cảnh báo MỚI xuất hiện thì ghi nhật ký (không ghi token hay nội dung tin)
    const alerts = await collectAlerts(process.env, { force: true });
    const keys = new Set(alerts.map((a) => a.key));
    for (const a of alerts) if (!lastAlerts.has(a.key)) console.warn(`[canh-bao] ${a.level === "error" ? "LỖI" : "CHÚ Ý"}: ${a.text}`);
    for (const k of lastAlerts) if (!keys.has(k)) console.info(`[canh-bao] đã hết: ${k}`);
    lastAlerts = keys;
    return { alerts: alerts.length };
  }
  if (job.task === "cleanup") return { pruned: await pruneAudit() };
  return null;
}
