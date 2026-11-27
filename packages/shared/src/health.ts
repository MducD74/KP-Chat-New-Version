// Sức khỏe kênh và webhook: integration kiểm (có token), backend dựng cảnh báo cho quản trị (alerts.ts).
export interface ChannelHealth {
  ok: boolean; // false: token hỏng (hết hạn, bị thu hồi) hoặc thiếu quyền nhắn tin: cần Kết nối lại
  error?: string;
  subscribed?: boolean; // Page đã đăng ký app nhận tin (chỉ Messenger)
  missing?: string[]; // quyền nên có mà token chưa có (không chặn nhắn tin), ví dụ pages_read_engagement
  transient?: boolean; // lỗi mạng hoặc Meta tạm lỗi: chưa kết luận được, không báo token hỏng
}

// Quyền Meta nên có: thiếu thì vẫn nhắn được nhưng mất một phần tính năng
export const WANTED_SCOPES: Record<string, string> = {
  pages_read_engagement: "lấy tên và ảnh khách, tải tin cũ",
  pages_manage_metadata: "đăng ký nhận tin cho Page",
};
export const missingNote = (m: string) => WANTED_SCOPES[m] ?? "";

export interface WebhookProbe { configured: boolean; reachable?: boolean; url?: string; detail?: string }

// Integration trả về cho backend khi dựng cảnh báo
export interface IntegrationHealth {
  health: Record<string, ChannelHealth>; // theo channelId
  webhook?: WebhookProbe;
  webhookSeen?: Record<string, number>; // lần cuối nhận webhook theo loại kênh
}
