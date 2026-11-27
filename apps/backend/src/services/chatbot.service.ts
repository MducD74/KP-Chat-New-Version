// Chatbot: SOẠN tin trả lời (chuyển từ chatbot.ts của 2.0 sang bảng bots, bot_drafts, knowledge_docs, settings). File này chỉ soạn,
// KHÔNG có đường gửi: không import send hay ingest (test đọc mã nguồn để kiểm). Tin của bot chỉ tới khách khi nhân viên bấm Dùng
// (botreview.service.ts, đi qua sendReply bằng quyền của nhân viên). Ràng buộc dự án: chatbot không tự gửi (BOT_AUTO_SEND = false).
// Luật thuần (chọn chatbot, luật chuyển người, lời nhắc, đọc kết quả mô hình) ở lib/chatbot.ts.
import { Op, QueryTypes, type Transaction } from "sequelize";
import { getAdapter } from "../lib/adapter";
import { BOT_MODELS, DEFAULT_BOT_MODEL, getModelProvider, setStoredKey, type ModelProvider, type ModelResult } from "../lib/botmodel";
import {
  cleanSettings, DEFAULT_INTRO, handoffReason, HARD_DAILY_CAP, historyOf, KEEP_DRAFTS, KEY_SLOT, LIMITS, parseReply, promptOf, validKeyShape,
  type BotCfg, type BotDraft as BotDraftT, type BotInput, type BotSettings, type DraftResult, type DraftStatus, type KnowledgeDoc as KnowledgeDocT, type SettingsInput,
} from "../lib/chatbot";
import { DEFAULT_BOT_STAGES, STAGES, botStages } from "@kp/shared/convmeta";
import { AUTO_SEND_OFF, BOT_AUTO_SEND } from "@kp/shared/guardrails";
import { decryptJson, encryptJson } from "@kp/crypto";
import type { BotMode, Channel as ChannelT, Conversation as ConversationT, Message as MessageT } from "@kp/shared/types";
import { sequelize } from "../config/database";
import { Bot, BotDraft, Channel, Contact, Conversation, KnowledgeDoc, Message, Setting, Template } from "../models";
import { compact, tx } from "../utils/db";
import { getChannel } from "./channel.service";
import { botGlobal } from "./botstatus.service";
import { pickBot } from "./botpick.service";
import { docAllowed, listBrands } from "./brand.service";
import { botScripts, deleteBotScripts } from "./script.service";
import { toBotCfg, toConversation, toMessage } from "./mappers";

export { audienceOf, botsOfChannel, pickBot } from "./botpick.service";
type Res<T = object> = ({ ok: true } & T) | { ok: false; error: string };
const DAY = 24 * 3600_000;

// ---------- Đọc ----------
export const toDoc = (d: KnowledgeDoc): KnowledgeDocT => compact({
  id: d.id, title: d.title, body: d.body, at: d.at, source: d.source ?? undefined, category: d.category, channelIds: d.channelIds?.length ? d.channelIds : undefined, brandId: d.brandId,
}) as KnowledgeDocT;
export const toDraft = (d: BotDraft): BotDraftT => compact({
  id: d.id, botId: d.botId, conversationId: d.conversationId, channelId: d.channelId, forInboundAt: d.forInboundAt, kind: d.kind, text: d.text,
  note: d.note, unsure: d.unsure, reason: d.reason, status: d.status, asked: d.asked ?? undefined, shadow: d.shadow, model: d.model, usage: d.usage ?? undefined,
  at: d.at, decidedAt: d.decidedAt, decidedBy: d.decidedBy,
}) as BotDraftT;

export async function listDocs(t?: Transaction): Promise<KnowledgeDocT[]> {
  return (await KnowledgeDoc.findAll({ order: [["order", "ASC"], ["at", "ASC"]], transaction: t })).map(toDoc);
}

// Cài đặt chung: kho kiến thức, tạm dừng toàn bộ, hạn mức ngày
export async function botSettings(t?: Transaction): Promise<BotSettings> {
  const [g, docs] = await Promise.all([botGlobal(t), listDocs(t)]);
  return compact({ docs, paused: g.paused || undefined, dailyCap: g.dailyCap }) as BotSettings;
}

export async function botList(t?: Transaction): Promise<BotCfg[]> {
  return (await Bot.findAll({ order: [["at", "ASC"]], transaction: t })).map(toBotCfg);
}

