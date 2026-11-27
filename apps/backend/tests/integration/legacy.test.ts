// Chép dữ liệu dạng kho cũ (PgStore của 3.0 bản đầu, chat.json của 2.0) sang bảng mới: seeders/legacy.ts, dùng ở migration 06 và
// scripts/import-json.ts. Lúc chuyển hẳn sang bảng mới, kết quả của service mới đã được so với lõi cũ trên cùng dữ liệu và khớp hoàn toàn
// (danh sách hộp thư, mở hội thoại, tổng quan, thống kê); test này giữ phần chép và kiểm dữ liệu đọc ra qua service.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { NO_DB, useTestDb } from "../helpers/db";

const db = await useTestDb();
const skip = db ? false : NO_DB;
type LegacyDB = import("../../src/seeders/legacy").LegacyDB;
const { importLegacy, legacyRows } = await import("../../src/seeders/legacy");
const { sequelize } = await import("../../src/config/database");
const inbox = await import("../../src/services/inbox.service");
const conv = await import("../../src/services/conversation.service");
const lib = await import("../../src/services/library.service");
const ws = await import("../../src/services/workspace.service");
const cb = await import("../../src/services/chatbot.service");
const { scriptList } = await import("../../src/services/script.service");
const { listBrands } = await import("../../src/services/brand.service");
const { evalState } = await import("../../src/services/botevals.service");
const { getAudit } = await import("../../src/services/audit.service");
const { Contact, Message, Setting } = await import("../../src/models");
const f = await import("../helpers/factories");
const { ADMIN, LAN, HAI } = f;
after(async () => { await db?.close(); });

