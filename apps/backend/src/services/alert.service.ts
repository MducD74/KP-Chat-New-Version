// Cảnh báo vận hành cho quản trị (yêu cầu 2.5 và 6.2): token kênh hết hạn hoặc bị thu hồi, Page chưa đăng ký nhận tin,
// webhook không truy cập được từ Internet, integration không trả lời. Chuyển từ alerts.ts của 2.0; danh sách kênh đọc từ bảng channels.
// Token nằm ở integration nên sức khỏe kênh và kiểm webhook do integration làm; backend hỏi qua nguồn cảnh báo
// (setAlertSource, đặt ở integration.service.ts). Kết quả lưu đệm vài phút để nhiều người mở trang cùng lúc không gọi Meta liên tục.
import { missingNote, type ChannelHealth, type WebhookProbe } from "@kp/shared/health";
import { Channel } from "../models";

export interface AlertSourceResult { health: Record<string, ChannelHealth>; webhook: WebhookProbe; down?: string[] /* integration không trả lời */ }
type AlertSource = () => Promise<AlertSourceResult>;
let source: AlertSource = async () => ({ health: {}, webhook: { configured: false } });
export const setAlertSource = (fn: AlertSource) => void (source = fn);
export const alertSource = () => source;

export interface OpsAlert { level: "error" | "warn"; key: string; text: string; channelId?: string }

export const ALERT_TTL_MS = 5 * 60_000;
export const BACKUP_STALE_MS = 36 * 3600_000; // quá lâu không có bản sao lưu mới thì cảnh báo

export function buildAlerts(input: { channels: Array<{ id: string; name: string; kind: string; off?: boolean | null }>; health: Record<string, ChannelHealth>; webhook: WebhookProbe; backup?: { lastAt?: number; error?: string; enabled: boolean }; ephemeral?: boolean; down?: string[]; now?: number }): OpsAlert[] {
  const out: OpsAlert[] = [];
  for (const name of input.down ?? []) out.push({ level: "error", key: `down:${name}`, text: `Dịch vụ ${name} không trả lời: tin của các kênh do dịch vụ này phụ trách có thể không gửi và nhận được. Xem trạng thái dịch vụ trên Render.` });
  // Máy chủ không có ổ đĩa bền (Render gói Free): nhắc thường trực để không ai bất ngờ khi mất dữ liệu
  if (input.ephemeral) out.push({ level: "warn", key: "ephemeral", text: "Bản chạy thử trên máy chủ không có ổ đĩa bền: mỗi lần deploy hoặc máy chủ khởi động lại, MỌI dữ liệu (kênh đã nối, hội thoại, ảnh, chatbot, tài liệu) bị xoá và phải nối lại Page. Không dùng cho khách thật." });
  const b = input.backup;
  if (b?.enabled) {
    if (b.error) out.push({ level: "error", key: "backup", text: `Sao lưu hằng ngày bị lỗi: ${b.error}. Xem nhật ký máy chủ dòng [sao-luu].` });
    else if ((input.now ?? Date.now()) - (b.lastAt ?? 0) > BACKUP_STALE_MS) out.push({ level: "warn", key: "backup", text: b.lastAt ? "Hơn 36 giờ chưa có bản sao lưu mới." : "Chưa có bản sao lưu nào (bản đầu tạo sau 3 giờ sáng, hoặc chạy npm run backup)." });
  }
  const { webhook } = input;
  if (webhook.configured && webhook.reachable === false) {
    out.push({ level: "error", key: "webhook", text: `Webhook không truy cập được từ Internet (${webhook.detail ?? "lỗi"}): tin khách mới sẽ không về KP Chat. Kiểm tra máy chủ và tên miền; khi đã chạy lại, dùng "Khôi phục tin lỡ" ở Cài đặt > Kênh.` });
  }
  for (const c of input.channels) {
    if (c.off) continue;
    const h = input.health[c.id];
    if (!h) continue;
    if (!h.ok) out.push({ level: "error", key: `token:${c.id}`, channelId: c.id, text: `Kênh "${c.name}": ${h.error ?? "token không dùng được"}. Vào Cài đặt > Kênh, bấm "Kết nối lại" (đăng nhập Facebook bằng tài khoản quản trị Page).` });
    else if (h.missing?.length) out.push({ level: "warn", key: `scope:${c.id}`, channelId: c.id, text: `Kênh "${c.name}" thiếu quyền ${h.missing.map((m) => `${m} (${missingNote(m)})`).join(", ")}. Vẫn nhắn tin được. Thêm quyền vào cấu hình Facebook Login for Business, rồi Cài đặt > Kênh > "Kết nối lại" và chấp nhận đủ quyền.` });
    if (h.ok && h.subscribed === false) out.push({ level: "warn", key: `sub:${c.id}`, channelId: c.id, text: `Page "${c.name}" chưa đăng ký nhận tin về KP Chat: tin mới sẽ không về. Vào Cài đặt > Kênh > chi tiết Page, bước "Đăng ký nhận tin".` });
  }
  return out;
}

let cache: { at: number; alerts: OpsAlert[]; running?: Promise<OpsAlert[]> } | null = null;
export const resetAlertCache = () => void (cache = null);

export async function collectAlerts(env: Record<string, string | undefined> = process.env, opts: { force?: boolean; now?: number } = {}): Promise<OpsAlert[]> {
  const now = opts.now ?? Date.now();
  const c = cache;
  if (!opts.force && c && now - c.at < ALERT_TTL_MS) return c.alerts;
  if (c?.running) return c.running;
  const running = (async () => {
    const [src, channels] = await Promise.all([
      source().catch((): AlertSourceResult => ({ health: {}, webhook: { configured: false } })),
      Channel.findAll({ attributes: ["id", "name", "kind", "off"] }),
    ]);
    return buildAlerts({ channels: channels.map((ch) => ch.get({ plain: true })), health: src.health, webhook: src.webhook, down: src.down, ephemeral: env.KPCHAT_EPHEMERAL === "1" });
  })();
  cache = { at: c?.at ?? 0, alerts: c?.alerts ?? [], running };
  try {
    const alerts = await running;
    cache = { at: now, alerts };
    return alerts;
  } catch {
    cache = { at: c?.at ?? 0, alerts: c?.alerts ?? [] };
    return c?.alerts ?? [];
  }
}
