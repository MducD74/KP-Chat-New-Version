// Xem thử chatbot trên Postgres thật. Chuyển từ phần dùng dữ liệu của test/botpreview.test.ts (kiểm tin thử và hạn mức vẫn ở test cũ).
import test, { after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { NO_DB, useTestDb } from "../helpers/db";

const db = await useTestDb();
const skip = db ? false : NO_DB;
type ModelProvider = import("../../src/lib/botmodel").ModelProvider;
type ModelRequest = import("../../src/lib/botmodel").ModelRequest;
const { previewChat, resetPreviewBudget } = await import("../../src/services/botpreview.service");
const { ensureScripts, saveScript } = await import("../../src/services/script.service");
const { Bot, BotDraft, Brand, Conversation, KnowledgeDoc, Message } = await import("../../src/models");
const f = await import("../helpers/factories");
after(async () => { await db?.close(); });

beforeEach(async () => {
  resetPreviewBudget();
  if (!db) return;
  await db.reset();
  await f.channel({ id: "c", kind: "web", name: "Web shop" });
  for (const [i, [id, title, body]] of [["d1", "Bảng giá", "Giỏ quà 299k"], ["d2", "Chính sách ship", "Ship theo app"]].entries()) {
    await KnowledgeDoc.create({ id, title, body, at: 1, source: null, category: null, channelIds: null, brandId: null, order: i });
  }
  await Bot.create({ id: "b1", name: "Xuxi", description: null, brandId: null, type: "new", channelIds: ["c"], stages: null, mode: "off", tone: "Lịch sự, trang trọng", instructions: "Đã lưu",
    adviceInline: null, docIds: ["d1"], useTemplates: false, model: "claude-haiku-5-5", handoffMsg: null, intro: "", at: 5 });
});
const fake = (text: string, calls: ModelRequest[] = []): ModelProvider => ({ id: "fake", async complete(req) { calls.push(req); return { ok: true, text, usage: { input: 10, output: 5 } }; } });
const user = (content: string) => [{ role: "user" as const, content }];

test("xem thử dùng cấu hình ĐANG SỬA, không phải bản đã lưu, và không ghi gì vào dữ liệu", { skip }, async () => {
  const calls: ModelRequest[] = [];
  const r = await previewChat({ botId: "b1", form: { name: "Xuxi", type: "new", mode: "draft", tone: "Nhiệt tình, vui vẻ", instructions: "Quy tắc đang sửa", docIds: ["d2"], useTemplates: false, model: "claude-sonnet-5-5" }, messages: user("Giao hàng sao?") }, { provider: fake("Dạ ship theo app ạ.\nGHI_CHU: khách hỏi ship", calls) });
  assert.deepEqual(r, { ok: true, kind: "reply", text: "Dạ ship theo app ạ.", note: "khách hỏi ship", usage: { input: 10, output: 5 } });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].model, "claude-sonnet-5-5");
  assert.match(calls[0].system, /GIỌNG ĐIỆU: Nhiệt tình, vui vẻ/);
  assert.match(calls[0].system, /Quy tắc đang sửa/); assert.doesNotMatch(calls[0].system, /Đã lưu/);
  assert.match(calls[0].system, /### Chính sách ship/); assert.doesNotMatch(calls[0].system, /### Bảng giá/);
  assert.match(calls[0].system, /HÔM NAY:/);
  assert.match(calls[0].system, /kênh Web shop/, "dùng tên kênh của chatbot");
  assert.deepEqual(calls[0].messages, user("Giao hàng sao?"));
  assert.equal((await Bot.findByPk("b1"))!.instructions, "Đã lưu", "không đổi chatbot đã lưu");
  assert.equal(await BotDraft.count() + await Message.count() + await Conversation.count(), 0, "không tạo nháp, tin, hội thoại");
});

