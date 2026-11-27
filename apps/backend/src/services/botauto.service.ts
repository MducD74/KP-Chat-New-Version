// Nối chatbot vào luồng nhận tin (chuyển từ botauto.ts của 2.0): khách nhắn thì chờ gom tin rồi cho chatbot soạn nháp.
// Ràng buộc dự án: chatbot không tự gửi (BOT_AUTO_SEND = false), nên ở đây chỉ còn đường soạn nháp; đường tự gửi của 2.0 không chuyển sang.
// File này không import send hay ingest để gửi tin; chỉ đăng ký nghe tin mới (onInbound).
import { BOT_AUTO_SEND } from "@kp/shared/guardrails";
import type { DraftResult } from "../lib/chatbot";
import { onInbound } from "./ingest.service";
import { generateDraft } from "./chatbot.service";
import { maybeAutoRefreshDocs } from "./botsource.service";

type Fail = { ok: false; reason: string };

// Soạn nháp cho tin khách mới nhất (các chế độ nháp, gợi ý tham khảo). Không bao giờ gửi cho khách.
export async function runBot(convId: string, opts: { now?: number; regenerate?: boolean } = {}): Promise<DraftResult | Fail> {
  const now = opts.now ?? Date.now();
  await maybeAutoRefreshDocs(now); // tài liệu bật Tự làm mới và đã cũ thì lấy lại trước khi soạn
  const r = await generateDraft(convId, opts);
  void BOT_AUTO_SEND; // hằng số luôn false: không có nhánh tự gửi
  return r;
}

// ---------- Nối vào luồng nhận tin ----------
const delayMs = () => { const n = Number(process.env.KPCHAT_BOT_DELAY_MS); return Number.isFinite(n) && n >= 0 && process.env.KPCHAT_BOT_DELAY_MS !== undefined ? n : 6000; };
export const botDelayMs = delayMs;

// Worker của backend đặt bộ hẹn giờ bằng hàng đợi kp-bot (gom tin bằng deduplication của BullMQ, bền khi khởi động lại).
// Không đặt (test, chạy một tiến trình) thì dùng setTimeout.
type BotScheduler = (convId: string, delayMs: number) => void;
let scheduler: BotScheduler | null = null;
export const setBotScheduler = (fn: BotScheduler | null) => void (scheduler = fn);
const timers = new Map<string, ReturnType<typeof setTimeout>>();

// Khách thường nhắn vài tin liền: chờ một lúc rồi soạn cho cả cụm. Tin mới tới thì đặt lại giờ chờ.
export function scheduleBot(convId: string) {
  if (scheduler) return scheduler(convId, delayMs());
  clearTimeout(timers.get(convId));
  const t = setTimeout(() => {
    timers.delete(convId);
    void runBot(convId).catch(() => undefined);
  }, delayMs());
  t.unref?.();
  timers.set(convId, t);
}

export function initChatbot() {
  onInbound("chatbot", (convIds) => { for (const id of convIds) scheduleBot(id); });
}
