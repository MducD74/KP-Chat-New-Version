// Luật gửi tin theo loại kênh: cửa sổ trả lời, cửa sổ mở rộng, số tin tối đa mỗi cửa sổ.
// Ở 2.0 các giá trị này nằm trong adapter. Từ 3.0 backend không còn adapter (adapter ở các integration),
// nhưng vẫn phải kiểm trước khi đưa tin vào hàng đợi, nên luật được tách ra đây. Integration dùng cùng bảng này.
import type { ChannelKind } from "./types";
import { HUMAN_AGENT_WINDOW_MS, STANDARD_WINDOW_MS, humanAgentEnabled } from "./metahuman";

export interface ChannelRule {
  // Giờ cho phép trả lời sau tin cuối của khách, null nếu không giới hạn
  replyWindowMs: number | null;
  // Cửa sổ mở rộng cho nhân viên thật (Meta Human Agent), tính lúc gọi vì có công tắc cấu hình
  extendedWindowMs?: (env?: Record<string, string | undefined>) => number | null;
  // Số tin tối đa sau mỗi tin của khách
  maxRepliesPerWindow?: number;
}

const meta: ChannelRule = {
  replyWindowMs: STANDARD_WINDOW_MS,
  extendedWindowMs: (env) => (humanAgentEnabled(env) ? HUMAN_AGENT_WINDOW_MS : null),
};

export const CHANNEL_RULES: Record<ChannelKind, ChannelRule> = {
  facebook: meta,
  instagram: meta,
  zalo_oa: { replyWindowMs: 7 * 24 * 3600_000 },
  zalo_personal: { replyWindowMs: null },
  tiktok: { replyWindowMs: 48 * 3600_000, maxRepliesPerWindow: 10 },
  web: { replyWindowMs: null },
};

export const ruleOf = (kind: string): ChannelRule | undefined => CHANNEL_RULES[kind as ChannelKind];

// Integration nào phụ trách loại kênh nào (để backend chọn hàng đợi gửi tin và service nội bộ)
export type IntegrationName = "integration-fb" | "integration-zalo" | "integration-tiktok";
export const INTEGRATION_OF: Partial<Record<ChannelKind, IntegrationName>> = {
  facebook: "integration-fb",
  instagram: "integration-fb",
  zalo_oa: "integration-zalo",
  zalo_personal: "integration-zalo",
  tiktok: "integration-tiktok",
};
