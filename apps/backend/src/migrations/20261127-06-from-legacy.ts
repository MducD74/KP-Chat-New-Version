// Chép dữ liệu đang có trong các bảng của PgStore (channel, contact, conversation, message, doc) sang các bảng chuẩn hóa.
// Cơ sở dữ liệu mới (bảng PgStore trống) thì không làm gì. Bảng PgStore giữ nguyên để đối chiếu và lùi lại; xóa ở migration sau.
import { importLegacy, type LegacyDB } from "../seeders/legacy";
import type { Migration } from "./types";

const PARTS: Array<[keyof LegacyDB, string]> = [["channels", "channel"], ["contacts", "contact"], ["conversations", "conversation"], ["messages", "message"]];

export const fromLegacy: Migration = {
  name: "20261127-06-from-legacy",
  async up({ context: q }) {
    const [[r]] = (await q.sequelize.query("SELECT to_regclass('channel') IS NOT NULL AS has")) as [Array<{ has: boolean }>, unknown];
    if (!r?.has) return;
    const db = { channels: {}, contacts: {}, conversations: {}, messages: {} } as unknown as Record<string, unknown>;
    for (const [part, table] of PARTS) {
      const [rows] = (await q.sequelize.query(`SELECT id, data FROM ${table} WHERE NOT deleted`)) as [Array<{ id: string; data: unknown }>, unknown];
      db[part] = Object.fromEntries(rows.map((x) => [x.id, x.data]));
    }
    const [docs] = (await q.sequelize.query("SELECT key, data FROM doc WHERE NOT deleted")) as [Array<{ key: string; data: unknown }>, unknown];
    for (const d of docs) db[d.key] = d.data;
    const counts = await q.sequelize.transaction((t) => importLegacy(q, db as unknown as LegacyDB, t));
    const moved = Object.entries(counts).filter(([, n]) => n).map(([k, n]) => `${k} ${n}`).join(", ");
    if (moved) console.info(`[migration] chép từ kho cũ: ${moved}`);
  },
  async down() {
    // Không xóa: bảng PgStore vẫn còn nguyên
  },
};
