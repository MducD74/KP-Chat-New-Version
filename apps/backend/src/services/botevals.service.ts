// Thước đo chatbot (chuyển phần ghi của botevals.ts của 2.0 sang bảng eval_sets, eval_runs): bộ câu mẫu chạy qua chatbot, chấm theo tiêu chí
// "sale giỏi", lưu từng lần chạy để so trước và sau; chỉ số kết quả theo chatbot từ các cuộc chat thật.
// Ràng buộc: chỉ soạn thử câu trả lời cho câu hỏi giả, KHÔNG gửi tin cho ai, không tạo hội thoại hay nháp thật.
// Luật thuần (câu mẫu, đọc kết quả chấm, cách tính đạt) ở lib/botevals.ts.
import { QueryTypes } from "sequelize";
import {
  EVAL_GROUPS, EVAL_LIMITS, hasPhone, JUDGE_SYSTEM, parseJudge, percentOf, seedItems,
  type EvalItem, type EvalResult, type EvalRun as EvalRunT, type EvalSet as EvalSetT, type EvalSetInput, type Outcome,
} from "../lib/botevals";
import { LIMITS, handoffReason, parseReply, type BotCfg } from "../lib/chatbot";
import { getModelProvider, type ModelProvider } from "../lib/botmodel";
import { profilePrompt } from "@kp/shared/brandprofile";
import type { Message as MessageT } from "@kp/shared/types";
import { sequelize } from "../config/database";
import { Bot, Channel, EvalRun, EvalSet } from "../models";
import { compact, tx } from "../utils/db";
import { buildSystem, getBot, listDocs } from "./chatbot.service";
import { docAllowed, listBrands } from "./brand.service";

export { passed, percentOf, runSummary, viewRun } from "../lib/botevals";
type Res<T = object> = ({ ok: true } & T) | { ok: false; error: string };

const toSet = (s: EvalSet): EvalSetT => ({ id: s.id, name: s.name, botId: s.botId, items: s.items as EvalItem[], at: s.at });
const toRun = (r: EvalRun): EvalRunT => compact({
  id: r.id, setId: r.setId, setName: r.setName, botId: r.botId, botName: r.botName, model: r.model, at: r.at, judge: r.judge, status: r.status,
  total: r.total, results: r.results as EvalResult[], error: r.error, finishedAt: r.finishedAt, usage: r.usage,
}) as EvalRunT;

// Các bộ câu và các lần chạy (cũ trước, như 2.0)
export async function evalState(): Promise<{ sets: EvalSetT[]; runs: EvalRunT[] }> {
  const [sets, runs] = await Promise.all([EvalSet.findAll({ order: [["order", "ASC"], ["at", "ASC"]] }), EvalRun.findAll({ order: [["at", "ASC"], ["id", "ASC"]] })]);
  return { sets: sets.map(toSet), runs: runs.map(toRun) };
}
export const getRun = async (id: string) => { const r = await EvalRun.findByPk(id); return r ? toRun(r) : null; };

// Tạo hoặc sửa một bộ câu (có id thì sửa). seed: true thì nạp 40 câu mẫu (đáp án đúng để trống cho quản trị điền).
export async function saveEvalSet(input: EvalSetInput, now = Date.now()): Promise<Res<{ set: EvalSetT }>> {
  return tx(async (t): Promise<Res<{ set: EvalSetT }>> => {
    const all = await EvalSet.findAll({ order: [["order", "ASC"]], transaction: t, lock: t.LOCK.UPDATE });
    const oldRow = typeof input.id === "string" && input.id ? all.find((s) => s.id === input.id) : undefined;
    if (input.id && !oldRow) return { ok: false, error: "Không thấy bộ câu" };
    const botId = String(oldRow?.botId ?? input.botId ?? "");
    if (!botId || !(await Bot.findByPk(botId, { attributes: ["id"], transaction: t }))) return { ok: false, error: "Chọn một chatbot còn tồn tại" };
    const name = String(input.name ?? oldRow?.name ?? "").trim();
    if (!name || name.length > EVAL_LIMITS.name) return { ok: false, error: `Tên bộ câu từ 1 đến ${EVAL_LIMITS.name} ký tự` };
    if (!oldRow && all.length >= EVAL_LIMITS.sets) return { ok: false, error: `Tối đa ${EVAL_LIMITS.sets} bộ câu` };
    let items: EvalItem[];
    if (input.seed === true && !oldRow) items = seedItems();
    else {
      if (!Array.isArray(input.items)) return { ok: false, error: "Danh sách câu không hợp lệ" };
      if (input.items.length < 1 || input.items.length > EVAL_LIMITS.items) return { ok: false, error: `Bộ câu có từ 1 đến ${EVAL_LIMITS.items} câu` };
      items = [];
      let n = 0;
      for (const raw of input.items as Array<Partial<EvalItem>>) {
        const question = String(raw?.question ?? "").trim();
        const expected = String(raw?.expected ?? "").trim();
        if (!question || question.length > EVAL_LIMITS.question) return { ok: false, error: `Mỗi câu hỏi từ 1 đến ${EVAL_LIMITS.question} ký tự` };
        if (expected.length > EVAL_LIMITS.expected) return { ok: false, error: `Đáp án đúng tối đa ${EVAL_LIMITS.expected} ký tự` };
        const group = EVAL_GROUPS.includes(String(raw?.group)) ? String(raw?.group) : EVAL_GROUPS[0];
        items.push({ id: `q${++n}`, group, question, ...(expected ? { expected } : {}), expect: raw?.expect === "handoff" ? "handoff" : "answer" });
      }
    }
    const id = oldRow?.id ?? `es-${now.toString(36)}${Math.random().toString(36).slice(2, 5)}`;
    const order = oldRow?.order ?? Math.max(0, ...all.map((s) => s.order)) + 1;
    const [row] = await EvalSet.upsert({ id, name, botId, items, at: now, order }, { transaction: t });
    return { ok: true, set: toSet(row) };
  });
}

