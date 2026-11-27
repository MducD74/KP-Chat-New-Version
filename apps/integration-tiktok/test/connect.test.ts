// URL cấp quyền và đăng ký webhook TikTok.
import test from "node:test";
import assert from "node:assert/strict";
import { subscribeTikTokWebhook, tiktokAuthUrl } from "../src/connect";

const fakeFetch = (reply: unknown, status = 200) => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const f = (async (url: string, init?: RequestInit) => { calls.push({ url, init }); return new Response(JSON.stringify(reply), { status }); }) as unknown as typeof fetch;
  return { f, calls };
};

test("URL cấp quyền TikTok giữ tham số của portal và thêm state", () => {
  const t = new URL(tiktokAuthUrl("https://www.tiktok.com/v2/auth/authorize?client_key=K&scope=a", "S1"));
  assert.equal(t.searchParams.get("client_key"), "K");
  assert.equal(t.searchParams.get("state"), "S1");
});

test("TikTok: đăng ký webhook cấp ứng dụng với DIRECT_MESSAGE", async () => {
  const f = fakeFetch({ code: 0, message: "OK" });
  assert.equal((await subscribeTikTokWebhook({ clientKey: "K", clientSecret: "S", callbackUrl: "https://x/api/webhook/tiktok" }, f.f)).ok, true);
  assert.deepEqual(JSON.parse(f.calls[0].init!.body as string), { app_id: "K", secret: "S", event_type: "DIRECT_MESSAGE", callback_url: "https://x/api/webhook/tiktok" });
  const bad = await subscribeTikTokWebhook({ clientKey: "K", clientSecret: "S", callbackUrl: "u" }, fakeFetch({ code: 40001, message: "bad" }).f);
  assert.equal(bad.ok, false);
});
