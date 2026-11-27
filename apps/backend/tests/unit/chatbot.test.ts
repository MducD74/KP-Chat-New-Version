// Luật thuần của chatbot (không cần cơ sở dữ liệu): chuyển người, đọc kết quả mô hình, lời nhắc, kịch bản, nguồn tài liệu, chấm điểm,
// xem thử, hồ sơ thương hiệu. Chuyển từ test/ của lõi cũ.
import test from "node:test";
import assert from "node:assert/strict";
import {
  ADVICE_TEMPLATES, PROMISE_REASON, handoffReason, parseReply, promisesStaff, promptOf, todayVN, type BotCfg,
} from "../../src/lib/chatbot";
import { SCRIPT_LIMITS, SEED_SCRIPTS, scriptsPrompt } from "../../src/lib/botscripts";
import { assertPublicUrl, autoRefreshGuard, driveExportUrl, htmlToText, isPrivateIp } from "../../src/lib/botsource";
import { EVAL_GROUPS, EVAL_LIMITS, hasPhone, parseJudge, passed, percentOf, seedItems, type EvalResult } from "../../src/lib/botevals";
import { PREVIEW_LIMITS, cleanMessages, previewCfg, previewChat, resetPreviewBudget, type PreviewData } from "../../src/lib/botpreview";
import { PROFILE_FIELDS, profilePrompt } from "@kp/shared/brandprofile";
import { tidyText } from "@kp/shared/texttidy";

// Lời nhắc của một chatbot không có kịch bản, tài liệu, mẫu (dựng thẳng bằng hàm thuần)
const buildSystem = (_db: unknown, bot: BotCfg, ch: { name: string }, contactName: string, opts: { now?: number } = {}) =>
  promptOf({ bot, ch, contactName, scripts: [], docs: [], templates: [] }, opts);
const msg = (text: string) => [{ text, attachments: [] }] as never;
const BOT = { id: "b", name: "B", type: "new", channelIds: [], mode: "draft", tone: "", instructions: "", docIds: [], useTemplates: false, model: "m", intro: "", at: 0 } as unknown as BotCfg;
const pdata = (): PreviewData => ({ channels: { c: { id: "c", kind: "web", name: "Web shop" } as never }, docs: [{ id: "d1", title: "Bảng giá", body: "Giỏ quà 299k", at: 1 }], bots: {}, brands: [] });

test("khách gửi ảnh, âm thanh hay tệp: chuyển người (bot chưa đọc được)", () => {
  const m = (type: "image" | "audio" | "file" | "sticker") => ({ text: "", attachments: [{ type, url: "x" }] } as never);
  assert.match(handoffReason([m("image")]) ?? "", /ảnh/);
  assert.match(handoffReason([m("audio")]) ?? "", /âm thanh/);
  assert.match(handoffReason([m("file")]) ?? "", /tệp/);
  assert.equal(handoffReason([m("sticker")]), null);
});

test("đọc kết quả mô hình", () => {
  assert.deepEqual(parseReply("Dạ em chào anh ạ"), { kind: "reply", text: "Dạ em chào anh ạ", note: undefined });
  assert.deepEqual(parseReply("Dạ giá 3 triệu ạ\nGHI_CHU: khách hỏi lần 2"), { kind: "reply", text: "Dạ giá 3 triệu ạ", note: "khách hỏi lần 2" });
  assert.deepEqual(parseReply("CHUYEN_NGUOI: khiếu nại"), { kind: "handoff", reason: "khiếu nại" });
  assert.deepEqual(parseReply("CHUYEN_NGUOI"), { kind: "handoff", reason: "Chatbot đề nghị người xử lý" });
  assert.equal(parseReply("   "), null);
  assert.equal(parseReply("GHI_CHU: chỉ có ghi chú"), null);
});

