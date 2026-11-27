// Luật thuần của nghiệp vụ (không cần cơ sở dữ liệu): giai đoạn CRM, nhãn, nhóm kênh, bộ lọc thời gian, SLA, kiểm cấu hình chia khách,
// bộ lọc chatbot, cảnh báo vận hành, ảnh, gửi tin theo luật kênh. Chuyển từ test/ của lõi cũ.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Message, SlaCfg } from "@kp/shared/types";
import { cleanLabelCfg, DEFAULT_LABEL_CFG, labelViews, matchLabels, toggleLabel } from "@kp/shared/labels";
import { LOST_REASONS, STAGES } from "@kp/shared/convmeta";
import { cleanChannelGroups, matchChannel, sameSet, selectionText, type ChannelGroup } from "@kp/shared/channelgroups";
import { inRange, TIME_OPTIONS, timeRange } from "@kp/shared/timefilter";
import { ASSISTANT_NONE, BOT_STATES, HANDOFF_LABEL, matchAssistant, matchBotState, type BotState } from "@kp/shared/botfilter";
import { AUTO_SEND_OFF, BOT_AUTO_SEND, ZALO_PERSONAL_ENABLED } from "@kp/shared/guardrails";
import { readUpload, saveUpload } from "@kp/storage";
import { cleanSla, episodes, thresholdFor, waitState, workingMs } from "../../src/lib/sla";
import { cleanRouting } from "../../src/lib/routing";
import { allowedMediaUrl } from "../../src/lib/inboundmedia";
import { registerAdapter } from "../../src/lib/adapter";
import { sendMessage } from "../../src/lib/send";
import { mockAdapter, sent } from "../../src/adapters/mock";
import { buildAlerts } from "../../src/services/alert.service";
import { readFileSync } from "node:fs";

registerAdapter(mockAdapter);
const MIN = 60_000;
// Mốc thứ Hai 2026-11-23 00:00 giờ Việt Nam
const MON = Date.UTC(2026, 10, 22, 17, 0, 0);
const vnAt = (day: number, h: number, m = 0) => MON + day * 86_400_000 + (h * 60 + m) * MIN; // day 0 = thứ Hai
const WORK: SlaCfg["hours"] = { days: [1, 2, 3, 4, 5], start: "08:00", end: "17:00" };
const msg = (id: string, direction: "in" | "out", at: number, senderUid?: string, internal = false): Message => ({
  id, companyId: "c", conversationId: "x", externalId: id, direction, text: id, attachments: [], at, senderUid, internal,
});
const vn = (s: string) => Date.parse(`${s}+07:00`);

test("thang giai đoạn giống KP CRM (6 bậc, Chuyển đổi và Mất/Spam là hai đầu), có lý do mất đơn", () => {
  assert.deepEqual(STAGES.map((s) => s.key), ["new", "interest", "potential", "near", "won", "lost"]);
  assert.ok(LOST_REASONS.length >= 5);
});

test("gắn nhãn: gắn được nhiều nhãn; nhóm một lựa chọn của dữ liệu cũ vẫn chạy; nhãn lạ vẫn hiện; nhãn ẩn chỉ hiện khi đang gắn; xếp theo thứ tự", () => {
  const cfg = DEFAULT_LABEL_CFG;
  assert.deepEqual(toggleLabel(["Hộp quà"], "Giỏ quà", true, cfg).sort(), ["Giỏ quà", "Hộp quà"], "gắn được nhiều nhãn");
  assert.deepEqual(toggleLabel(["VIP"], "VIP", false, cfg), []);
  assert.deepEqual(toggleLabel(["VIP"], "VIP", true, cfg), ["VIP"], "không gắn trùng");
  assert.deepEqual(toggleLabel([], "Nhãn lạ", true, cfg), ["Nhãn lạ"]);
  const old = { groups: [{ name: "Kết quả", single: true }], labels: { A: { name: "A", color: "#111111", group: "Kết quả" }, B: { name: "B", color: "#222222", group: "Kết quả" } } };
  assert.deepEqual(toggleLabel(["A"], "B", true, old), ["B"], "cấu hình cũ có nhóm một lựa chọn vẫn gỡ nhãn cũ");
  const views = labelViews({ ...cfg, labels: { ...cfg.labels, "Nước ép": { ...cfg.labels["Nước ép"], hidden: true } } }, ["Nhãn lạ", "Nước ép"]);
  assert.ok(views.some((v) => v.name === "Nhãn lạ" && !v.known));
  assert.ok(views.some((v) => v.name === "Nước ép"), "đang gắn thì vẫn hiện dù đã ẩn");
  assert.equal(labelViews({ ...cfg, labels: { ...cfg.labels, "Nước ép": { ...cfg.labels["Nước ép"], hidden: true } } }).some((v) => v.name === "Nước ép"), false);
  assert.deepEqual(labelViews(cfg).slice(0, 3).map((v) => v.name), ["Hộp quà", "Giỏ quà", "Trái cây cắt sẵn"]);
});

