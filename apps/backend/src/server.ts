// Tiến trình API của backend (Render web service kp-backend-api). Cổng mặc định 4000.
import { closeServer, listen, onShutdown, portOf } from "@kp/server-kit";
import { createApp } from "./app";
import { closeRuntime } from "./config/runtime";
import { closeDb } from "./config/database";

const app = createApp();
// Gói Render Free không có Background Worker: RUN_WORKER_IN_API=1 chạy worker chung tiến trình
const stopWorker = process.env.RUN_WORKER_IN_API === "1" ? (await import("./worker")).startWorkers() : null;
const server = await listen(app, portOf(4000));
console.info(`[backend] đang chạy ở cổng ${portOf(4000)}`);
onShutdown(async () => {
  await closeServer(server);
  await stopWorker?.();
  await closeRuntime();
  await closeDb();
});
