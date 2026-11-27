// Hàng đợi "cần người" (bot đã chuyển người mà chưa ai xử lý) trên Postgres thật. Chuyển từ test/botqueue.test.ts.
import test, { after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { NO_DB, useTestDb } from "../helpers/db";

const db = await useTestDb();
const skip = db ? false : NO_DB;
const { NEED_HUMAN_WAIT_MIN, needHumanMap } = await import("../../src/services/botstatus.service");
const { listConversations } = await import("../../src/services/inbox.service");
const { overview } = await import("../../src/services/stats.service");
const { BotDraft, Contact, Conversation } = await import("../../src/models");
const f = await import("../helpers/factories");
const { ADMIN, LAN, HAI } = f;
after(async () => { await db?.close(); });

const T0 = 1_700_000_000_000;
const MIN = 60_000;
const V = (k: string) => `c:conv:${k}`;

// Một kênh Messenger chỉ Lan được vào, vài hội thoại với khách giả
beforeEach(async () => {
  if (!db) return;
  await db.reset();
  await f.staff();
  await f.channel({ id: "c", externalId: "P", name: "Fanpage", sendEnabled: true, access: { lan: "send" } });
  for (const k of ["a", "b", "c2"]) {
    await f.conversation({ channelId: "c", user: k, name: `Khách ${k}`, lastInboundAt: T0, lastMessageAt: T0 });
    await f.message({ convId: V(k), ext: `m-${k}`, direction: "in", text: "Cho em hỏi", at: T0 });
  }
});
let n = 0;
const draft = async (k: string, over: Partial<{ at: number; status: "handed" | "pending" | "stale" | "discarded" | "auto"; kind: "reply" | "handoff"; reason: string | null; text: string }> = {}) => {
  const id = `d${++n}`;
  await BotDraft.create({ id, botId: null, conversationId: V(k), channelId: "c", forInboundAt: T0, kind: "handoff", text: "", note: null, unsure: null, reason: "Khách đòi hoàn tiền",
    status: "handed", asked: null, shadow: false, model: null, usage: null, at: T0 + MIN, decidedAt: null, decidedBy: null, ...over });
  return id;
};
const out = (k: string, at: number, over: { bot?: boolean; internal?: boolean; senderUid?: string } = {}) => f.message({ convId: V(k), ext: `o${++n}`, direction: "out", text: "Dạ", at, ...over });

test("bot đã chuyển người thì vào hàng đợi, có lý do, quá 15 phút thì quá hạn", { skip }, async () => {
  await draft("a");
  const early = (await needHumanMap(T0 + 5 * MIN)).get(V("a"));
  assert.ok(early);
  assert.equal(early.reason, "Khách đòi hoàn tiền");
  assert.equal(early.overdue, false);
  assert.equal(early.auto, true);
  assert.equal(early.since, T0 + MIN);
  assert.equal((await needHumanMap(T0 + MIN + NEED_HUMAN_WAIT_MIN * MIN)).get(V("a"))?.overdue, true);
  assert.equal((await needHumanMap(T0 + 5 * MIN)).has(V("b")), false, "hội thoại khác không bị tính");
});

test("bot chỉ đề nghị chuyển người (nháp đang chờ) cũng vào hàng đợi, đánh dấu không tự động", { skip }, async () => {
  await draft("a", { status: "pending", reason: null });
  const x = (await needHumanMap(T0 + 2 * MIN)).get(V("a"));
  assert.ok(x);
  assert.equal(x.auto, false);
  assert.equal(x.reason, "Chatbot đề nghị người xử lý");
});

test("người đã trả lời thì ra khỏi hàng đợi; tin của bot và ghi chú nội bộ thì không", { skip }, async () => {
  await draft("a");
  await draft("b");
  await out("a", T0 + 2 * MIN, { senderUid: LAN.uid }); // nhân viên trả lời
  await out("b", T0 + 2 * MIN, { bot: true }); // bot gửi câu báo chuyển người
  await out("b", T0 + 3 * MIN, { internal: true, senderUid: LAN.uid }); // ghi chú nội bộ
  const m = await needHumanMap(T0 + 10 * MIN);
  assert.equal(m.has(V("a")), false);
  assert.equal(m.has(V("b")), true);
  // người trả lời trước lúc bot chuyển thì chưa tính
  await out("c2", T0 + 30_000, { senderUid: LAN.uid });
  await draft("c2");
  assert.equal((await needHumanMap(T0 + 10 * MIN)).has(V("c2")), true);
});

test("nhân viên tiếp quản (dừng bot) thì ra khỏi hàng đợi; tiếp quản từ trước lúc chuyển thì chưa tính", { skip }, async () => {
  await draft("a");
  await Conversation.update({ botCtl: { off: true, by: LAN.uid, at: T0 + 2 * MIN } }, { where: { id: V("a") } });
  await draft("b");
  await Conversation.update({ botCtl: { off: true, by: LAN.uid, at: T0 } }, { where: { id: V("b") } });
  const m = await needHumanMap(T0 + 10 * MIN);
  assert.equal(m.has(V("a")), false);
  assert.equal(m.has(V("b")), true);
});

test("có người bấm Nhận hoặc được giao tay sau lúc bot chuyển thì ra khỏi hàng đợi; hệ thống tự chia hoặc giao từ trước thì chưa", { skip }, async () => {
  await draft("a");
  await draft("b");
  await draft("c2");
  await Conversation.update({ assigneeUid: LAN.uid, assignedAt: T0 + 2 * MIN }, { where: { id: V("a") } }); // nhân viên bấm Nhận
  await Conversation.update({ assigneeUid: LAN.uid, assignedAt: T0 + 2 * MIN, autoAssigned: true }, { where: { id: V("b") } }); // hệ thống tự chia
  await Conversation.update({ assigneeUid: LAN.uid, assignedAt: T0 }, { where: { id: V("c2") } }); // đã giao từ trước lúc bot chuyển
  const m = await needHumanMap(T0 + 10 * MIN);
  assert.equal(m.has(V("a")), false);
  assert.equal(m.has(V("b")), true);
  assert.equal(m.has(V("c2")), true);
});

test("hội thoại đã xong, nháp bị bỏ hoặc cũ, hoặc nháp mới nhất là câu trả lời thì không ở hàng đợi", { skip }, async () => {
  await draft("a");
  await Conversation.update({ status: "resolved" }, { where: { id: V("a") } });
  await draft("b", { status: "stale" });
  await draft("b", { status: "discarded", at: T0 + 2 * MIN });
  await draft("c2");
  await draft("c2", { kind: "reply", status: "auto", text: "Dạ", reason: null, at: T0 + 3 * MIN }); // bot đã trả lời tiếp sau đó
  assert.equal((await needHumanMap(T0 + 10 * MIN)).size, 0);
});

test("danh sách hội thoại: cần người lên đầu, chờ lâu nhất trước; chỉ người được xem hội thoại mới thấy", { skip }, async () => {
  await Conversation.update({ lastMessageAt: T0 + 50 * MIN }, { where: { id: V("a") } }); // mới nhất, nhưng không cần người
  await draft("b", { at: Date.now() - 30 * MIN });
  await draft("c2", { at: Date.now() - 60 * MIN, reason: "Khách xin gặp người thật" });
  const lan = (await listConversations({ actor: LAN, assignee: "all" })).items;
  assert.deepEqual(lan.map((i) => i.id), [V("c2"), V("b"), V("a")], "chờ lâu nhất đứng đầu");
  assert.equal(lan[0].needHuman?.reason, "Khách xin gặp người thật");
  assert.equal(lan[0].needHuman?.overdue, true);
  assert.equal(lan[2].needHuman, undefined);
  const hai = await listConversations({ actor: HAI, assignee: "all" });
  assert.equal(hai.items.length, 0, "nhân viên không có quyền ở kênh thì không thấy gì, kể cả hàng đợi");
  const admin = await listConversations({ actor: ADMIN, assignee: "all" });
  assert.equal(admin.items.filter((i) => i.needHuman).length, 2);
  assert.equal(admin.needHuman, 2);
});

test("Tổng quan: cảnh báo đỏ khi có hội thoại cần người quá 15 phút, cảnh báo vàng khi còn trong hạn", { skip }, async () => {
  const now = Date.now();
  const o2 = await overview(now);
  assert.ok(!o2.alerts.some((a) => /bot đã chuyển người/.test(a.text)));
  await draft("a", { at: now - 30 * MIN });
  await draft("b", { at: now - 2 * MIN });
  const o = await overview(now);
  assert.ok(o.alerts.some((a) => a.level === "bad" && /1 hội thoại chatbot đã chuyển người, chờ quá 15 phút/.test(a.text)), JSON.stringify(o.alerts));
  assert.ok(o.alerts.some((a) => a.level === "warn" && /1 hội thoại chatbot đã chuyển người, đang chờ/.test(a.text)), JSON.stringify(o.alerts));
});

test("botstatus.service.ts chỉ đọc: không import gửi tin hay ghi dữ liệu", { skip }, async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("../../src/services/botstatus.service.ts", import.meta.url), "utf8");
  assert.ok(!/from "\.\/(send|ingest|conversation)\.service"/.test(src.replace(/import type[^\n]*\n/g, "")));
  assert.ok(!/sendMessage|sendReply|\.create\(|\.update\(|\.destroy\(|\.save\(|\.upsert\(|bulkCreate/.test(src));
  await draft("a");
  const before = JSON.stringify(await Conversation.findAll({ order: [["id", "ASC"]], raw: true }));
  await needHumanMap(T0 + 20 * MIN);
  assert.equal(JSON.stringify(await Conversation.findAll({ order: [["id", "ASC"]], raw: true })), before);
});

test("Tổng quan có ô số liệu bot: số chờ người, quá hạn, tin bot đã trả lời hôm nay; chưa dùng bot thì không hiện", { skip }, async () => {
  // Mốc "hôm nay" tính theo giờ máy chủ như 2.0: lấy giữa ngày hôm nay để mọi mốc nằm trong cùng một ngày
  const day = new Date(); day.setHours(12, 0, 0, 0);
  const t0 = day.getTime();
  assert.equal((await overview(t0 + 5 * MIN)).bot.used, false);
  await draft("a", { at: t0 + MIN });
  await out("b", t0 + 2 * MIN, { bot: true });
  await out("b", t0 - 3 * 86400_000, { bot: true }); // bot trả lời từ mấy ngày trước: không tính hôm nay
  const o = await overview(t0 + 5 * MIN);
  assert.equal(o.bot.used, true);
  assert.equal(o.bot.need, 1);
  assert.equal(o.bot.needLate, 0);
  assert.equal(o.bot.repliesToday, 1);
  assert.equal((await overview(t0 + 30 * MIN)).bot.needLate, 1);
});

test("danh sách hội thoại cho biết khách đã có số điện thoại chưa (để lọc Chỉ khách có số)", { skip }, async () => {
  await Contact.update({ phone: "0901234567" }, { where: { id: "c:a" } });
  const items = (await listConversations({ actor: ADMIN, status: "all" })).items;
  assert.equal(items.find((i) => i.id === V("a"))?.hasPhone, true);
  assert.equal(items.find((i) => i.id === V("b"))?.hasPhone, false);
});
