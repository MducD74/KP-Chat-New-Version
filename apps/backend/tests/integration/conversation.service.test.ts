// Thao tác trên hội thoại và cài đặt không gian làm việc trên Postgres thật. Chuyển từ phần dùng kho của test/convmeta.test.ts
// (giai đoạn CRM, lịch sử thao tác, thông tin khách, việc cần làm, danh mục nhãn, hồ sơ, nhóm kênh) và test/audit.test.ts (nhật ký).
import test, { after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { NO_DB, useTestDb } from "../helpers/db";
import { LOST_REASONS } from "@kp/shared/convmeta";
import { cleanLabelCfg, DEFAULT_LABEL_CFG } from "@kp/shared/labels";

const db = await useTestDb();
const skip = db ? false : NO_DB;
const { changeTask, getThread, loadConversation, updateContactInfo, updateConversation, addNote } = await import("../../src/services/conversation.service");
const { listConversations } = await import("../../src/services/inbox.service");
const { getChannelGroups, getLabelCfg, setChannelGroups, setLabelCfg } = await import("../../src/services/workspace.service");
const { AUDIT_KEEP, AUDIT_SHOW, getAudit, logOpen, OPEN_DEDUPE_MS, pruneAudit } = await import("../../src/services/audit.service");
const { hostProfile } = await import("../../src/lib/hostprofile");
const { toContact: mapContact } = await import("../../src/services/mappers");
const { AuditLog, Contact } = await import("../../src/models");
const f = await import("../helpers/factories");
const { ADMIN, LAN, HAI } = f;
after(async () => { await db?.close(); });

const V = "c:conv:k", K = "c:k";
beforeEach(async () => {
  if (!db) return;
  await db.reset();
  await f.staff();
  await f.channel({ id: "c", externalId: "P", name: "Fanpage", sendEnabled: true, access: { lan: "send", hai: "view" } });
  await f.conversation({ channelId: "c", user: "k", name: "Khách A", phone: "0905123456", lastInboundAt: 1, lastMessageAt: 1 });
});
const conv = async () => (await loadConversation(V))!;
const contact = async () => (await Contact.findByPk(K))!;
const list = async (actor = LAN) => (await listConversations({ actor, status: "all" })).items;

test("đổi giai đoạn: ghi lại, vào danh sách; Mất/Spam bắt buộc có lý do hợp lệ; bỏ giai đoạn xóa lý do", { skip }, async () => {
  assert.equal((await updateConversation(V, { stage: "near" }, LAN)).ok, true);
  assert.equal((await conv()).stage, "near");
  assert.equal((await list())[0].stage, "near");
  const noReason = await updateConversation(V, { stage: "lost" }, LAN);
  assert.equal(noReason.ok, false);
  assert.equal(!noReason.ok && noReason.code, 400);
  assert.equal((await updateConversation(V, { stage: "lost", lostReason: "lý do bịa" }, LAN)).ok, false);
  assert.equal((await conv()).stage, "near", "lỗi thì không đổi gì");
  assert.equal((await updateConversation(V, { stage: "lost", lostReason: LOST_REASONS[0] }, LAN)).ok, true);
  assert.equal((await conv()).lostReason, LOST_REASONS[0]);
  assert.equal((await updateConversation(V, { stage: "interest" }, LAN)).ok, true);
  assert.equal((await conv()).lostReason, undefined, "rời Mất/Spam thì bỏ lý do");
  assert.equal((await updateConversation(V, { stage: "không có" }, LAN)).ok, false);
  assert.equal((await updateConversation(V, { stage: null }, LAN)).ok, true);
  assert.equal((await conv()).stage, undefined);
  assert.match(((await conv()).log ?? []).map((l) => l.text).join("|"), /Đổi giai đoạn CRM: chưa có → Gần chốt.*Mất\/Spam \(Giá chưa phù hợp\).*Bỏ giai đoạn CRM/);
});

test("lịch sử thao tác: giao khách, nhận khách, tình trạng, nhãn đều được ghi kèm người làm; chỉ ghi khi có đổi thật", { skip }, async () => {
  await updateConversation(V, { assigneeUid: LAN.uid }, LAN);
  await updateConversation(V, { assigneeUid: LAN.uid }, LAN); // không đổi: không ghi thêm
  await updateConversation(V, { status: "pending", labels: ["Hộp quà", "Chốt"] }, LAN);
  await updateConversation(V, { labels: ["Chốt"] }, LAN);
  const log = (await conv()).log ?? [];
  assert.deepEqual(log.map((l) => l.text), ["Nhận khách", "Đổi tình trạng: Đang mở → Chờ", "Gắn nhãn: Hộp quà, Chốt", "Bỏ nhãn: Hộp quà"]);
  assert.ok(log.every((l) => l.by === LAN.uid));
  for (let i = 0; i < 130; i++) await updateConversation(V, { status: i % 2 ? "open" : "pending" }, LAN);
  assert.equal((await conv()).log?.length, 100, "giữ 100 dòng mới nhất");
});

test("sửa thông tin khách: số điện thoại, địa chỉ, khu vực; kiểm dữ liệu; chỉ người có quyền Nhắn tin", { skip }, async () => {
  await Contact.update({ phone: null }, { where: { id: K } });
  assert.equal((await list())[0].hasPhone, false);
  assert.equal((await updateContactInfo(V, { phone: "0905 123.456", address: "  12  Lê Lợi ", area: "Hải Châu" }, LAN)).ok, true);
  const c = await contact();
  assert.deepEqual([c.phone, c.address, c.area], ["0905123456", "12 Lê Lợi", "Hải Châu"]);
  assert.equal((await list())[0].hasPhone, true);
  assert.equal((await updateContactInfo(V, { phone: "abc" }, LAN)).ok, false);
  assert.equal((await updateContactInfo(V, { phone: "123" }, LAN)).ok, false);
  assert.equal((await updateContactInfo(V, { address: "x".repeat(201) }, LAN)).ok, false);
  assert.equal((await updateContactInfo(V, { phone: "0905123456" }, HAI)).ok, false, "chỉ xem thì không sửa được");
  assert.equal((await updateContactInfo(V, { phone: "", address: "", area: "" }, LAN)).ok, true);
  assert.equal(mapContact(await contact()).phone, undefined, "để trống là xóa");
});

test("việc cần làm: thêm, đánh dấu xong, xóa; kiểm nội dung, ngày hạn, giới hạn; có ghi lịch sử", { skip }, async () => {
  assert.equal((await changeTask(V, { add: { text: "  Gọi báo giá  hộp quà ", due: "2026-12-01" } }, LAN)).ok, true);
  const id = (await conv()).tasks![0].id;
  assert.equal((await conv()).tasks![0].text, "Gọi báo giá hộp quà");
  assert.equal((await changeTask(V, { add: { text: "" } }, LAN)).ok, false);
  assert.equal((await changeTask(V, { add: { text: "x", due: "mai" } }, LAN)).ok, false);
  assert.equal((await changeTask(V, { add: { text: "x".repeat(201) } }, LAN)).ok, false);
  assert.equal((await changeTask(V, { done: { taskId: id, value: true } }, LAN)).ok, true);
  assert.equal((await conv()).tasks![0].done, true);
  assert.equal((await changeTask(V, { done: { taskId: "không có", value: true } }, LAN)).ok, false);
  assert.equal((await changeTask(V, { add: { text: "việc" } }, HAI)).ok, false, "chỉ xem thì không thêm được");
  assert.equal((await changeTask(V, { remove: id }, LAN)).ok, true);
  assert.equal(((await conv()).tasks ?? []).length, 0, "xóa hết thì không còn việc (giao diện đọc tasks ?? [])");
  assert.match(((await conv()).log ?? []).map((l) => l.text).join("|"), /Thêm việc: Gọi báo giá hộp quà\|Xong việc: .*\|Xóa việc/);
  for (let i = 0; i < 50; i++) await changeTask(V, { add: { text: `v${i}` } }, LAN);
  assert.equal((await changeTask(V, { add: { text: "thừa" } }, LAN)).ok, false, "tối đa 50 việc");
  const t = await getThread(V, LAN);
  assert.equal(t?.conversation.tasks?.length, 50);
});

test("danh mục nhãn: mặc định phẳng 6 nhãn, không có Chốt hay nguồn; chỉ quản trị lưu; làm sạch dữ liệu", { skip }, async () => {
  assert.deepEqual(await getLabelCfg(), DEFAULT_LABEL_CFG);
  assert.deepEqual(Object.keys(DEFAULT_LABEL_CFG.labels), ["Hộp quà", "Giỏ quà", "Trái cây cắt sẵn", "Nước ép", "Khiếu nại", "VIP"]);
  assert.equal(DEFAULT_LABEL_CFG.groups.length, 1, "chỉ một nhóm ngầm, không hiện ra");
  assert.equal((await setLabelCfg(DEFAULT_LABEL_CFG, LAN)).ok, false, "nhân viên không sửa");
  const r = await setLabelCfg({ groups: [{ name: "Loại", single: true }, { name: "Khác" }], labels: { a: { name: " VIP ", color: "đỏ", group: "không có" }, b: { name: "Chốt", color: "#16a34a", group: "Loại", pinned: true, order: 5 }, c: { name: "  " } } }, ADMIN);
  assert.equal(r.ok, true);
  const cfg = await getLabelCfg();
  assert.deepEqual(Object.keys(cfg.labels).sort(), ["Chốt", "VIP"]);
  assert.equal(cfg.labels["VIP"].color, "#9CA3AF", "màu sai thì dùng màu xám");
  assert.equal(cfg.labels["VIP"].group, "Khác", "nhóm không có thì rơi vào nhóm cuối");
  assert.equal(cfg.labels["Chốt"].pinned, true);
  for (const bad of [{ groups: [], labels: {} }, { groups: [{ name: "a" }, { name: "a" }], labels: {} }, { groups: [{ name: "" }], labels: {} }, { groups: [{ name: "x".repeat(31) }], labels: {} }, null]) assert.equal(cleanLabelCfg(bad).ok, false, JSON.stringify(bad));
  assert.equal(cleanLabelCfg({ groups: [{ name: "a" }], labels: { x: { name: "y".repeat(41) } } }).ok, false);
  assert.ok((await getAudit(ADMIN)).some((a) => a.action === "Sửa danh mục nhãn"));
});

test("nhiệm vụ có đủ trường như KP Chat 1: tên, ưu tiên, ngày và giờ hạn, người thực hiện, ghi chú; kiểm từng trường", { skip }, async () => {
  const ok = await changeTask(V, { add: { text: "Gọi báo giá", due: "2026-12-02", time: "09:30", priority: "high", owner: LAN.uid, note: " khách cần gấp " } }, ADMIN);
  assert.equal(ok.ok, true, JSON.stringify(ok));
  assert.deepEqual({ ...(await conv()).tasks![0], id: "", at: 0 }, { id: "", text: "Gọi báo giá", due: "2026-12-02", time: "09:30", priority: "high", owner: LAN.uid, note: "khách cần gấp", by: ADMIN.uid, at: 0 });
  for (const add of [{ text: "x", time: "25:00" }, { text: "x", time: "9h" }, { text: "x", priority: "gấp" }, { text: "x", owner: "người lạ" }, { text: "x", note: "y".repeat(201) }]) {
    assert.equal((await changeTask(V, { add }, ADMIN)).ok, false, JSON.stringify(add));
  }
  assert.equal((await conv()).tasks!.length, 1, "nhiệm vụ lỗi không lọt vào kho");
});

test("hồ sơ từ hệ thống nối: bản chạy riêng chưa nối KP CRM và POS; lead là giai đoạn của hội thoại, việc tiếp là nhiệm vụ gần hạn nhất chưa xong", { skip }, async () => {
  let p = hostProfile(await conv(), mapContact(await contact()));
  assert.deepEqual(p.linked, { crm: false, pos: false });
  assert.equal(p.lead, undefined, "chưa có giai đoạn thì chưa có lead");
  assert.equal(p.kov, undefined);
  assert.equal(p.buys, undefined);
  await updateConversation(V, { stage: "near" }, LAN);
  await changeTask(V, { add: { text: "Việc sau", due: "2026-12-09" } }, LAN);
  await changeTask(V, { add: { text: "Việc gần", due: "2026-12-01" } }, LAN);
  await changeTask(V, { add: { text: "Việc đã xong", due: "2026-11-25" } }, LAN);
  const done = (await conv()).tasks!.find((t) => t.text === "Việc đã xong")!;
  await changeTask(V, { done: { taskId: done.id, value: true } }, LAN);
  p = hostProfile(await conv(), mapContact(await contact()));
  assert.equal(p.lead?.stageName, "Gần chốt");
  assert.equal(p.lead?.core, "near");
  assert.equal(p.lead?.nextAction, "Việc gần");
  assert.equal(p.lead?.nextDue, "2026-12-01");
  assert.equal((await getThread(V, LAN))?.profile.lead?.stageName, "Gần chốt", "hồ sơ đi kèm khi mở hội thoại");
});

test("nhóm kênh lưu theo từng người: người này không thấy nhóm của người kia; kênh không có thật bị từ chối", { skip }, async () => {
  await f.channel({ id: "d", kind: "zalo_personal", externalId: "Z", name: "Zalo", sendEnabled: true });
  assert.deepEqual(await getChannelGroups(LAN.uid), []);
  const r = await setChannelGroups(LAN.uid, [{ name: "Của Lan", channelIds: ["c", "d"] }]);
  assert.equal(r.ok, true);
  assert.equal((await getChannelGroups(LAN.uid))[0].name, "Của Lan");
  assert.deepEqual((await getChannelGroups(LAN.uid))[0].channelIds, ["c", "d"]);
  assert.deepEqual(await getChannelGroups(HAI.uid), [], "người khác không thấy");
  const bad = await setChannelGroups(LAN.uid, [{ name: "Sai", channelIds: ["c", "khong-co"] }]);
  assert.equal(bad.ok, false);
  assert.equal(!bad.ok && bad.code, 400);
  assert.equal((await getChannelGroups(LAN.uid))[0].name, "Của Lan", "lỗi thì giữ nhóm cũ");
  assert.equal((await setChannelGroups(LAN.uid, [])).ok, true, "xóa hết nhóm");
  assert.deepEqual(await getChannelGroups(LAN.uid), []);
});

// ---------- Nhật ký ----------
test("nhật ký: thao tác trên hội thoại được ghi kèm tên kênh và khách, dòng mới ở đầu", { skip }, async () => {
  await updateConversation(V, { labels: ["VIP"] }, LAN);
  await updateContactInfo(V, { phone: "0905999888" }, LAN);
  await changeTask(V, { add: { text: "Gọi báo giá" } }, LAN);
  await addNote(V, "khách khó tính", LAN);
  const rows = await getAudit(ADMIN);
  assert.deepEqual(rows.map((r) => r.action), ["Ghi chú nội bộ", "Thêm việc: Gọi báo giá", "Sửa thông tin khách", "Gắn nhãn: VIP"]);
  assert.equal(rows[0].target, "Fanpage · Khách A", "tên dễ đọc, không phải mã dài");
  assert.equal(rows[0].who, LAN.name);
});

test("nhật ký: chỉ quản trị xem được; thao tác bị từ chối cũng được ghi", { skip }, async () => {
  assert.equal((await updateConversation(V, { labels: ["VIP"] }, HAI)).ok, false, "Hải chỉ có quyền xem");
  assert.deepEqual(await getAudit(LAN), [], "nhân viên không xem nhật ký");
  const r = (await getAudit(ADMIN))[0];
  assert.match(r.action, /^Bị từ chối/);
  assert.match(r.target ?? "", /Fanpage · Khách A/);
  assert.equal(r.who, HAI.name);
  assert.equal((await conv()).labels.length, 0, "bị từ chối thì không đổi gì");
});

test("nhật ký: mở hội thoại ghi một lần, mở lại trong 1 phút thì bỏ qua, ghi chú có xem SĐT; giữ tối đa số dòng quy định", { skip }, async () => {
  assert.equal(await logOpen(V, LAN, 1000), true);
  assert.equal(await logOpen(V, LAN, 1000 + OPEN_DEDUPE_MS - 1), false);
  assert.equal(await logOpen(V, HAI, 2000), true, "người khác vẫn ghi");
  assert.equal(await logOpen(V, LAN, 1000 + OPEN_DEDUPE_MS), true);
  assert.equal(await logOpen("không có", LAN), false);
  const rows = await getAudit(ADMIN);
  assert.equal(rows.length, 3);
  assert.equal(rows[0].target, "Fanpage · Khách A (xem SĐT)");
  // Bảng không còn cắt khi ghi: việc dọn định kỳ (pruneAudit) giữ AUDIT_KEEP dòng mới nhất
  await AuditLog.bulkCreate(Array.from({ length: AUDIT_KEEP + 50 }, (_, i) => ({ at: 100_000 + i, uid: ADMIN.uid, who: ADMIN.name, action: `x${i}`, target: null })));
  assert.equal(await pruneAudit(), 53);
  assert.equal(await AuditLog.count(), AUDIT_KEEP);
  assert.equal((await getAudit(ADMIN))[0].action, `x${AUDIT_KEEP + 49}`, "dòng mới nhất giữ lại");
  assert.equal((await getAudit(ADMIN)).length, AUDIT_SHOW, "tab chỉ hiện 400 dòng gần nhất");
  assert.equal(AUDIT_SHOW, 400);
});
