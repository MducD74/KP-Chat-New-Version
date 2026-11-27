// Hộp thư và thao tác hội thoại trên Postgres thật. Chuyển từ test 2.0 inbox.test.ts (quyền xem, giao việc, chưa đọc, lọc, tìm kiếm,
// ghi chú, gửi trả lời, ghi đồng thời).
import test, { after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { NO_DB, useTestDb } from "../helpers/db";

const db = await useTestDb();
const skip = db ? false : NO_DB;
const { registerAdapter } = await import("../../src/lib/adapter");
const { mockAdapter, sent } = await import("../../src/adapters/mock");
const { ingest } = await import("../../src/services/ingest.service");
const { sendReply } = await import("../../src/services/send.service");
const { addNote, getThread, markRead, updateConversation } = await import("../../src/services/conversation.service");
const { listConversations, searchConversations, unreadCount } = await import("../../src/services/inbox.service");
const { seedDemo } = await import("../../src/seeders/demo");
const { Channel, Conversation, Contact, Message } = await import("../../src/models");
const f = await import("../helpers/factories");
const { ADMIN, LAN, HAI } = f;
registerAdapter(mockAdapter);
registerAdapter({ ...mockAdapter, id: "instagram" });
after(async () => { await db?.close(); });

beforeEach(async () => {
  if (!db) return;
  await db.reset();
  await f.staff();
  await seedDemo();
  await Channel.update({ sendEnabled: true }, { where: { id: "demo-fb" } });
});
const U1 = "demo-fb:conv:u1", U2 = "demo-fb:conv:u2", U3 = "demo-ig:conv:u3", U4 = "demo-fb:conv:u4";
const list = async (o: Omit<Parameters<typeof listConversations>[0], "status"> & { status?: string }) => (await listConversations({ status: "all", ...o })).items;
const ids = (l: Array<{ id: string }>) => l.map((i) => i.id).sort();
const conv = async (id: string) => (await Conversation.findByPk(id))!;

test("quyền xem: admin thấy hết; nhân viên chỉ thấy của mình và chưa nhận", { skip }, async () => {
  assert.deepEqual(ids(await list({ actor: ADMIN })), [U1, U2, U3, U4].sort());
  assert.deepEqual(ids(await list({ actor: LAN })), [U1, U3, U4].sort());
  assert.deepEqual(ids(await list({ actor: HAI })), [U2, U3, U4].sort());
  assert.ok(await getThread(U1, LAN));
  assert.equal(await getThread(U2, LAN), null);
  assert.ok(await getThread(U2, ADMIN));
});

test("nhân viên không đọc, ghi chú, gửi, sửa được hội thoại của người khác", { skip }, async () => {
  assert.equal((await sendReply(U2, { text: "x" }, LAN)).ok, false);
  assert.equal((await addNote(U2, "x", LAN)).ok, false);
  assert.equal((await updateConversation(U2, { status: "resolved" }, LAN)).ok, false);
  assert.equal(await markRead(U2, LAN), false);
  assert.equal((await conv(U2)).status, "open");
  assert.equal((await sendReply(U2, { text: "Dạ vâng" }, ADMIN)).ok, true);
});

test("giao việc: admin giao ai cũng được; nhân viên chỉ nhận về mình hoặc trả lại; admin không giao cho người chỉ xem", { skip }, async () => {
  assert.equal((await updateConversation(U3, { assigneeUid: "hai" }, LAN)).ok, false);
  assert.equal((await updateConversation(U3, { assigneeUid: "hai" }, ADMIN)).ok, false); // Hải chỉ có mức Xem ở Instagram demo
  assert.equal((await updateConversation(U3, { assigneeUid: "lan" }, LAN)).ok, true);
  assert.equal((await conv(U3)).assigneeUid, "lan");
  assert.equal((await updateConversation(U3, { assigneeUid: null }, LAN)).ok, true);
  assert.equal((await conv(U3)).assigneeUid, null);
  assert.equal((await updateConversation(U1, { assigneeUid: "hai" }, ADMIN)).ok, true);
  assert.equal((await conv(U1)).assigneeUid, "hai");
  const t = await getThread(U1, ADMIN);
  assert.ok(t!.conversation.log!.some((l) => l.text === "Giao khách cho Hải"));
});

test("trả lời hội thoại chưa nhận thì tự nhận", { skip }, async () => {
  assert.equal((await sendReply(U3, { text: "Dạ" }, LAN)).ok, false); // kênh Instagram demo đang tắt gửi
  await Channel.update({ sendEnabled: true }, { where: { id: "demo-ig" } });
  assert.equal((await sendReply(U3, { text: "Dạ" }, LAN)).ok, true);
  assert.equal((await conv(U3)).assigneeUid, "lan");
});

test("chưa đọc: tính theo từng người, chỉ trong phạm vi được xem; tin mới làm chưa đọc lại", { skip }, async () => {
  assert.equal(await unreadCount(ADMIN), 3);
  assert.equal(await unreadCount(LAN), 2);
  await markRead(U1, LAN);
  assert.equal(await unreadCount(LAN), 1);
  assert.equal(await unreadCount(ADMIN), 3);
  await ingest("facebook", mockAdapter.parse({ page: "PAGE_DEMO", user: "u1", mid: "new1", text: "alo", ts: Date.now() + 1000 }));
  assert.equal(await unreadCount(LAN), 2);
  const item = (await list({ actor: LAN })).find((i) => i.id === U1)!;
  assert.equal(item.unread, true);
});

test("danh sách: lọc Của tôi, Chưa nhận; tìm theo tên, nội dung, nhãn (không dấu); có thời gian chờ", { skip }, async () => {
  assert.deepEqual(ids(await list({ assignee: "me", actor: LAN })), [U1]);
  assert.deepEqual(ids(await list({ assignee: "none", actor: ADMIN })), [U3, U4].sort());
  assert.equal((await list({ q: "quốc bảo", actor: ADMIN })).length, 1);
  assert.equal((await list({ q: "quoc bao", actor: ADMIN })).length, 1);
  assert.equal((await list({ q: "báo giá", actor: ADMIN })).length, 1);
  assert.equal((await list({ q: "tour", actor: ADMIN })).length, 1);
  const all = await list({ actor: ADMIN });
  assert.ok(all.find((i) => i.id === U1)!.waitingSince);
  assert.equal(all.find((i) => i.id === U3)!.waitingSince, undefined);
  assert.equal(all.find((i) => i.id === U4)!.waitingSince, undefined);
  const hit = (await searchConversations(ADMIN, "may bay")).find((h) => h.id === U1)!;
  assert.match(hit.snippet!, /vé máy bay/);
  await Contact.update({ phone: "0901 234 567" }, { where: { id: "demo-fb:u2" } });
  assert.deepEqual((await searchConversations(ADMIN, "234567")).map((h) => h.id), [U2]);
  assert.equal((await searchConversations(HAI, "báo giá")).length, 1); // Hải xem được Instagram demo
  assert.equal((await searchConversations(LAN, "quốc bảo")).length, 0); // của Hải
});

test("thứ tự danh sách: chưa đọc trước, rồi mới nhất; giới hạn số dòng và tổng số", { skip }, async () => {
  await markRead(U1, ADMIN);
  await markRead(U2, ADMIN);
  const r = await listConversations({ status: "all", actor: ADMIN, limit: 2 });
  assert.equal(r.total, 4);
  assert.equal(r.items.length, 2);
  assert.equal(r.items[0].id, U3); // còn chưa đọc
  const active = await listConversations({ status: "active", actor: ADMIN });
  assert.ok(!active.items.some((i) => i.id === U4));
});

test("ghi chú nội bộ: lưu trong hội thoại, không gửi qua kênh, không thành tin cuối", { skip }, async () => {
  sent.length = 0;
  assert.equal((await addNote(U1, "  ", LAN)).ok, false);
  assert.equal((await addNote(U1, "Khách quen, giảm 5%", LAN)).ok, true);
  assert.equal(sent.length, 0);
  const t = await getThread(U1, LAN);
  assert.ok(t!.messages.some((m) => m.internal && m.text.includes("giảm 5%")));
  const item = (await list({ actor: LAN })).find((i) => i.id === U1)!;
  assert.match(item.lastText, /vé máy bay/);
  assert.equal((await addNote("khong-co", "x", ADMIN)).ok, false);
});

test("gửi trả lời: ghi tin, đánh dấu đã đọc; kênh tắt hoặc quá 24 giờ bị chặn", { skip }, async () => {
  assert.equal((await sendReply(U1, { text: "Dạ có ạ" }, LAN)).ok, true);
  const t = await getThread(U1, LAN);
  const last = t!.messages[t!.messages.length - 1];
  assert.equal(last.direction, "out");
  assert.equal(last.senderUid, "lan");
  assert.ok((t!.conversation.readBy?.lan ?? 0) >= last.at);
  assert.equal((await sendReply(U1, {}, LAN)).ok, false);
  await Channel.update({ sendEnabled: false }, { where: { id: "demo-fb" } });
  assert.equal((await sendReply(U1, { text: "x" }, LAN)).ok, false);
  await Channel.update({ sendEnabled: true }, { where: { id: "demo-fb" } });
  await Conversation.update({ lastInboundAt: Date.now() - 25 * 3600_000 }, { where: { id: U1 } });
  assert.equal((await sendReply(U1, { text: "x" }, LAN)).ok, false);
});

test("ghi đồng thời: 40 tin của 5 khách cùng lúc không mất tin", { skip }, async () => {
  await f.channel({ id: "c", externalId: "P" });
  const evs = Array.from({ length: 40 }, (_, i) => mockAdapter.parse({ page: "P", user: "U" + (i % 5), mid: "m" + i, text: "tin " + i, ts: 1000 + i }));
  await Promise.all(evs.map((e) => ingest("facebook", e)));
  assert.equal(await Message.count({ where: { conversationId: { [(await import("sequelize")).Op.like]: "c:conv:%" } } }), 40);
  assert.equal(await Contact.count({ where: { channelId: "c" } }), 5);
});
