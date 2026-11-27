// integration-fb: Facebook Messenger và Instagram (Meta). Cổng mặc định 4101.
//   Công khai: /api/webhook/facebook, /api/webhook/instagram (Meta gọi), /api/connect/meta/callback (Facebook chuyển hướng về)
//   Nội bộ (chỉ backend gọi): đăng nhập Facebook và chọn Page, kiểm cấu hình, token dán tay, tải lịch sử, sức khỏe kênh
//   Worker: kp-outbound-fb (gửi tin)
import { createIntegration } from "@kp/integration-kit/app";
import { handle, rawQuery } from "@kp/server-kit";
import { beginMetaLogin, consumeOAuth, probeWebhook, registerAdapter, staticTokens } from "@kp/integration-kit";
import { humanAgentEnabled } from "@kp/shared/metahuman";
import type { Channel } from "@kp/shared/types";
import { createMetaAdapter } from "./meta";
import { mockAdapter } from "./mock";
import { connectPages, createPickSession, diagLine, diagnoseLogin, exchangeLogin, listPages, metaLoginUrl, pagesForUi, readPickDiag } from "./metalogin";
import { configureWebhook, runChecks, type MetaEnv } from "./metacheck";
import { checkMetaHealth } from "./metahealth";
import { cancelHistory, getHistoryJob, importHistory } from "./history";
import { subscribeMetaPage, verifyMetaToken } from "./connect";

const it = createIntegration({ name: "integration-fb", kinds: ["facebook", "instagram"], dbSchema: "integration_fb" });
const { app, ctx, backend } = it;
const env = process.env;
const tokens = staticTokens(ctx);
const frontend = () => (env.FRONTEND_URL ?? "http://localhost:5173").replace(/\/+$/, "");

// ---------- Adapter ----------
// Token Page lưu mã hóa ở kho của integration-fb; còn biến môi trường META_TOKEN_<pageId> để thử nhanh.
const getToken = async (ch: { id: string; externalId: string }) => (await tokens.get(ch.id)) ?? env[`META_TOKEN_${ch.externalId}`] ?? null;
if (env.META_APP_SECRET && env.META_VERIFY_TOKEN) {
  const humanAgent = () => humanAgentEnabled();
  registerAdapter(createMetaAdapter({ kind: "facebook", appSecret: env.META_APP_SECRET, verifyToken: env.META_VERIFY_TOKEN, getToken, humanAgent }));
  registerAdapter(createMetaAdapter({ kind: "instagram", appSecret: env.META_APP_SECRET, verifyToken: env.META_VERIFY_TOKEN, getToken, humanAgent }));
} else {
  // Chưa cấu hình Meta: adapter giả để chạy thử toàn hệ thống (webhook giả có header x-mock-secret)
  registerAdapter(mockAdapter);
  console.warn("[integration-fb] chưa có META_APP_SECRET/META_VERIFY_TOKEN: dùng adapter giả (chỉ để thử)");
}

const metaEnv = (): MetaEnv => ({
  META_APP_ID: env.META_APP_ID, META_APP_SECRET: env.META_APP_SECRET, META_VERIFY_TOKEN: env.META_VERIFY_TOKEN, META_LOGIN_CONFIG_ID: env.META_LOGIN_CONFIG_ID,
  KPCHAT_PUBLIC_URL: env.PUBLIC_URL, KPCHAT_SECRET_KEY: env.KPCHAT_SECRET_KEY,
});
const callbackUrl = () => `${it.publicBase()}/api/connect/meta/callback`;
const loginCfg = (rerequest = false) => ({ appId: env.META_APP_ID!, appSecret: env.META_APP_SECRET!, redirectUri: callbackUrl(), configId: env.META_LOGIN_CONFIG_ID, rerequest });

// ---------- Đăng nhập Facebook để chọn Page ----------
app.post("/internal/connect/meta/start", handle(async (req, res) => {
  if (!env.META_APP_ID || !env.META_APP_SECRET) return res.status(400).json({ ok: false, error: "Chưa đặt META_APP_ID và META_APP_SECRET ở integration-fb" });
  const rerequest = !!(req.body as { rerequest?: boolean })?.rerequest;
  const state = await beginMetaLogin(ctx, Date.now(), rerequest);
  console.info(`[meta-login] bắt đầu đăng nhập: config_id=${!!env.META_LOGIN_CONFIG_ID} rerequest=${rerequest} chuyển hướng về ${callbackUrl()}`);
  return { ok: true, url: metaLoginUrl(loginCfg(rerequest), state) };
}));