export async function getBot(id: string, t?: Transaction): Promise<BotCfg | null> {
  const b = await Bot.findByPk(id, { transaction: t });
  return b ? toBotCfg(b) : null;
}

// ---------- Cài đặt (quản trị) ----------
export async function saveBotSettings(input: SettingsInput): Promise<Res<{ settings: BotSettings }>> {
  return tx(async (t): Promise<Res<{ settings: BotSettings }>> => {
    await Setting.findOrCreate({ where: { key: "bot" }, defaults: { key: "bot", value: {} }, transaction: t });
    await Setting.findByPk("bot", { transaction: t, lock: t.LOCK.UPDATE }); // một người lưu cài đặt một lúc
    const r = cleanSettings(input, await botSettings(t), Date.now(), await listBrands(t));
    if (!r.ok) return r;
    // bỏ các kênh không còn tồn tại khỏi gợi ý của tài liệu
    const known = new Set((await Channel.findAll({ attributes: ["id"], transaction: t })).map((c) => c.id));
    for (const d of r.settings.docs) if (d.channelIds) { d.channelIds = d.channelIds.filter((c) => known.has(c)); if (!d.channelIds.length) delete d.channelIds; }
    await Setting.upsert({ key: "bot", value: compact({ paused: r.settings.paused, dailyCap: r.settings.dailyCap }) }, { transaction: t });
    if (input.docs !== undefined) {
      const ids = r.settings.docs.map((d) => d.id);
      await KnowledgeDoc.destroy({ where: { id: { [Op.notIn]: ids.length ? ids : [""] } }, transaction: t });
      for (const [order, d] of r.settings.docs.entries()) {
        await KnowledgeDoc.upsert({ id: d.id, title: d.title, body: d.body, at: d.at, source: (d.source as never) ?? null, category: d.category ?? null, channelIds: d.channelIds ?? null, brandId: d.brandId ?? null, order }, { transaction: t });
      }
    }
    return r;
  });
}

