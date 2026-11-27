// Thương hiệu: Labancorp -> Thương hiệu -> Kết nối kênh. Mỗi kênh thuộc đúng một thương hiệu; chatbot và tài liệu kiến thức mang nhãn
// thương hiệu, để chatbot của thương hiệu này không bao giờ đọc giá, chính sách của thương hiệu khác. Thương hiệu được gắn từ kênh,
// không để AI đoán. Tài liệu "Dùng chung" (SHARED) dùng được cho mọi thương hiệu; tài liệu chưa gắn nhãn không dùng được cho chatbot đã có thương hiệu.
import type { BrandKind } from "@kp/shared/brandprofile";

// kind: loại thương hiệu (quyết định bộ mục hồ sơ); profile: nội dung các mục hồ sơ (brandprofile.ts), mọi chatbot của thương hiệu dùng
export interface Brand { id: string; name: string; note?: string; website?: string; channelIds: string[]; at: number; kind?: BrandKind; profile?: Record<string, string>; profileAt?: number }
export const SHARED = "shared";
export const BRAND_LIMITS = { count: 30, name: 60, note: 300, website: 200 };

// Tài liệu có được dùng cho chatbot của thương hiệu này không. Chatbot chưa gắn thương hiệu (dữ liệu cũ) thì như trước, không lọc.
export const docAllowed = (docBrand: string | undefined, botBrand: string | undefined) => !botBrand || docBrand === SHARED || docBrand === botBrand;

export interface BrandInput { id?: unknown; name?: unknown; note?: unknown; website?: unknown; channelIds?: unknown; kind?: unknown; profile?: unknown }

