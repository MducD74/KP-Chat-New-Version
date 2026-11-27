// Kiểu dữ liệu API trả về cho giao diện (/api/...). Backend và integration trả đúng các dạng này; giao diện đọc qua @/core/*.
// Chỉ có kiểu, không có mã chạy, nên giao diện không phải đọc vào thư mục của backend.
import type { BotState } from "./botfilter";
import type { BrandKind } from "./brandprofile";
import type { BotMode, ChannelKind, ConvStatus, RoutingCfg, SlaCfg } from "./types";

// ---------- Nhân viên ----------
export type Role = "admin" | "agent";
export interface Actor { uid: string; name: string; role: Role }

// ---------- Hộp thư ----------
export type SlaState = "ok" | "soon" | "breach";
export interface NeedHuman { reason: string; since: number; overdue: boolean; auto: boolean }
export type BotHandling = { id: string; name: string; mode: "auto" | "draft"; withStaff: boolean; state: "handling" | "suggesting" | "paused" };
export interface ConvListItem {
  id: string;
  channel: { id: string; name: string; kind: ChannelKind };
  contactName: string;
  contactAvatar?: string;
  lastText: string;
  lastDirection?: "in" | "out";
  lastMessageAt: number;
  status: ConvStatus;
  assigneeUid?: string;
  labels: string[];
  unread: boolean;
  waitingSince?: number;
  sla?: { state: SlaState; limitMin: number };
  stage?: string;
  bot?: BotHandling;
  botState: BotState;
  hasPhone?: boolean;
  needHuman?: NeedHuman;
  snippet?: string;
}

// ---------- Kênh ----------
export interface ChannelView {
  id: string;
  kind: ChannelKind;
  name: string;
  externalId: string;
  pageId?: string;
  sendEnabled: boolean;
  off: boolean;
  access: Record<string, "send" | "view">;
  sla?: SlaCfg;
  routing?: RoutingCfg;
  people: Record<string, { open: number; online: boolean; away: boolean }>;
  unassigned: number;
  status: "pending" | "connected" | "expired" | "no_token";
  note?: string;
  accessExpiresAt?: number;
  refreshExpiresAt?: number;
}
// Cấu hình kết nối ở Cài đặt > Kênh, ghép từ các integration (backend services/integration.service.ts)
export interface ConnectConfig {
  publicUrl: string;
  isLocal: boolean;
  secretKeySet: boolean;
  meta: { configured: boolean; loginReady: boolean; usesConfigId: boolean };
  zalo: { configured: boolean };
  tiktok: { configured: boolean; authUrlSet: boolean };
  webhooks: Record<string, string>;
  redirects: Record<string, string>;
  services: Record<string, { url: string; up: boolean }>;
}
// Tiến độ tải tin cũ của Page (integration-fb)
export interface HistoryJob {
  channelId: string;
  days: number; // 0 = toàn bộ
  status: "running" | "done" | "error" | "stopped";
  startedAt: number;
  finishedAt?: number;
  mode?: "history" | "catchup"; // catchup: khôi phục tin lỡ, ghi như tin mới
  hours?: number; // cửa sổ thời gian của catchup
  conversations: number; // đã duyệt
  stored: number; // tin mới ghi
  duplicates: number; // tin đã có
  error?: string;
}

// ---------- Tổng quan, thống kê, cảnh báo ----------
export interface Overview {
  totals: { open: number; unassigned: number; waiting: number; slaBreach: number; slaSoon: number; slaAny: boolean; unreadAll: number; resolvedToday: number };
  channels: Array<{ id: string; name: string; kind: ChannelKind; status: ChannelView["status"]; sendEnabled: boolean; sla: boolean; open: number; unassigned: number; waiting: number; refreshExpiresAt?: number }>;
  staff: Array<{ uid: string; open: number; waiting: number }>;
  attention: Array<{ id: string; contactName: string; channelName: string; kind: ChannelKind; waitMin: number; assigneeUid?: string; lastText: string; sla?: { state: SlaState; limitMin: number } }>;
  alerts: Array<{ level: "bad" | "warn"; text: string; channelId?: string }>;
  // Chatbot: chỉ hiện khi bot đã từng trả lời hoặc đang có hội thoại chờ người
  bot: { used: boolean; repliesToday: number; need: number; needLate: number };
}
export interface SlaRow { configured: boolean; rate: number | null; avgFrtMin: number | null; answered: number; within: number; breached: number; missed: number; avgLaterMin: number | null }
export interface Statistics {
  range: { from: number; to: number };
  scope: "all" | "self"; // nhân viên chỉ thấy số của mình
  cards: { conversations: number; open: number; unanswered: number; unassigned: number; done: number; withPhone: number; slaRate: number | null; avgFrtMin: number | null; missed: number; avgClaimMin: number | null; slaAny: boolean };
  byChannel: Array<{ id: string; name: string; kind: ChannelKind; conversations: number; open: number; unanswered: number; done: number; unassigned: number; sla: SlaRow }>;
  byStaff: Array<{ uid: string; conversations: number; open: number; unanswered: number; done: number; sla: SlaRow; avgClaimMin: number | null }>;
  slaDetail: Array<{ uid: string; channelId: string; channelName: string; limitMin: number; hours: boolean; sla: SlaRow }>;
  cross: Array<{ channelName: string; counts: Record<string, number> }>;
  byLabel: Array<[string, number]>;
  byDay: Array<[string, number]>; // số tin khách theo ngày (giờ Việt Nam)
}
export interface OpsAlert { level: "error" | "warn"; key: string; text: string; channelId?: string }

