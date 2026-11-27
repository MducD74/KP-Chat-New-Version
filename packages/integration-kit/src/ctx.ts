// Dữ liệu của một integration, qua các repository có kiểu rõ ràng:
//   tokens: token kênh (Meta: token Page tĩnh; Zalo OA, TikTok: cặp token có hạn)
//   oauth:  trạng thái OAuth một lần dùng
//   picks:  phiên chọn Page sau khi đăng nhập Facebook
//   channels(): kênh thuộc integration này (bản sao chỉ đọc, hỏi từ backend)
// Chạy thật: sqlCtx (model Sequelize). Test: kvCtx (đọc/ghi db.secrets của kho trong bộ nhớ, cùng định dạng khóa như 2.0).
import { Op } from "sequelize";
import { decryptJson, encryptJson } from "@kp/crypto";
import type { Channel, ChannelKind } from "@kp/shared/types";
import type { BackendClient } from "./backend";
import { ChannelToken, MetaPickSession, OAuthStateRow } from "./models";
import { mutate, type Store } from "./store";

export interface ChannelTokens {
  accessToken: string;
  refreshToken: string;
  accessExpiresAt: number; // ms epoch
  refreshExpiresAt: number; // ms epoch
}

export interface TokenRepo {
  getStatic(channelId: string): Promise<string | null>;
  saveStatic(channelId: string, token: string): Promise<void>;
  getRotating(channelId: string): Promise<ChannelTokens | null>;
  saveRotating(channelId: string, t: ChannelTokens): Promise<void>;
  removeChannel(channelId: string): Promise<void>;
}
export interface BlobRepo<T> {
  put(id: string, value: T): Promise<void>;
  get(id: string): Promise<T | null>;
  take(id: string): Promise<T | null>; // đọc rồi xóa (dùng một lần)
  drop(id: string): Promise<void>;
  purgeOlderThan(ms: number): Promise<void>;
}
export interface IntegrationCtx<O = unknown, P = unknown> {
  tokens: TokenRepo;
  oauth: BlobRepo<O>;
  picks: BlobRepo<P>;
  channels(force?: boolean): Promise<Record<string, Channel>>;
}

// ---------- Chạy thật: Sequelize ----------
function blobRepo<T>(model: typeof OAuthStateRow | typeof MetaPickSession, key: "state" | "id"): BlobRepo<T> {
  const M = model as unknown as { upsert(v: object): Promise<unknown>; findByPk(id: string): Promise<{ value: string } | null>; destroy(o: object): Promise<number> };
  return {
    async put(id, value) { await M.upsert({ [key]: id, value: encryptJson(value), createdAt: new Date() }); },
    async get(id) { const r = await M.findByPk(id); return r ? decryptJson<T>(r.value) : null; },
    async take(id) {
      const r = await M.findByPk(id);
      if (!r) return null;
      const n = await M.destroy({ where: { [key]: id } }); // chỉ lượt xóa được mới dùng được (hai lượt cùng lúc: một lượt thắng)
      return n ? decryptJson<T>(r.value) : null;
    },
    async drop(id) { await M.destroy({ where: { [key]: id } }); },
    async purgeOlderThan(ms) { await M.destroy({ where: { createdAt: { [Op.lt]: new Date(Date.now() - ms) } } }); },
  };
}

export function sqlCtx(backend: BackendClient, kinds: ChannelKind[]): IntegrationCtx & { invalidateChannels(): void } {
  let cache: Record<string, Channel> = {};
  let cachedAt = 0;
  return {
    tokens: {
      async getStatic(channelId) {
        const row = await ChannelToken.findOne({ where: { channelId, type: "static" } });
        return row ? decryptJson<{ token: string }>(row.value).token : null;
      },
      async saveStatic(channelId, token) {
        await ChannelToken.upsert({ channelId, type: "static", value: encryptJson({ token }), accessExpiresAt: null, refreshExpiresAt: null, updatedAt: new Date() });
      },
      async getRotating(channelId) {
        const row = await ChannelToken.findOne({ where: { channelId, type: "rotating" } });
        return row ? decryptJson<ChannelTokens>(row.value) : null;
      },
      async saveRotating(channelId, t) {
        await ChannelToken.upsert({ channelId, type: "rotating", value: encryptJson(t), accessExpiresAt: t.accessExpiresAt, refreshExpiresAt: t.refreshExpiresAt, updatedAt: new Date() });
      },
      async removeChannel(channelId) {
        await ChannelToken.destroy({ where: { channelId } });
      },
    },
    oauth: blobRepo(OAuthStateRow, "state"),
    picks: blobRepo(MetaPickSession, "id"),
    // Kênh mới nhất từ backend (đệm 5 giây); backend không trả lời thì dùng bản cũ
    async channels(force = false) {
      if (!force && Date.now() - cachedAt < 5000) return cache;
      try {
        const list = await backend.listChannels(kinds);
        cache = Object.fromEntries(list.map((c) => [c.id, c]));
        cachedAt = Date.now();
      } catch (e) {
        if (!cachedAt) throw e;
      }
      return cache;
    },
    invalidateChannels() { cachedAt = 0; },
  };
}

// ---------- Test: kho trong bộ nhớ, khóa như 2.0 (static:<kênh>, <kênh>, oauth-state:<state>, meta-pick:<id>) ----------
const kvCtxs = new WeakMap<object, IntegrationCtx>();
export function kvCtx(store: Store): IntegrationCtx {
  const hit = kvCtxs.get(store);
  if (hit) return hit;
  const read = async (k: string) => (await store.load()).secrets?.[k];
  const write = (k: string, v: string | undefined) => mutate(store, (db) => { if (v === undefined) delete db.secrets?.[k]; else (db.secrets ??= {})[k] = v; });
  const blob = <T>(prefix: string): BlobRepo<T> => ({
    async put(id, value) { await write(prefix + id, encryptJson(value)); },
    async get(id) { const b = await read(prefix + id); return b ? decryptJson<T>(b) : null; },
    async take(id) {
      return mutate(store, (db) => {
        const b = db.secrets?.[prefix + id];
        if (!b) return null;
        delete db.secrets![prefix + id];
        return decryptJson<T>(b);
      });
    },
    async drop(id) { await write(prefix + id, undefined); },
    async purgeOlderThan() { /* test: không cần */ },
  });
  const ctx: IntegrationCtx = {
    tokens: {
      async getStatic(id) { const b = await read(`static:${id}`); return b ? decryptJson<{ token: string }>(b).token : null; },
      async saveStatic(id, token) { await write(`static:${id}`, encryptJson({ token })); },
      async getRotating(id) { const b = await read(id); return b ? decryptJson<ChannelTokens>(b) : null; },
      async saveRotating(id, t) { await write(id, encryptJson(t)); },
      async removeChannel(id) { await mutate(store, (db) => { for (const k of [id, `static:${id}`, `zalo-p:${id}`]) delete db.secrets?.[k]; }); },
    },
    oauth: blob("oauth-state:"),
    picks: blob("meta-pick:"),
    async channels() { return (await store.load()).channels; },
  };
  kvCtxs.set(store, ctx);
  return ctx;
}
