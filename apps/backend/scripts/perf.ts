// Đo hiệu năng trên dữ liệu lớn (schema tạm, xóa khi xong): 50.000 hội thoại, 500.000 tin, 5 kênh, 3 nhân viên.
//   npm run perf -w @kp/backend           (cần Postgres docker; tùy chọn PERF_CONVS=50000 PERF_MSGS=10)
// In thời gian (trung vị 5 lần) của: danh sách hộp thư (quản trị, nhân viên, có lọc), tìm kiếm, đếm chưa đọc, tổng quan, thống kê.
// Mục tiêu: GET /api/inbox dưới 300ms.
import { tempSchema } from "../tests/helpers/pg";

const CONVS = Number(process.env.PERF_CONVS ?? 50_000);
const PER = Number(process.env.PERF_MSGS ?? 10);
const env = await tempSchema();
if (!env) { console.error("Chưa có Postgres (docker compose up -d)"); process.exit(1); }
process.env.DATABASE_URL = env.url;
const { sequelize, closeDb } = await import("../src/config/database");
const { refreshStaff } = await import("../src/services/staff.service");
const inbox = await import("../src/services/inbox.service");
const stats = await import("../src/services/stats.service");
const s = sequelize();
const NOW = Date.now();

// Câu mẫu và bản bỏ dấu (chữ thường) tương ứng, để tìm kiếm không dấu có dữ liệu thật
const TEXTS: Array<[string, string]> = [
  ["Cho em hỏi giỏ quà Tết giá bao nhiêu ạ", "cho em hoi gio qua tet gia bao nhieu a"],
  ["Dạ giỏ quà bên em từ 399.000đ ạ", "da gio qua ben em tu 399.000d a"],
  ["Giao Hải Châu mất bao lâu vậy shop", "giao hai chau mat bao lau vay shop"],
  ["Mình muốn đặt 5 hộp trái cây cắt sẵn", "minh muon dat 5 hop trai cay cat san"],
  ["Shop còn xoài cát Hòa Lộc không", "shop con xoai cat hoa loc khong"],
  ["Dạ còn ạ, chị lấy mấy ký", "da con a, chi lay may ky"],
  ["Cảm ơn shop nhiều nha", "cam on shop nhieu nha"],
  ["Cho mình xin số tài khoản", "cho minh xin so tai khoan"],
];
const arr = (i: 0 | 1) => `ARRAY[${TEXTS.map((t) => `'${t[i].replace(/'/g, "''")}'`).join(",")}]`;

