// Nhân viên làm việc với chatbot trong một hội thoại (chuyển từ botreview.ts của 2.0 và botassign.ts của 2.0 sang model):
// - duyệt nháp của bot: Dùng (gửi nguyên văn), Sửa (đưa vào ô soạn để sửa rồi tự gửi), Bỏ; nhờ bot gợi ý tin nhắn;
// - ai đang trả lời hội thoại (bot hay người), Tiếp quản và Giao lại cho bot;
// - chọn chatbot cho hội thoại (theo kênh, một chatbot cụ thể, không dùng bot), báo nhân viên đang gõ.
// Đây là chỗ DUY NHẤT nháp của bot thành tin gửi cho khách, và luôn đi qua sendReply bằng quyền của nhân viên bấm nút.
import { HANDOFF_LABEL } from "@kp/shared/botfilter";
import { chooseBot, type BotDraft as BotDraftT, type BotType } from "../lib/chatbot";
import { canAct, canView } from "../lib/policy";
import { staffName, type Actor } from "../lib/staff";
import { BotDraft, Conversation, ConversationLog } from "../models";
import { tx } from "../utils/db";
import { getChannel } from "./channel.service";
import { botGlobal } from "./botstatus.service";
import { audienceOf, botsOfChannel, pickBot } from "./botpick.service";
import { generateDraft, livePendingDraft, shadowDraft } from "./chatbot.service";
import { maybeAutoRefreshDocs } from "./botsource.service";
import { sendReply } from "./send.service";

type Out = { ok: true; text?: string; draft?: BotDraftT | null } | { ok: false; error: string };
const NO: Out = { ok: false, error: "Bạn không có quyền với hội thoại này" };
const can = (c: Conversation) => ({ assigneeUid: c.assigneeUid ?? undefined });

async function convAndChannel(convId: string) {
  const c = await Conversation.findByPk(convId);
  const ch = c ? await getChannel(c.channelId) : null;
  return c && ch ? { c, ch } : null;
}

// ---------- Nháp ----------
// Nháp đang chờ của hội thoại cho người xem (null nếu không có, hoặc người xem không có quyền với hội thoại).
export async function getLiveDraft(convId: string, actor: Actor) {
  const x = await convAndChannel(convId);
  if (!x || !canView(actor, can(x.c), x.ch)) return { draft: null, enabled: false };
  const now = Date.now();
  const [d, s, status, any, g] = await Promise.all([livePendingDraft(convId), shadowDraft(convId), handlerStatus(convId, actor, now), pickBot(convId, now, { any: true }), botGlobal()]);
  return {
    draft: d ? { id: d.id, kind: d.kind, text: d.text, note: d.note, unsure: d.unsure, reason: d.reason, at: d.at, asked: !!d.asked } : null,
    status,
    // Gợi ý tham khảo (chế độ shadow): ai xem được hội thoại đều thấy, chỉ để chép vào ô soạn, bot không gửi
    shadow: s ? { kind: s.kind, text: s.text, note: s.note, reason: s.reason } : null,
    // enabled: nút "Gợi ý tin nhắn": có chatbot gắn với kênh (kể cả đang tạm tắt) và người xem được phép trả lời
    enabled: !!any && !g.paused && canAct(actor, can(x.c), x.ch),
  };
}

export async function askBot(convId: string, actor: Actor): Promise<Out> {
  const x = await convAndChannel(convId);
  if (!x || !canAct(actor, can(x.c), x.ch)) return NO;
  await maybeAutoRefreshDocs();
  const r = await generateDraft(convId, { regenerate: true, ask: true });
  return r.ok ? { ok: true } : { ok: false, error: r.reason };
}

// Đổi trạng thái nháp nếu nó vẫn ở trạng thái from (người khác vừa duyệt rồi thì không duyệt hai lần)
async function decide(id: string, status: BotDraftT["status"], from: BotDraftT["status"], actor: Actor): Promise<boolean> {
  const [n] = await BotDraft.update({ status, decidedAt: Date.now(), decidedBy: actor.uid }, { where: { id, status: from } });
  return n > 0;
}

