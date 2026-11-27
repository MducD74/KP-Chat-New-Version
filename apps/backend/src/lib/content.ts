// Kiểu dữ liệu của mẫu trả lời nhanh và thư viện ảnh (dùng chung cho service, model và giao diện).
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

// Biến chèn vào mẫu trả lời
export const VARS: [string, string][] = [["ten_khach", "Tên khách"], ["ten_nhan_vien", "Tên nhân viên"]];

export function renderTemplate(body: string, vars: { ten_khach?: string; ten_nhan_vien?: string }) {
  return body.replace(/\{(ten_khach|ten_nhan_vien)\}/g, (m, k: "ten_khach" | "ten_nhan_vien") => vars[k] ?? m);
}