const NOW = Date.now();
const H = 3600_000;
const V1 = "fb:conv:u1", V2 = "fb:conv:u2";
// Kho cũ: hai kênh, hai hội thoại (có đã đọc, việc cần làm, lịch sử, nhãn, giai đoạn), ghi chú, mẫu, thư viện, nhãn, nhóm kênh, chatbot...
const legacy: LegacyDB = {
  channels: {
    fb: { id: "fb", companyId: "co", kind: "facebook", externalId: "P", name: "Fanpage", sendEnabled: true, access: { lan: "send", hai: "view" } },
    ig: { id: "ig", companyId: "co", kind: "instagram", externalId: "IG", name: "Instagram", sendEnabled: false, off: true, meta: { pageId: "P" } },
  },
  contacts: {
    "fb:u1": { id: "fb:u1", companyId: "co", channelId: "fb", externalId: "u1", name: "Nguyễn Minh Anh", phone: "0905123456", area: "Hải Châu" },
    "fb:u2": { id: "fb:u2", companyId: "co", channelId: "fb", externalId: "u2", name: "Trần Quốc Bảo" },
    "khong-co:u9": { id: "khong-co:u9", companyId: "co", channelId: "khong-co", externalId: "u9", name: "Mồ côi" },
  },
  conversations: {
    [V1]: {
      id: V1, companyId: "co", channelId: "fb", contactId: "fb:u1", status: "open", assigneeUid: "lan", labels: ["VIP", "Hộp quà"], stage: "near", stageAt: NOW - 2 * H,
      lastInboundAt: NOW - H, lastMessageAt: NOW - H, readBy: { lan: NOW - 30 * 60_000 },
      tasks: [{ id: "t1", text: "Gọi báo giá", due: "2026-12-01", priority: "high", by: "lan", at: NOW - 3 * H }],
      log: [{ at: NOW - 3 * H, by: "lan", text: "Nhận khách" }, { at: NOW - 2 * H, by: "lan", text: "Gắn nhãn: VIP, Hộp quà" }],
      botSel: { botId: "b1", by: "lan", at: NOW - 3 * H },
    },
    [V2]: { id: V2, companyId: "co", channelId: "fb", contactId: "fb:u2", status: "resolved", labels: [], lastInboundAt: NOW - 5 * H, lastMessageAt: NOW - 4 * H },
  },
  messages: {
    "fb:m1": { id: "fb:m1", companyId: "co", conversationId: V1, externalId: "m1", direction: "in", text: "Cho mình hỏi giỏ quà Tết", attachments: [], at: NOW - 2 * H },
    "fb:m2": { id: "fb:m2", companyId: "co", conversationId: V1, externalId: "m2", direction: "out", text: "Dạ có ạ", attachments: [], at: NOW - 2 * H + 60_000, senderUid: "lan" },
    "note:1": { id: "note:1", companyId: "co", conversationId: V1, externalId: "note:1", direction: "out", text: "Khách quen", attachments: [], at: NOW - 2 * H + 120_000, senderUid: "lan", internal: true },
    "fb:m3": { id: "fb:m3", companyId: "co", conversationId: V1, externalId: "m3", direction: "in", text: "Giá bao nhiêu ạ?", attachments: [{ type: "image", url: "https://kp.test/api/media/a.png" }], at: NOW - H },
    "fb:m4": { id: "fb:m4", companyId: "co", conversationId: V2, externalId: "m4", direction: "in", text: "Cảm ơn shop", attachments: [], at: NOW - 5 * H, history: true },
    orphan: { id: "orphan", companyId: "co", conversationId: "khong-co", externalId: "o", direction: "in", text: "x", attachments: [], at: 1 },
  },
  templates: { t1: { id: "t1", key: "chao", order: 1, blocks: [{ text: "Dạ chào {ten_khach}", images: ["m1"] }] } },
  library: { folders: ["Quà Tết", "Giỏ"], items: { m1: { id: "m1", file: "m1.png", name: "Giỏ 1", folder: "Giỏ", size: 10, at: 5 } } },
  channelGroups: { lan: [{ id: "g1", name: "Của Lan", channelIds: ["fb", "ig"] }] },
  labelCfg: { groups: [{ name: "Loại" }], labels: { VIP: { name: "VIP", color: "#16a34a", group: "Loại" } } } as never,
  secrets: { "bot:anthropic": "khoa-da-ma-hoa" },
  audit: [
    { at: NOW - H, uid: "lan", who: "Lan", action: "Gắn nhãn: VIP", target: "Fanpage · Nguyễn Minh Anh" },
    { at: NOW - 2 * H, uid: "lan", who: "Lan", action: "Đăng nhập" },
  ],
  bot: {
    settings: { docs: [{ id: "d1", title: "Bảng giá", body: "Hộp quà 199k", at: 1, channelIds: ["fb"], source: { type: "web", url: "https://xuxi.test/gia", at: 1, auto: true } }], paused: true, dailyCap: 50 },
    bots: { b1: { id: "b1", name: "Bot", type: "new", channelIds: ["fb"], stages: ["new", "near"], mode: "auto", tone: "Thân thiện", instructions: "", docIds: ["d1"], useTemplates: true, model: "claude-haiku-5-5", intro: "", at: 1 } },
    drafts: {
      x1: { id: "x1", botId: "b1", conversationId: V1, channelId: "fb", forInboundAt: NOW - H, kind: "reply", text: "Dạ", status: "used", shadow: false, at: NOW - H + 1, usage: { input: 10, output: 2 } },
      x2: { id: "x2", botId: "b1", conversationId: "khong-co", channelId: "fb", forInboundAt: 1, kind: "reply", text: "x", status: "used", shadow: false, at: 2 },
    },
    scripts: [{ id: "s1", lib: "sale", title: "Chào", when: "", body: "B: Dạ", at: 1, seed: "sale-chao" }],
    brands: [{ id: "br1", name: "Xuxi", channelIds: ["fb"], at: 1, kind: "retail", profile: { delivery: "Giao nội thành" } }],
    evals: { sets: [{ id: "e1", name: "Bộ thử", botId: "b1", items: [{ id: "q1", group: "Khác", question: "Giá?", expect: "answer" }], at: 1 }], runs: [] },
  },
} as unknown as LegacyDB;

before(async () => {
  if (!db) return;
  await db.reset();
  await f.staff();
  const counts = await importLegacy(sequelize().getQueryInterface(), legacy);
  assert.equal(counts.messages, 5, "bỏ tin mồ côi");
  assert.equal(counts.contacts, 2, "bỏ khách của kênh không còn");
  assert.equal(counts.bot_drafts, 1, "bỏ nháp mồ côi");
});

test("chép lại lần nữa không tạo trùng (cả bảng có mã tự tăng như lịch sử, nhật ký)", { skip }, async () => {
  const before_ = [await Message.count(), (await getAudit(ADMIN)).length, (await conv.loadConversation(V1))!.log!.length];
  await importLegacy(sequelize().getQueryInterface(), legacy);
  assert.deepEqual([await Message.count(), (await getAudit(ADMIN)).length, (await conv.loadConversation(V1))!.log!.length], before_);
  assert.ok(legacyRows(legacy).every(([, rows]) => Array.isArray(rows)));
});