export async function reviewDraft(convId: string, action: "use" | "edit" | "discard", actor: Actor): Promise<Out> {
  const x = await convAndChannel(convId);
  if (!x || !canAct(actor, can(x.c), x.ch)) return NO;
  const live = await livePendingDraft(convId);
  if (!live) return { ok: false, error: "Nháp đã cũ (khách nhắn thêm hoặc đã có người trả lời) hoặc không còn" };
  if (action === "discard") return (await decide(live.id, "discarded", "pending", actor)) ? { ok: true } : { ok: false, error: "Nháp đã được xử lý" };
  if (action === "edit") {
    if (live.kind !== "reply") return { ok: false, error: "Đây là đề nghị chuyển người, không có nội dung để sửa" };
    return (await decide(live.id, "edited", "pending", actor)) ? { ok: true, text: live.text } : { ok: false, error: "Nháp đã được xử lý" };
  }
  // Dùng: nhận phần của mình trước (tránh hai người cùng bấm gửi hai lần), gửi, lỗi thì trả nháp về chờ duyệt.
  if (live.kind !== "reply") return { ok: false, error: "Đây là đề nghị chuyển người, không có nội dung để gửi" };
  if (!(await decide(live.id, "used", "pending", actor))) return { ok: false, error: "Nháp đã được xử lý" };
  const sent = await sendReply(convId, { text: live.text }, actor);
  if (!sent.ok) {
    await BotDraft.update({ status: "pending", decidedAt: null, decidedBy: null }, { where: { id: live.id, status: "used" } });
    return { ok: false, error: sent.error };
  }
  return { ok: true };
}

// ---------- Ai đang trả lời hội thoại: bot hay người ----------
export interface HandlerStatus {
  kind: "none" | "bot" | "draft" | "paused" | "handoff"; // paused gồm cả nhường người (nhân viên đã nhận hoặc vừa trả lời)
  text: string;
  canTake?: boolean; // hiện nút Tiếp quản (dừng bot, nhân viên nhận)
  canBack?: boolean; // hiện nút Giao lại cho bot
}

// Ràng buộc dự án: chatbot không tự gửi, chế độ "auto" cũ luôn đọc thành "draft", nên không còn trạng thái "bot đang trả lời".
export async function handlerStatus(convId: string, actor: Actor, now: number): Promise<HandlerStatus> {
  const none: HandlerStatus = { kind: "none", text: "" };
  const x = await convAndChannel(convId);
  if (!x) return none;
  const bot = await pickBot(convId, now);
  if (!bot || bot.mode === "off" || bot.mode === "shadow") return none;
  if ((await botGlobal()).paused) return { kind: "paused", text: "Chatbot đang tạm dừng toàn hệ thống" };
  if (x.c.botCtl?.off) return { kind: "paused", text: `${staffName(x.c.botCtl.by)} đã dừng chatbot ở hội thoại này`, canBack: canAct(actor, can(x.c), x.ch) };
  return { kind: "draft", text: `${bot.name} soạn nháp, nhân viên duyệt trước khi gửi` };
}

// Tiếp quản: dừng bot ở hội thoại này, nhân viên nhận khách (nếu chưa ai nhận). Bot không trả lời nữa cho đến khi giao lại.
export async function takeOver(convId: string, actor: Actor): Promise<Out> {
  return tx(async (t): Promise<Out> => {
    const c = await Conversation.findByPk(convId, { transaction: t, lock: t.LOCK.UPDATE });
    if (!c || !canAct(actor, can(c), (await getChannel(c.channelId, t)) ?? undefined)) return NO;
    const now = Date.now();
    c.botCtl = { off: true, by: actor.uid, at: now };
    if (!c.assigneeUid) { c.assigneeUid = actor.uid; c.assignedAt = now; c.autoAssigned = false; }
    c.labels = (c.labels ?? []).filter((l) => l !== HANDOFF_LABEL);
    await c.save({ transaction: t });
    await BotDraft.update({ status: "stale", decidedAt: now }, { where: { conversationId: convId, status: "pending" }, transaction: t });
    return { ok: true };
  });
}

// Giao lại cho bot: bot soạn tiếp từ tin khách kế tiếp. Người phụ trách (nếu là người giao lại) được bỏ phụ trách để bot không bị chặn.
export async function handBack(convId: string, actor: Actor): Promise<Out> {
  return tx(async (t): Promise<Out> => {
    const c = await Conversation.findByPk(convId, { transaction: t, lock: t.LOCK.UPDATE });
    if (!c || !canAct(actor, can(c), (await getChannel(c.channelId, t)) ?? undefined)) return NO;
    const now = Date.now();
    c.botCtl = { off: false, resumeAt: now, by: actor.uid, at: now };
    if (c.assigneeUid && (c.assigneeUid === actor.uid || actor.role === "admin")) {
      c.lastAssigneeUid = c.assigneeUid; c.assigneeUid = null; c.assignedAt = null; c.autoAssigned = null;
    }
    await c.save({ transaction: t });
    return { ok: true };
  });
}

