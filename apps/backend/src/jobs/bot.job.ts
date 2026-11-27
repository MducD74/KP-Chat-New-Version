// kp-bot: chatbot soạn nháp cho hội thoại (sau khi đã gom các tin khách nhắn dồn). Không bao giờ tự gửi cho khách (guardrails).
import type { BotJob } from "@kp/queue";
import { runBot } from "../services/botauto.service";
import { refreshStaff } from "../services/staff.service";

export async function botJob(job: BotJob) {
  await refreshStaff(); // danh sách nhân viên mới nhất cho luật chia khách, chatbot
  const r = await runBot(job.conversationId);
  return r.ok ? { ok: true, draft: r.draft.id } : { ok: false, reason: (r as { reason?: string }).reason };
}