test("dấu CHUYEN_NGUOI ở bất kỳ dòng nào cũng là chuyển người, không bao giờ gửi dòng đó cho khách (lỗi thật: mô hình viết lời chào rồi mới ghi dấu)", () => {
  const raw = "Dạ anh Khai ơi, em cảm ơn anh đã quan tâm ạ! Em chuyển cho nhân viên hỗ trợ nhé.\n\nCHUYEN_NGUOI: Khách cần đặt số lượng lớn khoảng 100 người, cần báo giá sỉ và chốt đơn.";
  assert.deepEqual(parseReply(raw), { kind: "handoff", reason: "Khách cần đặt số lượng lớn khoảng 100 người, cần báo giá sỉ và chốt đơn." });
  assert.deepEqual(parseReply("CHUYEN_NGUOI: khiếu nại"), { kind: "handoff", reason: "khiếu nại" });
  assert.deepEqual(parseReply("Dạ vâng\n  chuyen_nguoi : giá sỉ"), { kind: "handoff", reason: "giá sỉ" });
  assert.deepEqual(parseReply("Dạ em chào anh ạ"), { kind: "reply", text: "Dạ em chào anh ạ", note: undefined });
});

test("chatbot hứa nhờ nhân viên mà quên dấu chuyển người: vẫn là chuyển người, không gửi câu hứa suông", () => {
  const hua = [
    "Dạ để em nhờ nhân viên kiểm tra rồi báo lại anh nhé.",
    "Dạ anh Khai ơi, để em chuyển phần đặt số lượng lớn cho nhân viên hỗ trợ trực tiếp, họ sẽ liên hệ anh sớm nhé.",
    "Dạ em báo lại cho bộ phận bán hàng ạ.",
    "Nhân viên bên em sẽ liên hệ chị trong ít phút ạ.",
    "Dạ em xin phép hỏi lại với quản lý rồi trả lời chị ạ",
  ];
  for (const t of hua) {
    assert.equal(promisesStaff(t), true, t);
    assert.deepEqual(parseReply(t), { kind: "handoff", reason: PROMISE_REASON }, t);
  }
  const khong = [
    "Dạ hộp quà 399k gồm táo, nho, cam ạ. Anh muốn tặng dịp gì ạ?",
    "Dạ shipper sẽ gọi anh trước khi giao ạ.",
    "Dạ anh có thể ghé tiệm ở 34A Hoài Thanh, nhân viên tại quầy hướng dẫn mình chọn mẫu nhé.",
    "Em gửi anh ảnh mẫu giỏ quà ạ",
  ];
  for (const t of khong) {
    assert.equal(promisesStaff(t), false, t);
    assert.equal(parseReply(t)?.kind, "reply", t);
  }
});

test("luật từ khóa: việc cần người thì chuyển; câu hỏi thông tin về đặt hàng, thanh toán thì để chatbot trả lời", () => {
  const can = ["Cho mình hủy đơn hôm qua", "Mình chuyển khoản rồi nhé", "Gửi mình số tài khoản với", "Chốt đơn giúp em", "em đã thanh toán rồi", "Đổi hàng giúp chị", "cho em xin stk"];
  for (const t of can) assert.ok(handoffReason(msg(t)), t);
  const khong = ["Đặt hàng như thế nào vậy?", "Thanh toán bằng cách nào, chuyển khoản hay tiền mặt?", "Có cần đặt cọc không?", "Em muốn đặt trước cho cuối tuần được không?", "Mua nhiều có được giảm không?", "Bên mình nhận chuyển khoản không ạ?"];
  for (const t of khong) assert.equal(handoffReason(msg(t)), null, t);
  // các luật khác giữ nguyên
  assert.ok(handoffReason(msg("Cho tôi gặp nhân viên thật")));
  assert.ok(handoffReason(msg("giao sai hàng rồi, tôi muốn hoàn tiền")));
  assert.ok(handoffReason(msg("lấy sỉ giá sao")));
});

test("hướng dẫn tư vấn có sẵn: chatbot cũ vẫn có bản ẩn; đã chép ra ô Nhiệm vụ thì không thêm bản ẩn; ngày hôm nay nằm cuối lời nhắc", () => {
  const d = { channels: { c: { name: "Web" } } };
  const base = { id: "b", name: "B", type: "new", channelIds: ["c"], mode: "draft", tone: "", instructions: "", docIds: [], useTemplates: false, model: "m", intro: "", at: 0 } as BotCfg;
  const t = ADVICE_TEMPLATES();
  const head = t.new.split("\n")[0];
  const legacy = buildSystem(d, base, d.channels.c, "Khách");
  assert.ok(legacy.includes(head));
  const inline = buildSystem(d, { ...base, adviceInline: true, instructions: "Bạn tư vấn quà tặng." }, d.channels.c, "Khách");
  assert.ok(!inline.includes(head), "không lặp bản ẩn");
  assert.match(inline, /NHIỆM VỤ VÀ QUY TẮC CỦA QUẢN TRỊ:\nBạn tư vấn quà tặng\./);
  assert.ok(inline.indexOf("HÔM NAY:") > inline.indexOf("Định dạng trả lời"), "ngày nằm sau phần cố định");
});

