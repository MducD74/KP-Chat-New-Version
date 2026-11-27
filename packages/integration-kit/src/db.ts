// Kết nối Postgres của một integration (Sequelize, schema riêng) và migration của nó.
import pg from "pg";
import { Op, Sequelize, type QueryInterface } from "sequelize";
import { SequelizeStorage, Umzug, type RunnableMigration } from "umzug";
import { initModels } from "./models";

pg.types.setTypeParser(20, (v) => (v === null ? null : Number(v)));

export function dbTarget(url: string): { url: string; schema: string; ssl: boolean } {
  const u = new URL(url);
  const schema = (u.searchParams.get("schema") ?? process.env.DB_SCHEMA ?? "public").replace(/[^a-z0-9_]/gi, "");
  u.searchParams.delete("schema");
  const ssl = u.searchParams.get("sslmode");
  return { url: u.toString(), schema, ssl: !!ssl && ssl !== "disable" };
}

export function connect(url: string): { sequelize: Sequelize; schema: string } {
  const t = dbTarget(url);
  const sequelize = new Sequelize(t.url, {
    dialect: "postgres",
    logging: process.env.SQL_LOG === "1" ? console.info : false,
    pool: { max: Number(process.env.PG_POOL_MAX ?? 5) },
    dialectOptions: { options: `-c search_path=${t.schema}`, ...(t.ssl ? { ssl: { require: true, rejectUnauthorized: false } } : {}) },
    define: { underscored: true, timestamps: false, freezeTableName: true },
  });
  initModels(sequelize);
  return { sequelize, schema: t.schema };
}

type Migration = RunnableMigration<QueryInterface>;

const MIGRATIONS: Migration[] = [
  {
    name: "20261127-01-tables",
    async up({ context: q }) {
      await q.sequelize.query(`
        CREATE TABLE IF NOT EXISTS channel_tokens (
          channel_id text NOT NULL, type text NOT NULL CHECK (type IN ('static','rotating','zalo_session')), value text NOT NULL,
          access_expires_at bigint, refresh_expires_at bigint, updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (channel_id, type));
        CREATE TABLE IF NOT EXISTS oauth_states (state text PRIMARY KEY, value text NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
        CREATE TABLE IF NOT EXISTS meta_pick_sessions (id text PRIMARY KEY, value text NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
      `);
    },
    async down({ context: q }) {
      for (const t of ["meta_pick_sessions", "oauth_states", "channel_tokens"]) await q.dropTable(t);
    },
  },
  {
    // Bảng kv cũ (một cột khóa, một cột giá trị) chép sang bảng mới theo tiền tố khóa. Giá trị vẫn là chuỗi đã mã hóa, không đổi khóa.
    name: "20261127-02-from-kv",
    async up({ context: q }) {
      const [[r]] = (await q.sequelize.query("SELECT to_regclass('kv') IS NOT NULL AS has")) as [Array<{ has: boolean }>, unknown];
      if (!r?.has) return;
      await q.sequelize.query(`
        INSERT INTO channel_tokens (channel_id, type, value, updated_at)
          SELECT substr(key, 8), 'static', value, updated_at FROM kv WHERE key LIKE 'static:%' ON CONFLICT DO NOTHING;
        INSERT INTO channel_tokens (channel_id, type, value, updated_at)
          SELECT substr(key, 8), 'zalo_session', value, updated_at FROM kv WHERE key LIKE 'zalo-p:%' ON CONFLICT DO NOTHING;
        INSERT INTO channel_tokens (channel_id, type, value, updated_at)
          SELECT key, 'rotating', value, updated_at FROM kv WHERE position(':' IN key) = 0 ON CONFLICT DO NOTHING;
        INSERT INTO oauth_states (state, value, created_at)
          SELECT substr(key, 13), value, updated_at FROM kv WHERE key LIKE 'oauth-state:%' ON CONFLICT DO NOTHING;
        INSERT INTO meta_pick_sessions (id, value, created_at)
          SELECT substr(key, 11), value, updated_at FROM kv WHERE key LIKE 'meta-pick:%' ON CONFLICT DO NOTHING;
      `);
    },
    async down() { /* bảng kv cũ còn nguyên */ },
  },
];

export async function migrateUp(sequelize: Sequelize, schema: string) {
  await sequelize.query(`CREATE SCHEMA IF NOT EXISTS "${schema}"`);
  return new Umzug({
    migrations: MIGRATIONS,
    context: sequelize.getQueryInterface(),
    storage: new SequelizeStorage({ sequelize, tableName: "sequelize_meta", schema }),
    logger: undefined,
  }).up();
}

export { Op };
