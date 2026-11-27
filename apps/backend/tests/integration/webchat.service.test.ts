// Khung chat web trên Postgres thật: tạo và sửa kênh, tìm kênh theo khóa, khách nhắn, đọc tin của phiên, ảnh kèm tin, báo chờ nhân viên.
// Chuyển từ phần dùng kho của test/webchat.test.ts (phần thuần ở tests/unit/webchat.test.ts).
import test, { after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NO_DB, useTestDb } from "../helpers/db";

process.env.KPCHAT_MEDIA_DIR = mkdtempSync(join(tmpdir(), "kpweb-"));
const db = await useTestDb();
const skip = db ? false : NO_DB;
const { registerAdapter } = await import("../../src/lib/adapter");
const { webAdapter } = await import("../../src/adapters/web");
const { newSid, webCfg, webUpload, WEB_LIMITS } = await import("../../src/lib/webchat");
const { createWebChannel, updateWebChannel, webChannel, webHandoff, webMessages, webSend } = await import("../../src/services/webchat.service");
const { sendReply } = await import("../../src/services/send.service");
const { BotDraft, Channel, ChannelMember, Contact, Conversation, Message } = await import("../../src/models");
const f = await import("../helpers/factories");
const { LAN } = f;
registerAdapter(webAdapter);
after(async () => { await db?.close(); });

beforeEach(async () => {
  if (!db) return;
  await db.reset();
  await f.staff();
});
const mk = async (extra: Record<string, unknown> = {}) => {
  const r = await createWebChannel({ name: "Website XuXi", ...extra });
  assert.equal(r.ok, true, JSON.stringify(r));
  const ch = r.ok ? r.channel : (null as never);
  return { ch, key: ch.externalId };
};

test("tạo khung chat web: khóa công khai 32 ký tự, mặc định hợp lý, kiểm tra dữ liệu", { skip }, async () => {
  const { ch, key } = await mk();
  assert.match(key, /^[a-f0-9]{32}$/);
  assert.equal(ch.kind, "web");
  assert.equal(ch.sendEnabled, true);
  assert.deepEqual(webCfg(ch), { title: "Chat với shop", greeting: "Xin chào! Mình có thể giúp gì cho bạn?", color: "#1E3A8A", origins: [], position: "right" });
  assert.equal((await createWebChannel({ name: "" })).ok, false);
  assert.equal((await createWebChannel({ name: "x", color: "đỏ" })).ok, false);
  assert.equal(await Channel.count(), 1, "dữ liệu sai không tạo kênh");
  const ok = await createWebChannel({ name: "x", origins: "xuxifruit.com\nhttps://Shop.LabanFood.com/trang?a=1, http://localhost:3000", position: "left", color: "#16A34A" });
  assert.equal(ok.ok, true);
  const saved = await webChannel(ok.ok ? ok.channel.externalId : "");
  assert.deepEqual(webCfg(saved!).origins, ["https://xuxifruit.com", "https://shop.labanfood.com", "http://localhost:3000"]);
  assert.equal(webCfg(saved!).position, "left");
});

test("sửa cấu hình khung chat; kênh khác loại không sửa được", { skip }, async () => {
  const { ch } = await mk();
  const u = await updateWebChannel(ch.id, { title: "Trợ lý AI", greeting: "Chào bạn", origins: "https://a.com" });
  assert.equal(u.ok, true);
  const row = (await Channel.findByPk(ch.id))!;
  assert.equal(webCfg({ meta: row.meta ?? undefined }).title, "Trợ lý AI");
  assert.equal(row.externalId, ch.externalId, "khóa không đổi khi sửa");
  assert.equal(row.name, "Website XuXi", "không gửi tên thì giữ tên cũ");
  await f.channel({ id: "fb", externalId: "P", name: "Fan" });
  assert.equal((await updateWebChannel("fb", { name: "x" })).ok, false);
});

test("tìm kênh theo khóa: sai định dạng, không tồn tại, đã tắt, kênh khác loại đều không thấy", { skip }, async () => {
  const { ch, key } = await mk();
  assert.equal((await webChannel(key))?.id, ch.id);
  for (const k of ["", "abc", "G".repeat(32), null, undefined, 5, key.toUpperCase()]) assert.equal(await webChannel(k), null, String(k));
  await Channel.update({ off: true }, { where: { id: ch.id } });
  assert.equal(await webChannel(key), null);
  await Channel.update({ off: false }, { where: { id: ch.id } });
  await f.channel({ id: "fb", externalId: "a".repeat(32), name: "Fan" });
  assert.equal(await webChannel("a".repeat(32)), null);
});

