// Bảng của kho cũ (PgStore, mỗi bản ghi một dòng jsonb). Trước đây do Prisma tạo; giữ lại tới khi lõi nghiệp vụ chuyển hết sang model.
// IF NOT EXISTS: cơ sở dữ liệu đã có các bảng này (tạo bằng Prisma) thì bỏ qua.
import type { Migration } from "./types";

export const legacyStore: Migration = {
  name: "20261127-01-legacy-store",
  async up({ context: q }) {
    await q.sequelize.query(`
      CREATE TABLE IF NOT EXISTS kp_meta (id integer PRIMARY KEY DEFAULT 1, rev bigint NOT NULL DEFAULT 0, updated_at timestamp NOT NULL DEFAULT now());
      INSERT INTO kp_meta (id, rev) VALUES (1, 0) ON CONFLICT (id) DO NOTHING;
      CREATE TABLE IF NOT EXISTS channel (id text PRIMARY KEY, kind text NOT NULL, external_id text NOT NULL, data jsonb NOT NULL, rev bigint NOT NULL, deleted boolean NOT NULL DEFAULT false, updated_at timestamp NOT NULL DEFAULT now());
      CREATE INDEX IF NOT EXISTS channel_rev_idx ON channel (rev);
      CREATE TABLE IF NOT EXISTS contact (id text PRIMARY KEY, channel_id text NOT NULL, data jsonb NOT NULL, rev bigint NOT NULL, deleted boolean NOT NULL DEFAULT false, updated_at timestamp NOT NULL DEFAULT now());
      CREATE INDEX IF NOT EXISTS contact_rev_idx ON contact (rev);
      CREATE TABLE IF NOT EXISTS conversation (id text PRIMARY KEY, channel_id text NOT NULL, status text NOT NULL, assignee_uid text, last_message_at bigint, data jsonb NOT NULL, rev bigint NOT NULL, deleted boolean NOT NULL DEFAULT false, updated_at timestamp NOT NULL DEFAULT now());
      CREATE INDEX IF NOT EXISTS conversation_rev_idx ON conversation (rev);
      CREATE TABLE IF NOT EXISTS message (id text PRIMARY KEY, conversation_id text NOT NULL, at bigint NOT NULL, data jsonb NOT NULL, rev bigint NOT NULL, deleted boolean NOT NULL DEFAULT false, updated_at timestamp NOT NULL DEFAULT now());
      CREATE INDEX IF NOT EXISTS message_rev_idx ON message (rev);
      CREATE INDEX IF NOT EXISTS message_conversation_id_at_idx ON message (conversation_id, at);
      CREATE TABLE IF NOT EXISTS doc (key text PRIMARY KEY, data jsonb NOT NULL, rev bigint NOT NULL, deleted boolean NOT NULL DEFAULT false, updated_at timestamp NOT NULL DEFAULT now());
      CREATE INDEX IF NOT EXISTS doc_rev_idx ON doc (rev);
    `);
  },
  async down() {
    // Không xóa dữ liệu cũ khi lùi migration
  },
};
