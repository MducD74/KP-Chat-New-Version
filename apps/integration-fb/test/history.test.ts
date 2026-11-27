// Tải tin cũ từ Messenger và Instagram, ghi vào backend thật (Postgres).
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { cancelHistory, getHistoryJob, importHistory } from "../src/history";
import type { Channel, InboundEvent } from "@kp/shared/types";
import { NO_DB, useBackend } from "./helpers";

const be = await useBackend();
const skip = be ? false : NO_DB;
const { unreadCount } = await import("../../backend/src/services/inbox.service");
const { statistics } = await import("../../backend/src/services/stats.service");
const { episodes } = await import("../../backend/src/lib/sla");
after(async () => { await be?.db.close(); });

const DAY = 86_400_000;
const NOW = Date.parse("2026-11-22T00:00:00Z");
const iso = (daysAgo: number) => new Date(NOW - daysAgo * DAY).toISOString();

// Dựng lại backend với một kênh (mặc định Messenger "c1")
const setup = async (over: { id?: string; kind?: Channel["kind"]; externalId?: string; meta?: Record<string, string> } = {}): Promise<Channel> => {
  await be!.reset();
  await be!.factories.channel({ id: "c1", kind: "facebook", externalId: "PAGE1", name: "T", ...over });
  return (await be!.channel(over.id ?? "c1"))!;
};
const msgsOf = async () => be!.messages();
const msgById = async (id: string) => (await msgsOf()).find((m) => m.id === id);

type Reply = { status?: number; body: unknown };
// Graph giả: khớp theo đường dẫn; ghi lại các địa chỉ đã gọi
function graph(routes: Record<string, Reply | Reply[]>) {
  const calls: string[] = [];
  const f = (async (url: string) => {
    calls.push(url);
    const key = Object.keys(routes).find((k) => url.includes(k));
    const r = key ? routes[key] : { status: 404, body: { error: { message: "no route", code: 100 } } };
    const reply = Array.isArray(r) ? r.shift()! : r;
    return new Response(JSON.stringify(reply.body), { status: reply.status ?? 200 });
  }) as unknown as typeof fetch;
  return { f, calls };
}
const run = (ch: Channel, f: typeof fetch, days = 30, extra: object = {}) =>
  importHistory(be!.sink, ch, { days, getToken: async () => "TOK", fetchImpl: f, now: NOW, ...extra });

const conv = (id: string, daysAgo: number, user = "U" + id) => ({ id, updated_time: iso(daysAgo), participants: { data: [{ id: user, name: "Khách " + id }, { id: "PAGE1", name: "Page" }] } });
const msg = (id: string, daysAgo: number, from: string, message = "xin chào") => ({ id, created_time: iso(daysAgo), from: { id: from }, message });

test("tải tin cũ: đúng chiều, tên khách, hội thoại ở trạng thái đã xong, không chia khách", { skip }, async () => {
  const ch = await setup();
  const { f } = graph({
    "/PAGE1/conversations": { body: { data: [conv("t1", 2)] } },
    "/t1/messages": { body: { data: [msg("m_b", 2, "PAGE1", "dạ shop đây"), msg("m_a", 3, "Ut1", "còn hàng không")] } }, // mới nhất trước
  });
  const job = await run(ch, f);
  assert.equal(job.status, "done");
  assert.equal(job.stored, 2);
  const c = (await be!.conversation("c1:conv:Ut1"))!;
  assert.equal(c.status, "resolved");
  assert.equal(c.assigneeUid, undefined);
  assert.equal((await be!.contact("c1:Ut1"))!.name, "Khách t1");
  const m = await msgsOf();
  assert.deepEqual(m.map((x) => [x.direction, x.text, x.history]), [["in", "còn hàng không", true], ["out", "dạ shop đây", true]]);
});

