// integration-zalo: Zalo Official Account. Cổng mặc định 4102.
//   Công khai: /api/webhook/zalo_oa (Zalo gọi), /api/connect/zalo/callback (Zalo chuyển hướng về sau khi cấp quyền)
//   Nội bộ (chỉ backend gọi): bắt đầu cấp quyền, hồ sơ khách, gỡ kênh, sức khỏe, cấu hình
//   Worker: kp-outbound-zalo (gửi tin)
// Zalo cá nhân (zca-js) TẮT theo ràng buộc của dự án (guardrails): không đăng nhập số nào, mọi API Zalo cá nhân trả 403.
import { createIntegration } from "@kp/integration-kit/app";
import { handle, rawQuery } from "@kp/server-kit";
import { beginOAuth, consumeOAuth, registerAdapter, reportingTokens } from "@kp/integration-kit";
import { ZALO_PERSONAL_ENABLED, ZALO_PERSONAL_OFF } from "@kp/shared/guardrails";
import type { ChannelHealth } from "@kp/shared/health";
import { createZaloAdapter } from "./zalo";
import { zaloAuthUrl } from "./auth-url";

const it = createIntegration({ name: "integration-zalo", kinds: ["zalo_oa", "zalo_personal"], dbSchema: "integration_zalo" });
const { app, ctx, backend } = it;
const env = process.env;
const frontend = () => (env.FRONTEND_URL ?? "http://localhost:5173").replace(/\/+$/, "");

// Mỗi lần lưu token (cấp quyền, làm mới) thì báo hạn về backend
const tokens = reportingTokens(ctx, (channelId, t) =>
  backend.reportConn(channelId, { status: "connected", accessExpiresAt: t.accessExpiresAt, refreshExpiresAt: t.refreshExpiresAt }));

const zalo = env.ZALO_APP_ID && env.ZALO_APP_SECRET ? createZaloAdapter({ appId: env.ZALO_APP_ID, appSecret: env.ZALO_APP_SECRET, tokens }) : null;
if (zalo) registerAdapter(zalo);
else console.warn("[integration-zalo] chưa có ZALO_APP_ID/ZALO_APP_SECRET: chưa nhận và gửi được tin Zalo OA");

const callbackUrl = () => `${it.publicBase()}/api/connect/zalo/callback`;

app.post("/internal/connect/start", handle(async (req, res) => {
  if (!env.ZALO_APP_ID) return res.status(400).json({ ok: false, error: "Chưa đặt ZALO_APP_ID ở integration-zalo" });
  const channelId = String((req.body as { channelId?: string })?.channelId ?? "");
  if (!channelId) return res.status(404).json({ ok: false, error: "Không thấy kênh" });
  const s = await beginOAuth(ctx, channelId, "zalo_oa", true);
  return { ok: true, url: zaloAuthUrl(env.ZALO_APP_ID, callbackUrl(), s.challenge!, s.state) };
}));

// Zalo chuyển hướng về đây: ?code=...&oa_id=...&state=...
app.get("/api/connect/zalo/callback", handle(async (req, res) => {
  const sp = new URLSearchParams(rawQuery(req));
  const back = (q: string) => res.redirect(`${frontend()}/?tab=set&${q}`);
  const code = sp.get("code"), oaId = sp.get("oa_id"), state = sp.get("state");
  if (!code || !oaId || !state) return back("error=" + encodeURIComponent("Zalo không trả đủ code, oa_id, state"));
  const st = await consumeOAuth(ctx, state, "zalo_oa");
  if (!st?.verifier) return back("error=" + encodeURIComponent("Phiên cấp quyền hết hạn hoặc không hợp lệ, hãy thử lại"));
  if (!zalo) return back("error=" + encodeURIComponent("Chưa cấu hình Zalo"));
  const ok = await zalo.connect(st.channelId, code, st.verifier);
  if (!ok) return back("error=" + encodeURIComponent("Zalo từ chối mã cấp quyền"));
  const t = await tokens.get(st.channelId);
  await backend.reportConn(st.channelId, { status: "connected", externalId: oaId, accessExpiresAt: t?.accessExpiresAt, refreshExpiresAt: t?.refreshExpiresAt });
  ctx.invalidateChannels();
  return back("connected=" + encodeURIComponent(st.channelId));
}));

// Sức khỏe: token Zalo OA hết hạn làm mới thì báo (Meta có kiểm riêng ở integration-fb)
app.get("/internal/health", handle(async () => {
  const health: Record<string, ChannelHealth> = {};
  const channels = await ctx.channels(true).catch(() => ({}));
  for (const c of Object.values(channels)) {
    if (c.off || c.kind !== "zalo_oa" || !c.externalId) continue;
    const t = await tokens.get(c.id);
    if (!t) health[c.id] = { ok: false, error: "chưa có token, hãy cấp quyền lại" };
    else if (t.refreshExpiresAt <= Date.now()) health[c.id] = { ok: false, error: "token Zalo đã hết hạn làm mới, hãy cấp quyền lại" };
  }
  return { health, webhookSeen: await it.webhookSeen() };
}));

app.get("/internal/config", handle(async () => {
  const base = it.publicBase();
  return {
    config: { configured: !!(env.ZALO_APP_ID && env.ZALO_APP_SECRET), personalEnabled: ZALO_PERSONAL_ENABLED },
    webhooks: { zalo_oa: `${base}/api/webhook/zalo_oa` },
    redirects: { zalo_oa: `${base}/api/connect/zalo/callback` },
  };
}));

// Zalo cá nhân: tắt theo ràng buộc của dự án
app.all("/internal/zalo-personal{*rest}", handle(async (_req, res) => res.status(403).json({ ok: false, error: ZALO_PERSONAL_OFF })));

setInterval(() => void Promise.all([ctx.oauth.purgeOlderThan(3600_000), ctx.picks.purgeOlderThan(3600_000)]).catch(() => undefined), 3600_000).unref();

const worker = it.startOutbound();
await it.listen(4102, () => worker.close());