// Tạo hoặc sửa một chatbot (có id thì sửa). Thứ tự kiểm và thông báo lỗi như 2.0.
export async function saveBot(input: BotInput, now = Date.now()): Promise<Res<{ bot: BotCfg }>> {
  return tx(async (t): Promise<Res<{ bot: BotCfg }>> => {
    const all = (await Bot.findAll({ order: [["at", "ASC"]], transaction: t, lock: t.LOCK.UPDATE })).map(toBotCfg);
    const old = typeof input.id === "string" ? all.find((b) => b.id === input.id) : undefined;
    if (input.id && !old) return { ok: false, error: "Không thấy chatbot" };
    const name = String(input.name ?? "").trim();
    if (!name || name.length > LIMITS.name) return { ok: false, error: `Tên chatbot từ 1 đến ${LIMITS.name} ký tự` };
    const handoffMsg = String(input.handoffMsg ?? "").trim();
    if (handoffMsg.length > LIMITS.handoff) return { ok: false, error: `Câu khi chuyển người tối đa ${LIMITS.handoff} ký tự` };
    const description = String(input.description ?? "").trim();
    if (description.length > LIMITS.description) return { ok: false, error: `Mô tả tối đa ${LIMITS.description} ký tự` };
    const type = input.type;
    if (type !== "new" && type !== "care") return { ok: false, error: "Loại chatbot không hợp lệ" };
    const mode = input.mode as BotMode;
    if (mode !== "off" && mode !== "shadow" && mode !== "draft" && mode !== "auto") return { ok: false, error: "Chế độ không hợp lệ" };
    if (mode === "auto" && !BOT_AUTO_SEND) return { ok: false, error: AUTO_SEND_OFF };
    const channelIds = [...new Set(Array.isArray(input.channelIds) ? input.channelIds.map(String) : [])];
    if (!channelIds.length) return { ok: false, error: "Chọn ít nhất một kênh" };
    const chans = new Map((await Channel.findAll({ where: { id: channelIds }, transaction: t })).map((c) => [c.id, c]));
    for (const id of channelIds) {
      const ch = chans.get(id);
      if (!ch || ch.off) return { ok: false, error: "Có kênh không còn tồn tại" };
      if (mode === "auto" && ch.kind === "zalo_personal") return { ok: false, error: "Zalo cá nhân là cách nối không chính thức (dễ bị khoá số): chatbot không được tự gửi ở kênh này, chỉ soạn nháp" };
    }
    const tone = String(input.tone ?? "").trim();
    if (tone.length > LIMITS.tone) return { ok: false, error: `Giọng điệu tối đa ${LIMITS.tone} ký tự` };
    const instructions = String(input.instructions ?? "").trim();
    if (instructions.length > LIMITS.instructions) return { ok: false, error: `Quy tắc riêng tối đa ${LIMITS.instructions} ký tự` };
    const intro = String(input.intro ?? DEFAULT_INTRO).trim();
    if (intro.length > LIMITS.intro) return { ok: false, error: `Câu tự giới thiệu tối đa ${LIMITS.intro} ký tự` };
    const model = String(input.model ?? DEFAULT_BOT_MODEL);
    if (!BOT_MODELS.some(([id]) => id === model)) return { ok: false, error: "Mô hình không hợp lệ" };
    let stages: string[] | undefined;
    if (input.stages !== undefined) {
      const arr = [...new Set(Array.isArray(input.stages) ? input.stages.map(String) : [])];
      if (arr.some((k) => !STAGES.some((x) => x.key === k))) return { ok: false, error: "Giai đoạn không hợp lệ" };
      if (!arr.length) return { ok: false, error: "Chọn ít nhất một giai đoạn khách cho chatbot" };
      stages = STAGES.map((x) => x.key).filter((k) => arr.includes(k));
    }
    // Mỗi giai đoạn ở một kênh chỉ do một chatbot phụ trách
    const mine = stages ?? DEFAULT_BOT_STAGES[type];
    for (const id of channelIds) {
      for (const b of all) {
        if (b.id === old?.id || !b.channelIds.includes(id)) continue;
        const both = botStages(b).find((k) => mine.includes(k));
        if (both) return { ok: false, error: `Kênh "${chans.get(id)?.name}": giai đoạn "${STAGES.find((x) => x.key === both)?.name}" đã do chatbot "${b.name}" phụ trách` };
      }
    }
    const docs = await listDocs(t);
    const known = new Set(docs.map((d) => d.id));
    const docIds = [...new Set(Array.isArray(input.docIds) ? input.docIds.map(String) : [])];
    if (docIds.some((d) => !known.has(d))) return { ok: false, error: "Có tài liệu không còn trong kho kiến thức" };
    // Thương hiệu: có thương hiệu trong hệ thống thì chatbot phải thuộc một thương hiệu; kênh và tài liệu phải cùng thương hiệu
    const brands = await listBrands(t);
    const brandId = typeof input.brandId === "string" && input.brandId ? input.brandId : old?.brandId;
    if (brands.length && !brandId) return { ok: false, error: "Chọn thương hiệu cho chatbot" };
    const brand = brandId ? brands.find((b) => b.id === brandId) : undefined;
    if (brandId && !brand) return { ok: false, error: "Thương hiệu không còn tồn tại" };
    if (old?.brandId && brandId !== old.brandId) return { ok: false, error: "Không đổi được thương hiệu của chatbot đã gắn. Tạo chatbot mới cho thương hiệu khác" };
    if (brand) {
      const outCh = channelIds.find((c) => !brand.channelIds.includes(c));
      if (outCh) return { ok: false, error: `Kênh "${chans.get(outCh)?.name ?? outCh}" không thuộc thương hiệu "${brand.name}". Gắn kênh cho thương hiệu ở mục Thương hiệu` };
      const outDoc = docIds.map((id) => docs.find((d) => d.id === id)).find((d) => d && !docAllowed(d.brandId, brand.id));
      if (outDoc) return { ok: false, error: `Tài liệu "${outDoc.title}" ${outDoc.brandId ? "thuộc thương hiệu khác" : "chưa gắn thương hiệu"}, không dùng được cho chatbot của ${brand.name}` };
    }
    const id = old?.id ?? `bot-${now.toString(36)}${Math.random().toString(36).slice(2, 5)}`;
    const adviceInline = input.adviceInline === true || (input.adviceInline === undefined && !!old?.adviceInline);
    const [row] = await Bot.upsert({
      id, name, description: description || null, brandId: brandId ?? null, type, channelIds, stages: stages ?? null, mode, tone, instructions,
      adviceInline: adviceInline || null, docIds, useTemplates: input.useTemplates !== false, model, handoffMsg: handoffMsg || null, intro, at: old?.at ?? now,
    }, { transaction: t });
    return { ok: true, bot: toBotCfg(row) };
  });
}

