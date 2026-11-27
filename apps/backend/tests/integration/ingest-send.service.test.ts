// Nhận tin, gửi tin, gộp echo, tải ảnh khách gửi, lấy hồ sơ khách: trên Postgres thật.
// Chuyển từ test 2.0: core.test, reliability.test, inboundmedia.test (phần lõi), profile.test (phần backend).
import test, { after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { NO_DB, useTestDb } from "../helpers/db";

process.env.KPCHAT_MEDIA_DIR = mkdtempSync(path.join(tmpdir(), "kpimg-"));
const db = await useTestDb();
const skip = db ? false : NO_DB;
const { registerAdapter } = await import("../../src/lib/adapter");
const { ingest } = await import("../../src/services/ingest.service");
const { sendReply } = await import("../../src/services/send.service");
const { enrichProfiles, localizeMedia, refreshProfile } = await import("../../src/services/profile.service");
const { Contact, Conversation, Message } = await import("../../src/models");
const f = await import("../helpers/factories");
import type { ChannelAdapter, SendInput } from "../../src/lib/adapter";
import type { InboundEvent } from "@kp/shared/types";
after(async () => { await db?.close(); });

const ev = (mid: string, dir: "in" | "out", text: string, at: number, attachments: InboundEvent["message"]["attachments"] = [], user = "u1"): InboundEvent =>
  ({ channelExternalId: "P", contact: { externalId: user }, message: { externalId: mid, direction: dir, text, attachments, at } });

// Adapter giả kiểu Meta: chữ và từng ảnh là tin riêng, mỗi tin một mã. Có thể cho echo về TRƯỚC khi lời gọi gửi trả về.
let n = 0;
let beforeReturn: ((mids: string[]) => Promise<void>) | null = null;
let profile: { name?: string; avatarUrl?: string; error?: string } | null = { name: "Nguyễn Văn A", avatarUrl: "https://cdn/x.jpg" };
const fakeMeta: ChannelAdapter = {
  id: "facebook", replyWindowMs: 24 * 3600_000, verify: () => true, parse: (p) => p as InboundEvent[],
  async send(i: SendInput) {
    const parts = [...(i.text ? [{ externalId: `mid.${++n}`, text: i.text }] : []), ...(i.attachments ?? []).map((a) => ({ externalId: `mid.${++n}`, attachment: a }))];
    if (beforeReturn) await beforeReturn(parts.map((p) => p.externalId));
    return { ok: true, externalId: parts.at(-1)?.externalId, ...(parts.length > 1 ? { parts } : {}) };
  },
  async fetchProfile() { return profile; },
};
registerAdapter(fakeMeta);

beforeEach(async () => {
  if (!db) return;
  await db.reset();
  await f.staff();
  await f.channel({ id: "c", externalId: "P", name: "Page thử", sendEnabled: true });
  await ingest("facebook", [ev("m.in1", "in", "Hộp trái cây giá bao nhiêu?", Date.now() - 5000)]);
});
const outs = async () => Message.findAll({ where: { conversationId: "c:conv:u1", direction: "out" }, order: [["at", "ASC"]] });

test("nhận tin: lưu tin, chống trùng, kênh lạ bị bỏ, hội thoại có mốc tin cuối của khách", { skip }, async () => {
  const r = await ingest("facebook", [ev("m.in1", "in", "x", 1)]);
  assert.deepEqual([r.stored, r.duplicates], [0, 1]);
  assert.equal(await Message.count(), 1);
  assert.equal((await ingest("facebook", [{ ...ev("x", "in", "y", 1), channelExternalId: "NOPE" }])).unknownChannel, 1);
  const c = (await Conversation.findByPk("c:conv:u1"))!;
  assert.equal(c.status, "open");
  assert.ok(c.lastInboundAt && c.lastMessageAt);
});

test("ghi đồng thời: 30 tin cùng lúc đều được ghi; nền tảng gửi lại cùng mã tin không tạo trùng", { skip }, async () => {
  await Promise.all(Array.from({ length: 30 }, (_, i) => ingest("facebook", [ev(`m.${i}`, "in", `tin ${i}`, Date.now() + i)])));
  assert.equal(await Message.count(), 31);
  assert.equal((await Message.findByPk("c:m.29"))!.text, "tin 29");
  const again = await ingest("facebook", [ev("m.in1", "in", "Hộp trái cây giá bao nhiêu?", Date.now() - 5000)]);
  assert.deepEqual([again.stored, again.duplicates], [0, 1]);
});

test("tin lịch sử: hội thoại mới ở trạng thái đã xong, không báo chưa đọc; khách nhắn mới thì mở lại", { skip }, async () => {
  await ingest("facebook", [ev("h1", "in", "cũ", 1000, [], "u9")], { history: true });
  const c = (await Conversation.findByPk("c:conv:u9"))!;
  assert.equal(c.status, "resolved");
  assert.equal(c.lastInboundHistory, true);
  assert.equal((await Message.findByPk("c:h1"))!.history, true);
  await ingest("facebook", [ev("h2", "in", "mới", Date.now(), [], "u9")]);
  const c2 = (await Conversation.findByPk("c:conv:u9"))!;
  assert.equal(c2.status, "open");
  assert.equal(c2.lastInboundHistory, null);
});

test("trả lời từ KP Chat: echo về sau thì bị chặn trùng; tin mang tên nhân viên; người gửi thành người phụ trách", { skip }, async () => {
  beforeReturn = null;
  assert.equal((await sendReply("c:conv:u1", { text: "Dạ 45.000đ ạ" }, f.ADMIN)).ok, true);
  const r = await ingest("facebook", [ev(`mid.${n}`, "out", "Dạ 45.000đ ạ", Date.now())]);
  assert.equal(r.duplicates, 1);
  const o = await outs();
  assert.equal(o.length, 1);
  assert.equal(o[0].senderUid, "admin");
  assert.equal((await Conversation.findByPk("c:conv:u1"))!.assigneeUid, "admin");
});

test("echo về TRƯỚC khi lời gọi gửi trả về: không tạo bản thứ hai, echo được gắn tên nhân viên", { skip }, async () => {
  beforeReturn = async (mids) => { await ingest("facebook", mids.map((m) => ev(m, "out", "Dạ 45.000đ ạ", Date.now()))); };
  assert.equal((await sendReply("c:conv:u1", { text: "Dạ 45.000đ ạ" }, f.ADMIN)).ok, true);
  beforeReturn = null;
  const o = await outs();
  assert.equal(o.length, 1);
  assert.equal(o[0].senderUid, "admin");
});

test("gửi chữ kèm 2 ảnh: lưu 3 tin với đúng mã; echo của cả 3 không làm trùng", { skip }, async () => {
  const imgs = [{ type: "image" as const, url: "https://x/api/media/a.png" }, { type: "image" as const, url: "https://x/api/media/b.png" }];
  assert.equal((await sendReply("c:conv:u1", { text: "Dạ ảnh hộp trái cây ạ", attachments: imgs }, f.ADMIN)).ok, true);
  const mids = [n - 2, n - 1, n].map((k) => `mid.${k}`);
  const r = await ingest("facebook", [ev(mids[0], "out", "Dạ ảnh hộp trái cây ạ", Date.now()), ev(mids[1], "out", "", Date.now(), [imgs[0]]), ev(mids[2], "out", "", Date.now(), [imgs[1]])]);
  assert.equal(r.duplicates, 3);
  const o = await outs();
  assert.deepEqual(o.map((m) => m.externalId), mids);
});

test("gửi tin: tin rỗng, kênh tắt gửi, người không có quyền bị từ chối", { skip }, async () => {
  assert.equal((await sendReply("c:conv:u1", { text: "  " }, f.ADMIN)).ok, false);
  assert.equal((await sendReply("c:conv:u1", { text: "x" }, f.LAN)).ok, false); // Lan không có quyền ở kênh này
  const { Channel } = await import("../../src/models");
  await Channel.update({ sendEnabled: false }, { where: { id: "c" } });
  const r = await sendReply("c:conv:u1", { text: "x" }, f.ADMIN);
  assert.deepEqual(r, { ok: false, error: "Kênh đang tắt gửi tin" });
});

test("ảnh khách gửi: tải về kho ảnh, đổi đường dẫn; chuyển hướng ra máy khác hoặc tệp không phải ảnh thì giữ nguyên", { skip }, async () => {
  const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40, 1)]);
  const good = "https://scontent.xx.fbcdn.net/good.png", redir = "https://scontent.xx.fbcdn.net/redir.png", html = "https://scontent.xx.fbcdn.net/x.html";
  const r = await ingest("facebook", [ev("m1", "in", "", Date.now(), [{ type: "image", url: good }, { type: "image", url: redir }, { type: "image", url: html }])]);
  assert.equal(r.newMedia.length, 3);
  const asked: string[] = [];
  const fx = (async (u: string) => {
    asked.push(u);
    if (u === redir) return new Response(null, { status: 302, headers: { location: "https://169.254.169.254/x" } });
    if (u === html) return new Response("<html>", { status: 200 });
    return new Response(PNG, { status: 200 });
  }) as unknown as typeof fetch;
  assert.equal(await localizeMedia(r.newMedia, fx), 1);
  const atts = (await Message.findByPk("c:m1"))!.attachments;
  assert.match(atts[0].url, /^\/api\/media\/[0-9a-f]{32}\.png$/);
  assert.deepEqual(readFileSync(path.join(process.env.KPCHAT_MEDIA_DIR!, atts[0].url.split("/").pop()!)), PNG);
  assert.equal(atts[1].url, redir);
  assert.equal(atts[2].url, html);
  assert.ok(!asked.some((u) => u.includes("169.254")));
});