test("lọc nhiều nhãn: không chọn thì khớp hết; mặc định có một trong các nhãn; chế độ đủ nhãn thì phải có tất cả", () => {
  const have = ["Chốt", "Hộp quà"];
  assert.equal(matchLabels(have, [], false), true);
  assert.equal(matchLabels([], [], true), true);
  assert.equal(matchLabels(have, ["Hộp quà", "Giỏ quà"], false), true, "có một trong hai");
  assert.equal(matchLabels(have, ["Hộp quà", "Giỏ quà"], true), false, "thiếu Giỏ quà");
  assert.equal(matchLabels(have, ["Chốt", "Hộp quà"], true), true);
  assert.equal(matchLabels(have, ["Khiếu nại"], false), false);
  assert.equal(matchLabels([], ["Chốt"], false), false);
});

test("nhóm kênh: làm sạch (tên không trống hoặc trùng, kênh phải có thật, cần từ hai kênh), tối đa 10 nhóm", () => {
  const known = ["a", "b", "c"];
  const ok = cleanChannelGroups([{ name: "  Facebook   XuXi ", channelIds: ["a", "b", "b", "zzz"] }, { id: "g-keep", name: "Zalo", channelIds: ["b", "c"] }], known);
  assert.equal(ok.ok, true);
  if (ok.ok) {
    assert.deepEqual(ok.groups.map((g) => [g.name, g.channelIds]), [["Facebook XuXi", ["a", "b"]], ["Zalo", ["b", "c"]]], "kênh trùng và kênh lạ bị bỏ, khoảng trắng gọn lại");
    assert.equal(ok.groups[1].id, "g-keep");
    assert.match(ok.groups[0].id, /^g-/);
  }
  for (const bad of [[{ name: "", channelIds: ["a", "b"] }], [{ name: "x", channelIds: ["a"] }], [{ name: "x", channelIds: ["a", "zzz"] }], [{ name: "A", channelIds: ["a", "b"] }, { name: "a", channelIds: ["b", "c"] }], [{ name: "y".repeat(31), channelIds: ["a", "b"] }], "x", null]) {
    assert.equal(cleanChannelGroups(bad, known).ok, false, JSON.stringify(bad));
  }
  assert.equal(cleanChannelGroups(Array.from({ length: 11 }, (_, i) => ({ name: `n${i}`, channelIds: ["a", "b"] })), known).ok, false);
});

test("chọn nhiều kênh: không chọn là tất cả; chọn vài kênh thì chỉ hội thoại của các kênh đó; chữ trên nút theo lựa chọn", () => {
  assert.equal(matchChannel("a", []), true);
  assert.equal(matchChannel("a", ["a", "b"]), true);
  assert.equal(matchChannel("c", ["a", "b"]), false);
  assert.equal(sameSet(["a", "b"], ["b", "a"]), true);
  assert.equal(sameSet(["a"], ["a", "b"]), false);
  const groups: ChannelGroup[] = [{ id: "g1", name: "Facebook XuXi", channelIds: ["a", "b"] }];
  const names = { a: "Page A", b: "Page B", c: "Zalo C" };
  assert.equal(selectionText([], groups, names, 8), "Tất cả kênh (8)");
  assert.equal(selectionText(["a"], groups, names, 8), "Page A");
  assert.equal(selectionText(["b", "a"], groups, names, 8), "Facebook XuXi", "đúng bằng một nhóm thì hiện tên nhóm");
  assert.equal(selectionText(["a", "c"], groups, names, 8), "2 kênh");
  assert.equal(selectionText(["x"], groups, names, 8), "1 kênh", "kênh không rõ tên");
});

