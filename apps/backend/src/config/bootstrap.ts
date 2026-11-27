// Khởi động phần nghiệp vụ, dùng chung cho tiến trình API và worker.
import { registerAdapter } from "../lib/adapter";
import { webAdapter } from "../adapters/web";
import { initChatbot, setBotScheduler } from "../services/botauto.service";
import { initIntegrations } from "../services/integration.service";
import { Q, queue } from "./runtime";
import { sequelize } from "./database";

let booted = false;
export function bootstrap() {
  if (booted) return;
  booted = true;
  sequelize(); // khởi tạo kết nối và khai báo model
  registerAdapter(webAdapter); // khung chat web: tin nhân viên ghi vào bảng, khách tự tải về
  initIntegrations(); // kênh có integration: gửi qua hàng đợi, lấy hồ sơ qua /internal
  // Chatbot soạn nháp khi có tin khách mới. Khách nhắn dồn dập thì gom: mỗi tin mới đặt lại giờ chờ (debounce của BullMQ),
  // nên chỉ một job cho mỗi hội thoại, và job còn nguyên khi tiến trình khởi động lại.
  setBotScheduler((convId, delay) => {
    void queue(Q.bot)
      .add("draft", { conversationId: convId }, { delay, deduplication: { id: convId, ttl: Math.max(delay, 1), extend: true, replace: true }, attempts: 2 })
      .catch((e) => console.error("[chatbot] không đặt được lịch soạn nháp:", (e as Error).message));
  });
  initChatbot();
}
