// Mẫu trả lời nhanh và thư viện ảnh. Kiểu dữ liệu ở @kp/shared/api (dùng chung cho service, model và giao diện).
import type { QuickBlock, Template, MediaItem } from "@kp/shared/api";
export type { QuickBlock, Template, MediaItem };

// Biến chèn vào mẫu trả lời
export const VARS: [string, string][] = [["ten_khach", "Tên khách"], ["ten_nhan_vien", "Tên nhân viên"]];

export function renderTemplate(body: string, vars: { ten_khach?: string; ten_nhan_vien?: string }) {
  return body.replace(/\{(ten_khach|ten_nhan_vien)\}/g, (m, k: "ten_khach" | "ten_nhan_vien") => vars[k] ?? m);
}
