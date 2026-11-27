// Tạo tài khoản nhân viên từ dòng lệnh (dùng để tạo quản trị đầu tiên khi chưa ai đăng nhập được):
//   npm run staff:create -w @kp/backend -- --email admin@congty.vn --name "Quản trị" --role admin
// Mật khẩu: --password ... hoặc biến môi trường STAFF_PASSWORD (khuyên dùng, không lưu vào lịch sử lệnh).
import { createStaff } from "../src/services/auth.service";
import { closeDb, sequelize } from "../src/config/database";

sequelize();

const arg = (k: string) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : undefined; };
const password = arg("password") ?? process.env.STAFF_PASSWORD;
if (!arg("email") || !password) {
  console.error('Cần --email và mật khẩu (--password hoặc STAFF_PASSWORD). Ví dụ: npm run staff:create -w @kp/backend -- --email a@b.vn --name "Quản trị" --role admin');
  process.exit(1);
}
const r = await createStaff({ email: arg("email"), name: arg("name") ?? arg("email")!.split("@")[0], role: arg("role") ?? "agent", uid: arg("uid"), password });
if (!r.ok) { console.error(`Không tạo được: ${r.error}`); process.exitCode = 1; }
else console.log(`Đã tạo ${r.staff.role === "admin" ? "quản trị" : "nhân viên"} ${r.staff.name} <${r.staff.email}> (mã ${r.staff.uid})`);
await closeDb();
process.exit();
