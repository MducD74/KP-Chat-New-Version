import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createMetaAdapter } from "../src/meta";
import { registerAdapter } from "../../backend/src/lib/adapter";
import type { Channel } from "@kp/shared/types";
import { NO_DB, useBackend } from "./helpers";

const channel: Channel = { id: "c1", companyId: "co", kind: "facebook", externalId: "PAGE1", name: "T", sendEnabled: false };
// Các ca lấy hồ sơ khách chạy trên backend thật (Postgres): ingest.service và profile.service
const be = await useBackend();
const skip = be ? false : NO_DB;
const { enrichProfiles, refreshProfile } = await import("../../backend/src/services/profile.service");
after(async () => { await be?.db.close(); });
const memStore = async () => {
  await be!.reset();
  await be!.factories.channel({ id: "c1", kind: "facebook", externalId: "PAGE1", name: "T", sendEnabled: false });
  return null;
};
const ingest = (_s: null, kind: string, events: Parameters<NonNullable<typeof be>["ingest"]>[1], opts?: { history?: boolean }) => be!.ingest(kind, events, opts);
const contact = async (id: string) => (await be!.contact(id))!;
const setContact = (o: { id: string; name: string; avatarUrl?: string; profileAt: number }) => be!.models.Contact.upsert({
  id: o.id, companyId: "co", channelId: "c1", externalId: o.id.split(":")[1], name: o.name, phone: null, address: null, area: null, avatarUrl: o.avatarUrl ?? null, lang: null, profileAt: o.profileAt,
});

const urls: string[] = [];
let reply: { status: number; body: unknown } = { status: 200, body: { name: "Nguyễn Văn A", profile_pic: "https://cdn/x.jpg" } };
const fakeFetch = (async (url: string) => {
  urls.push(url);
  return new Response(JSON.stringify(reply.body), { status: reply.status });
}) as unknown as typeof fetch;
const mk = (kind: "facebook" | "instagram" = "facebook", getToken: () => Promise<string | null> = async () => "TOK") =>
  createMetaAdapter({ kind, appSecret: "S", verifyToken: "V", getToken, fetchImpl: fakeFetch });

const webhook = (mid: string, user = "U1") => ({
  object: "page",
  entry: [{ id: "PAGE1", messaging: [{ sender: { id: user }, recipient: { id: "PAGE1" }, timestamp: 1000, message: { mid, text: "hi" } }] }],
});

test("fetchProfile: lấy tên và ảnh Messenger", async () => {
  urls.length = 0;
  reply = { status: 200, body: { name: "Nguyễn Văn A", profile_pic: "https://cdn/x.jpg" } };
  const p = await mk().fetchProfile!(channel, "U1");
  assert.deepEqual(p, { name: "Nguyễn Văn A", avatarUrl: "https://cdn/x.jpg" });
  assert.match(urls[0], /\/U1\?fields=name,profile_pic$/);
});

test("fetchProfile: Instagram dùng username khi không có tên", async () => {
  urls.length = 0;
  reply = { status: 200, body: { username: "lan.studio", profile_pic: "https://cdn/i.jpg" } };
  const p = await mk("instagram").fetchProfile!(channel, "IG1");
  assert.equal(p?.name, "lan.studio");
  assert.match(urls[0], /fields=name,username,profile_pic/);
});

