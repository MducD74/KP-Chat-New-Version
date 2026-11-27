// Trạng thái OAuth một lần dùng, hết hạn sau 15 phút (giữ nguyên từ 2.0 src/core/connect.ts). Backend đã kiểm kênh và
// quyền quản trị trước khi gọi integration bắt đầu cấp quyền, nên state chính là bằng chứng lượt cấp quyền hợp lệ.
import { createHash, randomBytes } from "node:crypto";
import type { ChannelKind } from "@kp/shared/types";
import type { IntegrationCtx } from "./ctx";

export interface OAuthState { channelId: string; kind: ChannelKind; verifier?: string; at: number; rerequest?: boolean }
export const STATE_TTL = 15 * 60 * 1000;
const rand = (n: number) => randomBytes(n).toString("hex");
const repo = (ctx: IntegrationCtx) => ctx.oauth as IntegrationCtx<OAuthState>["oauth"];

export async function beginOAuth(ctx: IntegrationCtx, channelId: string, kind: ChannelKind, withPkce: boolean, now = Date.now()) {
  const state = rand(16);
  // code verifier: 43 ký tự gồm chữ hoa, chữ thường, số
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  const verifier = withPkce ? Array.from(randomBytes(43), (b) => alphabet[b % alphabet.length]).join("") : undefined;
  await repo(ctx).put(state, { channelId, kind, verifier, at: now });
  return { state, challenge: verifier ? pkceChallenge(verifier) : undefined };
}

// Phiên đăng nhập Facebook (chưa có kênh): chỉ cần state một lần dùng
export async function beginMetaLogin(ctx: IntegrationCtx, now = Date.now(), rerequest = false) {
  const state = rand(16);
  await repo(ctx).put(state, { channelId: "", kind: "facebook", at: now, ...(rerequest ? { rerequest: true } : {}) });
  return state;
}

export async function consumeOAuth(ctx: IntegrationCtx, state: string, kind: ChannelKind, now = Date.now()): Promise<OAuthState | null> {
  const s = await repo(ctx).take(state); // dùng một lần
  return s && s.kind === kind && now - s.at <= STATE_TTL ? s : null;
}

// SHA-256 của code verifier rồi base64url (RFC 7636)
export const pkceChallenge = (verifier: string) => createHash("sha256").update(verifier, "ascii").digest("base64url");