test("bộ lọc thời gian theo giờ Việt Nam: Hôm nay, Hôm qua, Tuần này (từ thứ Hai), Tuần qua, Tháng này, Tháng qua", () => {
  assert.deepEqual(TIME_OPTIONS.map(([k]) => k), ["all", "today", "yesterday", "week", "lastweek", "month", "lastmonth", "custom"]);
  const now = vn("2026-11-22T21:00:00"); // Chủ nhật
  const r = (k: string) => timeRange(k, now)!;
  assert.deepEqual(r("today"), { from: vn("2026-11-22T00:00:00"), to: vn("2026-11-23T00:00:00") });
  assert.deepEqual(r("yesterday"), { from: vn("2026-11-21T00:00:00"), to: vn("2026-11-22T00:00:00") });
  assert.deepEqual(r("week"), { from: vn("2026-11-16T00:00:00"), to: vn("2026-11-23T00:00:00") }, "tuần bắt đầu thứ Hai 16/11, Chủ nhật vẫn thuộc tuần này");
  assert.deepEqual(r("lastweek"), { from: vn("2026-11-09T00:00:00"), to: vn("2026-11-16T00:00:00") });
  assert.deepEqual(r("month"), { from: vn("2026-11-01T00:00:00"), to: vn("2026-12-01T00:00:00") });
  assert.deepEqual(r("lastmonth"), { from: vn("2026-10-01T00:00:00"), to: vn("2026-11-01T00:00:00") });
  assert.equal(timeRange("all", now), null);
  assert.equal(timeRange("khac", now), null);
});

test("bộ lọc thời gian: ranh giới nửa đêm giờ Việt Nam, qua đầu năm, thứ Hai lúc 0 giờ", () => {
  const mon = vn("2026-01-05T00:30:00"); // thứ Hai đầu tuần, đầu năm
  assert.deepEqual(timeRange("week", mon), { from: vn("2026-01-05T00:00:00"), to: vn("2026-01-12T00:00:00") });
  assert.deepEqual(timeRange("lastweek", mon), { from: vn("2025-12-29T00:00:00"), to: vn("2026-01-05T00:00:00") });
  assert.deepEqual(timeRange("lastmonth", mon), { from: vn("2025-12-01T00:00:00"), to: vn("2026-01-01T00:00:00") });
  const day = timeRange("today", vn("2026-11-22T23:59:59"))!;
  assert.equal(inRange(vn("2026-11-22T00:00:00"), day), true, "đúng 0 giờ tính là hôm nay");
  assert.equal(inRange(vn("2026-11-21T23:59:59"), day), false);
  assert.equal(inRange(vn("2026-11-23T00:00:00"), day), false, "0 giờ hôm sau đã sang ngày khác");
  // 17 giờ UTC ngày 21 là 0 giờ ngày 22 giờ Việt Nam
  assert.equal(inRange(Date.parse("2026-11-21T17:00:00Z"), day), true);
  assert.equal(inRange(Date.parse("2026-11-21T16:59:59Z"), day), false);
  assert.equal(inRange(5, null), true, "không lọc thì khớp hết");
});

