// Cột seed của bot_scripts lưu mã kịch bản mẫu (ví dụ "sale-chao"), không phải cờ đúng/sai: đổi sang text.
import type { Migration } from "./types";

export const scriptSeed: Migration = {
  name: "20261127-05-script-seed",
  async up({ context: q }) {
    await q.sequelize.query(`ALTER TABLE bot_scripts ALTER COLUMN seed TYPE text USING NULL`);
  },
  async down({ context: q }) {
    await q.sequelize.query(`ALTER TABLE bot_scripts ALTER COLUMN seed TYPE boolean USING (seed IS NOT NULL)`);
  },
};