export async function deleteBot(id: string): Promise<Res> {
  return tx(async (t): Promise<Res> => {
    if (!(await Bot.destroy({ where: { id }, transaction: t }))) return { ok: false, error: "Không thấy chatbot" };
    await deleteBotScripts(id, t); // kịch bản riêng đi theo chatbot
    return { ok: true };
  });
}

// ---------- Khóa API Anthropic (quản trị nhập ở Cài đặt) ----------
// Lưu mã hóa (AES-256-GCM, khóa KPCHAT_SECRET_KEY) ở bảng settings, không bao giờ trả về giao diện (chỉ 4 ký tự cuối) và không ghi vào nhật ký.
const KEY_ROW = `secret:${KEY_SLOT}`;

// Nạp khóa đã lưu vào bộ nhớ để getModelProvider dùng. Không giải mã được (đổi KPCHAT_SECRET_KEY) thì coi như chưa có.
export async function syncBotKey(): Promise<{ last4?: string }> {
  const blob = (await Setting.findByPk(KEY_ROW))?.value as string | undefined;
  if (!blob) { setStoredKey(null); return {}; }
  try { const { key } = decryptJson<{ key: string }>(blob); setStoredKey(key); return { last4: key.slice(-4) }; } catch { setStoredKey(null); return {}; }
}

export async function saveAnthropicKey(key: string | null): Promise<Res> {
  if (key !== null) {
    const k = key.trim();
    if (!validKeyShape(k)) return { ok: false, error: "Khóa Anthropic có dạng sk-ant-... (không có khoảng trắng)" };
    key = k;
  }
  if (key === null) await Setting.destroy({ where: { key: KEY_ROW } });
  else await Setting.upsert({ key: KEY_ROW, value: encryptJson({ key }) });
  setStoredKey(key);
  return { ok: true };
}

// ---------- Điều kiện soạn nháp ----------
// Tin của hội thoại (không có ghi chú nội bộ), theo thời gian
export async function convMessages(convId: string, t?: Transaction): Promise<MessageT[]> {
  return (await Message.findAll({ where: { conversationId: convId, internal: { [Op.not]: true } }, order: [["at", "ASC"], ["id", "ASC"]], transaction: t })).map(toMessage);
}
export const lastOutAt = async (convId: string, t?: Transaction) =>
  Number((await Message.max("at", { where: { conversationId: convId, direction: "out", internal: { [Op.not]: true } }, transaction: t })) ?? 0);

export type Eligible = { ok: true; conv: ConversationT; ch: ChannelT; bot: BotCfg; mode: BotMode } | { ok: false; reason: string };

// Hội thoại có được soạn nháp lúc này không. Trả lý do bằng tiếng Việt nếu không. Thứ tự kiểm như 2.0.
export async function botEligibility(convId: string, now: number, opts: { regenerate?: boolean; except?: string; ask?: boolean } = {}, t?: Transaction): Promise<Eligible> {
  const row = await Conversation.findByPk(convId, { transaction: t });
  const ch = row && (await getChannel(row.channelId, t));
  if (!row || !ch) return { ok: false, reason: "Không thấy hội thoại" };
  const set = await botGlobal(t);
  if (set.paused) return { ok: false, reason: "Chatbot đang tạm dừng" };
  if (ch.off) return { ok: false, reason: "Kênh đang tắt" };
  const bot = await pickBot(convId, now, { any: opts.ask }, t);
  if (!bot) return { ok: false, reason: opts.ask ? "Chưa có chatbot gắn với kênh này. Tạo chatbot ở tab Chatbot" : "Chưa có chatbot phù hợp cho hội thoại này" };
  const mode = bot.mode;
  const conv = toConversation(row);
  if (conv.status === "resolved") return { ok: false, reason: "Hội thoại đã xong" };
  if (conv.botCtl?.off && !opts.ask) return { ok: false, reason: "Nhân viên đã dừng chatbot ở hội thoại này" }; // ask: nhân viên bấm "Nhờ chatbot soạn" thì vẫn soạn
  if (!conv.lastInboundAt || conv.lastInboundHistory) return { ok: false, reason: "Chưa có tin khách mới" };
  if ((await lastOutAt(convId, t)) >= conv.lastInboundAt && !opts.ask) return { ok: false, reason: "Người đã trả lời tin này" }; // ask: nhân viên vẫn có thể xin gợi ý
  const adapter = getAdapter(ch.kind);
  if (!adapter) return { ok: false, reason: "Kênh chưa sẵn sàng" };
  if (adapter.replyWindowMs != null && now - conv.lastInboundAt > adapter.replyWindowMs) return { ok: false, reason: "Quá cửa sổ trả lời của kênh" };
  if ((mode === "draft" || mode === "auto") && !ch.sendEnabled && !opts.ask) return { ok: false, reason: "Kênh đang tắt gửi tin" };
  if (!opts.regenerate && (await BotDraft.count({ where: { conversationId: convId, forInboundAt: conv.lastInboundAt }, transaction: t }))) return { ok: false, reason: "Đã soạn cho tin này" };
  const today = await BotDraft.count({ where: { at: { [Op.gt]: now - DAY }, ...(opts.except ? { id: { [Op.ne]: opts.except } } : {}) }, transaction: t });
  if (today >= Math.min(set.dailyCap ?? HARD_DAILY_CAP, HARD_DAILY_CAP)) return { ok: false, reason: "Hết hạn mức nháp trong ngày" };
  return { ok: true, conv, ch, bot, mode };
}

