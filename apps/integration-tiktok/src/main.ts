// integration-tiktok: TikTok Business Messaging. Cổng mặc định 4103.
//   Công khai: /api/webhook/tiktok (TikTok gọi), /api/connect/tiktok/callback (TikTok chuyển hướng về sau khi cấp quyền)
//   Nội bộ (chỉ backend gọi): bắt đầu cấp quyền, đăng ký webhook của ứng dụng, lấy link ảnh khách gửi, gỡ kênh, sức khỏe, cấu hình
//   Worker: kp-outbound-tiktok (gửi tin)
import { createIntegration } from "@kp/integration-kit/app";
import { handle, rawQuery } from "@kp/server-kit";
import { beginOAuth, consumeOAuth, registerAdapter, reportingTokens } from "@kp/integration-kit";
import type { Channel } from "@kp/shared/types";
import type { ChannelHealth } from "@kp/shared/health";
import { createTikTokAdapter } from "./tiktok";
import { subscribeTikTokWebhook, tiktokAuthUrl } from "./connect";

const it = createIntegration({ name: "integration-tiktok", kinds: ["tiktok"], dbSchema: "integration_tiktok" });
const { app, ctx, backend } = it;
const env = process.env;
const frontend = () => (env.FRONTEND_URL ?? "http://localhost:5173").replace(/\/+$/, "");

const tokens = reportingTokens(ctx, (channelId, t) =>
  backend.reportConn(channelId, { status: "connected", accessExpiresAt: t.accessExpiresAt, refreshExpiresAt: t.refreshExpiresAt }));
const tiktok = env.TIKTOK_CLIENT_KEY && env.TIKTOK_CLIENT_SECRET ? createTikTokAdapter({ clientKey: env.TIKTOK_CLIENT_KEY, clientSecret: env.TIKTOK_CLIENT_SECRET, tokens }) : null;
if (tiktok) registerAdapter(tiktok);
else console.warn("[integration-tiktok] chưa có TIKTOK_CLIENT_KEY/TIKTOK_CLIENT_SECRET: chưa nhận và gửi được tin TikTok");

const callbackUrl = () => `${it.publicBase()}/api/connect/tiktok/callback`;

app.post("/internal/connect/start", handle(async (req, res) => {
  const portal = env.TIKTOK_AUTH_URL;
  if (!portal) return res.status(400).json({ ok: false, error: "Chưa đặt TIKTOK_AUTH_URL (link cấp quyền lấy ở My Apps > App Detail)" });
  const channelId = String((req.body as { channelId?: string })?.channelId ?? "");
  if (!channelId) return res.status(404).json({ ok: false, error: "Không thấy kênh" });
  const s = await beginOAuth(ctx, channelId, "tiktok", false);
  return { ok: true, url: tiktokAuthUrl(portal, s.state) };
}));

// TikTok chuyển hướng về đây: ?code=<auth_code>&state=...
app.get("/api/connect/tiktok/callback", handle(async (req, res) => {
  const sp = new URLSearchParams(rawQuery(req));
  const back = (q: string) => res.redirect(`${frontend()}/?tab=set&${q}`);
  const code = sp.get("code"), state = sp.get("state");
  if (!code || !state) return back("error=" + encodeURIComponent("TikTok không trả code hoặc state (có thể tài khoản đã cấp quyền trước đó: thêm &disable_auto_auth=1 vào link cấp quyền)"));
  const st = await consumeOAuth(ctx, state, "tiktok");
  if (!st) return back("error=" + encodeURIComponent("Phiên cấp quyền hết hạn hoặc không hợp lệ, hãy thử lại"));
  if (!tiktok) return back("error=" + encodeURIComponent("Chưa cấu hình TikTok"));
  const r = await tiktok.connect(st.channelId, code, callbackUrl());
  if (!r) return back("error=" + encodeURIComponent("TikTok từ chối mã cấp quyền"));
  const t = await tokens.get(st.channelId);
  await backend.reportConn(st.channelId, { status: "connected", externalId: r.openId, accessExpiresAt: t?.accessExpiresAt, refreshExpiresAt: t?.refreshExpiresAt });
  ctx.invalidateChannels();
  return back("connected=" + encodeURIComponent(st.channelId));
}));

// Đăng ký webhook cấp ứng dụng với TikTok (làm một lần khi đã có địa chỉ công khai HTTPS)
app.post("/internal/webhook/subscribe", handle(async (_req, res) => {
  if (!env.TIKTOK_CLIENT_KEY || !env.TIKTOK_CLIENT_SECRET) return res.status(400).json({ ok: false, error: "Chưa cấu hình TikTok" });
  const base = it.publicBase();
  if (!base.startsWith("https://")) return res.status(400).json({ ok: false, error: "Cần địa chỉ công khai HTTPS (đặt PUBLIC_URL của integration-tiktok)" });
  const r = await subscribeTikTokWebhook({ clientKey: env.TIKTOK_CLIENT_KEY, clientSecret: env.TIKTOK_CLIENT_SECRET, callbackUrl: `${base}/api/webhook/tiktok` });
  return res.status(r.ok ? 200 : 400).json(r);
}));

// Ảnh TikTok khách gửi chỉ có media_id: trả link tải tạm (backend tự tải và chuyển tiếp cho giao diện)
app.post("/internal/media/resolve", handle(async (req, res) => {
  const b = (req.body ?? {}) as { channel?: Channel; ref?: string };
  if (!tiktok || !b.channel || b.channel.kind !== "tiktok") return res.status(404).json({ ok: false, error: "không hỗ trợ" });
  const m = await tiktok.resolveMedia(b.channel, String(b.ref ?? ""));
  return m ? { ok: true, url: m.url, headers: m.headers } : res.status(502).json({ ok: false, error: "không lấy được ảnh" });
}));

app.get("/internal/health", handle(async () => {
  const health: Record<string, ChannelHealth> = {};
  const channels = await ctx.channels(true).catch(() => ({}));
  for (const c of Object.values(channels)) {
    if (c.off || c.kind !== "tiktok" || !c.externalId) continue;
    const t = await tokens.get(c.id);
    if (!t) health[c.id] = { ok: false, error: "chưa có token, hãy cấp quyền lại" };
    else if (t.refreshExpiresAt <= Date.now()) health[c.id] = { ok: false, error: "token TikTok đã hết hạn làm mới, hãy cấp quyền lại" };
  }
  return { health, webhookSeen: await it.webhookSeen() };
}));

app.get("/internal/config", handle(async () => {
  const base = it.publicBase();
  return {
    config: { configured: !!(env.TIKTOK_CLIENT_KEY && env.TIKTOK_CLIENT_SECRET), authUrlSet: !!env.TIKTOK_AUTH_URL },
    webhooks: { tiktok: `${base}/api/webhook/tiktok` },
    redirects: { tiktok: `${base}/api/connect/tiktok/callback` },
  };
}));

setInterval(() => void Promise.all([ctx.oauth.purgeOlderThan(3600_000), ctx.picks.purgeOlderThan(3600_000)]).catch(() => undefined), 3600_000).unref();

const worker = it.startOutbound();
await it.listen(4103, () => worker.close());