test("dòng KHONG_CHAC được tách cho nhân viên, không lọt vào tin gửi khách", async () => {
  const p = parseReply("Dạ em chưa có thông tin chính xác về phí giao ra Đà Lạt, em kiểm tra lại cho chị ạ.\nKHONG_CHAC: phí giao ngoài tỉnh\nGHI_CHU: khách ở Đà Lạt");
  assert.deepEqual(p, { kind: "reply", text: "Dạ em chưa có thông tin chính xác về phí giao ra Đà Lạt, em kiểm tra lại cho chị ạ.", note: "khách ở Đà Lạt", unsure: "phí giao ngoài tỉnh" });
  const q = parseReply("khong_chac: giá sầu riêng hôm nay\nDạ em kiểm tra lại giá cho anh ạ");
  assert.equal(q?.kind === "reply" && q.text, "Dạ em kiểm tra lại giá cho anh ạ");
  assert.equal(q?.kind === "reply" && q.unsure, "giá sầu riêng hôm nay");
  assert.equal(parseReply("Dạ cam sành 45.000đ/kg ạ")?.kind === "reply" && "unsure" in (parseReply("Dạ cam sành 45.000đ/kg ạ") as object), false);
});

test("lời nhắc dặn không đoán và phải báo KHONG_CHAC, không còn dặn 'không chuyển người' khi thiếu thông tin", () => {
  const sys = buildSystem(null, BOT, { name: "Page" }, "Khách");
  assert.match(sys, /KHÔNG đoán/);
  assert.match(sys, /KHONG_CHAC: /);
  assert.doesNotMatch(sys, /Thiếu thông tin để trả lời: không chuyển người/);
  assert.match(sys, /không gửi gì cho khách/); // chế độ soạn nháp
});

test("kịch bản mẫu có mã không trùng và nội dung hợp giới hạn", () => {
  const keys = new Set(SEED_SCRIPTS.map((s) => s.key));
  assert.equal(keys.size, SEED_SCRIPTS.length);
  for (const s of SEED_SCRIPTS) {
    assert.ok(s.title.length <= SCRIPT_LIMITS.title, s.key);
    assert.ok(s.when.length <= SCRIPT_LIMITS.when, s.key);
    assert.ok(s.body.length > 0 && s.body.length <= SCRIPT_LIMITS.body, s.key);
  }
});

