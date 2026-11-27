// kp-inbound: ghi tin nhận được (webhook, tải lịch sử, khôi phục tin lỡ), rồi lấy hồ sơ khách và tải ảnh Meta về kho ảnh.
import type { InboundJob } from "@kp/queue";
import { ingest } from "../services/ingest.service";
import { enrichProfiles, localizeMedia } from "../services/profile.service";
import { refreshStaff } from "../services/staff.service";

export async function inboundJob(job: InboundJob) {
  await refreshStaff(); // danh sách nhân viên mới nhất cho luật chia khách, chatbot
  const { needProfile, newMedia, ...result } = await ingest(job.kind, job.events, job.opts ?? {});
  if (result.unknownChannel) console.warn(`[inbound:${job.kind}] ${result.unknownChannel} tin không khớp kênh nào đang nối (mã nhận: ${[...new Set(job.events.map((e) => e.channelExternalId))].join(", ")})`);
  // Lấy tên và ảnh khách, tải ảnh Meta về kho ảnh: lỗi không làm hỏng việc nhận tin (tin đã ghi)
  if (needProfile.length) await enrichProfiles(job.kind, needProfile).catch((e) => console.warn(`[inbound:${job.kind}] lấy hồ sơ lỗi: ${(e as Error).message}`));
  if (newMedia.length && (job.kind === "facebook" || job.kind === "instagram")) await localizeMedia(newMedia).catch(() => undefined);
  return result;
}
