// Lược đồ chuẩn hóa của backend 3.0 (Sequelize). Khóa chính giữ dạng chuỗi như 2.0; thời điểm lưu bigint mili giây.
import type { Migration } from "./types";

const TABLES = [
  "channels", "channel_members", "staff", "sessions", "contacts", "conversations", "conversation_reads", "conversation_tasks",
  "conversation_logs", "messages", "templates", "library_folders", "media_items", "channel_groups", "settings", "audit_logs",
  "bots", "bot_drafts", "knowledge_docs", "bot_scripts", "brands", "eval_sets", "eval_runs",
];

export const schema: Migration = {
  name: "20261127-02-schema",
  async up({ context: q }) {
    const sql = (s: string) => q.sequelize.query(s);
    await sql(`
      CREATE TABLE channels (
        id text PRIMARY KEY, company_id text NOT NULL DEFAULT 'default', kind text NOT NULL, external_id text NOT NULL DEFAULT '',
        name text NOT NULL, send_enabled boolean NOT NULL DEFAULT false, off boolean NOT NULL DEFAULT false,
        meta jsonb, sla jsonb, routing jsonb, conn jsonb);
      CREATE INDEX channels_kind_external_id ON channels (kind, external_id);

      CREATE TABLE channel_members (
        channel_id text NOT NULL REFERENCES channels(id) ON DELETE CASCADE, uid text NOT NULL, level text NOT NULL CHECK (level IN ('send','view')),
        PRIMARY KEY (channel_id, uid));
      CREATE INDEX channel_members_uid ON channel_members (uid);

      CREATE TABLE staff (
        uid text PRIMARY KEY, email text NOT NULL UNIQUE, name text NOT NULL, role text NOT NULL CHECK (role IN ('admin','agent')),
        active boolean NOT NULL DEFAULT true, password_hash text NOT NULL, failed_count integer NOT NULL DEFAULT 0, locked_until timestamptz,
        away boolean NOT NULL DEFAULT false, seen_at bigint, at bigint NOT NULL);

      CREATE TABLE sessions (
        id text PRIMARY KEY, uid text NOT NULL REFERENCES staff(uid) ON DELETE CASCADE, token_hash text NOT NULL UNIQUE, family text NOT NULL,
        expires_at timestamptz NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), rotated_at timestamptz, revoked_at timestamptz, user_agent varchar(300));
      CREATE INDEX sessions_uid ON sessions (uid);
      CREATE INDEX sessions_family ON sessions (family);

      CREATE TABLE contacts (
        id text PRIMARY KEY, company_id text NOT NULL, channel_id text NOT NULL, external_id text NOT NULL, name text NOT NULL,
        phone text, address text, area text, avatar_url text, lang text, profile_at bigint,
        UNIQUE (channel_id, external_id));
      CREATE INDEX contacts_phone ON contacts (phone) WHERE phone IS NOT NULL;

      CREATE TABLE conversations (
        id text PRIMARY KEY, company_id text NOT NULL, channel_id text NOT NULL, contact_id text NOT NULL REFERENCES contacts(id),
        external_id text, brand_id text, status text NOT NULL, assignee_uid text, auto_assigned boolean, last_assignee_uid text,
        assigned_at bigint, labels text[] NOT NULL DEFAULT '{}', stage text, stage_at bigint, lost_reason text,
        last_inbound_at bigint, last_inbound_history boolean, last_message_at bigint, escalated_for bigint, typing_at bigint,
        bot_ctl jsonb, bot_sel jsonb);
      CREATE INDEX conversations_status_last ON conversations (status, last_message_at DESC);
      CREATE INDEX conversations_channel_status ON conversations (channel_id, status);
      CREATE INDEX conversations_assignee ON conversations (assignee_uid) WHERE assignee_uid IS NOT NULL;
      CREATE INDEX conversations_labels ON conversations USING gin (labels);

      CREATE TABLE conversation_reads (
        conversation_id text NOT NULL REFERENCES conversations(id) ON DELETE CASCADE, uid text NOT NULL, read_at bigint NOT NULL,
        PRIMARY KEY (conversation_id, uid));

      CREATE TABLE conversation_tasks (
        id text PRIMARY KEY, conversation_id text NOT NULL REFERENCES conversations(id) ON DELETE CASCADE, text varchar(500) NOT NULL,
        due text, time text, priority text, owner text, note varchar(500), done boolean, by text NOT NULL, at bigint NOT NULL);
      CREATE INDEX conversation_tasks_conv ON conversation_tasks (conversation_id, at);

      CREATE TABLE conversation_logs (
        id serial PRIMARY KEY, conversation_id text NOT NULL REFERENCES conversations(id) ON DELETE CASCADE, at bigint NOT NULL, by text, text text NOT NULL);
      CREATE INDEX conversation_logs_conv ON conversation_logs (conversation_id, at);

      CREATE TABLE messages (
        id text PRIMARY KEY, company_id text NOT NULL, conversation_id text NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        external_id text NOT NULL, direction text NOT NULL CHECK (direction IN ('in','out')), text text NOT NULL DEFAULT '',
        attachments jsonb NOT NULL DEFAULT '[]', at bigint NOT NULL, sender_uid text, internal boolean, history boolean, bot boolean,
        text_fold text NOT NULL DEFAULT '');
      CREATE INDEX messages_conv_at ON messages (conversation_id, at);

      CREATE TABLE templates (id text PRIMARY KEY, key text NOT NULL, blocks jsonb NOT NULL, "order" integer NOT NULL);
      CREATE TABLE library_folders (name text PRIMARY KEY, "order" integer NOT NULL);
      CREATE TABLE media_items (id text PRIMARY KEY, file text NOT NULL, name text NOT NULL, folder text, fav boolean, size integer NOT NULL, at bigint NOT NULL);
      CREATE TABLE channel_groups (id text NOT NULL, uid text NOT NULL, name text NOT NULL, channel_ids text[] NOT NULL, "order" integer NOT NULL, PRIMARY KEY (uid, id));
      CREATE TABLE settings (key text PRIMARY KEY, value jsonb NOT NULL);

      CREATE TABLE audit_logs (id serial PRIMARY KEY, at bigint NOT NULL, uid text NOT NULL, who text NOT NULL, action text NOT NULL, target text);
      CREATE INDEX audit_logs_at ON audit_logs (at DESC);
      CREATE INDEX audit_logs_uid_action ON audit_logs (uid, action, at DESC);

      CREATE TABLE bots (
        id text PRIMARY KEY, name text NOT NULL, description text, brand_id text, type text NOT NULL, channel_ids text[] NOT NULL,
        stages text[], mode text NOT NULL, tone text NOT NULL, instructions text NOT NULL, advice_inline boolean, doc_ids text[] NOT NULL,
        use_templates boolean NOT NULL, model text NOT NULL, handoff_msg text, intro text NOT NULL, at bigint NOT NULL);

      CREATE TABLE bot_drafts (
        id text PRIMARY KEY, bot_id text, conversation_id text NOT NULL REFERENCES conversations(id) ON DELETE CASCADE, channel_id text NOT NULL,
        for_inbound_at bigint NOT NULL, kind text NOT NULL, text text NOT NULL, note text, unsure text, reason text, status text NOT NULL,
        asked boolean, shadow boolean NOT NULL, model text, usage jsonb, at bigint NOT NULL, decided_at bigint, decided_by text);
      CREATE INDEX bot_drafts_conv ON bot_drafts (conversation_id, at DESC);
      CREATE INDEX bot_drafts_at ON bot_drafts (at DESC);
      CREATE INDEX bot_drafts_bot ON bot_drafts (bot_id, at DESC);

      CREATE TABLE knowledge_docs (
        id text PRIMARY KEY, title text NOT NULL, body text NOT NULL, at bigint NOT NULL, source jsonb, category text,
        channel_ids text[], brand_id text, "order" integer NOT NULL);
      CREATE TABLE bot_scripts (
        id text PRIMARY KEY, lib text NOT NULL, title text NOT NULL, "when" text NOT NULL, body text NOT NULL, at bigint NOT NULL,
        seed boolean, bot_id text, "from" text, "order" integer NOT NULL);
      CREATE TABLE brands (
        id text PRIMARY KEY, name text NOT NULL, note text, website text, channel_ids text[] NOT NULL, kind text, profile jsonb,
        profile_at bigint, at bigint NOT NULL, "order" integer NOT NULL);
      CREATE TABLE eval_sets (id text PRIMARY KEY, name text NOT NULL, bot_id text NOT NULL, items jsonb NOT NULL, at bigint NOT NULL, "order" integer NOT NULL);
      CREATE TABLE eval_runs (
        id text PRIMARY KEY, set_id text NOT NULL, set_name text NOT NULL, bot_id text NOT NULL, bot_name text NOT NULL, model text NOT NULL,
        at bigint NOT NULL, judge boolean NOT NULL, status text NOT NULL, total integer NOT NULL, results jsonb NOT NULL, error text,
        finished_at bigint, usage jsonb NOT NULL);
    `);
    // Tìm kiếm không dấu trong nội dung tin: chỉ mục trigram (cần extension pg_trgm; không tạo được thì vẫn chạy, chỉ chậm hơn)
    try {
      // extension cài một lần cho cả database, có thể nằm ở schema khác: ghi rõ schema của lớp toán tử
      await sql("CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA public");
      const [[ext]] = (await q.sequelize.query("SELECT extnamespace::regnamespace::text AS ns FROM pg_extension WHERE extname = 'pg_trgm'")) as [Array<{ ns: string }>, unknown];
      await sql(`CREATE INDEX messages_text_fold_trgm ON messages USING gin (text_fold ${ext.ns}.gin_trgm_ops)`);
    } catch (e) {
      console.warn(`[migration] không tạo được chỉ mục trigram cho tìm kiếm: ${(e as Error).message}`);
    }
  },
  async down({ context: q }) {
    for (const t of [...TABLES].reverse()) await q.dropTable(t, { cascade: true });
  },
};
