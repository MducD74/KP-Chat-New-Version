// Danh sách migration theo thứ tự. Liệt kê tĩnh (không quét thư mục) để bản build (tsup) đóng gói được.
// Thêm migration mới: tạo tệp YYYYMMDD-NN-ten.ts rồi thêm vào cuối danh sách.
import { SequelizeStorage, Umzug } from "umzug";
import type { Sequelize } from "sequelize";
import type { Migration } from "./types";
import { legacyStore } from "./20261127-01-legacy-store";
import { schema } from "./20261127-02-schema";
import { staffFromLegacy } from "./20261127-03-staff-from-legacy";
import { searchFold } from "./20261127-04-search-fold";
import { scriptSeed } from "./20261127-05-script-seed";
import { fromLegacy } from "./20261127-06-from-legacy";

export const MIGRATIONS: Migration[] = [legacyStore, schema, staffFromLegacy, searchFold, scriptSeed, fromLegacy];

export function migrator(sequelize: Sequelize, schemaName: string, log = true) {
  return new Umzug({
    migrations: MIGRATIONS,
    context: sequelize.getQueryInterface(),
    storage: new SequelizeStorage({ sequelize, tableName: "sequelize_meta", schema: schemaName }),
    logger: log ? console : undefined,
  });
}

// Tạo schema (nếu chưa có) rồi chạy các migration còn thiếu
export async function migrateUp(sequelize: Sequelize, schemaName: string, log = true) {
  await sequelize.query(`CREATE SCHEMA IF NOT EXISTS "${schemaName}"`);
  return migrator(sequelize, schemaName, log).up();
}