// ---------- Lời nhắc ----------
// Lời nhắc hệ thống của một chatbot (kịch bản riêng, hồ sơ thương hiệu, tài liệu, mẫu trả lời), dùng chung hàm dựng với lõi cũ
export async function buildSystem(bot: BotCfg, ch: Pick<ChannelT, "name">, contactName: string, opts: { coach?: boolean; lang?: string; now?: number } = {}, t?: Transaction): Promise<string> {
  const [scripts, brands, docs, templates] = await Promise.all([
    botScripts(bot.id, t), bot.brandId ? listBrands(t) : Promise.resolve([]), listDocs(t),
    bot.useTemplates ? Template.findAll({ order: [["order", "ASC"]], transaction: t }) : Promise.resolve([] as Template[]),
  ]);
  return promptOf({ bot, ch, contactName, scripts, brand: brands.find((b) => b.id === bot.brandId), docs, templates: templates.map((x) => ({ key: x.key, order: x.order, blocks: x.blocks })) }, opts);
}

export async function buildMessages(convId: string, t?: Transaction) {
  return historyOf(await convMessages(convId, t));
}

// ---------- Soạn nháp ----------
const inflight = new Set<string>();

// Giữ KEEP_DRAFTS nháp mới nhất; nháp đang chờ duyệt không bị xóa
async function prune(t: Transaction) {
  const old = await BotDraft.findAll({ attributes: ["id"], order: [["at", "DESC"], ["id", "DESC"]], offset: KEEP_DRAFTS, where: { status: { [Op.ne]: "pending" } }, transaction: t });
  if (old.length) await BotDraft.destroy({ where: { id: old.map((d) => d.id) }, transaction: t });
}

