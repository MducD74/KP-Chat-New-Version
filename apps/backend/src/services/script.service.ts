// Thư viện kịch bản của chatbot (chuyển từ botscripts.ts của 2.0 sang bảng bot_scripts): "Kịch bản chốt sale" (khách mới) và
// "Chăm sóc khách hàng" (khách cũ). Kho mẫu (bot_id trống) để quản trị xem, sửa, thêm; kịch bản RIÊNG của một chatbot (bot_id) được
// đưa vào lời nhắc của chatbot đó. File này không có đường gửi tin.
import { Op, type Transaction } from "sequelize";
import { SCRIPT_LIMITS, seedScripts, type Script, type ScriptInput, type ScriptLib } from "../lib/botscripts";
import { Bot, BotScript, Setting } from "../models";
import { compact, tx } from "../utils/db";

export { SCRIPT_LIBS, SCRIPT_LIMITS, scriptsPrompt } from "../lib/botscripts";
type Res<T = object> = ({ ok: true } & T) | { ok: false; error: string };
const SEEDED = "botScriptsSeeded"; // đã nạp kịch bản mẫu một lần (xóa hết sau đó cũng không nạp lại)

export const toScript = (s: BotScript): Script => compact({
  id: s.id, lib: s.lib, title: s.title, when: s.when, body: s.body, at: s.at, seed: s.seed, botId: s.botId, from: s.from,
}) as unknown as Script;
const mapRow = toScript;

const ORDER: [string, string][] = [["order", "ASC"], ["at", "ASC"]];

// Kho mẫu (không tính kịch bản riêng của chatbot)
export async function scriptList(lib?: ScriptLib, t?: Transaction): Promise<Script[]> {
  return (await BotScript.findAll({ where: { botId: null, ...(lib ? { lib } : {}) }, order: ORDER, transaction: t })).map(mapRow);
}
// Cả kho mẫu và kịch bản riêng của các chatbot (trang Chatbot hiện tất cả)
export async function allScripts(): Promise<Script[]> {
  return (await BotScript.findAll({ order: ORDER })).map(mapRow);
}
export async function botScripts(botId: string, t?: Transaction): Promise<Script[]> {
  return (await BotScript.findAll({ where: { botId }, order: ORDER, transaction: t })).map(mapRow);
}

// Nạp kịch bản mẫu một lần: chỉ khi thư viện chưa từng được tạo (chưa nạp lần nào và chưa có kịch bản nào)
export async function ensureScripts(now = Date.now()): Promise<void> {
  if (await Setting.findByPk(SEEDED)) return;
  await tx(async (t) => {
    const [, created] = await Setting.findOrCreate({ where: { key: SEEDED }, defaults: { key: SEEDED, value: true }, transaction: t });
    if (!created || (await BotScript.count({ transaction: t }))) return;
    await BotScript.bulkCreate(seedScripts(now).map((s, i) => ({ id: s.id, lib: s.lib, title: s.title, when: s.when, body: s.body, at: s.at, seed: s.seed ?? null, botId: null, from: null, order: i + 1 })), { transaction: t, ignoreDuplicates: true });
  });
}

// Tạo hoặc sửa một kịch bản (có id thì sửa; không đổi được thư viện hay chatbot của kịch bản đã có).
export async function saveScript(input: ScriptInput, now = Date.now()): Promise<Res<{ script: Script }>> {
  return tx(async (t): Promise<Res<{ script: Script }>> => {
    const oldRow = typeof input.id === "string" && input.id ? await BotScript.findByPk(input.id, { transaction: t, lock: t.LOCK.UPDATE }) : null;
    if (input.id && !oldRow) return { ok: false, error: "Không thấy kịch bản" };
    const old = oldRow ? mapRow(oldRow) : undefined;
    const lib = old?.lib ?? input.lib;
    if (lib !== "sale" && lib !== "care") return { ok: false, error: "Thư viện kịch bản không hợp lệ" };
    const title = String(input.title ?? "").trim();
    if (!title || title.length > SCRIPT_LIMITS.title) return { ok: false, error: `Tên kịch bản từ 1 đến ${SCRIPT_LIMITS.title} ký tự` };
    const when = String(input.when ?? "").trim();
    if (when.length > SCRIPT_LIMITS.when) return { ok: false, error: `Tình huống tối đa ${SCRIPT_LIMITS.when} ký tự` };
    const body = String(input.body ?? "").trim();
    if (!body || body.length > SCRIPT_LIMITS.body) return { ok: false, error: `Nội dung kịch bản từ 1 đến ${SCRIPT_LIMITS.body} ký tự` };
    const botId = old ? old.botId : typeof input.botId === "string" && input.botId ? input.botId : undefined;
    if (botId && !(await Bot.findByPk(botId, { attributes: ["id"], transaction: t }))) return { ok: false, error: "Không thấy chatbot" };
    const scope = (await BotScript.findAll({ where: { botId: botId ?? null }, transaction: t })).map(mapRow);
    if (!old && botId && scope.length >= SCRIPT_LIMITS.perBot) return { ok: false, error: `Mỗi chatbot có tối đa ${SCRIPT_LIMITS.perBot} kịch bản riêng` };
    if (!old && !botId && scope.length >= SCRIPT_LIMITS.count) return { ok: false, error: `Tối đa ${SCRIPT_LIMITS.count} kịch bản` };
    if (scope.some((s) => s.id !== old?.id && s.lib === lib && s.title.toLowerCase() === title.toLowerCase())) return { ok: false, error: botId ? "Chatbot này đã có kịch bản trùng tên" : "Thư viện này đã có kịch bản trùng tên" };
    const from = old ? old.from : botId && typeof input.from === "string" && (await BotScript.findOne({ where: { id: input.from, botId: null }, transaction: t })) ? input.from : undefined;
    const order = oldRow ? oldRow.order : (((await BotScript.max("order", { transaction: t })) as number | null) ?? 0) + 1;
    const script: Script = {
      id: old?.id ?? `scr-${now.toString(36)}${Math.random().toString(36).slice(2, 6)}`, lib, title, when, body,
      at: old && old.title === title && old.when === when && old.body === body ? old.at : now,
      ...(old?.seed ? { seed: old.seed } : {}), ...(botId ? { botId } : {}), ...(from ? { from } : {}),
    };
    await BotScript.upsert({ id: script.id, lib, title, when, body, at: script.at, seed: script.seed ?? null, botId: botId ?? null, from: from ?? null, order }, { transaction: t });
    return { ok: true, script };
  });
}

export async function deleteScript(id: string): Promise<Res> {
  return (await BotScript.destroy({ where: { id } })) > 0 ? { ok: true } : { ok: false, error: "Không thấy kịch bản" };
}

// Xóa kịch bản riêng của chatbot (đi theo chatbot khi chatbot bị xóa)
export const deleteBotScripts = (botId: string, t?: Transaction) => BotScript.destroy({ where: { botId: { [Op.eq]: botId } }, transaction: t });