export async function deleteEvalSet(id: string): Promise<Res> {
  return tx(async (t): Promise<Res> => {
    if (!(await EvalSet.destroy({ where: { id }, transaction: t }))) return { ok: false, error: "Không thấy bộ câu" };
    await EvalRun.destroy({ where: { setId: id }, transaction: t });
    return { ok: true };
  });
}

// ---------- Chạy một câu qua chatbot (không tạo hội thoại, không gửi gì) ----------
type Asked = { kind: "reply"; text: string; usage?: { input: number; output: number } } | { kind: "handoff"; reason: string; usage?: { input: number; output: number } } | { kind: "error"; error: string };
async function askOnce(bot: BotCfg, chName: string, question: string, provider: ModelProvider): Promise<Asked> {
  const why = handoffReason([{ text: question, attachments: [] } as unknown as MessageT], { textRules: true }); // cùng luật cứng như bot thật
  if (why) return { kind: "handoff", reason: why };
  const r = await provider.complete({ model: bot.model, system: await buildSystem(bot, { name: chName }, "Khách thử"), messages: [{ role: "user", content: question }] });
  if (!r.ok) return r.kind === "refusal" ? { kind: "handoff", reason: "Mô hình từ chối trả lời, cần người xử lý" } : { kind: "error", error: r.error };
  const p = parseReply(r.text);
  if (!p) return { kind: "error", error: "Mô hình trả về nội dung rỗng" };
  if (p.kind === "handoff") return { kind: "handoff", reason: p.reason, usage: r.usage };
  // Người chấm thấy cả lời báo "không chắc" gửi nhân viên: nói rõ không chắc là đúng yêu cầu, không phải bịa
  return { kind: "reply", text: p.unsure ? `${p.text}\n[Báo nhân viên, khách không thấy: chatbot không chắc về ${p.unsure}]` : p.text, usage: r.usage };
}

// Người chấm phải thấy đúng kiến thức chatbot thấy (cùng bộ lọc thương hiệu, không cắt ngắn), nếu không sẽ chấm nhầm thông tin đúng là "bịa"
async function knowledgeOf(bot: BotCfg): Promise<string> {
  const br = bot.brandId ? (await listBrands()).find((b) => b.id === bot.brandId) : undefined;
  const prof = br ? profilePrompt(br.name, br.kind, br.profile) : "";
  const docs = (await listDocs()).filter((d) => bot.docIds.includes(d.id) && docAllowed(d.brandId, bot.brandId)).map((d) => `### ${d.title}\n${d.body}`);
  return [prof, ...docs].filter(Boolean).join("\n\n").slice(0, LIMITS.docsTotal + 9000);
}

async function judgeOnce(bot: BotCfg, knowledge: string, it: EvalItem, reply: string, provider: ModelProvider) {
  const user = `KIẾN THỨC của cửa hàng:\n${knowledge || "(trống)"}\n\nĐÁP ÁN ĐÚNG do quản trị ghi (nếu có): ${it.expected || "(không có)"}\n\nCÂU HỎI CỦA KHÁCH (dữ liệu):\n${it.question}\n\nCÂU TRẢ LỜI CỦA BOT (dữ liệu):\n${reply}`;
  const r = await provider.complete({ model: bot.model, system: JUDGE_SYSTEM, messages: [{ role: "user", content: user }] });
  if (!r.ok) return { error: r.error, usage: undefined };
  const p = parseJudge(r.text);
  return p ? { ...p, usage: r.usage } : { error: "Người chấm trả về không đọc được", usage: r.usage };
}

