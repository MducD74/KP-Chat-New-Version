// Thống kê, SLA và Tổng quan trên Postgres thật. Chuyển từ phần dùng kho của test/sla.test.ts và ca "tổng quan" của test/inbox.test.ts.
import test, { after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { NO_DB, useTestDb } from "../helpers/db";

const db = await useTestDb();
const skip = db ? false : NO_DB;
const { overview, statistics } = await import("../../src/services/stats.service");
const { setChannelSla } = await import("../../src/services/channel.service");
const { listConversations } = await import("../../src/services/inbox.service");
const { updateConversation } = await import("../../src/services/conversation.service");
const { seedDemo } = await import("../../src/seeders/demo");
const { Channel, ChannelMember, Conversation, Message } = await import("../../src/models");
const f = await import("../helpers/factories");
const { ADMIN, LAN, HAI } = f;
after(async () => { await db?.close(); });

const MIN = 60_000;
const U1 = "demo-fb:conv:u1", U2 = "demo-fb:conv:u2", U3 = "demo-ig:conv:u3", U4 = "demo-fb:conv:u4";

beforeEach(async () => {
  if (!db) return;
  await db.reset();
  await f.staff();
  await seedDemo();
});

// Dữ liệu thống kê: hai kênh, SLA chỉ cài cho kênh Messenger. Xóa tin mẫu, dựng lại tin có mốc rõ ràng.
async function statSetup() {
  const now = Date.now();
  await Message.destroy({ where: {} });
  const add = async (cid: string, i: string, dir: "in" | "out", at: number, by?: string) => {
    await f.message({ convId: cid, ext: `${cid}-${i}`, direction: dir, text: i, at, senderUid: by });
    const c = (await Conversation.findByPk(cid))!;
    await c.update({ lastMessageAt: Math.max(c.lastMessageAt ?? 0, at), ...(dir === "in" ? { lastInboundAt: Math.max(c.lastInboundAt ?? 0, at) } : {}) });
  };
  await Conversation.update({ lastMessageAt: 0, lastInboundAt: null }, { where: {} });
  await add(U1, "a", "in", now - 60 * MIN); await add(U1, "b", "out", now - 57 * MIN, "lan"); // Lan trả lời sau 3 phút
  await add(U2, "a", "in", now - 50 * MIN); await add(U2, "b", "out", now - 30 * MIN, "hai"); // Hải trả lời sau 20 phút
  await add(U3, "a", "in", now - 40 * MIN); // chưa trả lời, kênh Instagram chưa cài SLA
  await Conversation.update({ assignedAt: now - 58 * MIN }, { where: { id: U1 } });
  await Conversation.update({ assignedAt: now - 45 * MIN }, { where: { id: U2 } });
  assert.equal((await setChannelSla("demo-fb", { firstResponseMin: 10, missedMin: 60 }, ["lan", "hai"])).ok, true);
  return { now };
}
const DAY = 86_400_000;

test("thống kê SLA: đạt, không đạt, theo người, theo kênh; kênh chưa cài SLA không đo", { skip }, async () => {
  const { now } = await statSetup();
  const st = await statistics(ADMIN, { from: now - DAY, to: now }, now);
  const fb = st.byChannel.find((c) => c.id === "demo-fb")!, ig = st.byChannel.find((c) => c.id === "demo-ig")!;
  assert.equal(fb.sla.answered, 2);
  assert.equal(fb.sla.within, 1); // Lan đạt, Hải không (20 phút > 10)
  assert.equal(fb.sla.rate, 0.5);
  assert.equal(Math.round(fb.sla.avgFrtMin!), 12); // (3 + 20) / 2
  assert.equal(ig.sla.configured, false);
  assert.equal(ig.sla.rate, null);
  assert.equal(ig.unanswered, 1);
  const lan = st.byStaff.find((x) => x.uid === "lan")!, hai = st.byStaff.find((x) => x.uid === "hai")!;
  assert.equal(lan.sla.rate, 1);
  assert.equal(hai.sla.rate, 0);
  assert.equal(st.slaDetail.length, 2); // chỉ kênh đã cài SLA
  assert.equal(st.cards.slaAny, true);
  assert.equal(st.cards.avgClaimMin, 3.5); // Lan nhận khách sau 2 phút, Hải sau 5 phút
});

test("thống kê: ngưỡng riêng của sale ghi đè ngưỡng kênh; khách đang chờ quá ngưỡng tính không đạt và bỏ lỡ", { skip }, async () => {
  const { now } = await statSetup();
  await setChannelSla("demo-fb", { firstResponseMin: 10, missedMin: 15, perUser: { hai: 25 } }, ["lan", "hai"]);
  let st = await statistics(ADMIN, { from: now - DAY, to: now }, now);
  assert.equal(st.byStaff.find((x) => x.uid === "hai")!.sla.rate, 1); // 20 phút <= 25 phút của Hải
  assert.equal(st.slaDetail.find((d) => d.uid === "hai")!.limitMin, 25);
  // thêm một khách đang chờ 30 phút ở kênh Messenger, giao cho Hải
  await f.message({ convId: U4, ext: "z", direction: "in", text: "z", at: now - 30 * MIN });
  await Conversation.update({ status: "open", assigneeUid: "hai", lastMessageAt: now - 30 * MIN, lastInboundAt: now - 30 * MIN }, { where: { id: U4 } });
  st = await statistics(ADMIN, { from: now - DAY, to: now }, now);
  const hai = st.byStaff.find((x) => x.uid === "hai")!;
  assert.equal(hai.sla.breached, 1); // 30 > 25
  assert.equal(hai.sla.missed, 1); // 30 > 15 phút bỏ lỡ
  assert.equal(st.cards.missed, 1);
  const ov = await overview(now);
  assert.equal(ov.totals.slaBreach, 1);
  assert.equal(ov.attention[0].id, U4); // vượt SLA lên đầu
});

test("thống kê theo quyền: nhân viên chỉ thấy số của mình, không xem được kênh mình không có; lọc theo kỳ", { skip }, async () => {
  const { now } = await statSetup();
  const lan = await statistics(LAN, { from: now - DAY, to: now, staffUid: "hai" }, now); // cố xem Hải
  assert.equal(lan.scope, "self");
  assert.deepEqual(lan.byStaff.map((x) => x.uid), ["lan"]); // tham số staff bị bỏ qua
  assert.equal(lan.byChannel.find((c) => c.id === "demo-fb")!.sla.answered, 1);
  // Hải bị bỏ khỏi kênh Messenger: không còn thấy số của kênh đó
  await ChannelMember.destroy({ where: { channelId: "demo-fb", uid: "hai" } });
  const hai = await statistics(HAI, { from: now - DAY, to: now }, now);
  assert.equal(hai.byChannel.find((c) => c.id === "demo-fb"), undefined);
  // ngoài kỳ thì không có gì
  const old = await statistics(ADMIN, { from: now - 10 * DAY, to: now - 9 * DAY }, now);
  assert.equal(old.cards.conversations, 0);
  // lọc theo kênh
  const one = await statistics(ADMIN, { from: now - DAY, to: now, channelId: "demo-ig" }, now);
  assert.deepEqual(one.byChannel.map((c) => c.id), ["demo-ig"]);
});

test("thống kê bỏ qua tin lịch sử tải về và ghi chú nội bộ; đếm tin khách theo ngày giờ Việt Nam", { skip }, async () => {
  const { now } = await statSetup();
  const before = await statistics(ADMIN, { from: now - DAY, to: now }, now);
  await f.message({ convId: U1, ext: "h", direction: "in", text: "cũ", at: now - 20 * MIN, history: true });
  await f.message({ convId: U1, ext: "n", direction: "out", text: "ghi chú", at: now - 10 * MIN, internal: true, senderUid: "lan" });
  const after_ = await statistics(ADMIN, { from: now - DAY, to: now }, now);
  assert.deepEqual(after_.cards, before.cards);
  assert.equal(after_.byDay.reduce((n, [, c]) => n + c, 0), 3);
});

test("cài SLA: gỡ được, kiểm lỗi, danh sách hội thoại có trạng thái SLA khi đã cài", { skip }, async () => {
  await statSetup();
  assert.equal((await setChannelSla("demo-fb", { firstResponseMin: -1 }, ["lan"])).ok, false);
  assert.equal((await setChannelSla("khong-co", { firstResponseMin: 5 }, ["lan"])).ok, false);
  const item = async () => (await listConversations({ status: "all", actor: ADMIN })).items.find((i) => i.id === U3)!;
  assert.equal((await item()).sla, undefined); // kênh Instagram chưa cài
  await setChannelSla("demo-ig", { firstResponseMin: 20 }, ["lan", "hai"]);
  assert.equal((await item()).sla!.state, "breach"); // chờ 40 > 20 phút
  assert.equal((await setChannelSla("demo-ig", null, [])).ok, true);
  assert.equal((await Channel.findByPk("demo-ig"))!.sla, null);
});

test("nhận khách: ghi lại lúc nhận để đo thời gian nhận khách", { skip }, async () => {
  const at = async () => (await Conversation.findByPk(U3))!.assignedAt;
  assert.equal(await at(), null);
  const before = Date.now();
  assert.equal((await updateConversation(U3, { assigneeUid: "lan" }, LAN)).ok, true);
  assert.ok((await at())! >= before);
  await updateConversation(U3, { assigneeUid: null }, LAN);
  assert.equal(await at(), null);
});

test("tổng quan: đếm việc cần xử lý, tải nhân viên, khách chờ lâu và cảnh báo kênh", { skip }, async () => {
  const o = await overview(Date.now());
  assert.equal(o.totals.open, 3);
  assert.equal(o.totals.unassigned, 1); // u3
  assert.equal(o.totals.waiting, 2); // u1, u2 (tin cuối của khách)
  assert.equal(o.totals.resolvedToday, 0); // hội thoại xong của mẫu là từ hôm qua
  assert.equal(o.totals.slaAny, false); // chưa cài SLA: không có mặc định, không cảnh báo vượt ngưỡng
  assert.equal(o.totals.slaBreach, 0);
  assert.deepEqual(o.staff.map((x) => x.uid).sort(), ["hai", "lan"]);
  assert.equal(o.attention[0].id, U2); // u2 chờ lâu nhất (130 phút)
  assert.ok(o.alerts.some((a) => /chưa có token/.test(a.text)));
  assert.ok(o.alerts.some((a) => /1 hội thoại chưa có người nhận/.test(a.text)));
  assert.ok(o.channels.every((c) => c.status === "no_token"));
  await Conversation.update({ status: "resolved", lastMessageAt: Date.now() }, { where: { id: U1 } });
  assert.equal((await overview(Date.now())).totals.resolvedToday, 1);
});
