// Kiểu Store/mutate của 2.0, chỉ còn dùng cho test (kvCtx trong ctx.ts đọc/ghi db.secrets của kho trong bộ nhớ).
// Khi chạy thật, dữ liệu của integration nằm ở các bảng Sequelize (models.ts, ctx.ts).
import type { Channel } from "@kp/shared/types";

export interface DB {
  channels: Record<string, Channel>;
  contacts: Record<string, unknown>;
  conversations: Record<string, unknown>;
  messages: Record<string, unknown>;
  secrets?: Record<string, string>;
}

export interface Store {
  load(): Promise<DB>;
  save(db: DB): Promise<void>;
  transact?<T>(fn: (db: DB) => T | Promise<T>): Promise<T>;
}

// Như 2.0: mọi lần đọc-sửa-ghi đi qua mutate
export async function mutate<T>(store: Store, fn: (db: DB) => T | Promise<T>): Promise<T> {
  if (store.transact) return store.transact(fn);
  const db = await store.load();
  const out = await fn(db);
  await store.save(db);
  return out;
}

// Kho trong bộ nhớ (test)
export function memStore(init: Partial<DB> = {}): Store & { db: DB } {
  const s = {
    db: { channels: {}, contacts: {}, conversations: {}, messages: {}, ...init } as DB,
    async load() { return structuredClone(s.db); },
    async save(d: DB) { s.db = d; },
  };
  return s;
}