test("hội thoại đọc ra đủ: tin (kể cả ghi chú, ảnh, tin lịch sử), đã đọc, việc cần làm, lịch sử, nhãn, giai đoạn, chatbot chọn tay", { skip }, async () => {
  const t = (await conv.getThread(V1, LAN))!;
  assert.deepEqual(t.messages.map((m) => m.id), ["fb:m1", "fb:m2", "note:1", "fb:m3"]);
  assert.equal(t.messages[2].internal, true);
  assert.deepEqual(t.messages[3].attachments, [{ type: "image", url: "https://kp.test/api/media/a.png" }]);
  assert.deepEqual(t.conversation.readBy, { lan: NOW - 30 * 60_000 });
  assert.deepEqual(t.conversation.labels, ["VIP", "Hộp quà"]);
  assert.equal(t.conversation.stage, "near");
  assert.equal(t.conversation.tasks?.[0].text, "Gọi báo giá");
  assert.deepEqual(t.conversation.log?.map((l) => l.text), ["Nhận khách", "Gắn nhãn: VIP, Hộp quà"]);
  assert.equal(t.conversation.botSel?.botId, "b1");
  assert.equal(t.contact?.phone, "0905123456");
  assert.equal(t.profile.lead?.stageName, "Gần chốt");
  assert.equal((await conv.getThread(V2, ADMIN))!.messages[0].history, true);
  assert.equal((await Contact.findByPk("fb:u1"))!.nameFold, "nguyen minh anh", "điền tên bỏ dấu để tìm kiếm");
  assert.equal((await Message.findByPk("fb:m1"))!.textFold, "cho minh hoi gio qua tet");
});

test("hộp thư đọc ra đúng quyền, chưa đọc và tìm không dấu", { skip }, async () => {
  const ids = async (actor: typeof ADMIN) => (await inbox.listConversations({ actor, status: "all" })).items.map((i) => i.id).sort();
  assert.deepEqual(await ids(ADMIN), [V1, V2]);
  assert.deepEqual(await ids(LAN), [V1, V2], "Lan có quyền Nhắn tin ở Fanpage: thấy của mình và chưa nhận");
  assert.deepEqual(await ids(HAI), [V2], "Hải chỉ xem: không thấy hội thoại của Lan");
  const it = (await inbox.listConversations({ actor: LAN, status: "all" })).items.find((i) => i.id === V1)!;
  assert.equal(it.unread, false, "Lan đã đọc sau tin khách cuối");
  assert.equal(it.hasPhone, true);
  assert.equal(await inbox.unreadCount(LAN), 0, "đã đọc thì không tính; tin lịch sử không tính chưa đọc");
  assert.equal(await inbox.unreadCount(ADMIN), 1, "đã đọc tính theo từng người");
  assert.deepEqual((await inbox.searchConversations(ADMIN, "gio qua tet")).map((h) => h.id), [V1]);
});

test("cài đặt, thư viện, mẫu, nhãn, nhóm kênh, chatbot, nhật ký chép đủ", { skip }, async () => {
  assert.deepEqual(await lib.listTemplates(), [legacy.templates!.t1]);
  const l = await lib.listLibrary("https://kp.test");
  assert.deepEqual(l.folders, ["Giỏ", "Quà Tết"]);
  assert.equal(l.items[0].url, "https://kp.test/api/media/m1.png");
  assert.deepEqual(await ws.getLabelCfg(), legacy.labelCfg);
  assert.deepEqual(await ws.getChannelGroups(LAN.uid), legacy.channelGroups!.lan);
  const set = await cb.botSettings();
  assert.equal(set.paused, true);
  assert.equal(set.dailyCap, 50);
  assert.deepEqual(set.docs, legacy.bot!.settings.docs);
  const bot = (await cb.getBot("b1"))!;
  assert.equal(bot.mode, "draft", "chế độ auto cũ ghi thành draft");
  assert.deepEqual(bot.stages, ["new", "near"]);
  assert.equal((await cb.botStats()).tokensIn, 10);
  assert.deepEqual((await scriptList()).map((s) => [s.id, s.seed]), [["s1", "sale-chao"]]);
  assert.ok(await Setting.findByPk("botScriptsSeeded"), "đã có thư viện kịch bản: không nạp mẫu lại");
  assert.deepEqual((await listBrands()).map((b) => [b.name, b.profile?.delivery]), [["Xuxi", "Giao nội thành"]]);
  assert.equal((await evalState()).sets[0].items.length, 1);
  assert.deepEqual((await getAudit(ADMIN)).map((r) => r.action), ["Gắn nhãn: VIP", "Đăng nhập"], "nhật ký giữ thứ tự mới nhất trước");
  assert.equal((await Setting.findByPk("secret:bot:anthropic"))!.value, "khoa-da-ma-hoa", "khóa AI giữ nguyên bản mã hóa");
});