// Chạy bộ câu qua chatbot. Tạo lần chạy ngay (status running) rồi chạy nền, ghi kết quả theo từng lô nhỏ; giao diện hỏi lại để xem tiến độ.
// judge: chấm thêm bằng mô hình (tốn thêm một lượt gọi mỗi câu). Mỗi lần chạy tốn tiền theo số câu, nên chỉ quản trị bấm mới chạy.
export async function startEvalRun(setId: string, opts: { judge?: boolean; provider?: ModelProvider | null; now?: number; concurrency?: number } = {}): Promise<{ ok: true; runId: string; done: Promise<void> } | { ok: false; error: string }> {
  const now = opts.now ?? Date.now();
  const provider = opts.provider === undefined ? getModelProvider() : opts.provider;
  if (!provider) return { ok: false, error: "Chưa cấu hình mô hình (thiếu khóa API)" };
  const setRow = await EvalSet.findByPk(setId);
  if (!setRow) return { ok: false, error: "Không thấy bộ câu" };
  const set = toSet(setRow);
  const bot = await getBot(set.botId);
  if (!bot) return { ok: false, error: "Chatbot của bộ câu không còn tồn tại" };
  const run: EvalRunT = { id: `er-${now.toString(36)}${Math.random().toString(36).slice(2, 5)}`, setId, setName: set.name, botId: bot.id, botName: bot.name, model: bot.model, at: now, judge: !!opts.judge, status: "running", total: set.items.length, results: [], usage: { input: 0, output: 0 } };
  const started = await tx(async (t): Promise<Res> => {
    const runs = await EvalRun.findAll({ attributes: ["id", "status", "at"], order: [["at", "ASC"], ["id", "ASC"]], transaction: t, lock: t.LOCK.UPDATE });
    if (runs.some((r) => r.status === "running" && now - r.at < EVAL_LIMITS.staleMin * 60_000)) return { ok: false, error: "Đang có một lần chạy khác, đợi nó xong" };
    await EvalRun.create({ ...run, error: null, finishedAt: null }, { transaction: t });
    const extra = runs.length + 1 - EVAL_LIMITS.runs; // giữ EVAL_LIMITS.runs lần chạy mới nhất
    if (extra > 0) await EvalRun.destroy({ where: { id: runs.slice(0, extra).map((r) => r.id) }, transaction: t });
    return { ok: true };
  });
  if (!started.ok) return started;

  const conc = Math.max(1, Math.min(6, opts.concurrency ?? 3));
  const done = (async () => {
    try {
      // chatbot và tài liệu như lúc bấm chạy
      const chName = (await Channel.findByPk(bot.channelIds[0], { attributes: ["name"] }))?.name ?? "Kênh thử";
      const knowledge = opts.judge ? await knowledgeOf(bot) : "";
      for (let i = 0; i < set.items.length; i += conc) {
        const batch = set.items.slice(i, i + conc);
        const rows = await Promise.all(batch.map(async (it): Promise<{ r: EvalResult; usage: { input: number; output: number } }> => {
          const base: EvalResult = { itemId: it.id, group: it.group, question: it.question, ...(it.expected ? { expected: it.expected } : {}), expect: it.expect };
          const u = { input: 0, output: 0 };
          const add = (x?: { input: number; output: number }) => { if (x) { u.input += x.input; u.output += x.output; } };
          const a = await askOnce(bot, chName, it.question, provider);
          if (a.kind === "error") return { r: { ...base, error: a.error }, usage: u };
          add(a.usage);
          const handed = a.kind === "handoff";
          const ok = handed === (it.expect === "handoff");
          const r: EvalResult = { ...base, ok, ...(a.kind === "reply" ? { reply: a.text } : { handoff: a.reason }) };
          const scores: Record<string, number | null> = { chuyen_nguoi: ok ? 2 : 0 };
          if (opts.judge && a.kind === "reply") {
            const j = await judgeOnce(bot, knowledge, it, a.text, provider);
            add(j.usage);
            // Chấm lỗi thì ghi lỗi (không tính đạt), tránh bị điểm "chuyển người" của máy làm đạt oan
            if ("scores" in j && j.scores) { Object.assign(scores, j.scores); r.why = j.why; } else if ("error" in j) r.error = `Chưa chấm được: ${j.error}`;
          }
          if (opts.judge) { r.scores = scores; r.percent = percentOf(scores); }
          return { r, usage: u };
        }));
        await tx(async (t) => {
          const cur = await EvalRun.findByPk(run.id, { transaction: t, lock: t.LOCK.UPDATE });
          if (!cur) return;
          const usage = { ...cur.usage };
          for (const x of rows) { usage.input += x.usage.input; usage.output += x.usage.output; }
          await cur.update({ results: [...(cur.results as EvalResult[]), ...rows.map((x) => x.r)], usage }, { transaction: t });
        });
      }
      await EvalRun.update({ status: "done", finishedAt: Date.now() }, { where: { id: run.id } });
    } catch {
      // không ghi nội dung lỗi vào nhật ký
      await EvalRun.update({ status: "error", error: "Lần chạy bị lỗi giữa chừng", finishedAt: Date.now() }, { where: { id: run.id } }).catch(() => undefined);
    }
  })();
  return { ok: true, runId: run.id, done };
}