// ---------- Chọn chatbot cho hội thoại ----------
export interface BotAssignInfo {
  options: { id: string; name: string; type: BotType; mode: string }[]; // các chatbot gắn với kênh của hội thoại
  sel: "" | "none" | string; // "" = theo kênh
  withStaff: boolean;
  picked: { id: string; name: string; mode: string } | null; // chatbot sẽ trả lời theo lựa chọn hiện tại (kể cả đang tắt)
  auto: { id: string; name: string } | null; // chatbot được chọn tự động theo Giai đoạn CRM khi nhân viên không chọn tay
}

export async function botAssignInfo(convId: string, now: number): Promise<BotAssignInfo | null> {
  const conv = await Conversation.findByPk(convId);
  if (!conv) return null;
  const here = await botsOfChannel(conv.channelId);
  if (!here.length) return null;
  const type = await audienceOf(convId, now);
  const sel = conv.botSel ?? undefined;
  const p = chooseBot(here, sel, type, { any: true }, conv.stage ?? undefined);
  const au = chooseBot(here, undefined, type, { any: true }, conv.stage ?? undefined);
  const none = !!sel?.none;
  return {
    options: here.map((b) => ({ id: b.id, name: b.name, type: b.type, mode: b.mode })),
    sel: none ? "none" : sel?.botId && here.some((b) => b.id === sel.botId) ? sel.botId : "",
    withStaff: !!sel?.withStaff,
    picked: none || !p ? null : { id: p.id, name: p.name, mode: p.mode },
    auto: au ? { id: au.id, name: au.name } : null,
  };
}

// Nhân viên chọn chatbot cho hội thoại: bot = "" (theo kênh), "none" (không dùng bot) hoặc mã chatbot của kênh
export async function setBotAssign(convId: string, input: { bot?: unknown; withStaff?: unknown }, actor: Actor): Promise<{ ok: true } | { ok: false; error: string }> {
  return tx(async (t): Promise<{ ok: true } | { ok: false; error: string }> => {
    const c = await Conversation.findByPk(convId, { transaction: t, lock: t.LOCK.UPDATE });
    if (!c) return { ok: false, error: "Không thấy hội thoại" };
    if (!canAct(actor, can(c), (await getChannel(c.channelId, t)) ?? undefined)) return { ok: false, error: "Bạn không có quyền với hội thoại này" };
    const bot = String(input.bot ?? "");
    const withStaff = !!input.withStaff;
    const here = await botsOfChannel(c.channelId, t);
    if (bot && bot !== "none" && !here.some((b) => b.id === bot)) return { ok: false, error: "Chatbot này không gắn với kênh của hội thoại" };
    const old = c.botSel ?? undefined;
    const at = Date.now();
    const next = !bot && !withStaff ? null : { ...(bot === "none" ? { none: true } : bot ? { botId: bot } : {}), ...(withStaff && bot !== "none" ? { withStaff: true } : {}), by: actor.uid, at };
    const label = (s?: { none?: boolean; botId?: string; withStaff?: boolean } | null) =>
      (s?.none ? "không dùng chatbot" : s?.botId ? here.find((b) => b.id === s.botId)?.name ?? "chatbot đã xóa" : "theo kênh") + (s?.withStaff ? ", trả lời cùng nhân viên" : "");
    c.botSel = next;
    await c.save({ transaction: t });
    if (label(old) !== label(next)) {
      await ConversationLog.create({ conversationId: convId, at, by: actor.uid, text: `Chatbot phụ trách: ${label(old)} → ${label(next)}` }, { transaction: t });
    }
    return { ok: true };
  });
}

// Nhân viên đang gõ trong ô soạn của hội thoại: ghi lại để chatbot chờ. Giao diện báo mỗi khoảng 15 giây; ghi tối đa 10 giây một lần cho nhẹ.
export async function markTyping(convId: string, actor: Actor, now = Date.now()): Promise<{ ok: true } | { ok: false; error: string }> {
  const x = await convAndChannel(convId);
  if (!x) return { ok: false, error: "Không thấy hội thoại" };
  if (!canAct(actor, can(x.c), x.ch)) return { ok: false, error: "Bạn không có quyền với hội thoại này" };
  if (x.c.typingAt && now - x.c.typingAt < 10_000) return { ok: true };
  await Conversation.update({ typingAt: now }, { where: { id: convId } });
  return { ok: true };
}
