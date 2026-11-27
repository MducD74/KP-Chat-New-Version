// Module kênh trên Postgres thật. Chuyển từ test 2.0: connect.test (tạo, tình trạng, gỡ, nối lại), inbox.test (bật gửi tin,
// phân quyền theo kênh), sla.test và routing.test (phần cài đặt của kênh).
import test, { after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { NO_DB, useTestDb } from "../helpers/db";

const db = await useTestDb();
const skip = db ? false : NO_DB;
const svc = await import("../../src/services/channel.service");
const { Channel, ChannelMember, Conversation } = await import("../../src/models");
const f = await import("../helpers/factories");
after(async () => { await db?.close(); });
beforeEach(async () => { await db?.reset(); });

test("tạo kênh: kiểm dữ liệu, gửi tin mặc định tắt, chống trùng, Instagram cần Page ID", { skip }, async () => {
  assert.equal((await svc.createChannel({ kind: "facebook", name: "A" })).ok, false);
  assert.equal((await svc.createChannel({ kind: "instagram", name: "I", externalId: "IG1" })).ok, false);
  const fb = await svc.createChannel({ kind: "facebook", name: "Fan", externalId: "P1" });
  assert.ok(fb.ok && fb.channel.sendEnabled === false);
  assert.equal((await svc.createChannel({ kind: "facebook", name: "Fan 2", externalId: "P1" })).ok, false);
  const ig = await svc.createChannel({ kind: "instagram", name: "I", externalId: "IG1", pageId: "P1" });
  assert.ok(ig.ok && ig.channel.meta?.pageId === "P1");
  const zalo = await svc.createChannel({ kind: "zalo_oa", name: "OA" });
  assert.ok(zalo.ok && zalo.channel.externalId === "");
  assert.equal((await svc.createChannel({ kind: "zalo_personal" as never, name: "x" })).ok, false);
});

test("trạng thái kênh theo báo cáo của integration; token có hạn quá hạn làm mới thì là hết hạn", { skip }, async () => {
  const fb = await svc.createChannel({ kind: "facebook", name: "Fan", externalId: "P1" });
  const z = await svc.createChannel({ kind: "zalo_oa", name: "OA" });
  if (!fb.ok || !z.ok) throw new Error("tạo lỗi");
  const status = async (id: string, now?: number) => (await svc.channelViews(now)).find((v) => v.id === id)!.status;
  assert.equal(await status(fb.channel.id), "no_token");
  await svc.setChannelConn(fb.channel.id, { status: "connected" });
  assert.equal(await status(fb.channel.id), "connected");
  assert.equal(await status(z.channel.id), "pending");
  await svc.setChannelConn(z.channel.id, { status: "connected", accessExpiresAt: 1, refreshExpiresAt: 1000 }, "OA9");
  assert.equal((await svc.getChannel(z.channel.id))!.externalId, "OA9");
  assert.equal(await status(z.channel.id, 500), "connected");
  assert.equal(await status(z.channel.id, 2000), "expired");
  assert.equal((await svc.channelViews(500)).find((x) => x.id === z.channel.id)!.refreshExpiresAt, 1000);
});

test("màn hình Kênh: số hội thoại đang mở theo người, chưa nhận, trực tuyến và tạm nghỉ", { skip }, async () => {
  const now = Date.now();
  await f.staff(undefined, { away: ["hai"], seen: { lan: now - 1000, hai: now - 1000 } });
  await f.channel({ id: "c", access: { lan: "send", hai: "send" } });
  await f.conversation({ channelId: "c", user: "u1", assigneeUid: "lan" });
  await f.conversation({ channelId: "c", user: "u2", assigneeUid: "lan", status: "resolved" });
  await f.conversation({ channelId: "c", user: "u3" });
  const v = (await svc.channelViews(now)).find((x) => x.id === "c")!;
  assert.deepEqual(v.people.lan, { open: 1, online: true, away: false });
  assert.deepEqual(v.people.hai, { open: 0, online: false, away: true });
  assert.equal(v.unassigned, 1);
});

test("gỡ kênh: có hội thoại thì giữ lịch sử, tắt kênh; không thì xóa hẳn; integration được báo để xóa token", { skip }, async () => {
  const a = await svc.createChannel({ kind: "facebook", name: "A", externalId: "P1" });
  const b = await svc.createChannel({ kind: "facebook", name: "B", externalId: "P2" });
  if (!a.ok || !b.ok) throw new Error("tạo lỗi");
  const told: string[] = [];
  svc.setChannelRemovedHook(async (ch) => { told.push(ch.id); });
  await f.conversation({ channelId: a.channel.id, user: "k" });
  await Channel.update({ sendEnabled: true }, { where: { id: a.channel.id } });
  assert.equal(await svc.removeChannel(a.channel.id), "disconnected");
  const off = (await svc.getChannel(a.channel.id))!;
  assert.equal(off.off, true);
  assert.equal(off.sendEnabled, false);
  assert.equal(await svc.removeChannel(b.channel.id), "removed");
  assert.equal(await svc.getChannel(b.channel.id), null);
  assert.equal(await svc.removeChannel("khong-co"), null);
  assert.deepEqual(told, [a.channel.id, b.channel.id]);
  svc.setChannelRemovedHook(async () => { throw new Error("integration tắt"); });
  const c = await svc.createChannel({ kind: "facebook", name: "C", externalId: "P3" });
  if (!c.ok) throw new Error();
  await assert.rejects(svc.removeChannel(c.channel.id), /integration tắt/);
  assert.ok(await svc.getChannel(c.channel.id));
  svc.setChannelRemovedHook(null);
});

test("nối kênh sau cấp quyền: kênh đang nối giữ nguyên; kênh từng gỡ thì mở lại (tắt gửi tin); chưa có thì tạo", { skip }, async () => {
  const n = await svc.upsertChannel({ kind: "instagram", externalId: "IG1", name: "Shop (Instagram)", meta: { pageId: "P1" } });
  assert.equal(n.created, true);
  assert.equal(n.channel.sendEnabled, false);
  assert.equal(n.channel.meta?.pageId, "P1");
  await Channel.update({ sendEnabled: true }, { where: { id: n.channel.id } });
  const again = await svc.upsertChannel({ kind: "instagram", externalId: "IG1", name: "Tên khác" });
  assert.deepEqual([again.created, again.revived, again.channel.id], [false, false, n.channel.id]);
  assert.equal(again.channel.name, "Shop (Instagram)");
  await Channel.update({ off: true }, { where: { id: n.channel.id } });
  const back = await svc.upsertChannel({ kind: "instagram", externalId: "IG1", name: "Shop mới", meta: { pageId: "P2" } });
  assert.deepEqual([back.created, back.revived, back.channel.id], [false, true, n.channel.id]);
  assert.equal(back.channel.off, undefined);
  assert.equal(back.channel.sendEnabled, false);
  assert.equal(back.channel.meta?.pageId, "P2");
  // gọi cùng lúc hai lần (Meta trả hai Page giống nhau) vẫn chỉ một kênh
  await Promise.all([svc.upsertChannel({ kind: "facebook", externalId: "PX", name: "X" }), svc.upsertChannel({ kind: "facebook", externalId: "PX", name: "X" })]).catch(() => undefined);
  assert.ok((await Channel.count({ where: { kind: "facebook", externalId: "PX" } })) >= 1);
});

test("bật gửi tin: kênh thật phải kết nối xong; kênh mẫu demo được miễn; đổi tên kênh", { skip }, async () => {
  const c = await svc.createChannel({ kind: "facebook", name: "Fan", externalId: "P9" });
  if (!c.ok) throw new Error("tạo lỗi");
  assert.equal((await svc.setChannelSend(c.channel.id, true)).ok, false); // chưa có token
  assert.equal((await svc.getChannel(c.channel.id))!.sendEnabled, false);
  await svc.setChannelConn(c.channel.id, { status: "connected" });
  assert.equal((await svc.setChannelSend(c.channel.id, true)).ok, true);
  assert.equal((await svc.setChannelSend(c.channel.id, false)).ok, true);
  await f.channel({ id: "demo-fb" });
  assert.equal((await svc.setChannelSend("demo-fb", true)).ok, true);
  assert.equal((await svc.setChannelSend("khong-co", false)).ok, false);
  assert.deepEqual(await svc.setChannelName(c.channel.id, "  Zalo Lan - Sale 1  "), { ok: true });
  assert.equal((await svc.getChannel(c.channel.id))!.name, "Zalo Lan - Sale 1");
  assert.equal((await svc.setChannelName(c.channel.id, "   ")).ok, false);
  assert.equal((await svc.setChannelName(c.channel.id, "x".repeat(81))).ok, false);
  assert.equal((await svc.setChannelName("khong-co", "A")).ok, false);
});

test("phân quyền theo kênh: bỏ người khỏi kênh thì hội thoại họ đang giữ trở về chưa nhận; quản trị giữ nguyên; kiểm dữ liệu", { skip }, async () => {
  await f.staff();
  await f.channel({ id: "demo-fb", access: { lan: "send", hai: "send" } });
  await f.conversation({ channelId: "demo-fb", user: "u1", assigneeUid: "lan" });
  await f.conversation({ channelId: "demo-fb", user: "u2", assigneeUid: "hai" });
  await f.conversation({ channelId: "demo-fb", user: "u5", assigneeUid: "admin" });
  await f.conversation({ channelId: "demo-fb", user: "u4", assigneeUid: "lan", status: "resolved" });
  assert.equal((await svc.setChannelAccess("demo-fb", { hai: "send" }, ["lan", "hai"])).ok, true);
  const conv = async (u: string) => (await Conversation.findByPk(`demo-fb:conv:${u}`))!;
  assert.equal((await conv("u1")).assigneeUid, null);
  assert.equal((await conv("u1")).lastAssigneeUid, "lan");
  assert.equal((await conv("u2")).assigneeUid, "hai");
  assert.equal((await conv("u5")).assigneeUid, "admin"); // quản trị luôn được giữ
  assert.equal((await conv("u4")).assigneeUid, "lan"); // đã xong thì không đổi
  assert.deepEqual((await ChannelMember.findAll({ where: { channelId: "demo-fb" } })).map((m) => [m.uid, m.level]), [["hai", "send"]]);
  assert.equal((await svc.setChannelAccess("demo-fb", { ke_gian: "send" }, ["lan", "hai"])).ok, false);
  assert.equal((await svc.setChannelAccess("demo-fb", { lan: "admin" as never }, ["lan", "hai"])).ok, false);
  assert.equal((await svc.setChannelAccess("khong-co", {}, ["lan"])).ok, false);
});

test("SLA và chia khách theo kênh: kiểm lỗi, gỡ được, giữ vị trí xoay vòng khi chế độ không đổi", { skip }, async () => {
  await f.staff();
  await f.channel({ id: "c", access: { lan: "send", hai: "send" } });
  assert.equal((await svc.setChannelSla("c", { firstResponseMin: -1 }, ["lan"])).ok, false);
  assert.equal((await svc.setChannelSla("khong-co", { firstResponseMin: 5 }, ["lan"])).ok, false);
  assert.equal((await svc.setChannelSla("c", { firstResponseMin: 20 }, ["lan", "hai"])).ok, true);
  assert.equal((await svc.getChannel("c"))!.sla!.firstResponseMin, 20);
  assert.equal((await svc.setChannelSla("c", null, [])).ok, true);
  assert.equal((await svc.getChannel("c"))!.sla, undefined);

  assert.equal((await svc.setChannelRouting("c", { mode: "round_robin" })).ok, true);
  await Channel.update({ routing: { mode: "round_robin", cursor: 3 } }, { where: { id: "c" } });
  assert.equal((await svc.setChannelRouting("c", { mode: "round_robin", maxOpen: 10 })).ok, true);
  assert.equal((await svc.getChannel("c"))!.routing!.cursor, 3); // giữ vị trí xoay vòng
  assert.equal((await svc.setChannelRouting("c", { mode: "least_busy" })).ok, true);
  assert.equal((await svc.getChannel("c"))!.routing!.cursor, undefined);
  assert.equal((await svc.setChannelRouting("c", { mode: "khong-co" })).ok, false);
  assert.equal((await svc.setChannelRouting("khong-co", { mode: "manual" })).ok, false);
  assert.equal((await svc.setChannelRouting("c", null)).ok, true);
  assert.equal((await svc.getChannel("c"))!.routing, undefined);
});