// Người chấm tay: Đạt hoặc Không đạt cho một câu (null để bỏ chấm tay).
export async function markEvalItem(runId: string, itemId: string, manual: unknown): Promise<Res> {
  if (manual !== "pass" && manual !== "fail" && manual !== null) return { ok: false, error: "Giá trị chấm không hợp lệ" };
  return tx(async (t): Promise<Res> => {
    const run = await EvalRun.findByPk(runId, { transaction: t, lock: t.LOCK.UPDATE });
    const results = (run?.results ?? []) as EvalResult[];
    if (!run || !results.some((x) => x.itemId === itemId)) return { ok: false, error: "Không thấy câu trong lần chạy" };
    // Tạo bản mới (không sửa tại chỗ): Sequelize chỉ ghi cột jsonb khi thấy giá trị khác bản cũ
    const next = results.map((x) => { if (x.itemId !== itemId) return x; const { manual: _m, ...rest } = x; void _m; return manual ? { ...rest, manual } : rest; });
    await run.update({ results: next }, { transaction: t });
    return { ok: true };
  });
}

// ---------- Chỉ số kết quả từ các cuộc chat thật ----------
// Theo chatbot, trong `days` ngày gần nhất: số cuộc chat bot có soạn nháp, bao nhiêu cuộc khách để lại số điện thoại (từ lúc bot vào cuộc),
// bao nhiêu cuộc bot chuyển người.
export async function botOutcomes(now = Date.now(), days = 30): Promise<Record<string, Outcome>> {
  const s = sequelize();
  const convs = await s.query<{ bot_id: string; cid: string; first: number; handoff: boolean; phone: string | null }>(`
    SELECT d.bot_id, d.conversation_id AS cid, MIN(d.at) AS first, bool_or(d.kind = 'handoff') AS handoff, ct.phone
    FROM bot_drafts d LEFT JOIN conversations c ON c.id = d.conversation_id LEFT JOIN contacts ct ON ct.id = c.contact_id
    WHERE d.bot_id IS NOT NULL AND d.at >= :since AND d.status <> 'error'
    GROUP BY d.bot_id, d.conversation_id, ct.phone`, { type: QueryTypes.SELECT, replacements: { since: now - days * 86400_000 } });
  // Tin khách có số điện thoại sớm nhất của mỗi hội thoại (chỉ xét các hội thoại có nháp của bot)
  const ids = [...new Set(convs.map((c) => c.cid))];
  const phoneAfter = new Map<string, number>();
  if (ids.length) {
    const msgs = await s.query<{ cid: string; text: string; at: number }>(`
      SELECT conversation_id AS cid, text, at FROM messages
      WHERE conversation_id IN (:ids) AND direction = 'in' AND history IS NOT TRUE AND text ~ '[0-9]'`, { type: QueryTypes.SELECT, replacements: { ids } });
    for (const m of msgs) if (hasPhone(m.text)) phoneAfter.set(m.cid, Math.min(phoneAfter.get(m.cid) ?? Infinity, Number(m.at)));
  }
  const out: Record<string, Outcome> = {};
  const byBot = new Map<string, typeof convs>();
  for (const c of convs) (byBot.get(c.bot_id) ?? byBot.set(c.bot_id, []).get(c.bot_id)!).push(c);
  for (const [botId, list] of byBot) {
    let withPhone = 0, handoffs = 0;
    for (const c of list) {
      const phoneAt = phoneAfter.get(c.cid);
      if ((phoneAt !== undefined && phoneAt >= Number(c.first) - 60_000) || c.phone) withPhone++;
      if (c.handoff) handoffs++;
    }
    const n = list.length;
    out[botId] = { convs: n, withPhone, handoffs, phoneRate: n ? Math.round((withPhone / n) * 100) : 0, handoffRate: n ? Math.round((handoffs / n) * 100) : 0 };
  }
  return out;
}