// Facebook chuyển hướng về đây (công khai): ?code=...&state=... hoặc ?error=...
// State một lần dùng, chỉ có khi quản trị bấm Đăng nhập Facebook ở KP Chat (backend đã kiểm quyền), nên không cần phiên đăng nhập ở đây.
app.get("/api/connect/meta/callback", handle(async (req, res) => {
  const sp = new URLSearchParams(rawQuery(req));
  const back = (q: string) => res.redirect(`${frontend()}/?tab=set&${q}`);
  const fail = (m: string) => { console.warn(`[meta-login] thất bại: ${m}`); return back("error=" + encodeURIComponent(m)); };
  if (sp.get("error")) return fail(sp.get("error_reason") === "user_denied" ? "Bạn đã hủy đăng nhập Facebook" : `Facebook báo lỗi: ${sp.get("error_description") ?? sp.get("error")}`);
  const code = sp.get("code"), state = sp.get("state");
  if (!code || !state) return fail("Facebook không trả đủ code và state");
  const st = await consumeOAuth(ctx, state, "facebook");
  if (!st) return fail("Phiên đăng nhập hết hạn hoặc không hợp lệ, hãy thử lại");
  if (!env.META_APP_ID || !env.META_APP_SECRET) return fail("Chưa cấu hình ứng dụng Meta");
  const cfg = loginCfg(!!st.rerequest);
  const t = await exchangeLogin(cfg, code);
  if (!t.ok) return fail(t.error);
  const pages = await listPages(t.token);
  if (!pages.ok) return fail(pages.error);
  const diag = await diagnoseLogin(cfg, t.token, pages.pages.map((p) => p.id));
  console.info(diagLine(diag));
  if (!pages.pages.length) return fail(`Tài khoản này không quản lý Page nào, hoặc chưa cấp quyền xem danh sách Page${diag.sharedPageIds.length ? ` (Facebook báo đã chia sẻ ${diag.sharedPageIds.length} Page nhưng không trả về)` : ""}`);
  return back("meta=" + (await createPickSession(ctx, pages.pages, Date.now(), diag)));
}));

app.get("/internal/connect/meta/pages", handle(async (req, res) => {
  const session = new URLSearchParams(rawQuery(req)).get("session") ?? "";
  ctx.invalidateChannels();
  const pages = await pagesForUi(ctx, session);
  return pages ? { ok: true, pages, diag: await readPickDiag(ctx, session) } : res.status(410).json({ ok: false, error: "Phiên chọn Page đã hết hạn, hãy đăng nhập Facebook lại" });
}));
app.post("/internal/connect/meta/pages", handle(async (req, res) => {
  const b = (req.body ?? {}) as { session?: string; picks?: Array<{ pageId: string; instagram?: boolean }> };
  if (!b.session || !Array.isArray(b.picks) || !b.picks.length) return res.status(400).json({ ok: false, error: "Chưa chọn Page nào" });
  ctx.invalidateChannels();
  const r = await connectPages(ctx, backend, b.session, b.picks);
  ctx.invalidateChannels();
  return res.status(r.ok ? 200 : 410).json(r);
}));

app.get("/internal/connect/meta/check", handle(async () => {
  ctx.invalidateChannels();
  return { checks: await runChecks(ctx, metaEnv()) };
}));
app.post("/internal/connect/meta/check", handle(async (_req, res) => {
  const r = await configureWebhook(metaEnv());
  return res.status(r.ok ? 200 : 400).json(r);
}));

// POST { channel, token }: kiểm token dán tay rồi lưu. POST { channel, subscribe: true }: đăng ký Page nhận tin.
app.post("/internal/channels/:id/meta", handle(async (req, res) => {
  const b = (req.body ?? {}) as { channel?: Channel; token?: string; subscribe?: boolean };
  const ch = b.channel;
  if (!ch || ch.id !== String(req.params.id) || (ch.kind !== "facebook" && ch.kind !== "instagram")) return res.status(404).json({ ok: false, error: "Không phải kênh Meta" });
  const pageId = ch.meta?.pageId ?? ch.externalId;
  if (b.subscribe) {
    const token = await tokens.get(ch.id);
    if (!token) return res.status(400).json({ ok: false, error: "Chưa có token" });
    const r = await subscribeMetaPage(pageId, token);
    return res.status(r.ok ? 200 : 400).json(r);
  }
  const token = b.token?.trim();
  if (!token) return res.status(400).json({ ok: false, error: "Thiếu token" });
  const v = await verifyMetaToken(token, pageId, fetch, { appId: env.META_APP_ID, appSecret: env.META_APP_SECRET });
  if (!v.ok) return res.status(400).json(v);
  await tokens.save(ch.id, token);
  await backend.reportConn(ch.id, { status: "connected" });
  return { ok: true, name: v.name };
}));