// ---------- Mẫu trả lời, thư viện ảnh ----------
// Mẫu trả lời nhanh (như KP Chat 1.1): ký tự tắt, mỗi mẫu gồm nhiều nội dung gửi lần lượt, mỗi nội dung có chữ và ảnh.
export interface QuickBlock { text: string; images: string[] } // images: mã ảnh trong thư viện
export interface Template {
  id: string;
  key: string; // ký tự tắt: gõ /key để chèn
  blocks: QuickBlock[];
  order: number;
}
export interface MediaItem {
  id: string; // mã ảnh (= tên tệp không đuôi)
  file: string; // tên tệp trong data/media
  name: string;
  folder?: string; // tên thư mục, trống = chưa phân thư mục
  fav?: boolean;
  size: number;
  at: number;
}

// ---------- Chatbot, thương hiệu, kịch bản ----------
// Nguồn của tài liệu: text (nhập tay), file (tải lên), web (link trang), drive (link Google Drive/Docs/Sheets chia sẻ công khai),
// product (dành chỗ: sản phẩm lấy từ hệ thống KP, chưa làm). Với file, web, drive thì body là bản chép chữ lấy lúc nhập (làm mới được với web, drive).
export type DocSourceType = "text" | "file" | "web" | "drive" | "product";
// auto: tự lấy lại nội dung từ link khi bản chép cũ hơn AUTO_REFRESH_HOURS (web, drive). checkedAt: lần kiểm tra gần nhất. issue: lý do lần tự làm mới gần nhất không đổi được nội dung.
export interface DocSource { type: DocSourceType; url?: string; fileName?: string; at: number; truncated?: boolean; ref?: string; auto?: boolean; checkedAt?: number; issue?: string }
// category: loại nội dung (xem DOC_CATEGORIES). channelIds: tài liệu gợi ý cho các kênh này (trống = mọi kênh), để chọn tài liệu cho chatbot nhanh hơn.
// brandId: thương hiệu của tài liệu ("shared" = Dùng chung; trống = chưa gắn, không dùng được cho chatbot đã có thương hiệu)
export interface KnowledgeDoc { id: string; title: string; body: string; at: number; source?: DocSource; category?: string; channelIds?: string[]; brandId?: string }
// Loại chatbot. new: tư vấn khách mới (hội thoại bắt đầu trong NEW_CUSTOMER_DAYS ngày gần đây). care: chăm sóc khách cũ (khách quay lại, sau mua).
export type BotType = "new" | "care";
export interface BotCfg {
  id: string;
  name: string;
  description?: string; // mô tả ngắn để quản trị nhớ chatbot này làm gì
  brandId?: string; // thương hiệu (brands.ts): chỉ dùng kênh và tài liệu của thương hiệu này hoặc tài liệu Dùng chung; khóa sau khi gắn
  type: BotType;
  channelIds: string[]; // gắn vào các kênh này (một kênh chỉ có một chatbot mỗi loại)
  stages?: string[]; // giai đoạn CRM của khách mà chatbot này phụ trách (khóa trong convmeta.ts); không khai thì theo loại (DEFAULT_BOT_STAGES)
  mode: BotMode; // off = tạm tắt
  tone: string; // giọng điệu
  instructions: string; // nhiệm vụ và quy tắc (ô Nhiệm vụ)
  adviceInline?: boolean; // hướng dẫn tư vấn có sẵn đã chép vào ô Nhiệm vụ: không thêm bản ẩn theo loại chatbot nữa
  docIds: string[]; // nguồn dữ liệu: các tài liệu trong kho kiến thức được dùng
  useTemplates: boolean; // dùng thư viện Mẫu trả lời làm nguồn
  model: string;
  handoffMsg?: string; // câu bot tự gửi cho khách khi chuyển người ở chế độ Tự trả lời (trống = không gửi gì, chỉ gắn nhãn cho nhân viên)
  intro: string; // câu tự giới thiệu là trợ lý tự động ở tin đầu bot tự gửi (trống = không thêm)
  at: number;
}
// kind: loại thương hiệu (quyết định bộ mục hồ sơ); profile: nội dung các mục hồ sơ (brandprofile.ts), mọi chatbot của thương hiệu dùng
export interface Brand { id: string; name: string; note?: string; website?: string; channelIds: string[]; at: number; kind?: BrandKind; profile?: Record<string, string>; profileAt?: number }
export type ScriptLib = "sale" | "care";
// seed: mã của kịch bản mẫu có sẵn (để biết kịch bản nào do hệ thống nạp). Người dùng sửa hoặc xóa đều được.
// botId: kịch bản riêng của chatbot này (trống = kho mẫu). from: mã kịch bản mẫu đã sao ra bản riêng.
export interface Script { id: string; lib: ScriptLib; title: string; when: string; body: string; at: number; seed?: string; botId?: string; from?: string }

// ---------- Hồ sơ khách từ hệ thống ngoài (cột phải) ----------
export interface HostProfile {
  linked: { crm: boolean; pos: boolean }; // đã nối KP CRM và POS chưa (để giao diện báo đúng lý do khi trống)
  lead?: { id: string; stage: string; stageName: string; core: string; nextAction?: string; nextDue?: string; href?: string };
  custStatus?: string; // trạng thái chăm sóc khách ở KP CRM
  kov?: { id: string; code: string; name: string; href?: string }; // khách KiotViet khớp theo số điện thoại
  buys?: { invoices: { code: string; at: string; total: number }[]; mix: { name: string; pct: number }[] };
}
