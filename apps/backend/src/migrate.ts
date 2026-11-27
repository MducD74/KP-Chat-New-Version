// Chạy migration của backend:
//   npm run db:migrate -w @kp/backend           chạy các migration còn thiếu
//   npm run db:migrate -w @kp/backend -- down   lùi migration gần nhất
//   npm run db:migrate -w @kp/backend -- status xem đã chạy / còn thiếu
// Trên Render: preDeployCommand chạy bản build `node apps/backend/dist/migrate.js`.
import { closeDb, dbSchema, sequelize } from "./config/database";
import { migrateUp, migrator } from "./migrations";

const cmd = process.argv[2] ?? "up";
const s = sequelize();
try {
  if (cmd === "up") {
    const done = await migrateUp(s, dbSchema());
    console.info(done.length ? `Đã chạy ${done.length} migration` : "Không có migration mới");
  } else if (cmd === "down") {
    const undone = await migrator(s, dbSchema()).down();
    console.info(`Đã lùi: ${undone.map((m) => m.name).join(", ") || "không có"}`);
  } else if (cmd === "status") {
    const m = migrator(s, dbSchema(), false);
    console.info("Đã chạy:", (await m.executed()).map((x) => x.name));
    console.info("Còn thiếu:", (await m.pending()).map((x) => x.name));
  } else {
    console.error("Lệnh không hợp lệ: up | down | status");
    process.exitCode = 1;
  }
} catch (e) {
  console.error(`Migration lỗi: ${(e as Error).message}`);
  process.exitCode = 1;
} finally {
  await closeDb();
}
