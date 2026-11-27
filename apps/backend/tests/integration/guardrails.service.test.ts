// Ràng buộc dự án trên service mới (Postgres thật): chatbot không tự gửi. Chuyển từ phần dùng kho của test/guardrails.test.ts và
// test/botsafety.test.ts (các ca thuần về luật chuyển người, KHONG_CHAC, hằng số ràng buộc vẫn ở test cũ).
import test, { after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { NO_DB, useTestDb } from "../helpers/db";

const db = await useTestDb();
const skip = db ? false : NO_DB;
const { registerAdapter } = await import("../../src/lib/adapter");
const { mockAdapter, sent } = await import("../../src/adapters/mock");
const { setModelProvider } = await import("../../src/lib/botmodel");
type ModelProvider = import("../../src/lib/botmodel").ModelProvider;
const { AUTO_SEND_OFF } = await import("@kp/shared/guardrails");
const { DEFAULT_INTRO } = await import("../../src/lib/chatbot");
const { saveBot, getBot } = await import("../../src/services/chatbot.service");
const { runBot } = await import("../../src/services/botauto.service");
const { ingest } = await import("../../src/services/ingest.service");
const { saveEvalSet, startEvalRun } = await import("../../src/services/botevals.service");
const { Bot, BotDraft, KnowledgeDoc, Message } = await import("../../src/models");
const f = await import("../helpers/factories");
registerAdapter(mockAdapter);
after(async () => { setModelProvider(undefined); await db?.close(); });

beforeEach(async () => {
  sent.length = 0;
  if (!db) return;
  await db.reset();
  await f.channel({ id: "c", externalId: "P", name: "Page thử", sendEnabled: true });
});
const fake: ModelProvider = { id: "fake", async complete() { return { ok: true, text: "Dạ hộp trái cây 200g giá 45.000đ ạ.", usage: { input: 1, output: 1 } }; } };

test("không tạo được chatbot ở chế độ Tự trả lời", { skip }, async () => {
  assert.deepEqual(await saveBot({ name: "Xuxi", type: "new", mode: "auto", channelIds: ["c"] }), { ok: false, error: AUTO_SEND_OFF });
  assert.equal((await saveBot({ name: "Xuxi", type: "new", mode: "draft", channelIds: ["c"] })).ok, true);
});

test("chatbot bị ghi nhầm chế độ auto trong bảng vẫn chỉ soạn nháp, không gửi gì cho khách", { skip }, async () => {
  setModelProvider(fake);
  await Bot.create({ id: "b", name: "Xuxi", description: null, brandId: null, type: "new", channelIds: ["c"], stages: null, mode: "auto", tone: "", instructions: "",
    adviceInline: null, docIds: [], useTemplates: true, model: "claude-haiku-5-5", handoffMsg: null, intro: DEFAULT_INTRO, at: 1 });
  assert.equal((await getBot("b"))?.mode, "draft", "đọc thành Soạn nháp");
  await ingest("facebook", mockAdapter.parse({ page: "P", user: "u1", mid: "m1", text: "Hộp trái cây giá bao nhiêu?", ts: Date.now() - 1000 }));
  const r = await runBot("c:conv:u1");
  assert.equal(r.ok, true);
  assert.equal(sent.length, 0, "không có tin nào gửi cho khách");
  const drafts = await BotDraft.findAll();
  assert.equal(drafts.length, 1);
  assert.equal(drafts[0].status, "pending", "nháp chờ nhân viên duyệt");
  assert.equal(await Message.count({ where: { bot: true } }), 0, "không có tin nào mang dấu bot");
});

test("người chấm thấy đủ kiến thức chatbot thấy (không cắt ở 14.000 ký tự), để không chấm nhầm thông tin đúng là bịa", { skip }, async () => {
  await KnowledgeDoc.create({ id: "d1", title: "Sản phẩm", body: "x".repeat(15000), at: 1, source: null, category: null, channelIds: null, brandId: null, order: 0 });
  await KnowledgeDoc.create({ id: "d2", title: "Giao hàng", body: "Giảm 20k phí ship cho đơn trên 290k", at: 1, source: null, category: null, channelIds: null, brandId: null, order: 1 });
  await Bot.create({ id: "b", name: "B", description: null, brandId: null, type: "new", channelIds: ["c"], stages: null, mode: "draft", tone: "", instructions: "",
    adviceInline: null, docIds: ["d1", "d2"], useTemplates: false, model: "m", handoffMsg: null, intro: "", at: 0 });
  const set = await saveEvalSet({ name: "Thử", botId: "b", items: [{ group: "Giao hàng", question: "Phí ship sao?", expect: "answer" }] });
  assert.ok(set.ok);
  const seen: string[] = [];
  const provider: ModelProvider = { id: "f", async complete(req) { seen.push(req.messages[0].content); return { ok: true, text: seen.length === 1 ? "Dạ giảm 20k phí ship cho đơn trên 290k ạ" : '{"hoi_nhu_cau":null,"dung_thong_tin":2,"goi_y_dung":null,"xu_ly_tu_choi":null,"buoc_tiep":1,"giong":2,"ngan_gon":2,"why":"ok"}', usage: { input: 1, output: 1 } }; } };
  const r = await startEvalRun(set.ok ? set.set.id : "", { judge: true, provider });
  assert.ok(r.ok);
  if (r.ok) await r.done;
  assert.match(seen[1], /Giảm 20k phí ship cho đơn trên 290k/, "người chấm thấy tài liệu thứ hai");
});
