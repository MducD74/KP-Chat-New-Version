// Kho token theo kênh (giữ API của 2.0 src/core/token-store.ts): token xoay vòng (Zalo OA, TikTok) và token tĩnh (Meta page token).
// Dữ liệu nằm ở repository của integration (ctx.ts): bảng channel_tokens khi chạy thật, bộ nhớ khi test.
import type { ChannelTokens, IntegrationCtx } from "./ctx";

export type { ChannelTokens };

export interface TokenStore {
  get(channelId: string): Promise<ChannelTokens | null>;
  save(channelId: string, t: ChannelTokens): Promise<void>;
}

export const storeBackedTokens = (ctx: IntegrationCtx): TokenStore => ({
  get: (id) => ctx.tokens.getRotating(id),
  save: (id, t) => ctx.tokens.saveRotating(id, t),
});

export const staticTokens = (ctx: IntegrationCtx) => ({
  get: (id: string) => ctx.tokens.getStatic(id),
  save: (id: string, token: string) => ctx.tokens.saveStatic(id, token),
});

// Kho token có báo về backend: mỗi lần lưu (cấp quyền, làm mới) thì báo hạn token để màn hình Kênh hiện đúng tình trạng.
export function reportingTokens(ctx: IntegrationCtx, report: (channelId: string, t: ChannelTokens) => Promise<void>): TokenStore {
  const inner = storeBackedTokens(ctx);
  return {
    get: inner.get,
    async save(channelId, t) {
      await inner.save(channelId, t);
      await report(channelId, t).catch((e) => console.warn(`[token] không báo được hạn token về backend: ${(e as Error).message}`));
    },
  };
}