test("fetchProfile: lỗi Meta, không token hoặc không có dữ liệu thì không có tên và ảnh, kèm lý do", async () => {
  reply = { status: 400, body: { error: { message: "x", code: 100 } } };
  const e = await mk().fetchProfile!(channel, "U1");
  assert.ok(!e?.name && !e?.avatarUrl);
  assert.match(e?.error ?? "", /#100.*x/);
  reply = { status: 200, body: {} };
  assert.ok(!(await mk().fetchProfile!(channel, "U1"))?.avatarUrl);
  assert.equal((await mk("facebook", async () => null).fetchProfile!(channel, "U1"))?.error, "Kênh chưa có token");
});

test("refreshProfile: lấy lại ảnh ngay, kênh không trả ảnh thì báo lý do; người không xem được hội thoại thì từ chối", { skip }, async () => {
  registerAdapter(mk());
  const s = await memStore();
  await ingest(s, "facebook", mk().parse(webhook("m1")));
  const conv = (await be!.models.Conversation.findOne())!.id;
  const admin = { uid: "ad", name: "A", role: "admin" as const };
  reply = { status: 400, body: { error: { message: "Unsupported get request", code: 100 } } };
  const bad = await refreshProfile(conv, admin);
  assert.equal(bad.ok, false);
  assert.match(!bad.ok ? bad.error : "", /Unsupported get request/);
  reply = { status: 200, body: { name: "Nguyễn Văn A", profile_pic: "https://cdn/new.jpg" } };
  const ok = await refreshProfile(conv, admin);
  assert.deepEqual(ok, { ok: true, name: "Nguyễn Văn A", avatarUrl: "https://cdn/new.jpg" });
  const stranger = await refreshProfile(conv, { uid: "x", name: "X", role: "agent" as const });
  assert.equal(stranger.ok, false);
});

test("ingest báo khách chưa có tên cần lấy hồ sơ, và không báo trùng", { skip }, async () => {
  const s = await memStore();
  const a = mk();
  const r = await ingest(s, "facebook", a.parse(webhook("m1")));
  assert.deepEqual(r.needProfile, [{ contactId: "c1:U1", channelId: "c1", externalId: "U1" }]);
  const two = await ingest(s, "facebook", [...a.parse(webhook("m2")), ...a.parse(webhook("m3"))]);
  assert.equal(two.needProfile.length, 1);
});

test("enrichProfiles ghi tên và ảnh, sau đó không báo cần lấy nữa", { skip }, async () => {
  registerAdapter(mk());
  reply = { status: 200, body: { name: "Nguyễn Văn A", profile_pic: "https://cdn/x.jpg" } };
  const s = await memStore();
  const r = await ingest(s, "facebook", mk().parse(webhook("m1")));
  assert.equal(await enrichProfiles("facebook", r.needProfile), 1);
  assert.equal((await contact("c1:U1")).name, "Nguyễn Văn A");
  assert.equal((await contact("c1:U1")).avatarUrl, "https://cdn/x.jpg");
  const again = await ingest(s, "facebook", mk().parse(webhook("m4")));
  assert.equal(again.needProfile.length, 0);
});

test("lấy hồ sơ lỗi: giữ nguyên tên, không thử lại trong 1 giờ", { skip }, async () => {
  registerAdapter(mk());
  reply = { status: 400, body: { error: { message: "no" } } };
  const s = await memStore();
  const r = await ingest(s, "facebook", mk().parse(webhook("m1")));
  assert.equal(await enrichProfiles("facebook", r.needProfile), 0);
  assert.equal((await contact("c1:U1")).name, "U1");
  assert.ok((await contact("c1:U1")).profileAt);
  const again = await ingest(s, "facebook", mk().parse(webhook("m5")));
  assert.equal(again.needProfile.length, 0);
});

test("khách đã có tên và ảnh từ kênh thì không cần lấy hồ sơ", { skip }, async () => {
  const s = await memStore();
  const ev = mk().parse(webhook("m1"));
  ev[0].contact.name = "Có Tên";
  ev[0].contact.avatarUrl = "https://cdn/a.jpg";
  await setContact({ id: "c1:U1", name: "Có Tên", avatarUrl: "https://cdn/a.jpg", profileAt: Date.now() });
  assert.equal((await ingest(s, "facebook", ev)).needProfile.length, 0);
});

test("có tên nhưng chưa có ảnh (tin tải từ lịch sử) thì vẫn lấy hồ sơ để có ảnh", { skip }, async () => {
  const s = await memStore();
  const ev = mk().parse(webhook("m1"));
  ev[0].contact.name = "Có Tên";
  assert.equal((await ingest(s, "facebook", ev, { history: true })).needProfile.length, 1);
});

test("ảnh đã lấy quá 3 ngày thì lấy lại khi khách nhắn tiếp (link ảnh của Meta hết hạn)", { skip }, async () => {
  const s = await memStore();
  await setContact({ id: "c1:U1", name: "A", avatarUrl: "https://cdn/old.jpg", profileAt: Date.now() - 4 * 86400_000 });
  assert.equal((await ingest(s, "facebook", mk().parse(webhook("m1")))).needProfile.length, 1);
  await be!.models.Contact.update({ profileAt: Date.now() - 86400_000 }, { where: { id: "c1:U1" } });
  assert.equal((await ingest(s, "facebook", mk().parse(webhook("m2")))).needProfile.length, 0);
});