test("chạy lại không bị trùng, tin cũ không tính chưa đọc, SLA và thống kê", { skip }, async () => {
  const ch = await setup();
  const routes = () => ({
    "/PAGE1/conversations": { body: { data: [conv("t1", 2)] } },
    "/t1/messages": { body: { data: [msg("m_a", 2, "Ut1", "khách hỏi, chưa ai trả lời")] } },
  });
  await run(ch, graph(routes()).f);
  const again = await run(ch, graph(routes()).f);
  assert.equal(again.stored, 0);
  assert.equal(again.duplicates, 1);
  const actor = { uid: "admin", role: "admin" as const, name: "Q" };
  assert.equal(await unreadCount(actor), 0);
  const [item] = (await be!.listConversations({ actor, status: "all" })).items;
  assert.equal(item.unread, false);
  assert.deepEqual(episodes(await msgsOf(), {}), []);
  const st = await statistics(actor, { from: NOW - 30 * DAY, to: NOW }, NOW);
  assert.equal(JSON.stringify(st).includes("khách hỏi"), false);
});

test("khách nhắn mới sau khi tải: mở lại hội thoại và báo chưa đọc", { skip }, async () => {
  const ch = await setup();
  await run(ch, graph({
    "/PAGE1/conversations": { body: { data: [conv("t1", 5)] } },
    "/t1/messages": { body: { data: [msg("m_a", 5, "Ut1")] } },
  }).f);
  const live: InboundEvent[] = [{ channelExternalId: "PAGE1", contact: { externalId: "Ut1" }, message: { externalId: "m_live", direction: "in", text: "alo", attachments: [], at: NOW } }];
  await be!.ingest("facebook", live);
  const c = (await be!.conversation("c1:conv:Ut1"))!;
  assert.equal(c.status, "open");
  assert.equal(c.lastInboundHistory, undefined);
  assert.equal((await msgById("c1:m_live"))!.history, undefined);
});

test("mốc ngày: bỏ hội thoại và tin cũ hơn mốc, dừng khi cả trang đều cũ", { skip }, async () => {
  const ch = await setup();
  const { f, calls } = graph({
    "after=NEXT": { body: { data: [conv("t3", 90)], paging: { next: "https://graph.facebook.com/v27.0/PAGE1/conversations?after=NEXT2" } } },
    "/PAGE1/conversations": { body: { data: [conv("t1", 5), conv("t2", 60)], paging: { next: "https://graph.facebook.com/v27.0/PAGE1/conversations?after=NEXT" } } },
    "/t1/messages": { body: { data: [msg("m_new", 5, "Ut1", "mới"), msg("m_old", 45, "Ut1", "cũ quá")], paging: { next: "https://x/t1/messages?after=P2" } } },
  });
  const job = await run(ch, f, 30);
  assert.equal(job.stored, 1);
  assert.equal((await msgsOf())[0].text, "mới");
  assert.equal(job.conversations, 1);
  assert.equal(calls.some((u) => u.includes("t2/messages")), false);
  assert.equal(calls.some((u) => u.includes("t3/messages") || u.includes("after=NEXT2")), false); // trang toàn hội thoại cũ: dừng hẳn
  assert.equal(calls.some((u) => u.includes("after=P2")), false); // gặp tin cũ hơn mốc thì không lật trang tiếp
});

test("toàn bộ (0 ngày): đi hết các trang hội thoại và tin", { skip }, async () => {
  const ch = await setup();
  const { f } = graph({
    "after=NEXT": { body: { data: [conv("t2", 90)] } },
    "/PAGE1/conversations": { body: { data: [conv("t1", 1)], paging: { next: "https://graph.facebook.com/v27.0/PAGE1/conversations?after=NEXT" } } },
    "after=P2": { body: { data: [msg("m_2", 3, "Ut1", "trang hai")] } },
    "/t1/messages": { body: { data: [msg("m_1", 1, "Ut1", "trang một")], paging: { next: "https://x/t1/messages?after=P2" } } },
    "/t2/messages": { body: { data: [msg("m_3", 90, "Ut2", "rất cũ")] } },
  });
  const job = await run(ch, f, 0);
  assert.equal(job.stored, 3);
  assert.equal(job.conversations, 2);
});

