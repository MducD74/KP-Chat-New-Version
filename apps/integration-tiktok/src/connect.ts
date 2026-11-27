// Cấp quyền và webhook TikTok (lấy từ 2.0 src/core/connect.ts).

// URL cấp quyền lấy ở My Apps > App Detail > Basic Information, thêm state để chống CSRF (theo tài liệu).
export function tiktokAuthUrl(portalUrl: string, state: string) {
  const u = new URL(portalUrl);
  u.searchParams.set("state", state);
  return u.toString();
}

// Đăng ký webhook cấp ứng dụng một lần (mọi tài khoản đã cấp quyền sẽ gửi tin về URL này).
export async function subscribeTikTokWebhook(
  cfg: { clientKey: string; clientSecret: string; callbackUrl: string },
  fetchImpl: typeof fetch = fetch
) {
  const r = await fetchImpl("https://business-api.tiktok.com/open_api/v1.3/business/webhook/update/", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ app_id: cfg.clientKey, secret: cfg.clientSecret, event_type: "DIRECT_MESSAGE", callback_url: cfg.callbackUrl }),
  });
  const j = (await r.json().catch(() => ({}))) as { code?: number; message?: string };
  return j.code === 0 ? { ok: true as const } : { ok: false as const, error: `TikTok ${j.code ?? r.status}: ${j.message ?? "lỗi"}` };
}