const t0 = Date.now();
await s.query(`
  INSERT INTO staff (uid, email, name, role, active, password_hash, at) VALUES
    ('admin','admin@perf','Quản trị','admin',true,'x',1), ('lan','lan@perf','Lan','agent',true,'x',2), ('hai','hai@perf','Hải','agent',true,'x',3);
  INSERT INTO channels (id, kind, external_id, name, send_enabled)
    SELECT 'pc' || g, CASE WHEN g = 5 THEN 'instagram' ELSE 'facebook' END, 'P' || g, 'Fanpage ' || g, true FROM generate_series(1, 5) g;
  INSERT INTO channel_members (channel_id, uid, level)
    SELECT 'pc' || g, u, 'send' FROM generate_series(1, 3) g, unnest(ARRAY['lan','hai']) u;
  INSERT INTO contacts (id, company_id, channel_id, external_id, name, phone, name_fold)
    SELECT 'pc' || (1 + i % 5) || ':u' || i, 'co', 'pc' || (1 + i % 5), 'u' || i, 'Khách Nguyễn ' || i,
      CASE WHEN i % 7 = 0 THEN '0905' || lpad(i::text, 6, '0') END, 'khach nguyen ' || i
    FROM generate_series(1, ${CONVS}) i;
  INSERT INTO conversations (id, company_id, channel_id, contact_id, status, assignee_uid, labels, last_inbound_at, last_message_at)
    SELECT 'pc' || (1 + i % 5) || ':conv:u' || i, 'co', 'pc' || (1 + i % 5), 'pc' || (1 + i % 5) || ':u' || i,
      (ARRAY['open','open','pending','resolved','resolved'])[1 + i % 5],
      (ARRAY[NULL,'lan','hai',NULL,'lan'])[1 + i % 5],
      CASE WHEN i % 11 = 0 THEN ARRAY['VIP'] WHEN i % 13 = 0 THEN ARRAY['Hộp quà'] ELSE '{}' END,
      ${NOW} - i * 60000::bigint, ${NOW} - i * 60000::bigint
    FROM generate_series(1, ${CONVS}) i;
`);
await s.query(`
  INSERT INTO messages (id, company_id, conversation_id, external_id, direction, text, attachments, at, text_fold)
    SELECT 'pc' || (1 + i % 5) || ':m' || i || '-' || k, 'co', 'pc' || (1 + i % 5) || ':conv:u' || i, 'm' || i || '-' || k,
      CASE WHEN k % 2 = 0 THEN 'in' ELSE 'out' END, (${arr(0)})[1 + (i + k) % ${TEXTS.length}], '[]',
      ${NOW} - i * 60000::bigint - (${PER} - k) * 1000, (${arr(1)})[1 + (i + k) % ${TEXTS.length}]
    FROM generate_series(1, ${CONVS}) i, generate_series(0, ${PER - 1}) k;
  INSERT INTO conversation_reads (conversation_id, uid, read_at)
    SELECT id, 'lan', ${NOW} FROM conversations WHERE assignee_uid = 'lan' AND random() < 0.5;
  ANALYZE;
`);
await refreshStaff(true);
console.log(`Dựng dữ liệu: ${CONVS.toLocaleString("vi-VN")} hội thoại, ${(CONVS * PER).toLocaleString("vi-VN")} tin trong ${((Date.now() - t0) / 1000).toFixed(1)} giây`);

const ADMIN = { uid: "admin", name: "Quản trị", role: "admin" as const };
const LAN = { uid: "lan", name: "Lan", role: "agent" as const };
async function time(name: string, fn: () => Promise<unknown>, goal?: number) {
  await fn(); // làm nóng
  const ms: number[] = [];
  for (let i = 0; i < 5; i++) { const a = performance.now(); await fn(); ms.push(performance.now() - a); }
  const med = ms.sort((x, y) => x - y)[2];
  console.log(`${goal && med > goal ? "CHẬM " : "     "}${name.padEnd(48)} ${med.toFixed(0).padStart(6)} ms${goal ? `  (mục tiêu < ${goal})` : ""}`);
  return med;
}
try {
  await time("hộp thư: quản trị, tất cả", () => inbox.listConversations({ actor: ADMIN, status: "all" }), 300);
  await time("hộp thư: quản trị, đang mở", () => inbox.listConversations({ actor: ADMIN, status: "active" }), 300);
  await time("hộp thư: nhân viên (quyền theo kênh)", () => inbox.listConversations({ actor: LAN, status: "active" }), 300);
  await time("hộp thư: lọc một kênh, của tôi", () => inbox.listConversations({ actor: LAN, status: "active", channelId: "pc1", assignee: "me" }), 300);
  await time("hộp thư: tìm 'gio qua tet'", () => inbox.listConversations({ actor: ADMIN, status: "all", q: "gio qua tet" }), 300);
  await time("tìm kiếm: theo tên 'nguyen 4242'", () => inbox.searchConversations(ADMIN, "nguyen 4242"));
  await time("tìm kiếm: theo số điện thoại '000777'", () => inbox.searchConversations(ADMIN, "000777"));
  await time("tìm kiếm: nội dung hiếm 'hoa loc'", () => inbox.searchConversations(LAN, "hoa loc"));
  await time("đếm chưa đọc (nhân viên)", () => inbox.unreadCount(LAN));
  await time("tổng quan", () => stats.overview(NOW));
  await time("thống kê 7 ngày (quản trị)", () => stats.statistics(ADMIN, { from: NOW - 7 * 86400_000, to: NOW }, NOW));
} finally {
  await closeDb();
  await env.drop();
}