// Soạn một nháp cho tin khách mới nhất của hội thoại. Không gửi gì cho khách, chỉ ghi nháp vào bảng bot_drafts.
export async function generateDraft(convId: string, opts: { now?: number; provider?: ModelProvider | null; regenerate?: boolean; ask?: boolean } = {}): Promise<DraftResult> {
  const now = opts.now ?? Date.now();
  if (inflight.has(convId)) return { ok: false, reason: "Chatbot đang soạn" };
  inflight.add(convId);
  try {
    await syncBotKey();
    const el = await botEligibility(convId, now, { regenerate: opts.regenerate, ask: opts.ask });
    if (!el.ok) return el;
    const { conv, ch, bot, mode } = el;
    const forAt = conv.lastInboundAt as number;
    const msgs = await convMessages(convId);
    const lastOut = Math.max(0, ...msgs.filter((m) => m.direction === "out").map((m) => m.at));
    const burst = msgs.filter((m) => m.direction === "in" && m.at > lastOut);
    const base = { botId: bot.id, conversationId: convId, channelId: ch.id, forInboundAt: forAt, shadow: mode === "shadow" && !opts.ask, ...(opts.ask ? { asked: true } : {}), at: now };
    const make = (p: Partial<BotDraftT> & Pick<BotDraftT, "kind" | "status">): BotDraftT => ({ id: `bd-${now.toString(36)}${Math.random().toString(36).slice(2, 7)}`, text: "", ...base, ...p });

    let draft: BotDraftT;
    const why = handoffReason(burst, { textRules: !opts.ask });
    if (why) {
      draft = make({ kind: "handoff", status: "pending", reason: why }); // luật cứng: không gọi mô hình, không tốn tiền
    } else {
      const provider = opts.provider === undefined ? getModelProvider() : opts.provider;
      if (!provider) return { ok: false, reason: "Chưa cấu hình mô hình (thiếu ANTHROPIC_API_KEY)" };
      const model = bot.model;
      const contact = await Contact.findByPk(conv.contactId, { attributes: ["name", "lang"] });
      const r: ModelResult = await provider.complete({ model, system: await buildSystem(bot, ch, contact?.name ?? "", { coach: !!opts.ask, lang: contact?.lang ?? undefined, now }), messages: historyOf(msgs) });
      if (!r.ok && r.kind === "refusal") draft = make({ kind: "handoff", status: "pending", reason: "Mô hình từ chối trả lời, cần người xử lý", model });
      else if (!r.ok) draft = make({ kind: "reply", status: "error", reason: r.error, model });
      else {
        const p = parseReply(r.text);
        if (!p) draft = make({ kind: "reply", status: "error", reason: "Mô hình trả về nội dung rỗng", model, usage: r.usage });
        else if (p.kind === "handoff") draft = make({ kind: "handoff", status: "pending", reason: p.reason, model, usage: r.usage });
        else draft = make({ kind: "reply", status: "pending", text: p.text, note: p.note, ...(p.unsure ? { unsure: p.unsure } : {}), model, usage: r.usage });
      }
    }

    // Ghi nháp, nhưng kiểm lại với dữ liệu mới nhất: trong lúc bot soạn có thể khách nhắn thêm, người đã trả lời, hoặc quản trị tắt bot.
    return await tx(async (t): Promise<DraftResult> => {
      await Conversation.findByPk(convId, { attributes: ["id"], transaction: t, lock: t.LOCK.UPDATE });
      const again = await botEligibility(convId, Date.now(), { regenerate: true, ask: opts.ask }, t);
      if (!again.ok) return again;
      if (again.conv.lastInboundAt !== forAt) return { ok: false, reason: "Khách vừa nhắn thêm, bỏ nháp cũ" };
      await BotDraft.update({ status: "stale", decidedAt: Date.now() }, { where: { conversationId: convId, status: "pending" }, transaction: t });
      await BotDraft.create({
        id: draft.id, botId: draft.botId ?? null, conversationId: convId, channelId: draft.channelId, forInboundAt: draft.forInboundAt, kind: draft.kind, text: draft.text,
        note: draft.note ?? null, unsure: draft.unsure ?? null, reason: draft.reason ?? null, status: draft.status, asked: draft.asked ?? null, shadow: draft.shadow,
        model: draft.model ?? null, usage: draft.usage ?? null, at: draft.at, decidedAt: null, decidedBy: null,
      }, { transaction: t });
      await prune(t);
      return { ok: true, draft };
    });
  } finally {
    inflight.delete(convId);
  }
}

// ---------- Nháp hiện cho nhân viên ----------
// Nháp đang chờ duyệt của hội thoại, nếu còn đúng: chatbot ở chế độ "draft" (hoặc nhân viên tự xin), chưa có tin khách mới hơn, chưa có người trả lời.
export async function livePendingDraft(convId: string, t?: Transaction): Promise<BotDraftT | null> {
  const conv = await Conversation.findByPk(convId, { attributes: ["lastInboundAt"], transaction: t });
  if (!conv || (await botGlobal(t)).paused) return null;
  const row = await BotDraft.findOne({ where: { conversationId: convId, status: "pending", shadow: false }, order: [["at", "DESC"], ["id", "DESC"]], transaction: t });
  if (!row || row.forInboundAt !== conv.lastInboundAt) return null;
  if (!row.asked) { // gợi ý do nhân viên xin thì hiện bất kể chế độ
    const bot = row.botId ? await Bot.findByPk(row.botId, { transaction: t }) : null;
    if (!bot || toBotCfg(bot).mode !== "draft") return null;
  }
  return (await lastOutAt(convId, t)) >= row.forInboundAt ? null : toDraft(row);
}

