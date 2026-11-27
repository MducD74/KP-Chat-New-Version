// Kết nối Postgres của backend: Sequelize cho mọi model (src/models) và migration (src/migrations).
// search_path đặt theo schema của backend (?schema=... trong DATABASE_URL, hoặc DB_SCHEMA trên Render).
import pg from "pg";
import { Sequelize } from "sequelize";
import { initModels } from "../models";

export const DEFAULT_DB_URL = "postgresql://kp:kp@localhost:5433/kpchat?schema=backend";

// BIGINT (thời điểm mili giây) đọc ra số thay vì chuỗi; giá trị nhỏ hơn 2^53 nên không mất chính xác
pg.types.setTypeParser(20, (v) => (v === null ? null : Number(v)));

// Tách ?schema=... khỏi chuỗi kết nối (pg không hiểu tham số này)
export function dbTarget(url = process.env.DATABASE_URL ?? DEFAULT_DB_URL): { url: string; schema: string; ssl: boolean } {
  const u = new URL(url);
  const schema = (u.searchParams.get("schema") ?? process.env.DB_SCHEMA ?? "public").replace(/[^a-z0-9_]/gi, "");
  u.searchParams.delete("schema");
  const ssl = u.searchParams.get("sslmode");
  return { url: u.toString(), schema, ssl: !!ssl && ssl !== "disable" };
}

let seq: Sequelize | undefined;

export function sequelize(): Sequelize {
  if (!seq) {
    const t = dbTarget();
    seq = new Sequelize(t.url, {
      dialect: "postgres",
      logging: process.env.SQL_LOG === "1" ? console.info : false,
      pool: { max: Number(process.env.PG_POOL_MAX ?? 10) },
      dialectOptions: { options: `-c search_path=${t.schema}`, ...(t.ssl ? { ssl: { require: true, rejectUnauthorized: false } } : {}) },
      define: { underscored: true, timestamps: false, freezeTableName: true },
    });
    initModels(seq);
  }
  return seq;
}

export const dbSchema = () => dbTarget().schema;

export async function closeDb() {
  await seq?.close().catch(() => undefined);
  seq = undefined;
}