test("xem thử: luật chuyển người cứng không gọi mô hình; mô hình trả CHUYEN_NGUOI thì báo chuyển người", { skip }, async () => {
  const calls: ModelRequest[] = [];
  const hard = await previewChat({ form: {}, messages: user("Cho tôi gặp nhân viên thật, tôi muốn hoàn tiền.") }, { provider: fake("x", calls) });
  assert.equal(hard.ok && hard.kind, "handoff"); assert.equal(calls.length, 0);
  const soft = await previewChat({ form: {}, messages: user("Giảm cho em 30% nhé") }, { provider: fake("Dạ em nhờ nhân viên.\nCHUYEN_NGUOI: khách đòi giảm giá") });
  assert.deepEqual(soft.ok && soft.kind === "handoff" ? soft.reason : null, "khách đòi giảm giá");
});

test("xem thử: kịch bản riêng của chatbot đã lưu vào lời nhắc; chatbot chưa lưu thì không có", { skip }, async () => {
  await ensureScripts();
  await saveScript({ lib: "sale", title: "Chê đắt", when: "Khách chê giá", body: "K: đắt\nB: Dạ ạ", botId: "b1" });
  const calls: ModelRequest[] = [];
  await previewChat({ botId: "b1", form: {}, messages: user("Món này có gì") }, { provider: fake("ok", calls) });
  await previewChat({ form: {}, messages: user("Món này có gì") }, { provider: fake("ok", calls) });
  assert.match(calls[0].system, /KỊCH BẢN TƯ VẤN CỦA CHATBOT NÀY/); assert.match(calls[0].system, /### Chê đắt/);
  assert.doesNotMatch(calls[1].system, /KỊCH BẢN TƯ VẤN/);
});

test("xem thử: chưa có khóa mô hình thì báo; giá trị lạ trong form dùng mặc định", { skip }, async () => {
  assert.equal((await previewChat({ form: {}, messages: user("Chào") }, { provider: null })).ok, false);
  const calls: ModelRequest[] = [];
  await previewChat({ botId: "khong-co", form: { model: "gpt-x", type: "lạ", docIds: ["d1", "zzz"], channelIds: ["c", "zzz"], mode: "auto" }, messages: user("Chào") }, { provider: fake("ok", calls) });
  assert.equal(calls[0].model, "claude-haiku-5-5");
  assert.match(calls[0].system, /### Bảng giá/);
  assert.match(calls[0].system, /Cách tư vấn khách mới/);
});

test("xem thử dùng hồ sơ thương hiệu và bộ lọc tài liệu của thương hiệu đang chọn", { skip }, async () => {
  await Brand.create({ id: "br1", name: "Xuxi", note: null, website: null, channelIds: ["c"], kind: null, profile: { delivery: "Giao nội thành, ship theo app." }, profileAt: null, at: 1, order: 1 });
  await Brand.create({ id: "br2", name: "Labanfood", note: null, website: null, channelIds: [], kind: null, profile: null, profileAt: null, at: 1, order: 2 });
  await KnowledgeDoc.update({ brandId: "br2" }, { where: { id: "d1" } });
  await KnowledgeDoc.update({ brandId: "br1" }, { where: { id: "d2" } });
  const calls: ModelRequest[] = [];
  await previewChat({ form: { brandId: "br1", docIds: ["d1", "d2"] }, messages: user("Giao hàng sao?") }, { provider: fake("ok", calls) });
  assert.match(calls[0].system, /THÔNG TIN CHÍNH THỨC CỦA XUXI[\s\S]*Giao nội thành, ship theo app\./);
  assert.match(calls[0].system, /### Chính sách ship/); assert.doesNotMatch(calls[0].system, /### Bảng giá/, "tài liệu thương hiệu khác bị lọc");
});

test("botpreview.service.ts không có đường gửi tin, không ghi dữ liệu", () => {
  const src = readFileSync(new URL("../../src/services/botpreview.service.ts", import.meta.url), "utf8").replace(/^\/\/.*$/gm, "");
  assert.doesNotMatch(src, /from "\.\/(send|ingest|conversation)\.service"/);
  assert.doesNotMatch(src, /sendMessage|sendReply|\.create\(|\.update\(|\.destroy\(|upsert/);
});
