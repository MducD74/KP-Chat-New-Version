// Đường dẫn công khai của backend (không cần đăng nhập). Giữ đúng danh sách của 2.0 (src/gate.ts), bỏ webhook
// (webhook nay ở các integration) và thêm các API đăng nhập.
// - Khung chat trên web: khách không có tài khoản, đã có phiên ký HMAC riêng (lib/webchat.ts)
// - Ảnh: đường dẫn là mã ngẫu nhiên 128 bit, Meta/Zalo/TikTok tải ảnh từ đây
const PUBLIC = [
  /^\/api\/web\/(widget\.js|session|messages|send|upload)$/,
  /^\/api\/media\/[0-9a-f]{32}\.(jpg|png|webp)$/,
  /^\/api\/health$/,
  /^\/api\/auth\/(login|refresh|logout)$/,
];

export const isPublicPath = (pathname: string) => PUBLIC.some((r) => r.test(pathname));