// Nháp âm thầm (chế độ shadow) mới nhất cho tin khách cuối: chỉ để xem, không gửi được. Còn hiện sau khi người đã trả lời để so sánh.
export async function shadowDraft(convId: string, t?: Transaction): Promise<BotDraftT | null> {
  const conv = await Conversation.findByPk(convId, { attributes: ["lastInboundAt"], transaction: t });
  if (!conv) return null;
  const row = await BotDraft.findOne({ where: { conversationId: convId, shadow: true, status: { [Op.notIn]: ["error", "stale"] } }, order: [["at", "DESC"], ["id", "DESC"]], transaction: t });
  return row && row.forInboundAt === conv.lastInboundAt ? toDraft(row) : null;
}

// ---------- Thống kê ----------
export async function botStats(now = Date.now(), botId?: string) {
  const [r] = await sequelize().query<Record<string, number>>(`
    SELECT
      (COUNT(*) FILTER (WHERE at > :since))::int AS last24h,
      (COUNT(*) FILTER (WHERE status = 'auto'))::int AS auto,
      (COUNT(*) FILTER (WHERE status = 'used' AND kind = 'reply' AND NOT shadow))::int AS used,
      (COUNT(*) FILTER (WHERE status = 'edited' AND kind = 'reply' AND NOT shadow))::int AS edited,
      (COUNT(*) FILTER (WHERE status = 'discarded' AND kind = 'reply' AND NOT shadow))::int AS discarded,
      (COUNT(*) FILTER (WHERE status = 'pending' AND kind = 'reply' AND NOT shadow))::int AS pending,
      (COUNT(*) FILTER (WHERE status = 'stale' AND kind = 'reply' AND NOT shadow))::int AS stale,
      (COUNT(*) FILTER (WHERE kind = 'handoff'))::int AS handoff,
      (COUNT(*) FILTER (WHERE shadow AND kind = 'reply' AND status <> 'error'))::int AS shadow,
      (COUNT(*) FILTER (WHERE status = 'error'))::int AS errors,
      COALESCE(SUM((usage->>'input')::bigint), 0)::bigint AS "tokensIn",
      COALESCE(SUM((usage->>'output')::bigint), 0)::bigint AS "tokensOut"
    FROM bot_drafts ${botId ? "WHERE bot_id = :botId" : ""}`, { type: QueryTypes.SELECT, replacements: { since: now - DAY, botId } });
  return {
    last24h: r.last24h, auto: r.auto, used: r.used, edited: r.edited, discarded: r.discarded, pending: r.pending, stale: r.stale,
    handoff: r.handoff, shadow: r.shadow, errors: r.errors, tokensIn: Number(r.tokensIn), tokensOut: Number(r.tokensOut),
  };
}

// ---------- Lịch sử của một chatbot ----------
// Các nháp và tin chatbot đã soạn gần đây (mới nhất trước), để quản trị xem chatbot đã nói gì và nhân viên xử lý ra sao. Chỉ đọc.
export interface HistoryRow {
  id: string; at: number; status: DraftStatus; kind: BotDraftT["kind"]; shadow: boolean; asked: boolean;
  text: string; reason?: string; conversationId: string; contact: string; channel: string;
}
export const HISTORY_LIMIT = 40;
const SNIPPET = 220;

export async function botHistory(botId: string, limit = HISTORY_LIMIT): Promise<HistoryRow[]> {
  const rows = await sequelize().query<{ id: string; at: number; status: DraftStatus; kind: "reply" | "handoff"; shadow: boolean; asked: boolean | null; text: string; reason: string | null; cid: string; contact: string | null; channel: string | null }>(`
    SELECT d.id, d.at, d.status, d.kind, d.shadow, d.asked, d.text, d.reason, d.conversation_id AS cid, ct.name AS contact, ch.name AS channel
    FROM bot_drafts d
    LEFT JOIN conversations c ON c.id = d.conversation_id
    LEFT JOIN contacts ct ON ct.id = c.contact_id
    LEFT JOIN channels ch ON ch.id = d.channel_id
    WHERE d.bot_id = :botId ORDER BY d.at DESC, d.id DESC LIMIT :limit`,
    { type: QueryTypes.SELECT, replacements: { botId, limit: Math.max(1, Math.min(limit, 200)) } });
  return rows.map((d) => ({
    id: d.id, at: d.at, status: d.status, kind: d.kind, shadow: !!d.shadow, asked: !!d.asked,
    text: (d.text ?? "").slice(0, SNIPPET), ...(d.reason ? { reason: d.reason.slice(0, SNIPPET) } : {}),
    conversationId: d.cid, contact: d.contact || "Khách", channel: d.channel ?? "(kênh đã gỡ)",
  }));
}