test("ảnh, video, tệp, sticker; bỏ tin không chữ không đính kèm", { skip }, async () => {
  const ch = await setup();
  await run(ch, graph({
    "/PAGE1/conversations": { body: { data: [conv("t1", 1)] } },
    "/t1/messages": { body: { data: [
      { id: "m_1", created_time: iso(1), from: { id: "Ut1" }, attachments: { data: [{ image_data: { url: "https://i/1.jpg" } }, { video_data: { url: "https://v/1.mp4" } }, { file_url: "https://f/a.pdf", mime_type: "application/pdf", name: "a.pdf" }] } },
      { id: "m_2", created_time: iso(1), from: { id: "Ut1" }, sticker: "https://s/1.png" },
      { id: "m_3", created_time: iso(1), from: { id: "Ut1" } },
    ] } },
  }).f);
  assert.deepEqual((await msgById("c1:m_1"))!.attachments.map((a) => a.type), ["image", "video", "file"]);
  assert.equal((await msgById("c1:m_2"))!.attachments[0].type, "image");
  assert.equal(await msgById("c1:m_3"), undefined);
});

test("Instagram: gọi bằng mã Page với platform=instagram", { skip }, async () => {
  const ch = await setup({ id: "ig1", kind: "instagram", externalId: "IG9", meta: { pageId: "PAGE7" } });
  const { f, calls } = graph({
    "/PAGE7/conversations": { body: { data: [{ id: "t1", updated_time: iso(1), participants: { data: [{ id: "IGU", username: "lan.studio" }, { id: "IG9" }] } }] } },
    "/t1/messages": { body: { data: [{ id: "m_1", created_time: iso(1), from: { id: "IGU" }, message: "hi" }] } },
  });
  const job = await run(ch, f);
  assert.equal(job.stored, 1);
  assert.match(calls[0], /PAGE7\/conversations\?.*platform=instagram/);
  assert.equal((await be!.contact("ig1:IGU"))!.name, "lan.studio");
});

test("lỗi: giới hạn tốc độ, token hết hạn, thiếu quyền, thiếu token; giữ tin đã tải", { skip }, async () => {
  const ch = await setup();
  let r = await run(ch, graph({ "/PAGE1/conversations": { status: 400, body: { error: { code: 613, message: "x" } } } }).f);
  assert.equal(r.status, "error");
  assert.match(r.error!, /giới hạn/);
  r = await run(ch, graph({ "/PAGE1/conversations": { status: 400, body: { error: { code: 190, message: "x" } } } }).f);
  assert.match(r.error!, /hết hạn/);
  r = await run(ch, graph({ "/PAGE1/conversations": { status: 403, body: { error: { code: 200, message: "x" } } } }).f);
  assert.match(r.error!, /pages_messaging/);
  r = await importHistory(be!.sink, ch, { days: 30, getToken: async () => null, now: NOW });
  assert.match(r.error!, /token/);
  // lỗi giữa chừng: tin của hội thoại trước vẫn được giữ
  const ch2 = await setup();
  r = await run(ch2, graph({
    "/PAGE1/conversations": { body: { data: [conv("t1", 1), conv("t2", 1)] } },
    "/t1/messages": { body: { data: [msg("m_1", 1, "Ut1")] } },
    "/t2/messages": { status: 400, body: { error: { code: 613, message: "x" } } },
  }).f);
  assert.equal(r.status, "error");
  assert.equal(r.stored, 1);
  assert.equal((await msgsOf()).length, 1);
});

test("dừng giữa chừng và không chạy hai lần cùng lúc", { skip }, async () => {
  const ch = await setup();
  let release!: () => void;
  const gate = new Promise<void>((res) => { release = res; });
  const slow = (async (url: string) => {
    if (url.includes("/PAGE1/conversations")) { await gate; return new Response(JSON.stringify({ data: [conv("t1", 1), conv("t2", 1)] }), { status: 200 }); }
    return new Response(JSON.stringify({ data: [msg("m_" + url.slice(-8), 1, "Ut1")] }), { status: 200 });
  }) as unknown as typeof fetch;
  const p = run(ch, slow);
  assert.equal(getHistoryJob("c1")!.status, "running");
  const dup = await run(ch, slow); // đang chạy: trả lại đợt hiện tại
  assert.equal(dup, getHistoryJob("c1"));
  assert.equal(cancelHistory("c1"), true);
  release();
  const job = await p;
  assert.equal(job.status, "stopped");
  assert.equal(job.conversations, 0);
});