test("bộ lọc thời gian Tùy chọn: từ ngày, đến ngày (tính hết ngày đó), chỉ một đầu, chưa chọn thì không lọc, ngày sai bị bỏ", () => {
  const now = vn("2026-11-22T12:00:00");
  const both = timeRange("custom", now, { from: "2026-11-10", to: "2026-11-12" })!;
  assert.deepEqual(both, { from: vn("2026-11-10T00:00:00"), to: vn("2026-11-13T00:00:00") });
  assert.equal(inRange(vn("2026-11-12T23:30:00"), both), true, "ngày đến tính hết ngày");
  assert.equal(inRange(vn("2026-11-13T00:00:00"), both), false);
  const onlyFrom = timeRange("custom", now, { from: "2026-11-20" })!;
  assert.equal(inRange(vn("2026-11-25T00:00:00"), onlyFrom), true);
  assert.equal(inRange(vn("2026-11-19T23:59:59"), onlyFrom), false);
  const onlyTo = timeRange("custom", now, { to: "2026-11-05" })!;
  assert.equal(inRange(vn("2020-01-01T00:00:00"), onlyTo), true);
  assert.equal(inRange(vn("2026-11-06T00:00:00"), onlyTo), false);
  assert.equal(timeRange("custom", now, {}), null);
  assert.equal(timeRange("custom", now, { from: "hôm qua", to: "2026-13-45" }), null, "ngày sai thì bỏ qua");
  assert.deepEqual(timeRange("custom", now, { from: "2026-11-10", to: "2026-11-10" }), { from: vn("2026-11-10T00:00:00"), to: vn("2026-11-11T00:00:00") }, "một ngày");
});

test("giờ làm việc: trong giờ, ngoài giờ, qua đêm, qua cuối tuần, không đặt giờ", () => {
  assert.equal(workingMs(vnAt(0, 9), vnAt(0, 10), WORK), 60 * MIN); // trong giờ
  assert.equal(workingMs(vnAt(0, 6), vnAt(0, 7), WORK), 0); // trước giờ làm
  assert.equal(workingMs(vnAt(0, 16), vnAt(1, 9), WORK), 120 * MIN); // 16-17 thứ Hai + 8-9 thứ Ba
  assert.equal(workingMs(vnAt(4, 16), vnAt(7, 9), WORK), 120 * MIN); // thứ Sáu chiều rồi thứ Hai sáng: bỏ qua cuối tuần
  assert.equal(workingMs(vnAt(5, 9), vnAt(5, 12), WORK), 0); // thứ Bảy
  assert.equal(workingMs(vnAt(0, 7), vnAt(0, 18), WORK), 9 * 60 * MIN); // cả ngày làm việc
  assert.equal(workingMs(vnAt(0, 22), vnAt(1, 3)), 5 * 60 * MIN); // không đặt giờ: tính cả thời gian thực
  assert.equal(workingMs(100, 50, WORK), 0);
});

test("kiểm cấu hình SLA: bắt buộc ngưỡng, kiểm giờ, ngưỡng bỏ lỡ, người lạ", () => {
  const agents = ["lan", "hai"];
  assert.equal(cleanSla({}, agents).ok, false);
  assert.equal(cleanSla({ firstResponseMin: 0 }, agents).ok, false);
  assert.equal(cleanSla(null, agents).ok, false);
  const ok = cleanSla({ firstResponseMin: 5 }, agents);
  assert.ok(ok.ok && ok.sla.firstResponseMin === 5 && !ok.sla.hours && !ok.sla.missedMin); // không tự thêm mặc định nào
  assert.equal(cleanSla({ firstResponseMin: 10, missedMin: 5 }, agents).ok, false);
  assert.equal(cleanSla({ firstResponseMin: 5, hours: { days: [], start: "08:00", end: "17:00" } }, agents).ok, false);
  assert.equal(cleanSla({ firstResponseMin: 5, hours: { days: [1], start: "17:00", end: "08:00" } }, agents).ok, false);
  assert.equal(cleanSla({ firstResponseMin: 5, hours: { days: [1], start: "8h", end: "17:00" } }, agents).ok, false);
  assert.equal(cleanSla({ firstResponseMin: 5, perUser: { ke_gian: 3 } }, agents).ok, false);
  const full = cleanSla({ firstResponseMin: 5, missedMin: 30, hours: { days: [5, 1, 1], start: "08:00", end: "21:00" }, perUser: { lan: 3 } }, agents);
  assert.ok(full.ok && full.sla.hours!.days.join() === "1,5" && full.sla.perUser!.lan === 3);
});

