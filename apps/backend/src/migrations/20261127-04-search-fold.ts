// Tìm khách không phân biệt dấu bằng SQL: tên khách bỏ dấu (name_fold). Giá trị do hook của model Contact giữ (models/Conversation.ts);
// các dòng đã có thì điền ở lần đầu backend ghi lại, hoặc bằng script chép dữ liệu.
import type { Migration } from "./types";

export const searchFold: Migration = {
  name: "20261127-04-search-fold",
  async up({ context: q }) {
    await q.sequelize.query(`ALTER TABLE contacts ADD COLUMN IF NOT EXISTS name_fold text NOT NULL DEFAULT ''`);
    try {
      const [[ext]] = (await q.sequelize.query("SELECT extnamespace::regnamespace::text AS ns FROM pg_extension WHERE extname = 'pg_trgm'")) as [Array<{ ns: string }>, unknown];
      if (ext) await q.sequelize.query(`CREATE INDEX IF NOT EXISTS contacts_name_fold_trgm ON contacts USING gin (name_fold ${ext.ns}.gin_trgm_ops)`);
    } catch (e) {
      console.warn(`[migration] không tạo được chỉ mục trigram cho tên khách: ${(e as Error).message}`);
    }
  },
  async down({ context: q }) {
    await q.sequelize.query("ALTER TABLE contacts DROP COLUMN IF EXISTS name_fold");
  },
};