// ---------- Tải tin cũ, khôi phục tin lỡ ----------
// Mỗi hội thoại tải được đưa vào kp-inbound và chờ backend ghi (đếm tin mới/đã có)
const sink = (kind: Channel["kind"], events: Parameters<typeof it.publishInboundWait>[1], opts: { history?: boolean; catchUp?: boolean }) => it.publishInboundWait(kind, events, opts);
const histToken = async (c: Channel) => (await tokens.get(c.id)) ?? env[`META_TOKEN_${c.externalId}`] ?? null;

app.get("/internal/history/:id", handle(async (req) => ({ job: getHistoryJob(String(req.params.id)) ?? null })));
app.post("/internal/history/:id", handle(async (req, res) => {
  const b = (req.body ?? {}) as { channel?: Channel; days?: number; hours?: number; mode?: "history" | "catchup" };
  const ch = b.channel;
  if (!ch || ch.id !== String(req.params.id)) return res.status(404).json({ ok: false, error: "Không tìm thấy kênh" });
  if (getHistoryJob(ch.id)?.status === "running") return res.status(409).json({ ok: false, error: "Kênh này đang tải, đợi xong hoặc bấm Dừng" });
  // Chạy nền: trả lời ngay, giao diện hỏi tiến độ bằng GET
  void importHistory(sink, ch, { days: b.days ?? 0, mode: b.mode, hours: b.hours, getToken: histToken, pauseMs: 150 });
  return { ok: true, job: getHistoryJob(ch.id) };
}));
app.delete("/internal/history/:id", handle(async (req) => ({ ok: cancelHistory(String(req.params.id)) })));

app.post("/internal/catchup", handle(async (req) => {
  const b = (req.body ?? {}) as { hours?: number; channels?: Channel[] };
  const started: string[] = [], skipped: string[] = [];
  for (const ch of b.channels ?? []) {
    if (ch.off || (ch.kind !== "facebook" && ch.kind !== "instagram")) continue;
    if (getHistoryJob(ch.id)?.status === "running" || !(await tokens.get(ch.id))) { skipped.push(ch.name); continue; }
    void importHistory(sink, ch, { days: 0, mode: "catchup", hours: b.hours, getToken: histToken, pauseMs: 150 });
    started.push(ch.name);
  }
  return { ok: true, started, skipped };
}));

// ---------- Sức khỏe, webhook, cấu hình ----------
app.get("/internal/health", handle(async () => {
  ctx.invalidateChannels();
  const [health, webhook, webhookSeen] = await Promise.all([
    checkMetaHealth(ctx, { appId: env.META_APP_ID, appSecret: env.META_APP_SECRET }).catch(() => ({})),
    probeWebhook({ PUBLIC_URL: env.PUBLIC_URL, META_VERIFY_TOKEN: env.META_VERIFY_TOKEN }).catch(() => ({ configured: false })),
    it.webhookSeen(),
  ]);
  return { health, webhook, webhookSeen };
}));
app.get("/internal/webhook-status", handle(async () => {
  const probe = await probeWebhook({ PUBLIC_URL: env.PUBLIC_URL, META_VERIFY_TOKEN: env.META_VERIFY_TOKEN });
  return { ...probe, seen: await it.webhookSeen() };
}));
app.get("/internal/config", handle(async () => {
  const base = it.publicBase();
  return {
    config: { configured: !!(env.META_APP_SECRET && env.META_VERIFY_TOKEN), loginReady: !!(env.META_APP_ID && env.META_APP_SECRET), usesConfigId: !!env.META_LOGIN_CONFIG_ID },
    webhooks: { facebook: `${base}/api/webhook/facebook`, instagram: `${base}/api/webhook/instagram` },
    redirects: { facebook: `${base}/api/connect/meta/callback` },
  };
}));

// Phiên chọn Page và state OAuth quá hạn: dọn mỗi giờ
setInterval(() => void Promise.all([ctx.oauth.purgeOlderThan(3600_000), ctx.picks.purgeOlderThan(3600_000)]).catch(() => undefined), 3600_000).unref();

const worker = it.startOutbound();
await it.listen(4101, () => worker.close());
