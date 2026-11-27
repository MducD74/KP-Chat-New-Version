// Nối integration với backend thật ngay trong test (không qua mạng, không qua hàng đợi): tin tải về đi thẳng vào ingest.service,
// tạo và báo tình trạng kênh gọi thẳng channel.service, trên Postgres thật (schema tạm, như test của backend).
// Kho riêng của integration (token, phiên đăng nhập) để trong bộ nhớ qua kvCtx; danh sách kênh kvCtx đọc từ backend như khi chạy thật.
import type { BackendClient, Store } from "@kp/integration-kit";
import type { InboundEvent } from "@kp/shared/types";
import { NO_DB, useTestDb } from "../../backend/tests/helpers/db";

export { NO_DB };

export async function useBackend() {
  const db = await useTestDb();
  if (!db) return null;
  const { ingest } = await import("../../backend/src/services/ingest.service");
  const ch = await import("../../backend/src/services/channel.service");
  const { loadConversation } = await import("../../backend/src/services/conversation.service");
  const { listConversations } = await import("../../backend/src/services/inbox.service");
  const models = await import("../../backend/src/models");
  const { toMessage, toContact } = await import("../../backend/src/services/mappers");
  const factories = await import("../../backend/tests/helpers/factories");

  let secrets: Record<string, string> = {};
  const store: Store = {
    async load() { return { channels: await ch.channelMap(), contacts: {}, conversations: {}, messages: {}, secrets: structuredClone(secrets) }; },
    async save(d) { secrets = d.secrets ?? {}; }, // kênh do backend giữ: chỉ lưu phần của integration
  };
  const backend: BackendClient = {
    async upsertChannel(input) { return ch.upsertChannel(input); },
    async reportConn(id, conn) { await ch.setChannelConn(id, conn, conn.externalId); },
    async listChannels() { return ch.listChannels(); },
    async getChannel(id) { return ch.getChannel(id); },
  };
  const sink = async (kind: string, events: InboundEvent[], opts: { history?: boolean; catchUp?: boolean }) => {
    const r = await ingest(kind, events, opts);
    return { stored: r.stored, duplicates: r.duplicates };
  };
  return {
    db, store, backend, sink, models, factories, ingest, listConversations,
    async reset() { await db.reset(); secrets = {}; },
    channel: (id: string) => ch.getChannel(id),
    channels: () => ch.listChannels(),
    conversation: (id: string) => loadConversation(id),
    contact: async (id: string) => { const c = await models.Contact.findByPk(id); return c ? toContact(c) : null; },
    messages: async () => (await models.Message.findAll({ order: [["at", "ASC"], ["id", "ASC"]] })).map(toMessage),
    secrets: () => secrets,
  };
}
export type Backend = NonNullable<Awaited<ReturnType<typeof useBackend>>>;