test("khách nhắn: tin vào hộp thư thành hội thoại web, có tên mặc định; tin rỗng hoặc quá dài bị từ chối", { skip }, async () => {
  const { ch, key } = await mk();
  const sid = newSid(key);
  const r = await webSend(ch, sid, { text: "  Cho mình hỏi giá  ", name: "" });
  assert.equal(r.ok, true);
  const conv = await Conversation.findByPk(`${ch.id}:conv:${sid}`);
  assert.ok(conv);
  assert.ok(conv.lastInboundAt);
  assert.equal((await Contact.findByPk(`${ch.id}:${sid}`))!.name, `Khách web ${sid.slice(0, 4)}`);
  assert.equal((await Message.findOne())!.text, "Cho mình hỏi giá");
  assert.equal((await webSend(ch, sid, { text: "   " })).ok, false);
  const long = await webSend(ch, sid, { text: "x".repeat(WEB_LIMITS.text + 1) });
  assert.equal(long.ok, false);
  assert.equal(!long.ok && long.status, 400);
  // tên do khách nhập bị rút gọn và làm sạch khoảng trắng
  const sid2 = newSid(key);
  await webSend(ch, sid2, { text: "hi", name: "  Nguyễn    Văn   A" + "z".repeat(100) });
  assert.ok((await Contact.findByPk(`${ch.id}:${sid2}`))!.name.length <= WEB_LIMITS.visitorName);
});

test("ngôn ngữ khách (en, ko, zh, ru) được ghi vào hồ sơ; giá trị lạ bị bỏ", { skip }, async () => {
  const { ch, key } = await mk();
  const sid = newSid(key);
  await webSend(ch, sid, { text: "How much?", lang: "EN" });
  assert.equal((await Contact.findByPk(`${ch.id}:${sid}`))!.lang, "en");
  const sid2 = newSid(key);
  await webSend(ch, sid2, { text: "hi", lang: "klingon" });
  assert.equal((await Contact.findByPk(`${ch.id}:${sid2}`))!.lang, null);
});

test("giới hạn tần suất: quá số tin trong 10 phút thì từ chối; hết cửa sổ thì cho lại", { skip }, async () => {
  const { ch, key } = await mk();
  const sid = newSid(key);
  const t0 = Date.now();
  for (let i = 0; i < WEB_LIMITS.perSid10min; i++) assert.equal((await webSend(ch, sid, { text: `tin ${i}` }, "", t0 + i)).ok, true);
  const over = await webSend(ch, sid, { text: "thêm" }, "", t0 + 100);
  assert.equal(over.ok, false);
  assert.equal(!over.ok && over.status, 429);
  assert.equal((await webSend(ch, sid, { text: "sau 11 phút" }, "", t0 + 11 * 60_000)).ok, true);
  assert.equal(await Message.count(), WEB_LIMITS.perSid10min + 1);
});

test("khách chỉ đọc được tin của phiên mình, không thấy ghi chú nội bộ; nhân viên và bot trả lời hiện đúng nhãn", { skip }, async () => {
  const { ch, key } = await mk();
  const sid = newSid(key), other = newSid(key);
  const convId = `${ch.id}:conv:${sid}`;
  await webSend(ch, sid, { text: "Cho mình hỏi giá", lang: "vi" }, "", Date.now() - 5000);
  await webSend(ch, other, { text: "Tin của người khác" }, "", Date.now() - 4000);
  // nhân viên trả lời qua hộp thư (sendReply đi qua adapter web)
  await ChannelMember.create({ channelId: ch.id, uid: "lan", level: "send" });
  const rep = await sendReply(convId, { text: "Dạ giá 50.000đ ạ" }, LAN);
  assert.equal(rep.ok, true, JSON.stringify(rep));
  await f.message({ convId, ext: "note", direction: "out", text: "BÍ MẬT", at: Date.now(), internal: true, senderUid: "lan" });
  await f.message({ convId, ext: "botm", direction: "out", text: "Dạ em là bot", at: Date.now() + 1, bot: true });
  const list = await webMessages(ch, sid);
  assert.deepEqual(list.map((m) => [m.from, m.text]), [["visitor", "Cho mình hỏi giá"], ["agent", "Dạ giá 50.000đ ạ"], ["bot", "Dạ em là bot"]]);
  assert.ok(!JSON.stringify(list).includes("BÍ MẬT"));
  assert.ok(!JSON.stringify(list).includes("người khác"));
  assert.deepEqual((await webMessages(ch, sid, list[1].at)).map((m) => m.from), ["bot"]);
});

