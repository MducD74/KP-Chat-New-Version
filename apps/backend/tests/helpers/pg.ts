// Postgres thật cho test: tạo một schema tạm, chạy toàn bộ migration (umzug) vào đó, xóa khi xong.
// Không kết nối được (chưa docker compose up) thì test được bỏ qua.
import { randomBytes } from "node:crypto";
import pg from "pg";
import { Sequelize } from "sequelize";
import { migrateUp } from "../../src/migrations";

const URL_ = process.env.TEST_DATABASE_URL ?? "postgresql://kp:kp@localhost:5433/kpchat";

export async function tempSchema(): Promise<{ schema: string; url: string; pool: () => pg.Pool; drop: () => Promise<void> } | null> {
  const admin = new pg.Pool({ connectionString: URL_, max: 1 });
  try {
    await admin.query("select 1");
  } catch {
    await admin.end().catch(() => undefined);
    return null;
  }
  const schema = "kp_test_" + randomBytes(4).toString("hex");
  const seq = new Sequelize(URL_, { dialect: "postgres", logging: false, dialectOptions: { options: `-c search_path=${schema}` } });
  await migrateUp(seq, schema, false);
  await seq.close();
  const pools: pg.Pool[] = [];
  return {
    schema,
    url: `${URL_}?schema=${schema}`,
    pool: () => { const p = new pg.Pool({ connectionString: URL_, max: 5, options: `-c search_path=${schema}` }); pools.push(p); return p; },
    drop: async () => {
      for (const p of pools) await p.end().catch(() => undefined);
      await admin.query(`DROP SCHEMA ${schema} CASCADE`);
      await admin.end();
    },
  };
}