test("lời nhắc kịch bản bị cắt theo giới hạn chữ", () => {
  const big = Array.from({ length: 6 }, (_, i) => ({ id: `s${i}`, lib: "sale" as const, title: `T${i}`, when: "", body: "x".repeat(3000), at: 0, botId: "a" }));
  const p = scriptsPrompt(big);
  assert.ok(p.length < SCRIPT_LIMITS.prompt + 500);
  assert.match(p, /### T1/); assert.doesNotMatch(p, /### T5/);
});

test("địa chỉ nội bộ bị chặn (SSRF)", async () => {
  for (const ip of ["127.0.0.1", "10.0.0.5", "192.168.1.1", "172.16.0.1", "172.31.255.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "::1", "fd12::1", "fe80::1", "::ffff:127.0.0.1"]) assert.equal(isPrivateIp(ip), true, ip);
  for (const ip of ["8.8.8.8", "172.32.0.1", "1.1.1.1", "2606:4700::1111"]) assert.equal(isPrivateIp(ip), false, ip);
  for (const u of ["http://localhost:3031/api/bot", "http://127.0.0.1/", "http://10.1.2.3/x", "http://169.254.169.254/latest/meta-data", "http://[::1]/", "ftp://example.com/a", "file:///etc/passwd", "javascript:alert(1)", "http://user:pass@example.com/", "http://app.internal/", "không phải địa chỉ"]) {
    assert.equal((await assertPublicUrl(u)).ok, false, u);
  }
  assert.equal((await assertPublicUrl("https://8.8.8.8/")).ok, true);
});

test("link Google: đổi sang địa chỉ xuất chữ; thư mục và link lạ bị từ chối", () => {
  const id = "1AbCdEfGhIjKlMnOpQrStUvWxYz012345";
  const d = driveExportUrl(`https://docs.google.com/document/d/${id}/edit?usp=sharing`);
  assert.equal(d.ok && d.url, `https://docs.google.com/document/d/${id}/export?format=txt`);
  const sh = driveExportUrl(`https://docs.google.com/spreadsheets/d/${id}/edit#gid=123`);
  assert.equal(sh.ok && sh.url, `https://docs.google.com/spreadsheets/d/${id}/export?format=csv&gid=123`);
  assert.equal(driveExportUrl(`https://docs.google.com/presentation/d/${id}/edit`).ok, true);
  const f = driveExportUrl(`https://drive.google.com/file/d/${id}/view?usp=sharing`);
  assert.equal(f.ok && f.url, `https://drive.google.com/uc?export=download&id=${id}`);
  const o = driveExportUrl(`https://drive.google.com/open?id=${id}`);
  assert.equal(o.ok && o.url, `https://drive.google.com/uc?export=download&id=${id}`);
  assert.equal(driveExportUrl(`https://drive.google.com/drive/folders/${id}`).ok, false);
  assert.equal(driveExportUrl("https://example.com/document/d/abc").ok, false);
  assert.equal(driveExportUrl("https://docs.google.com/forms/d/abcdefghijk/edit").ok, false);
});

test("HTML thành chữ: bỏ script, style, thẻ; giữ chữ và ngắt dòng; giải mã ký tự", () => {
  const h = htmlToText(`<html><head><title> Bảng   giá </title><style>.a{}</style></head><body><nav>Menu</nav><script>alert(1)</script><h1>Cam &amp; quýt</h1><p>Giá&nbsp;50.000&#8363;</p><ul><li>Loại 1</li><li>Loại 2</li></ul></body></html>`);
  assert.equal(h.title, "Bảng giá");
  assert.match(h.text, /Cam & quýt\nGiá 50\.000₫\nLoại 1\nLoại 2/);
  assert.doesNotMatch(h.text, /alert|Menu|\.a\{/);
});

test("dọn chữ chép từ web: bỏ dòng giao diện, dòng trống thừa, dòng lặp; giữ tên và giá", () => {
  const raw = ["Bỏ qua nội dung", "", "", "Không có sản phẩm nào…", "Xem thêm 575 sản phẩm", "Giỏ hàng", "Chưa có sản phẩm trong giỏ hàng.", "Quay trở lại cửa hàng", "Đăng nhập", "",
    "Quả na cắt sẵn - size M", "(5)", "90.000 đ", "79.000 đ", "Xem chi tiết", "Giảm giá!", "Quả na cắt sẵn - size M", "Quả na cắt sẵn - size M", "", "", "Ổi nữ hoàng cắt sẵn", "29.000đ - 49.000đ", "Thêm vào giỏ hàng", "Copyright 2026 Xuxi"].join("\n");
  assert.equal(tidyText(raw), "Quả na cắt sẵn - size M\n90.000 đ\n79.000 đ\nQuả na cắt sẵn - size M\n\nỔi nữ hoàng cắt sẵn\n29.000đ - 49.000đ");
  assert.equal(tidyText("  \n\n"), "");
});

test("HTML: ưu tiên phần nội dung chính; lấy sản phẩm từ dữ liệu cấu trúc JSON-LD (tên, giá, mô tả)", () => {
  const ld = JSON.stringify({ "@context": "https://schema.org", "@graph": [
    { "@type": "Product", name: "Ổi nữ hoàng cắt sẵn", description: "<p>Ổi tươi, <b>giòn</b></p>", offers: { "@type": "AggregateOffer", lowPrice: "29000", highPrice: "49000", priceCurrency: "VND" } },
    { "@type": "Product", name: "Quả na cắt sẵn", offers: [{ "@type": "Offer", price: "79000", priceCurrency: "VND" }] },
  ] });
  const html = `<html><head><title>Cửa hàng</title><script type="application/ld+json">${ld}</script></head><body><header>Menu Giỏ hàng</header><main><h1>Trái cây cắt sẵn</h1><p>Giao trong ngày</p></main><footer>© Xuxi</footer></body></html>`;
  const h = htmlToText(html);
  assert.match(h.text, /Sản phẩm \(dữ liệu có cấu trúc của trang\):\n- Ổi nữ hoàng cắt sẵn: 29\.000đ - 49\.000đ\. Ổi tươi, giòn\n- Quả na cắt sẵn: 79\.000đ/);
  assert.match(h.text, /Nội dung trang:\nTrái cây cắt sẵn\nGiao trong ngày/);
  assert.doesNotMatch(h.text, /Menu|©/);
  assert.equal(htmlToText("<main><p>Chỉ chữ</p></main><p>Ngoài main</p>").text, "Chỉ chữ");
});

test("tự làm mới: bản cũ ngắn thì không so tỉ lệ; rỗng hoặc đổi quá nhiều thì giữ bản cũ", () => {
  assert.equal(autoRefreshGuard(100, 1000), null);
  assert.match(autoRefreshGuard(1000, 0)!, /rỗng/);
  assert.equal(autoRefreshGuard(1000, 500), null);
  assert.ok(autoRefreshGuard(1000, 200));
  assert.ok(autoRefreshGuard(1000, 3100));
});

test("lời nhắc có ngày hôm nay theo giờ Việt Nam để chatbot bỏ qua dòng ngày cũ", () => {
  const t = Date.UTC(2026, 10, 24, 18, 30); // 01:30 ngày 25/11 giờ Việt Nam
  assert.match(todayVN(t), /25\/11\/2026/);
  assert.match(buildSystem(null, BOT, { name: "Web" }, "Khách", { now: t }), /HÔM NAY: .*25\/11\/2026 \(giờ Việt Nam\)/);
});

test("bộ 40 câu mẫu: 8 nhóm, mỗi nhóm 5 câu, nhóm tình huống khó có câu cần chuyển người", () => {
  const it = seedItems();
  assert.equal(it.length, 40);
  for (const g of EVAL_GROUPS) assert.equal(it.filter((x) => x.group === g).length, 5, g);
  assert.equal(new Set(it.map((x) => x.id)).size, 40);
  assert.equal(it.filter((x) => x.expect === "handoff").length, 3);
  assert.ok(it.every((x) => x.question.length > 5 && x.question.length <= EVAL_LIMITS.question));
});

test("đọc kết quả người chấm: JSON bọc chữ, điểm ngoài khoảng được ép về 0 đến 2, thiếu hoặc sai thì bỏ", () => {
  const ok = parseJudge('Đây là kết quả: {"hoi_nhu_cau":3,"dung_thong_tin":-1,"goi_y_dung":null,"buoc_tiep":1.4,"giong":2,"ngan_gon":2,"why":"ổn"} hết');
  assert.deepEqual(ok?.scores, { hoi_nhu_cau: 2, dung_thong_tin: 0, goi_y_dung: null, xu_ly_tu_choi: null, buoc_tiep: 1, giong: 2, ngan_gon: 2 });
  assert.equal(parseJudge("không có json"), null);
  assert.equal(parseJudge('{"dung_thong_tin":"tốt"}'), null);
  assert.equal(parseJudge('{"hoi_nhu_cau":null,"dung_thong_tin":null}'), null, "toàn bộ không áp dụng thì coi như không chấm được");
  assert.equal(percentOf({ a: 2, b: 0, c: null }), 50);
  assert.equal(percentOf({}), 0);
});

test("nhận ra số điện thoại Việt Nam, không nhầm mã đơn hay dãy số khác", () => {
  for (const t of ["số em 0905 123 456 nhé", "+84 905 123 456", "0905.123.456", "gọi 0905-123-456", "84905123456", "sdt: 0905123456."]) assert.equal(hasPhone(t), true, t);
  for (const t of ["mã đơn 123456789", "1900 1234", "giá 1.200.000đ", "đơn 2024112200", "ngày 22/11/2026", "090512345"]) assert.equal(hasPhone(t), false, t);
});

test("kết quả một câu thiếu dữ liệu không làm hàm đạt lỗi", () => {
  const base: EvalResult = { itemId: "q1", group: EVAL_GROUPS[0], question: "?", expect: "answer" };
  assert.equal(passed(base), false);
  assert.equal(passed({ ...base, ok: true }), true);
  assert.equal(passed({ ...base, ok: true, scores: { dung_thong_tin: 2 }, percent: 69 }), false);
  assert.equal(passed({ ...base, ok: true, scores: { dung_thong_tin: 2 }, percent: 70 }), true);
});

test("xem thử: kiểm tra tin nhắn thử (giới hạn lượt, độ dài, gộp lượt cùng vai, phải kết thúc bằng khách)", () => {
  assert.equal(typeof cleanMessages([]), "string");
  assert.equal(typeof cleanMessages([{ role: "assistant", content: "Chào" }]), "string");
  assert.match(String(cleanMessages([{ role: "user", content: "x".repeat(PREVIEW_LIMITS.content + 1) }])), /tối đa/);
  assert.match(String(cleanMessages(Array.from({ length: PREVIEW_LIMITS.turns + 1 }, () => ({ role: "user", content: "a" })))), /tối đa/);
  assert.deepEqual(cleanMessages([{ role: "assistant", content: "Chào" }, { role: "user", content: "a" }, { role: "user", content: "b" }, { role: "assistant", content: "c" }, { role: "user", content: "d" }]),
    [{ role: "user", content: "a\nb" }, { role: "assistant", content: "c" }, { role: "user", content: "d" }]);
  assert.equal(typeof cleanMessages([{ role: "user", content: "a" }, { role: "assistant", content: "b" }]), "string");
});

test("xem thử: chưa có khóa mô hình thì báo; hết hạn mức giờ thì báo; giá trị lạ trong form dùng mặc định", async () => {
  resetPreviewBudget();
  const m = [{ role: "user" as const, content: "Chào" }];
  const system = async () => "hệ thống";
  const fake = { id: "fake", async complete() { return { ok: true as const, text: "ok", usage: { input: 1, output: 1 } }; } };
  assert.equal((await previewChat(pdata(), { form: {}, messages: m }, { provider: null, system })).ok, false);
  for (let i = 0; i < PREVIEW_LIMITS.perHour; i++) assert.equal((await previewChat(pdata(), { form: {}, messages: m }, { provider: fake, now: 1000, system })).ok, true);
  const over = await previewChat(pdata(), { form: {}, messages: m }, { provider: fake, now: 2000, system });
  assert.equal(over.ok, false); assert.match(over.ok ? "" : over.error, /hết 60 lượt/);
  assert.equal((await previewChat(pdata(), { form: {}, messages: m }, { provider: fake, now: 1000 + 3_700_000, system })).ok, true, "sang giờ mới thì dùng lại được");
  const cfg = previewCfg(pdata(), "khong-co", { model: "gpt-x", type: "lạ", docIds: ["d1", "zzz"], channelIds: ["c", "zzz"], mode: "auto" });
  assert.equal(cfg.model, "claude-haiku-5-5"); assert.equal(cfg.type, "new"); assert.deepEqual(cfg.docIds, ["d1"]); assert.deepEqual(cfg.channelIds, ["c"]); assert.equal(cfg.id, "preview");
  assert.equal(cfg.mode, "auto", "chế độ chỉ đổi câu mở đầu lời nhắc; xem thử không bao giờ gửi");
});

test("hồ sơ thương hiệu: loại du lịch có bộ mục riêng; mục chưa điền được nêu rõ để không bịa", () => {
  assert.ok(PROFILE_FIELDS.travel.some((f) => f.key === "cancel") && !PROFILE_FIELDS.retail.some((f) => f.key === "cancel"));
  assert.match(profilePrompt("La Bàn Travel", "travel", { licence: "GP lữ hành số 123" }), /### Giấy phép lữ hành[^\n]*\nGP lữ hành số 123[\s\S]*CHƯA CÓ THÔNG TIN[^\n]*Hủy, đổi tour/);
  assert.equal(profilePrompt("X", "retail", undefined).includes("CHƯA CÓ THÔNG TIN"), true);
});