test("lượt chờ: phiên mới sau 4 giờ, lượt trả lời sau, bỏ qua ghi chú nội bộ, người gửi từ nơi khác tính cho người phụ trách", () => {
  const t0 = vnAt(0, 9);
  const eps = episodes([
    msg("a", "in", t0), msg("b", "in", t0 + MIN), // hai tin liền: một lượt
    msg("n", "out", t0 + 2 * MIN, "lan", true), // ghi chú nội bộ: không tính là trả lời
    msg("c", "out", t0 + 5 * MIN, "lan"), // trả lời sau 5 phút
    msg("d", "in", t0 + 10 * MIN), msg("e", "out", t0 + 12 * MIN), // lượt sau, tin gửi từ nơi khác
    msg("f", "in", t0 + 6 * 3600_000), // sau hơn 4 giờ: phiên mới, đang chờ
  ], { assigneeUid: "hai" });
  assert.equal(eps.length, 3);
  assert.deepEqual([eps[0].first, eps[0].by, eps[0].end! - eps[0].start], [true, "lan", 5 * MIN]);
  assert.deepEqual([eps[1].first, eps[1].by], [false, "hai"]); // không có senderUid: tính cho người phụ trách
  assert.deepEqual([eps[2].first, eps[2].end], [true, undefined]);
});

test("chưa cài SLA thì không đo: không có ngưỡng, không có trạng thái chờ", () => {
  assert.equal(thresholdFor({ sla: undefined }, "lan"), undefined);
  assert.equal(waitState({ sla: undefined }, "lan", vnAt(0, 9), vnAt(0, 12)), undefined);
});

test("ngưỡng và trạng thái chờ: riêng từng sale, sắp vượt ở 80%, vượt, tính theo giờ làm việc", () => {
  const ch = { sla: { firstResponseMin: 10, perUser: { lan: 5 }, hours: WORK } };
  assert.equal(thresholdFor(ch, "lan"), 5);
  assert.equal(thresholdFor(ch, "hai"), 10);
  assert.equal(thresholdFor(ch, undefined), 10);
  const t = vnAt(0, 9);
  assert.equal(waitState(ch, "hai", t, t + 7 * MIN)!.state, "ok");
  assert.equal(waitState(ch, "hai", t, t + 8 * MIN)!.state, "soon");
  assert.equal(waitState(ch, "hai", t, t + 11 * MIN)!.state, "breach");
  assert.equal(waitState(ch, "lan", t, t + 6 * MIN)!.state, "breach"); // ngưỡng riêng 5 phút
  // khách nhắn lúc 20:00, đến 08:06 sáng hôm sau mới chờ 6 giờ thật nhưng chỉ 6 phút làm việc
  const w = waitState(ch, "hai", vnAt(0, 20), vnAt(1, 8, 6))!;
  assert.equal(Math.round(w.waitMin), 6);
  assert.equal(w.state, "ok");
});

test("kiểm tỷ lệ chia và chuyển tiếp", () => {
  const send = ["lan", "hai"];
  assert.equal(cleanRouting({ mode: "round_robin", weights: { lan: 0 } }, send).ok, false);
  assert.equal(cleanRouting({ mode: "round_robin", weights: { lan: 11 } }, send).ok, false);
  assert.equal(cleanRouting({ mode: "round_robin", weights: { ke_gian: 2 } }, send).ok, false);
  assert.equal(cleanRouting({ mode: "round_robin", escalateMin: 0 }, send).ok, false);
  const ok = cleanRouting({ mode: "round_robin", weights: { lan: 2 }, preferOnline: true, escalateMin: 10 }, send);
  assert.ok(ok.ok && ok.routing.weights!.lan === 2 && ok.routing.preferOnline && ok.routing.escalateMin === 10);
  const fx = cleanRouting({ mode: "fixed", fixedUid: "lan", weights: { lan: 2 }, escalateMin: 5, preferOnline: true }, send);
  assert.deepEqual(fx, { ok: true, routing: { mode: "fixed", fixedUid: "lan" } }); // chế độ cố định bỏ các tùy chọn không áp dụng
});

