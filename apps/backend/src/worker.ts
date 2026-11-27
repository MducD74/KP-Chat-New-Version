// Tiến trình worker của backend (Render Background Worker kp-backend-worker): xử lý hàng đợi
//   kp-inbound: ghi tin nhận được, lấy hồ sơ khách, tải ảnh Meta về kho ảnh
//   kp-bot:     chatbot soạn nháp
//   kp-cron:    chuyển tiếp khách chờ lâu, cảnh báo vận hành, dọn dữ liệu đã xóa
import { onShutdown } from "@kp/server-kit";
import { startWorkers } from "./jobs";
import { closeRuntime } from "./config/runtime";
import { closeDb } from "./config/database";

export { startWorkers };

const isMain = process.argv[1] && /worker\.(ts|js)$/.test(process.argv[1]);
if (isMain) {
  const stop = startWorkers();
  onShutdown(async () => {
    await stop();
    await closeRuntime();
    await closeDb();
  });
}
