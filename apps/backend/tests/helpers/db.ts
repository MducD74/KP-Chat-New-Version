// Postgres thật cho test của service mới: schema tạm (chạy đủ migration), Sequelize trỏ vào đó, xóa sạch dữ liệu giữa các ca test.
// Mỗi tệp test chạy trong tiến trình riêng (node --test) nên đặt DATABASE_URL ở đầu tệp là đủ.
import { tempSchema } from "./pg";
import { closeDb, sequelize } from "../../src/config/database";
import { setStaff } from "../../src/lib/staff";
import { invalidateStaff } from "../../src/services/staff.service";

export type TestDb = { schema: string; reset(): Promise<void>; close(): Promise<void> };

const KEEP = new Set(["sequelize_meta", "kp_meta"]);

export async function useTestDb(): Promise<TestDb | null> {
  const env = await tempSchema();
  if (!env) return null;
  process.env.DATABASE_URL = env.url;
  const s = sequelize();
  const [rows] = await s.query(`SELECT tablename FROM pg_tables WHERE schemaname = '${env.schema}'`);
  const tables = (rows as Array<{ tablename: string }>).map((r) => r.tablename).filter((t) => !KEEP.has(t));
  return {
    schema: env.schema,
    async reset() {
      await s.query(`TRUNCATE ${tables.map((t) => `"${t}"`).join(", ")} RESTART IDENTITY CASCADE`);
      setStaff([]);
      invalidateStaff();
    },
    async close() {
      await closeDb();
      await env.drop();
    },
  };
}

export const NO_DB = "chưa có Postgres (docker compose up -d)";