test("bộ lọc Trợ lý AI và Trạng thái chatbot: lọc theo chatbot phụ trách và theo việc chatbot đang làm", () => {
  assert.deepEqual(BOT_STATES.map(([k]) => k), ["all", "handling", "suggesting", "need", "paused"]);
  type It = { bot?: { id: string }; botState?: BotState };
  const items: Record<string, It> = { phuTrach: { bot: { id: "b1" }, botState: "handling" }, goiY: { bot: { id: "b3" }, botState: "suggesting" }, canNguoi: { bot: { id: "b1" }, botState: "need" }, tamDung: { bot: { id: "b2" }, botState: "paused" }, khong: { botState: "none" }, thieu: {} };
  const names = Object.keys(items);
  const byState = (sel: string) => names.filter((n) => matchBotState(items[n], sel));
  assert.deepEqual(byState("all"), names);
  assert.deepEqual(byState(""), names);
  assert.deepEqual(byState("handling"), ["phuTrach"]);
  assert.deepEqual(byState("suggesting"), ["goiY"]);
  assert.deepEqual(byState("need"), ["canNguoi"]);
  assert.deepEqual(byState("paused"), ["tamDung"]);
  assert.deepEqual(byState("none"), ["khong", "thieu"], "thiếu trạng thái tính là không có chatbot");
  const byBot = (sel: string) => names.filter((n) => matchAssistant(items[n], sel));
  assert.deepEqual(byBot("all"), names);
  assert.deepEqual(byBot("b1"), ["phuTrach", "canNguoi"], "lọc theo trợ lý gồm cả hội thoại bot đang cần người");
  assert.deepEqual(byBot("b2"), ["tamDung"], "tạm dừng vẫn thuộc trợ lý đó");
  assert.deepEqual(byBot(ASSISTANT_NONE), ["khong", "thieu"]);
  assert.deepEqual(byBot("b-khac"), []);
  assert.equal(HANDOFF_LABEL, "Bot: cần người");
});

test("cảnh báo: token hết hạn là lỗi, Page chưa đăng ký nhận tin là chú ý, webhook không truy cập được là lỗi", () => {
  const channels = [{ id: "a", name: "Xuxi thử", kind: "facebook" }, { id: "b", name: "Page B", kind: "facebook" }, { id: "c", name: "Đã tắt", kind: "facebook", off: true }];
  const health = { a: { ok: false, error: "Token hết hạn hoặc bị thu hồi" }, b: { ok: true, subscribed: false }, c: { ok: false } };
  const out = buildAlerts({ channels, health, webhook: { configured: true, reachable: false, detail: "Địa chỉ trả về mã 530" } });
  assert.deepEqual(out.map((a) => [a.key, a.level]), [["webhook", "error"], ["token:a", "error"], ["sub:b", "warn"]]);
  assert.match(out[1].text, /Kết nối lại/);
  assert.match(out[0].text, /530/);
  assert.deepEqual(buildAlerts({ channels, health: { a: { ok: true, subscribed: true } }, webhook: { configured: false } }), []);
});

test("máy chủ không có ổ đĩa bền (KPCHAT_EPHEMERAL=1): cảnh báo thường trực cho quản trị", () => {
  const out = buildAlerts({ channels: [], health: {}, webhook: { configured: false }, ephemeral: true });
  assert.deepEqual(out.map((a) => [a.key, a.level]), [["ephemeral", "warn"]]);
  assert.match(out[0].text, /nối lại Page/);
  assert.deepEqual(buildAlerts({ channels: [], health: {}, webhook: { configured: false } }), []);
});

test("cảnh báo: token thiếu quyền là chú ý (không phải lỗi), lỗi mạng tạm thời không báo token hỏng", () => {
  const channels = [{ id: "a", name: "Page thử", kind: "facebook" }];
  const out = buildAlerts({ channels, health: { a: { ok: true, subscribed: true, missing: ["pages_read_engagement"] } }, webhook: { configured: false } });
  assert.deepEqual(out.map((a) => [a.key, a.level]), [["scope:a", "warn"]]);
  assert.match(out[0].text, /Vẫn nhắn tin được/);
  assert.deepEqual(buildAlerts({ channels, health: { a: { ok: true, transient: true, error: "mất mạng" } }, webhook: { configured: false } }), []);
});

