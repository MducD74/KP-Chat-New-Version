// Kịch bản chatbot và thương hiệu trên Postgres thật. Chuyển từ phần dùng kho của test/botscripts.test.ts và test/brands.test.ts.
import test, { after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { NO_DB, useTestDb } from "../helpers/db";

const db = await useTestDb();
const skip = db ? false : NO_DB;
const { SCRIPT_LIMITS, SEED_SCRIPTS } = await import("../../src/lib/botscripts");
const { filledCount } = await import("@kp/shared/brandprofile");
const { botScripts, deleteScript, ensureScripts, saveScript, scriptList } = await import("../../src/services/script.service");
const { SHARED, brandOfChannel, deleteBrand, listBrands, saveBrand } = await import("../../src/services/brand.service");
const cb = await import("../../src/services/chatbot.service");
const { ingest } = await import("../../src/services/ingest.service");
const { Bot, Conversation } = await import("../../src/models");
const f = await import("../helpers/factories");
type BotCfg = import("../../src/lib/chatbot").BotCfg;
after(async () => { await db?.close(); });
beforeEach(async () => { if (db) await db.reset(); });

// ---------- Kịch bản ----------
test("lần đầu nạp kịch bản mẫu cho hai thư viện, nạp lại không nhân đôi", { skip }, async () => {
  await ensureScripts();
  const n = (await scriptList()).length;
  assert.equal(n, SEED_SCRIPTS.length);
  assert.ok((await scriptList("sale")).length >= 10);
  assert.ok((await scriptList("care")).length >= 3);
  await Promise.all([ensureScripts(), ensureScripts()]);
  assert.equal((await scriptList()).length, n);
  assert.equal((await scriptList())[0].seed, SEED_SCRIPTS[0].key, "giữ mã kịch bản mẫu");
});

test("xóa hết kịch bản thì không bị nạp lại", { skip }, async () => {
  await ensureScripts();
  for (const s of await scriptList()) assert.equal((await deleteScript(s.id)).ok, true);
  await ensureScripts();
  assert.equal((await scriptList()).length, 0);
});

test("tạo, sửa kịch bản và kiểm tra dữ liệu vào", { skip }, async () => {
  await ensureScripts();
  const made = await saveScript({ lib: "care", title: "Chúc mừng sinh nhật", when: "Ngày sinh của khách", body: "B: Chúc mừng sinh nhật [Tên]!" });
  assert.ok(made.ok);
  if (!made.ok) return;
  assert.equal((await scriptList("care")).some((s) => s.id === made.script.id), true);
  // sửa: không đổi được thư viện
  assert.ok((await saveScript({ id: made.script.id, lib: "sale", title: "Chúc mừng sinh nhật", when: "", body: "B: Chúc mừng!" })).ok);
  const saved = (await scriptList()).find((s) => s.id === made.script.id);
  assert.equal(saved?.lib, "care");
  assert.equal(saved?.body, "B: Chúc mừng!");
  // dữ liệu sai
  assert.equal((await saveScript({ lib: "xx", title: "a", body: "b" })).ok, false);
  assert.equal((await saveScript({ lib: "sale", title: "", body: "b" })).ok, false);
  assert.equal((await saveScript({ lib: "sale", title: "a", body: "" })).ok, false);
  assert.equal((await saveScript({ lib: "sale", title: "a", body: "x".repeat(SCRIPT_LIMITS.body + 1) })).ok, false);
  assert.equal((await saveScript({ id: "không-có", lib: "sale", title: "a", body: "b" })).ok, false);
  // trùng tên trong cùng thư viện
  assert.equal((await saveScript({ lib: "sale", title: SEED_SCRIPTS.find((s) => s.lib === "sale")!.title.toUpperCase(), body: "b" })).ok, false);
});

test("không nạp kịch bản mẫu khi quản trị đã có thư viện riêng", { skip }, async () => {
  await saveScript({ lib: "sale", title: "Riêng", body: "B: x" }); // tạo trước, chưa có mẫu
  await ensureScripts();
  assert.equal((await scriptList()).length, 1);
});

test("service kịch bản và thương hiệu không có đường gửi tin", () => {
  for (const file of ["../../src/services/script.service.ts", "../../src/services/brand.service.ts"]) {
    const src = readFileSync(new URL(file, import.meta.url), "utf8").replace(/\/\/.*$/gm, "");
    assert.ok(!/from "\.\/(send|ingest)\.service"/.test(src), file);
    assert.ok(!/sendMessage|sendReply/.test(src), file);
  }
});

// Hai chatbot a, b ghi thẳng vào bảng (không qua kiểm tra của saveBot)
const withBots = async () => {
  await ensureScripts();
  for (const id of ["a", "b"]) {
    await Bot.create({ id, name: `Chatbot ${id}`, description: null, brandId: null, type: "new", channelIds: [], stages: null, mode: "draft", tone: "", instructions: "",
      adviceInline: null, docIds: [], useTemplates: false, model: "m", handoffMsg: null, intro: "", at: 0 });
  }
};
const botOf = async (id: string) => (await cb.getBot(id))!;

test("kịch bản riêng: sao từ kho mẫu ra cho một chatbot, kho mẫu không đổi, bản riêng sửa độc lập", { skip }, async () => {
  await withBots();
  const src = (await scriptList("sale"))[0];
  const r = await saveScript({ lib: src.lib, title: src.title, when: src.when, body: src.body, botId: "a", from: src.id });
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.equal(r.script.botId, "a"); assert.equal(r.script.from, src.id);
  assert.equal((await scriptList()).length, SEED_SCRIPTS.length, "kho mẫu không thêm");
  assert.deepEqual((await botScripts("a")).map((s) => s.id), [r.script.id]);
  assert.equal((await botScripts("b")).length, 0);
  // sửa bản riêng: không đổi chatbot, không đổi kho mẫu
  assert.ok((await saveScript({ id: r.script.id, lib: "care", title: src.title, when: "", body: "K: x\nB: y", botId: "b" })).ok);
  const [mine] = await botScripts("a");
  assert.equal(mine.body, "K: x\nB: y");
  assert.equal(mine.lib, src.lib, "không đổi thư viện");
  assert.equal((await botScripts("b")).length, 0, "không chuyển sang chatbot khác");
  assert.equal((await scriptList()).find((s) => s.id === src.id)!.body, src.body);
});

test("kịch bản riêng: trùng tên chỉ tính trong cùng chatbot; chatbot lạ bị từ chối; có giới hạn số lượng", { skip }, async () => {
  await withBots();
  const mk = (botId: string, title: string) => saveScript({ lib: "sale", title, when: "", body: "B: ok", botId });
  assert.ok((await mk("a", "Chào")).ok);
  assert.equal((await mk("a", "chào")).ok, false);
  assert.ok((await mk("b", "Chào")).ok, "chatbot khác được trùng tên");
  assert.equal((await mk("zzz", "X")).ok, false);
  for (let i = 0; i < SCRIPT_LIMITS.perBot - 1; i++) assert.ok((await mk("a", `K${i}`)).ok);
  assert.equal((await mk("a", "Thừa")).ok, false);
});

test("kịch bản riêng đi vào lời nhắc của đúng chatbot; chatbot không có kịch bản thì lời nhắc không có mục này", { skip }, async () => {
  await withBots();
  await saveScript({ lib: "sale", title: "Khách chê đắt", when: "Khách chê giá", body: "K: đắt quá\nB: Dạ [món] làm từ [nguyên liệu] ạ", botId: "a" });
  const sysA = await cb.buildSystem(await botOf("a"), { name: "Web" }, "Khách");
  const sysB = await cb.buildSystem(await botOf("b"), { name: "Web" }, "Khách");
  assert.match(sysA, /KỊCH BẢN TƯ VẤN CỦA CHATBOT NÀY[^\n]*\n### Khách chê đắt \(khi: Khách chê giá\)\nK: đắt quá/);
  assert.doesNotMatch(sysB, /KỊCH BẢN TƯ VẤN/);
  assert.doesNotMatch(sysA, /Khách mới chào hỏi/, "kho mẫu không tự vào lời nhắc");
});

test("xóa chatbot thì xóa kịch bản riêng của nó, không đụng kho mẫu và chatbot khác", { skip }, async () => {
  await withBots();
  await saveScript({ lib: "sale", title: "A1", when: "", body: "B: a", botId: "a" });
  await saveScript({ lib: "sale", title: "B1", when: "", body: "B: b", botId: "b" });
  assert.equal((await cb.deleteBot("a")).ok, true);
  assert.equal((await botScripts("a")).length, 0);
  assert.equal((await botScripts("b")).length, 1);
  assert.equal((await scriptList()).length, SEED_SCRIPTS.length);
});

// ---------- Thương hiệu ----------
const bot = (over: Record<string, unknown>) => ({ name: "B", type: "new", channelIds: ["fx"], mode: "draft", tone: "", instructions: "", docIds: [] as string[], useTemplates: false, model: "claude-haiku-5-5", intro: "", ...over });

async function brandSetup() {
  await f.channel({ id: "fx", kind: "facebook", name: "Page Xuxi", externalId: "PX", sendEnabled: true });
  await f.channel({ id: "fl", kind: "facebook", name: "Page Labanfood", externalId: "PL", sendEnabled: true });
  await f.channel({ id: "zt", kind: "zalo_oa", name: "Zalo La Bàn Travel", externalId: "ZT", sendEnabled: true });
  const x = await saveBrand({ name: "Xuxi Fruit", channelIds: ["fx"] });
  const l = await saveBrand({ name: "Labanfood", channelIds: ["fl"] });
  if (!x.ok || !l.ok) throw new Error("không tạo được thương hiệu");
  assert.ok((await cb.saveBotSettings({ docs: [
    { title: "Giá giỏ quà Xuxi", body: "Giỏ 399k", brandId: x.brand.id },
    { title: "Giá thực phẩm Labanfood", body: "Ruốc 120k", brandId: l.brand.id },
    { title: "Giới thiệu Labancorp", body: "Tập đoàn", brandId: SHARED },
    { title: "Tài liệu cũ chưa gắn", body: "Không rõ" },
  ] })).ok);
  const ids = Object.fromEntries((await cb.listDocs()).map((d) => [d.title, d.id]));
  return { X: x.brand.id, L: l.brand.id, ids };
}
const err = (r: { ok: boolean; error?: string }) => String(r.error);

test("thương hiệu: mỗi kênh chỉ thuộc một thương hiệu; tên không trùng; xóa bị chặn khi còn chatbot hay tài liệu", { skip }, async () => {
  const { X, L } = await brandSetup();
  const dup = await saveBrand({ name: "Khác", channelIds: ["fx"] });
  assert.equal(dup.ok, false); assert.match(err(dup as never), /đã thuộc thương hiệu "Xuxi Fruit"/);
  assert.equal((await saveBrand({ name: "xuxi fruit", channelIds: [] })).ok, false);
  assert.equal((await saveBrand({ name: "Lạ", channelIds: ["khong-co"] })).ok, false);
  assert.equal(await brandOfChannel("fx"), X);
  assert.equal(await brandOfChannel("zt"), undefined);
  assert.match(err((await deleteBrand(L)) as never), /Tài liệu "Giá thực phẩm Labanfood"/, "còn tài liệu Labanfood");
  assert.ok((await cb.saveBot(bot({ brandId: X }))).ok);
  assert.match(err((await deleteBrand(X)) as never), /Chatbot "B"/);
  assert.deepEqual((await listBrands()).map((b) => b.name), ["Xuxi Fruit", "Labanfood"], "giữ thứ tự tạo");
});

test("chatbot: có thương hiệu thì phải chọn; kênh và tài liệu phải cùng thương hiệu hoặc Dùng chung; khóa thương hiệu sau khi gắn", { skip }, async () => {
  const { X, L, ids } = await brandSetup();
  assert.match(err((await cb.saveBot(bot({}))) as never), /Chọn thương hiệu/);
  assert.match(err((await cb.saveBot(bot({ brandId: X, channelIds: ["fl"] }))) as never), /không thuộc thương hiệu "Xuxi Fruit"/);
  assert.match(err((await cb.saveBot(bot({ brandId: X, docIds: [ids["Giá thực phẩm Labanfood"]] }))) as never), /thuộc thương hiệu khác/);
  assert.match(err((await cb.saveBot(bot({ brandId: X, docIds: [ids["Tài liệu cũ chưa gắn"]] }))) as never), /chưa gắn thương hiệu/);
  const ok = await cb.saveBot(bot({ brandId: X, docIds: [ids["Giá giỏ quà Xuxi"], ids["Giới thiệu Labancorp"]] }));
  assert.ok(ok.ok);
  if (!ok.ok) return;
  assert.equal(ok.bot.brandId, X);
  const moved = await cb.saveBot({ ...ok.bot, brandId: L, channelIds: ["fl"] });
  assert.equal(moved.ok, false); assert.match(err(moved as never), /Không đổi được thương hiệu/);
  // không gỡ được kênh khỏi thương hiệu khi chatbot của thương hiệu còn dùng
  assert.match(err((await saveBrand({ id: X, name: "Xuxi Fruit", channelIds: [] })) as never), /Chatbot "B" đang dùng kênh "Page Xuxi"/);
});

test("lời nhắc chỉ chứa tài liệu cùng thương hiệu hoặc Dùng chung, kể cả khi dữ liệu cũ lỡ gắn tài liệu thương hiệu khác", { skip }, async () => {
  const { X, ids } = await brandSetup();
  const b = { id: "b1", ...bot({ brandId: X, docIds: Object.values(ids) }), at: 0 } as BotCfg; // dữ liệu cũ lỡ gắn mọi tài liệu
  const sys = await cb.buildSystem(b, { name: "Page Xuxi" }, "Khách");
  assert.match(sys, /Giá giỏ quà Xuxi/); assert.match(sys, /Giới thiệu Labancorp/);
  assert.doesNotMatch(sys, /Ruốc 120k/); assert.doesNotMatch(sys, /Tài liệu cũ chưa gắn/);
  // chatbot cũ chưa có thương hiệu: không lọc (như trước)
  assert.match(await cb.buildSystem({ ...b, brandId: undefined }, { name: "Page Xuxi" }, "Khách"), /Ruốc 120k/);
});

test("hội thoại mới được gắn cố định thương hiệu của kênh lúc tạo", { skip }, async () => {
  const { X } = await brandSetup();
  await ingest("facebook", [{ channelExternalId: "PX", contact: { externalId: "u1", name: "Lan" }, message: { externalId: "m1", direction: "in", text: "Chào shop", attachments: [], at: Date.now() } }]);
  await ingest("zalo_oa", [{ channelExternalId: "ZT", contact: { externalId: "u2", name: "Hà" }, message: { externalId: "m2", direction: "in", text: "Tour Huế", attachments: [], at: Date.now() } }]);
  assert.equal((await Conversation.findOne({ where: { channelId: "fx" } }))?.brandId, X);
  assert.equal((await Conversation.findOne({ where: { channelId: "zt" } }))?.brandId, null, "kênh chưa gắn thương hiệu");
});

test("hồ sơ thương hiệu: điền một lần, mọi chatbot của thương hiệu dùng; mục chưa điền được nêu rõ để không bịa; thương hiệu khác không thấy", { skip }, async () => {
  const { X, L } = await brandSetup();
  const r = await saveBrand({ id: X, name: "Xuxi Fruit", channelIds: ["fx"], kind: "retail", profile: { delivery: "Giao nội thành. Giảm 20k ship đơn trên 290k.", payment: "Chuyển khoản trước.", khongco: "bỏ qua" } });
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.deepEqual(Object.keys(r.brand.profile!).sort(), ["delivery", "payment"], "khóa lạ bị bỏ");
  assert.equal(filledCount("retail", r.brand.profile), 2);
  assert.ok(r.brand.profileAt);
  const a = await cb.saveBot(bot({ brandId: X, name: "Xuxi A" }));
  const b2 = await cb.saveBot(bot({ brandId: L, channelIds: ["fl"], name: "Labanfood A" }));
  if (!a.ok || !b2.ok) throw new Error("không tạo được chatbot");
  const sysX = await cb.buildSystem(a.bot, { name: "Page Xuxi" }, "Khách");
  assert.match(sysX, /THÔNG TIN CHÍNH THỨC CỦA XUXI FRUIT/);
  assert.match(sysX, /### Giao hàng\nGiao nội thành\. Giảm 20k ship đơn trên 290k\./);
  assert.match(sysX, /CHƯA CÓ THÔNG TIN[^\n]*Đổi trả và hoàn tiền/);
  assert.doesNotMatch(await cb.buildSystem(b2.bot, { name: "Page Labanfood" }, "Khách"), /Giảm 20k ship/, "thương hiệu khác không thấy hồ sơ");
  // lưu lại đúng hồ sơ cũ (khác thứ tự khóa) thì không tính là sửa
  const again = await saveBrand({ id: X, name: "Xuxi Fruit", channelIds: ["fx"], profile: { payment: "Chuyển khoản trước.", delivery: "Giao nội thành. Giảm 20k ship đơn trên 290k." } });
  assert.equal(again.ok && again.brand.profileAt, r.brand.profileAt);
  // sửa hồ sơ: chatbot dùng ngay bản mới
  await saveBrand({ id: X, name: "Xuxi Fruit", channelIds: ["fx"], profile: { delivery: "Giao toàn quốc." } });
  const sys2 = await cb.buildSystem(a.bot, { name: "Page Xuxi" }, "Khách");
  assert.match(sys2, /Giao toàn quốc\./);
  assert.doesNotMatch(sys2, /Giảm 20k ship/);
});

test("hồ sơ thương hiệu: giới hạn độ dài; loại du lịch giữ khi sửa; xóa hết hồ sơ thì không còn", { skip }, async () => {
  const { X } = await brandSetup();
  assert.equal((await saveBrand({ id: X, name: "Xuxi Fruit", channelIds: ["fx"], profile: { delivery: "x".repeat(5000) } })).ok, false);
  const t = await saveBrand({ name: "La Bàn Travel", channelIds: ["zt"], kind: "travel", profile: { licence: "GP lữ hành số 123" } });
  assert.ok(t.ok);
  if (!t.ok) return;
  assert.equal(t.brand.kind, "travel");
  const clear = await saveBrand({ id: t.brand.id, name: "La Bàn Travel", channelIds: ["zt"], profile: {} });
  assert.ok(clear.ok && clear.brand.profile === undefined);
  assert.equal(clear.ok && clear.brand.kind, "travel", "không gửi loại thì giữ loại cũ");
});
