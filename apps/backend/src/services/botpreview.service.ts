// Xem thử chatbot trên trang cấu hình (dùng luật của lib/botpreview.ts): trò chuyện thử với cấu hình ĐANG SỬA, chưa cần lưu.
// Chỉ gọi mô hình và trả chữ về cho quản trị: KHÔNG tạo hội thoại, KHÔNG ghi nháp, KHÔNG gửi tin cho ai. Lời nhắc dựng từ bảng như chatbot thật.
import { previewChat as preview, type PreviewData, type PreviewInput, type PreviewOut } from "../lib/botpreview";
import type { ModelProvider } from "../lib/botmodel";
import { Channel } from "../models";
import { botList, buildSystem, listDocs } from "./chatbot.service";
import { listBrands } from "./brand.service";
import { toChannel } from "./mappers";

export { cleanMessages, PREVIEW_LIMITS, resetPreviewBudget } from "../lib/botpreview";

// Phần dữ liệu luật xem thử cần đọc: kênh, tài liệu, chatbot đã lưu, thương hiệu
async function previewDb(): Promise<PreviewData> {
  const [channels, docs, bots, brands] = await Promise.all([Channel.findAll(), listDocs(), botList(), listBrands()]);
  return { channels: Object.fromEntries(channels.map((c) => [c.id, toChannel(c)])), docs, bots: Object.fromEntries(bots.map((b) => [b.id, b])), brands };
}

export async function previewChat(input: PreviewInput, opts: { provider?: ModelProvider | null; now?: number } = {}): Promise<PreviewOut> {
  return preview(await previewDb(), input, { ...opts, system: (bot, ch) => buildSystem(bot, ch, "Khách thử", { now: opts.now }) });
}