test("chatbot tự trả lời cho khách web", { skip: "Tự trả lời đã tắt theo ràng buộc dự án: chatbot không tự gửi (packages/shared/src/guardrails.ts)" }, () => {});

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 73, 72, 68, 82]);
const JPG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70, 0, 1, 1]);

test("khách tải ảnh lên rồi gửi kèm tin: ảnh vào hội thoại, nhân viên thấy ảnh, khách thấy lại khi tải tin", { skip }, async () => {
  const { ch } = await mk();
  const sid = newSid(ch.externalId);
  const up = await webUpload(sid, PNG, "https://kp.example/", "1.1.1.1");
  const url = up.ok ? up.url : "";
  const r = await webSend(ch, sid, { images: [url] }, "1.1.1.1", Date.now(), "https://kp.example");
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(r.ok ? r.message.images : [], [url]);
  const m = (await Message.findOne())!;
  assert.deepEqual(m.attachments, [{ type: "image", url }]);
  assert.equal(m.text, "");
  assert.deepEqual((await webMessages(ch, sid)).at(-1)?.images, [url]);
  assert.equal((await webSend(ch, sid, { text: "cái này ạ", images: [url] }, "", Date.now(), "https://kp.example")).ok, true);
});

test("ảnh khách: chỉ nhận ảnh đã tải lên KP Chat; địa chỉ ngoài, mã giả, quá 3 ảnh đều bị từ chối", { skip }, async () => {
  const { ch } = await mk();
  const sid = newSid(ch.externalId);
  const bad = (images: unknown) => webSend(ch, sid, { text: "x", images }, "", Date.now(), "https://kp.example");
  for (const images of [["https://evil.example/a.png"], ["https://kp.example/api/media/" + "a".repeat(32) + ".png"], ["https://kp.example/api/media/../../chat.json"], "https://x/y.png", [123], [{ url: "x" }]]) {
    assert.equal((await bad(images)).ok, false, JSON.stringify(images));
  }
  const ok = await webUpload(sid, JPG, "https://kp.example");
  const u = ok.ok ? ok.url : "";
  assert.equal((await bad([u, u, u, u])).ok, false, "tối đa 3 ảnh");
  assert.equal(await Message.count(), 0, "không có tin nào lọt vào kho");
  // địa chỉ khách gửi được dựng lại theo máy chủ, không giữ nguyên tên miền khách khai
  const r = await webSend(ch, sid, { images: [u.replace("https://kp.example", "https://khac.example") + "?x=1"] }, "", Date.now(), "https://kp.example");
  assert.deepEqual(r.ok ? r.message.images : [], [u]);
  assert.equal((await webSend(ch, sid, { text: " ", images: [] }, "", Date.now(), "https://kp.example")).ok, false);
});

test("khách chờ nhân viên: sau khi bot chuyển người thì khung chat báo, nhân viên trả lời thì hết báo; phiên khác không bị ảnh hưởng", { skip }, async () => {
  const { ch } = await mk();
  const sid = newSid(ch.externalId), other = newSid(ch.externalId);
  assert.equal(await webHandoff(ch, sid), false);
  const t = Date.now();
  await webSend(ch, sid, { text: "Cho mình khiếu nại" }, "", t);
  const convId = `${ch.id}:conv:${sid}`;
  await BotDraft.create({ id: "d1", botId: null, conversationId: convId, channelId: ch.id, forInboundAt: t, kind: "handoff", text: "", note: null, unsure: null, reason: "Khiếu nại",
    status: "handed", asked: null, shadow: false, model: null, usage: null, at: t + 1000, decidedAt: null, decidedBy: null });
  assert.equal(await webHandoff(ch, sid, t + 2000), true);
  assert.equal(await webHandoff(ch, other, t + 2000), false);
  await f.message({ convId, ext: "staff1", direction: "out", text: "Dạ em xin lỗi", at: t + 5000, senderUid: "lan" });
  assert.equal(await webHandoff(ch, sid, t + 6000), false, "có người trả lời thì thôi báo");
});
