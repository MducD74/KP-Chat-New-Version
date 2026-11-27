// Kết nối Meta ở integration-fb: kiểm token dán tay, đăng ký Page nhận tin, trạng thái OAuth một lần dùng.
import test from "node:test";
import assert from "node:assert/strict";
import { kvCtx } from "@kp/integration-kit";
import { createHash } from "node:crypto";
import { beginOAuth, consumeOAuth, memStore, pkceChallenge } from "@kp/integration-kit";
import { subscribeMetaPage, verifyMetaToken } from "../src/connect";

const fakeFetch = (reply: unknown, status = 200) => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const f = (async (url: string, init?: RequestInit) => { calls.push({ url, init }); return new Response(JSON.stringify(reply), { status }); }) as unknown as typeof fetch;
  return { f, calls };
};

test("OAuth: state dùng một lần, hết hạn sau 15 phút, sai loại kênh bị từ chối; PKCE đúng; không lưu rõ verifier", async () => {
  const s = memStore();
  const b = (await beginOAuth(kvCtx(s), "zalo-1", "zalo_oa", true, 1000))!;
  assert.ok(b.challenge && b.state.length === 32);
  const st = await consumeOAuth(kvCtx(s), b.state, "zalo_oa", 2000);
  assert.equal(st?.channelId, "zalo-1");
  assert.equal(st?.verifier?.length, 43);
  assert.equal(pkceChallenge(st!.verifier!), b.challenge);
  assert.equal(b.challenge, createHash("sha256").update(st!.verifier!).digest("base64url"));
  assert.equal(await consumeOAuth(kvCtx(s), b.state, "zalo_oa", 2000), null); // đã dùng
  const b2 = (await beginOAuth(kvCtx(s), "zalo-1", "zalo_oa", true, 1000))!;
  assert.equal(await consumeOAuth(kvCtx(s), b2.state, "zalo_oa", 1000 + 16 * 60_000), null); // hết hạn
  const b3 = (await beginOAuth(kvCtx(s), "zalo-1", "zalo_oa", true, 1000))!;
  assert.equal(await consumeOAuth(kvCtx(s), b3.state, "tiktok", 1500), null); // sai loại
  assert.ok(!JSON.stringify(s.db.secrets).includes(st!.verifier!));
});

test("Meta: kiểm token (đúng Page, sai Page, bị từ chối) và đăng ký nhận tin", async () => {
  const ok = fakeFetch({ id: "P1", name: "Fan" });
  assert.deepEqual(await verifyMetaToken("T", "P1", ok.f), { ok: true, name: "Fan" });
  assert.equal((ok.calls[0].init!.headers as Record<string, string>).authorization, "Bearer T");
  assert.ok(!ok.calls[0].url.includes("T&") && !ok.calls[0].url.includes("access_token"));
  assert.equal((await verifyMetaToken("T", "P2", ok.f)).ok, false);
  assert.equal((await verifyMetaToken("T", "P1", fakeFetch({ error: { message: "bad" } }, 400).f)).ok, false);
  const sub = fakeFetch({ success: true });
  assert.equal((await subscribeMetaPage("P1", "T", sub.f)).ok, true);
  assert.match(sub.calls[0].url, /\/P1\/subscribed_apps\?subscribed_fields=messages$/);
  assert.equal((await subscribeMetaPage("P1", "T", fakeFetch({ error: { message: "no" } }, 400).f)).ok, false);
});

test("token dán tay: có khóa ứng dụng thì kiểm bằng debug_token (không đòi pages_read_engagement), kiểm đúng Page", async () => {
  const f = (async (url: string) => {
    const t = new URL(url).searchParams.get("input_token");
    const data = t === "HONG" ? { is_valid: false } : { is_valid: true, profile_id: "P1" };
    return new Response(JSON.stringify({ data }), { status: 200 });
  }) as unknown as typeof fetch;
  const app = { appId: "APP", appSecret: "S" };
  assert.deepEqual(await verifyMetaToken("T", "P1", f, app), { ok: true });
  assert.match((await verifyMetaToken("T", "P2", f, app) as { error: string }).error, /không khớp/);
  assert.equal((await verifyMetaToken("HONG", "P1", f, app)).ok, false);
});
