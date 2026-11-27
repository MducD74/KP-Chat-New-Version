// Chọn chatbot cho hội thoại, trạng thái chatbot trong danh sách, giai đoạn CRM, báo đang gõ trên Postgres thật. Chuyển từ test/botassign.test.ts.
// Ràng buộc dự án: chatbot không tự gửi, chế độ "auto" đọc thành "draft". Các ca chỉ đúng với chế độ tự trả lời (luật dừng autoGuard,
// hạn mức tin của bot, trạng thái "đang trả lời") không còn áp dụng nên bỏ qua.
import test, { after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { NO_DB, useTestDb } from "../helpers/db";

const db = await useTestDb();
const skip = db ? false : NO_DB;
const AUTO_OFF = "Tự trả lời đã tắt theo ràng buộc dự án: chatbot không tự gửi (packages/shared/src/guardrails.ts)";
const { botStages, DEFAULT_BOT_STAGES } = await import("../../src/lib/chatbot");
const { pickBot, saveBot } = await import("../../src/services/chatbot.service");
const { botAssignInfo, markTyping, setBotAssign } = await import("../../src/services/botreview.service");
const { updateConversation, loadConversation } = await import("../../src/services/conversation.service");
const { listConversations } = await import("../../src/services/inbox.service");
const { Bot, BotDraft, Conversation, Message, Setting } = await import("../../src/models");
const f = await import("../helpers/factories");
const { ADMIN, LAN, HAI } = f;
after(async () => { await db?.close(); });

const T0 = 1_700_000_000_000;
const NOW = T0 + 60_000;
const V = "c:conv:k";
const mkBot = (id: string, over: Record<string, unknown> = {}) => Bot.create({
  id, name: `Bot ${id}`, description: null, brandId: null, type: "new", channelIds: ["c"], stages: null, mode: "auto", tone: "", instructions: "",
  adviceInline: null, docIds: [], useTemplates: false, model: "m", handoffMsg: null, intro: "", at: Number(id.replace(/\D/g, "")) || 1, ...over,
} as never);
beforeEach(async () => {
  if (!db) return;
  await db.reset();
  await f.staff();
  await f.channel({ id: "c", externalId: "P", name: "Fanpage", sendEnabled: true, access: { lan: "send", hai: "view" } });
  await f.conversation({ channelId: "c", user: "k", name: "Khách A", lastInboundAt: T0, lastMessageAt: T0 });
  await f.message({ convId: V, ext: "m", direction: "in", text: "hi", at: T0 });
  await mkBot("b1");
  await mkBot("b2", { type: "care", name: "Bot chăm sóc" });
  await mkBot("b3", { name: "Bot nháp", mode: "draft" });
  await mkBot("b4", { name: "Bot tắt", mode: "off" });
});
const conv = async () => (await Conversation.findByPk(V))!;
const setConv = (patch: Record<string, unknown>) => Conversation.update(patch, { where: { id: V } });
// Danh sách hội thoại tính theo giờ hiện tại: đặt giờ giả cho đúng mốc của test
async function atNow<T>(fn: () => Promise<T>): Promise<T> {
  const real = Date.now; Date.now = () => NOW;
  try { return await fn(); } finally { Date.now = real; }
}
const first = () => atNow(async () => (await listConversations({ actor: ADMIN, status: "all" })).items[0]);

test("chọn chatbot cho hội thoại: theo kênh như cũ; chọn tay một chatbot; không dùng bot; chatbot đã tắt thì không trả lời", { skip }, async () => {
  assert.equal((await pickBot(V, NOW))?.id, "b1", "mặc định theo kênh và loại khách");
  assert.equal((await setBotAssign(V, { bot: "b2" }, LAN)).ok, true);
  assert.equal((await pickBot(V, NOW))?.id, "b2", "chọn tay chatbot chăm sóc dù khách mới");
  await setBotAssign(V, { bot: "b4" }, LAN);
  assert.equal(await pickBot(V, NOW), null, "chatbot đang tắt thì bot không trả lời");
  assert.equal((await pickBot(V, NOW, { any: true }))?.id, "b4", "nút Gợi ý vẫn dùng được");
  await setBotAssign(V, { bot: "none" }, LAN);
  assert.equal(await pickBot(V, NOW), null, "không dùng bot");
  assert.ok(await pickBot(V, NOW, { any: true }), "nhân viên vẫn xin gợi ý được");
  await setBotAssign(V, { bot: "" }, LAN);
  assert.equal((await conv()).botSel, null, "về theo kênh thì xóa lựa chọn");
  assert.equal((await pickBot(V, NOW))?.id, "b1");
});

test("phân công chatbot: kiểm chatbot thuộc kênh, chỉ người có quyền, ghi lịch sử", { skip }, async () => {
  await mkBot("b9", { channelIds: ["khac"] });
  assert.equal((await setBotAssign(V, { bot: "b9" }, LAN)).ok, false, "chatbot kênh khác");
  assert.equal((await setBotAssign(V, { bot: "không có" }, LAN)).ok, false);
  assert.equal((await setBotAssign(V, { bot: "b3" }, HAI)).ok, false, "chỉ xem thì không đổi được");
  assert.equal((await setBotAssign("không có", { bot: "b3" }, LAN)).ok, false);
  assert.equal((await conv()).botSel, null);
  await setBotAssign(V, { bot: "b3" }, LAN);
  await setBotAssign(V, { bot: "b3" }, LAN); // không đổi: không ghi thêm
  await setBotAssign(V, { bot: "none", withStaff: true }, ADMIN);
  assert.equal((await conv()).botSel?.withStaff, undefined, "không dùng bot thì không có 'cùng trả lời'");
  assert.deepEqual(((await loadConversation(V))!.log ?? []).map((l) => l.text), ["Chatbot phụ trách: theo kênh → Bot nháp", "Chatbot phụ trách: Bot nháp → không dùng chatbot"]);
});

test("nhân viên và chatbot cùng phụ trách: luật nhường người của chế độ tự trả lời", { skip: AUTO_OFF }, () => {});

test("thông tin phân công trả về các chatbot của kênh, lựa chọn hiện tại và chatbot sẽ trả lời; kênh chưa có chatbot thì không có", { skip }, async () => {
  const a = (await botAssignInfo(V, NOW))!;
  assert.deepEqual(a.options.map((o) => o.id), ["b1", "b2", "b3", "b4"]);
  assert.equal(a.options[0].mode, "draft", "chế độ auto cũ đọc thành draft");
  assert.equal(a.sel, "");
  assert.equal(a.picked?.id, "b1");
  assert.equal(a.auto?.id, "b1", "chatbot tự động theo giai đoạn");
  await setBotAssign(V, { bot: "none" }, LAN);
  const n = (await botAssignInfo(V, NOW))!;
  assert.deepEqual([n.sel, n.picked], ["none", null]);
  assert.equal(n.auto?.id, "b1", "không dùng chatbot thì vẫn biết chatbot tự động là ai");
  await setBotAssign(V, { bot: "b2" }, LAN);
  const m = (await botAssignInfo(V, NOW))!;
  assert.deepEqual([m.picked?.id, m.auto?.id], ["b2", "b1"], "chọn tay b2 nhưng tự động vẫn là b1");
  await Bot.destroy({ where: {} });
  assert.equal(await botAssignInfo(V, NOW), null);
});

test("danh sách hội thoại có chip chatbot đang soạn nháp; không hiện khi đã tiếp quản, đã xong, hay hệ thống tạm dừng", { skip }, async () => {
  const chip = async () => { const b = (await first()).bot; return b && b.state !== "paused" ? b : undefined; };
  assert.deepEqual(await chip(), { id: "b1", name: "Bot b1", mode: "draft", withStaff: false, state: "suggesting" });
  await setBotAssign(V, { bot: "b3" }, LAN);
  assert.deepEqual(await chip(), { id: "b3", name: "Bot nháp", mode: "draft", withStaff: false, state: "suggesting" });
  await setBotAssign(V, { bot: "" }, LAN);
  await setConv({ assigneeUid: "lan", autoAssigned: false });
  assert.deepEqual(await chip(), { id: "b1", name: "Bot b1", mode: "draft", withStaff: false, state: "suggesting" }, "soạn nháp không nhường người: nhân viên vẫn thấy gợi ý");
  await setBotAssign(V, { bot: "", withStaff: true }, LAN);
  assert.equal((await chip())?.withStaff, true);
  await setConv({ botCtl: { off: true, by: "lan", at: NOW } });
  assert.equal(await chip(), undefined, "đã tiếp quản");
  await setConv({ botCtl: null, status: "resolved" });
  assert.equal(await chip(), undefined, "đã xong");
  await setConv({ status: "open" });
  await Setting.upsert({ key: "bot", value: { paused: true } });
  assert.equal(await chip(), undefined, "tạm dừng toàn hệ thống");
  assert.equal((await first()).bot?.state, "paused");
});

test("danh sách hội thoại có trạng thái chatbot: gợi ý, tạm dừng (đã tiếp quản, hệ thống dừng), cần người, không có", { skip }, async () => {
  const st = async () => { const it = await first(); return [it.botState, it.bot?.state, it.bot?.id]; };
  assert.deepEqual(await st(), ["suggesting", "suggesting", "b1"]);
  await setConv({ botCtl: { off: true, by: "lan", at: NOW } });
  assert.equal((await st())[0], "paused", "đã tiếp quản");
  await setConv({ botCtl: null });
  await Setting.upsert({ key: "bot", value: { paused: true } });
  assert.equal((await st())[0], "paused", "hệ thống tạm dừng chatbot");
  await Setting.upsert({ key: "bot", value: {} });
  await BotDraft.create({ id: "d1", botId: null, conversationId: V, channelId: "c", forInboundAt: T0, kind: "handoff", text: "", note: null, unsure: null, reason: "Khiếu nại",
    status: "handed", asked: null, shadow: false, model: null, usage: null, at: NOW - 1000, decidedAt: null, decidedBy: null });
  assert.equal((await st())[0], "need", "bot đã chuyển người thì là cần người");
  await Bot.destroy({ where: {} });
  assert.deepEqual(await st(), ["need", undefined, undefined], "không còn chatbot nào nhưng vẫn còn ca cần người");
  await BotDraft.destroy({ where: {} });
  assert.deepEqual(await st(), ["none", undefined, undefined]);
});

test("bot chạm hạn mức tin trong 24 giờ", { skip: AUTO_OFF }, () => {});

test("trợ lý AI chọn theo Giai đoạn CRM của khách: Chuyển đổi giao cho chăm sóc, Mới đến Gần chốt giao cho chốt sale, chưa có giai đoạn thì theo luật khách mới/cũ", { skip }, async () => {
  assert.deepEqual(DEFAULT_BOT_STAGES, { new: ["new", "interest", "potential", "near"], care: ["won"] });
  assert.deepEqual(botStages({ type: "care", stages: ["won", "lost"] }), ["won", "lost"]);
  const pick = async (stage: string | null, now = NOW) => { await setConv({ stage }); return (await pickBot(V, now))?.id; };
  assert.equal(await pick(null), "b1", "chưa có giai đoạn, khách mới (dưới 7 ngày): chốt sale");
  assert.equal(await pick("near"), "b1");
  assert.equal(await pick("won"), "b2", "khách đã mua dù hội thoại mới thì giao cho trợ lý chăm sóc");
  assert.equal(await pick("lost"), "b1", "Mất/Spam không trợ lý nào phụ trách: dùng luật cũ");
  const later = T0 + 30 * 24 * 3600_000;
  assert.equal(await pick(null, later), "b2", "chưa có giai đoạn, khách cũ: chăm sóc");
  assert.equal(await pick("interest", later), "b1", "có giai đoạn thì theo giai đoạn");
  // nhân viên chọn tay vẫn thắng giai đoạn
  await setConv({ botSel: { botId: "b2", by: "lan", at: 1 } });
  assert.equal((await pickBot(V, later))?.id, "b2");
  await setConv({ botSel: { none: true, by: "lan", at: 1 } });
  assert.equal(await pickBot(V, later), null);
  // chatbot phụ trách giai đoạn đang tắt: không trả lời, nhưng nút Gợi ý vẫn dùng được
  await setConv({ botSel: null, stage: "won" });
  await Bot.update({ mode: "off" }, { where: { id: "b2" } });
  assert.equal((await pickBot(V, NOW))?.id, "b1", "chatbot chăm sóc tắt thì rơi về luật cũ");
  assert.equal((await pickBot(V, NOW, { any: true }))?.id, "b2", "xin gợi ý thì lấy chatbot phụ trách giai đoạn dù đang tắt");
});

test("đổi Giai đoạn CRM thì trợ lý AI đổi theo và lịch sử ghi lại; không đổi trợ lý thì không ghi", { skip }, async () => {
  await Message.update({ at: Date.now() }, { where: { conversationId: V } }); // hội thoại mới: chưa có giai đoạn thì là khách mới
  const log = async () => ((await loadConversation(V))!.log ?? []).map((l) => l.text);
  await updateConversation(V, { stage: "near" }, LAN);
  assert.equal((await log()).some((t) => t.startsWith("Chatbot:")), false, "chưa có giai đoạn và có giai đoạn Gần chốt đều là chốt sale: không đổi trợ lý");
  await updateConversation(V, { stage: "won" }, LAN);
  assert.equal((await log()).at(-1), "Chatbot: Bot b1 → Bot chăm sóc (theo giai đoạn CRM)");
  await updateConversation(V, { stage: "interest" }, LAN);
  assert.equal((await log()).at(-1), "Chatbot: Bot chăm sóc → Bot b1 (theo giai đoạn CRM)");
});

test("lưu chatbot với giai đoạn phụ trách: kiểm khóa giai đoạn, không để trống, mỗi giai đoạn ở một kênh chỉ một chatbot; không khai thì theo loại", { skip }, async () => {
  await Bot.destroy({ where: {} });
  const base = { name: "A", type: "new", channelIds: ["c"], mode: "draft", tone: "t", instructions: "", docIds: [], model: undefined as unknown };
  const a = await saveBot({ ...base, name: "Chốt sale" });
  assert.equal(a.ok, true, JSON.stringify(a));
  assert.equal(a.ok && a.bot.stages, undefined, "không khai giai đoạn thì lưu theo loại");
  assert.equal(a.ok && botStages(a.bot).join(), "new,interest,potential,near");
  const bad = async (stages: unknown) => (await saveBot({ ...base, name: "B", type: "care", stages })).ok;
  assert.equal(await bad(["won", "không có"]), false, "khóa giai đoạn lạ");
  assert.equal(await bad([]), false, "để trống");
  assert.equal(await bad(["near"]), false, "Gần chốt đã do chatbot chốt sale phụ trách ở kênh này");
  const care = await saveBot({ ...base, name: "Chăm sóc", type: "care", stages: ["lost", "won", "won"] });
  assert.equal(care.ok, true, JSON.stringify(care));
  assert.deepEqual(care.ok && care.bot.stages, ["won", "lost"], "sắp theo thứ tự giai đoạn, bỏ trùng");
  assert.equal((await saveBot({ ...base, name: "Chăm sóc 2", type: "care", stages: ["won"] })).ok, false);
  // sửa lại chính chatbot chăm sóc không bị coi là trùng với chính nó
  assert.equal((await saveBot({ ...base, id: care.ok ? care.bot.id : "", name: "Chăm sóc", type: "care", stages: ["won"] })).ok, true);
});

test("nhân viên đang gõ trong ô soạn: ghi lại lúc gõ, chỉ người có quyền báo được, báo dồn dập trong 10 giây không ghi lại", { skip }, async () => {
  assert.equal((await markTyping(V, HAI, NOW)).ok, false, "chỉ xem thì không báo được");
  assert.equal((await conv()).typingAt, null);
  assert.equal((await markTyping("không có", LAN, NOW)).ok, false);
  assert.equal((await markTyping(V, LAN, NOW)).ok, true);
  assert.equal((await conv()).typingAt, NOW);
  await markTyping(V, LAN, NOW + 5000);
  assert.equal((await conv()).typingAt, NOW, "dưới 10 giây thì bỏ qua");
  await markTyping(V, LAN, NOW + 60_000);
  assert.equal((await conv()).typingAt, NOW + 60_000);
});