test("hồ sơ khách: cần lấy khi chưa có tên; lấy xong thì ghi tên, ảnh và không báo nữa; lỗi thì không thử lại trong 1 giờ", { skip }, async () => {
  const r = await ingest("facebook", [ev("p1", "in", "hi", Date.now(), [], "u2")]);
  assert.deepEqual(r.needProfile, [{ contactId: "c:u2", channelId: "c", externalId: "u2" }]);
  profile = { name: "Nguyễn Văn A", avatarUrl: "https://cdn/x.jpg" };
  assert.equal(await enrichProfiles("facebook", r.needProfile), 1);
  const ct = (await Contact.findByPk("c:u2"))!;
  assert.deepEqual([ct.name, ct.avatarUrl], ["Nguyễn Văn A", "https://cdn/x.jpg"]);
  assert.equal((await ingest("facebook", [ev("p2", "in", "hi", Date.now(), [], "u2")])).needProfile.length, 0);
  profile = { error: "#100 x" };
  const r3 = await ingest("facebook", [ev("p3", "in", "hi", Date.now(), [], "u3")]);
  assert.equal(await enrichProfiles("facebook", r3.needProfile), 0);
  assert.equal((await Contact.findByPk("c:u3"))!.name, "u3");
  assert.equal((await ingest("facebook", [ev("p4", "in", "hi", Date.now(), [], "u3")])).needProfile.length, 0);
});

test("lấy lại ảnh: kênh không trả ảnh thì báo lý do; người không xem được hội thoại thì từ chối", { skip }, async () => {
  profile = { error: "Unsupported get request" };
  const bad = await refreshProfile("c:conv:u1", f.ADMIN);
  assert.equal(bad.ok, false);
  assert.match(!bad.ok ? bad.error : "", /Unsupported get request/);
  profile = { name: "Nguyễn Văn A", avatarUrl: "https://cdn/new.jpg" };
  assert.deepEqual(await refreshProfile("c:conv:u1", f.ADMIN), { ok: true, name: "Nguyễn Văn A", avatarUrl: "https://cdn/new.jpg" });
  assert.equal((await refreshProfile("c:conv:u1", { uid: "x", name: "X", role: "agent" })).ok, false);
});
