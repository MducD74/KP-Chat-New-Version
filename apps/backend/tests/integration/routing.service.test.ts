// Chia khách tự động trên Postgres thật. Chuyển nguyên các ca của test 2.0 routing.test.ts.
import test, { after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { NO_DB, useTestDb } from "../helpers/db";

const db = await useTestDb();
const skip = db ? false : NO_DB;
const { mockAdapter } = await import("../../src/adapters/mock");
const { ingest } = await import("../../src/services/ingest.service");
const { routeUnassigned, runEscalations } = await import("../../src/services/routing.service");
const { setChannelAccess, setChannelRouting } = await import("../../src/services/channel.service");
const { setAway, touchSeen, presence, isOnlineIn } = await import("../../src/services/staff.service");
const { updateConversation } = await import("../../src/services/conversation.service");
const { cleanRouting } = await import("../../src/lib/routing");
const { Conversation, Message, ChannelMember } = await import("../../src/models");
const f = await import("../helpers/factories");
const { ADMIN, LAN, HAI } = f;
const AG = ["lan", "hai"];
after(async () => { await db?.close(); });

// Kênh Messenger có Lan và Hải đều Nhắn tin
beforeEach(async () => {
  if (!db) return;
  await db.reset();
  await f.staff();
  await f.channel({ id: "c", externalId: "P", name: "Fan", sendEnabled: true, access: { lan: "send", hai: "send" } });
});
let seq = 0;
const inbound = (user: string, at = Date.now()) => ingest("facebook", mockAdapter.parse({ page: "P", user, mid: `m${++seq}`, text: "alo", ts: at }));
const conv = async (user: string) => (await Conversation.findByPk(`c:conv:${user}`))!;
const owner = async (user: string) => (await Conversation.findByPk(`c:conv:${user}`))?.assigneeUid ?? undefined;
const owners = async (...users: string[]) => Promise.all(users.map(owner));
const route = async (r: unknown) => { const x = await setChannelRouting("c", r); assert.equal(x.ok, true, JSON.stringify(x)); };
const access = async (a: Record<string, "send" | "view">) => {
  await ChannelMember.destroy({ where: { channelId: "c" } });
  for (const [uid, level] of Object.entries(a)) await ChannelMember.create({ channelId: "c", uid, level });
};

test("không đặt chia khách (hoặc thủ công): khách mới ở trạng thái chưa nhận", { skip }, async () => {
  await inbound("u1");
  assert.equal(await owner("u1"), undefined);
  await route({ mode: "manual" });
  await inbound("u2");
  assert.equal(await owner("u2"), undefined);
});

test("xoay vòng đều: lần lượt từng người, vòng lại từ đầu", { skip }, async () => {
  await route({ mode: "round_robin" });
  for (const u of ["a", "b", "c", "d", "e"]) await inbound(u);
  assert.deepEqual(await owners("a", "b", "c", "d", "e"), ["lan", "hai", "lan", "hai", "lan"]);
  assert.equal((await conv("a")).autoAssigned, true);
  assert.ok((await conv("a")).assignedAt);
});

test("xoay vòng: bỏ qua người tạm nghỉ, người chỉ xem; không bao giờ chia cho admin", { skip }, async () => {
  await route({ mode: "round_robin" });
  await setAway(HAI, "hai", true);
  await inbound("a"); await inbound("b");
  assert.deepEqual(await owners("a", "b"), ["lan", "lan"]); // Hải đang nghỉ
  await setAway(HAI, "hai", false);
  await access({ lan: "send", hai: "view" }); // Hải chỉ xem
  await inbound("c1");
  assert.equal(await owner("c1"), "lan");
  await access({ hai: "view" }); // không ai có mức Nhắn tin
  await inbound("c2");
  assert.equal(await owner("c2"), undefined);
  assert.equal((await setAway(LAN, "hai", true)).ok, false); // nhân viên không đổi hộ người khác
  assert.equal((await setAway(ADMIN, "hai", true)).ok, true); // admin được
  assert.equal((await setAway(ADMIN, "admin", true)).ok, false); // admin không phải người nhận khách
});

test("theo tải: giao cho người đang giữ ít hội thoại đang mở nhất", { skip }, async () => {
  await route({ mode: "least_busy" });
  await inbound("a");
  const first = (await owner("a"))!;
  const other = first === "lan" ? "hai" : "lan";
  await inbound("b");
  assert.equal(await owner("b"), other);
  await updateConversation("c:conv:b", { status: "resolved" }, ADMIN);
  await inbound("c1");
  assert.equal(await owner("c1"), other);
});

test("giao cố định: luôn một người; người đó nghỉ thì để chưa nhận", { skip }, async () => {
  await route({ mode: "fixed", fixedUid: "hai" });
  await inbound("a"); await inbound("b");
  assert.deepEqual(await owners("a", "b"), ["hai", "hai"]);
  await setAway(HAI, "hai", true);
  await inbound("c1");
  assert.equal(await owner("c1"), undefined);
});

test("giới hạn số hội thoại đang mở mỗi người; hết chỗ thì để chưa nhận", { skip }, async () => {
  await route({ mode: "round_robin", maxOpen: 1 });
  await inbound("a"); await inbound("b"); await inbound("c1");
  assert.deepEqual(await owners("a", "b", "c1"), ["lan", "hai", undefined]);
  await updateConversation("c:conv:a", { status: "resolved" }, ADMIN);
  const r = await routeUnassigned("c");
  assert.deepEqual([r.ok && r.assigned, r.ok && r.left], [1, 0]);
  assert.equal(await owner("c1"), "lan");
});

test("giờ làm việc của chia khách: ngoài giờ không chia; trong giờ thì chia", { skip }, async () => {
  await route({ mode: "round_robin", hours: { days: [1, 2, 3, 4, 5, 6, 7], start: "00:00", end: "23:59" } });
  await inbound("a");
  assert.equal(await owner("a"), "lan");
  const vnNow = new Date(Date.now() + 7 * 3600_000);
  const dow = vnNow.getUTCDay() || 7;
  await route({ mode: "round_robin", hours: { days: [1, 2, 3, 4, 5, 6, 7].filter((d) => d !== dow), start: "08:00", end: "17:00" } });
  await inbound("b");
  assert.equal(await owner("b"), undefined);
});

test("khách quay lại: giao lại cho người cũ nếu bật 'quay về người cũ' và người đó đủ điều kiện", { skip }, async () => {
  await route({ mode: "round_robin", sticky: true });
  await inbound("a"); await inbound("b");
  await updateConversation("c:conv:b", { assigneeUid: null }, ADMIN);
  assert.equal((await conv("b")).lastAssigneeUid, "hai");
  await routeUnassigned("c");
  assert.equal(await owner("b"), "hai");
  await updateConversation("c:conv:b", { assigneeUid: null }, ADMIN);
  await setAway(HAI, "hai", true);
  await routeUnassigned("c");
  assert.equal(await owner("b"), "lan");
});

test("không chia lại hội thoại đã có người; hội thoại đã xong mở lại khi khách nhắn", { skip }, async () => {
  await route({ mode: "round_robin" });
  await inbound("a");
  assert.equal(await owner("a"), "lan");
  await inbound("a");
  assert.equal(await owner("a"), "lan");
  await updateConversation("c:conv:a", { assigneeUid: "hai" }, ADMIN);
  assert.equal((await conv("a")).autoAssigned, false);
  await inbound("a");
  assert.equal(await owner("a"), "hai");
  await updateConversation("c:conv:a", { status: "resolved" }, ADMIN);
  await inbound("a");
  assert.equal((await conv("a")).status, "open");
  assert.equal(await owner("a"), "hai");
  await setChannelRouting("c", null);
  assert.equal((await routeUnassigned("c")).ok, false); // kênh chưa bật chia khách
});

test("bỏ người khỏi kênh: hội thoại họ giữ về chưa nhận, nhớ người cũ, chia lại được cho người còn lại", { skip }, async () => {
  await route({ mode: "round_robin" });
  await inbound("a"); await inbound("b");
  await setChannelAccess("c", { hai: "send" }, AG);
  assert.equal(await owner("a"), undefined);
  assert.equal((await conv("a")).lastAssigneeUid, "lan");
  const r = await routeUnassigned("c");
  assert.equal(r.ok && r.assigned, 1);
  assert.equal(await owner("a"), "hai");
});

test("kiểm cấu hình chia khách", () => {
  const send = ["lan", "hai"];
  assert.equal(cleanRouting({ mode: "bay" }, send).ok, false);
  assert.equal(cleanRouting(null, send).ok, false);
  assert.deepEqual(cleanRouting({ mode: "manual", pool: ["x"] }, send), { ok: true, routing: { mode: "manual" } });
  assert.equal(cleanRouting({ mode: "round_robin" }, []).ok, false);
  assert.equal(cleanRouting({ mode: "fixed" }, send).ok, false);
  assert.equal(cleanRouting({ mode: "round_robin", maxOpen: 0 }, send).ok, false);
  const plain = cleanRouting({ mode: "round_robin" }, send);
  assert.ok(plain.ok && plain.routing.maxOpen === undefined && !plain.routing.hours && !plain.routing.sticky);
});

test("cài chia khách: giữ vị trí xoay vòng khi sửa cùng chế độ", { skip }, async () => {
  await route({ mode: "round_robin" });
  await inbound("a"); // lan
  await route({ mode: "round_robin", maxOpen: 10 });
  await inbound("b");
  assert.equal(await owner("b"), "hai"); // tiếp tục vòng, không quay lại Lan
});

test("tỷ lệ chia: người có tỷ lệ 2 nhận gấp đôi, xen kẽ trong mỗi vòng", { skip }, async () => {
  await route({ mode: "round_robin", weights: { lan: 2 } });
  for (const u of ["a", "b", "c", "d", "e", "f"]) await inbound(u);
  assert.deepEqual(await owners("a", "b", "c", "d", "e", "f"), ["lan", "hai", "lan", "lan", "hai", "lan"]);
});

test("theo tải có tỷ lệ: người tỷ lệ cao được giao nhiều việc hơn", { skip }, async () => {
  await route({ mode: "least_busy", weights: { lan: 3 } });
  for (const u of ["a", "b", "c", "d"]) await inbound(u);
  assert.equal((await owners("a", "b", "c", "d")).filter((x) => x === "lan").length, 3);
});

test("ưu tiên trực tuyến: chỉ chia cho người đang mở KP Chat; không ai trực tuyến thì chia đều", { skip }, async () => {
  await route({ mode: "round_robin", preferOnline: true });
  await inbound("a"); await inbound("b");
  assert.deepEqual(await owners("a", "b"), ["lan", "hai"]);
  await touchSeen("hai");
  await inbound("c1"); await inbound("d");
  assert.deepEqual(await owners("c1", "d"), ["hai", "hai"]);
  await setAway(HAI, "hai", true);
  await inbound("e");
  assert.equal(await owner("e"), "lan");
  const p = { away: {}, seen: { lan: 1000 } };
  assert.equal(isOnlineIn(p, "lan", 1000 + 149_000), true);
  assert.equal(isOnlineIn(p, "lan", 1000 + 151_000), false);
  void presence;
});

test("chuyển tiếp khi quá N phút: chỉ hội thoại tự chia, một lần mỗi tin khách, không đụng hội thoại giao tay hoặc đã trả lời", { skip }, async () => {
  await route({ mode: "round_robin", escalateMin: 10 });
  const t0 = Date.now();
  await inbound("a", t0); await inbound("b", t0);
  await Conversation.update({ lastInboundAt: t0 - 15 * 60_000 }, { where: { id: ["c:conv:a", "c:conv:b"] } });
  await f.message({ convId: "c:conv:b", ext: "rep", direction: "out", text: "dạ", at: t0 - 5 * 60_000, senderUid: "hai" });
  await runEscalations(t0);
  assert.equal(await owner("a"), "hai");
  assert.equal((await conv("a")).lastAssigneeUid, "lan");
  assert.equal(await owner("b"), "hai");
  await runEscalations(t0 + 30 * 60_000);
  assert.equal(await owner("a"), "hai"); // không chuyển lặp cho cùng tin
  await inbound("m", t0); await updateConversation("c:conv:m", { assigneeUid: "lan" }, ADMIN);
  await Conversation.update({ lastInboundAt: t0 - 60 * 60_000 }, { where: { id: "c:conv:m" } });
  await runEscalations(t0);
  assert.equal(await owner("m"), "lan");
  void Message;
});

test("chuyển tiếp: không có người khác đủ điều kiện thì giữ nguyên; kênh không bật thì không chạy", { skip }, async () => {
  await route({ mode: "round_robin", escalateMin: 5, pool: ["lan"] });
  const t0 = Date.now();
  await inbound("a", t0);
  await Conversation.update({ lastInboundAt: t0 - 20 * 60_000 }, { where: { id: "c:conv:a" } });
  await runEscalations(t0);
  assert.equal(await owner("a"), "lan");
  await route({ mode: "round_robin" });
  await Conversation.update({ lastInboundAt: t0 - 99 * 60_000, escalatedFor: null }, { where: { id: "c:conv:a" } });
  assert.equal(await runEscalations(t0), 0);
});

test("ghi đồng thời: 20 khách nhắn cùng lúc, xoay vòng không mất lượt", { skip }, async () => {
  await route({ mode: "round_robin" });
  const users = Array.from({ length: 20 }, (_, i) => `p${i}`);
  await Promise.all(users.map((u) => inbound(u)));
  const got = await owners(...users);
  assert.equal(got.filter((x) => x === "lan").length, 10);
  assert.equal(got.filter((x) => x === "hai").length, 10);
});