test("chỉ tải https từ máy chủ ảnh của Meta", () => {
  assert.equal(allowedMediaUrl("https://scontent.xx.fbcdn.net/v/t1.15752-9/a.png?x=1"), true);
  assert.equal(allowedMediaUrl("https://lookaside.fbsbx.com/ig_messaging_cdn/?asset_id=1"), true);
  assert.equal(allowedMediaUrl("http://scontent.xx.fbcdn.net/a.png"), false);
  assert.equal(allowedMediaUrl("https://fbcdn.net.evil.com/a.png"), false);
  assert.equal(allowedMediaUrl("https://169.254.169.254/latest"), false);
  assert.equal(allowedMediaUrl("https://localhost/a.png"), false);
});

test("tải ảnh: chỉ jpg/png, tối đa 3MB, tên khó đoán; đọc lại đúng; chặn đường dẫn lạ", async () => {
  process.env.KPCHAT_MEDIA_DIR = mkdtempSync(path.join(tmpdir(), "kpmedia-"));
  assert.equal((await saveUpload(new Uint8Array([1]), "image/gif")).ok, false);
  assert.equal((await saveUpload(new Uint8Array(3 * 1024 * 1024 + 1), "image/png")).ok, false);
  assert.equal((await saveUpload(new Uint8Array(0), "image/png")).ok, false);
  const r = await saveUpload(new Uint8Array([1, 2, 3]), "image/png");
  assert.ok(r.ok && /^[0-9a-f]{32}\.png$/.test(r.id));
  const f = await readUpload(r.ok ? r.id : "");
  assert.deepEqual([...f!.bytes], [1, 2, 3]);
  assert.equal(await readUpload("../../etc/passwd"), null);
});

test("verify webhook theo secret", () => {
  assert.equal(mockAdapter.verify(new Headers({ "x-mock-secret": "dev" }), ""), true);
  assert.equal(mockAdapter.verify(new Headers(), ""), false);
});

test("gửi tin: mặc định tắt, đúng cửa sổ, quá hạn", async () => {
  const channel = { id: "c1", companyId: "co", kind: "facebook" as const, externalId: "PAGE1", name: "Test", sendEnabled: false };
  sent.length = 0;
  const base = { channel, contactExternalId: "U1", text: "ok", lastInboundAt: 1000, now: 2000 };
  assert.equal((await sendMessage(base)).ok, false);
  const on = { ...channel, sendEnabled: true };
  assert.equal((await sendMessage({ ...base, channel: on })).ok, true);
  assert.equal(sent.length, 1);
  assert.equal((await sendMessage({ ...base, channel: on, now: 1000 + 25 * 3600 * 1000 })).ok, false);
  assert.equal((await sendMessage({ ...base, channel: on, lastInboundAt: undefined })).ok, false);
});

test("hằng số ràng buộc đang tắt và không đọc từ biến môi trường", () => {
  assert.equal(BOT_AUTO_SEND, false);
  assert.equal(ZALO_PERSONAL_ENABLED, false);
  const src = readFileSync(new URL("../../../../packages/shared/src/guardrails.ts", import.meta.url), "utf8");
  assert.ok(!/process\.env/.test(src), "không được có công tắc môi trường để bật lại");
});

test("lõi gửi tin từ chối mọi tin do máy gửi", async () => {
  sent.length = 0;
  const ch = { id: "c", companyId: "x", kind: "facebook" as const, externalId: "P", name: "Page", sendEnabled: true };
  const r = await sendMessage({ channel: ch, contactExternalId: "u1", text: "x", lastInboundAt: Date.now(), automated: true });
  assert.deepEqual(r, { ok: false, error: AUTO_SEND_OFF });
  assert.equal(sent.length, 0);
});
