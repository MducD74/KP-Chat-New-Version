// Trạng thái chatbot của hội thoại (chuyển từ botqueue.ts của 2.0 needHumanMap và botassign.ts của 2.0 botHandlers):
// - "cần người": bản nháp mới nhất của bot là chuyển người mà chưa ai xử lý sau đó
// - chatbot nào đang phụ trách và đang làm gì (gợi ý nháp hay tạm dừng)
// Ràng buộc dự án: chatbot không tự gửi (chế độ auto luôn đọc thành draft) nên không còn nhánh "đang tự trả lời".
import { Op, QueryTypes, type Transaction } from "sequelize";
import { chooseBot, NEW_CUSTOMER_DAYS, type BotType } from "../lib/chatbot";
import type { BotState as BotFilterState } from "@kp/shared/botfilter";
import { sequelize } from "../config/database";
import { Bot, Setting } from "../models";
import { toBotCfg } from "./mappers";

export const NEED_HUMAN_WAIT_MIN = 15; // quá bấy nhiêu phút chưa ai xử lý thì tô đỏ và hiện ở cảnh báo Tổng quan
const DAY = 24 * 3600_000;

export interface NeedHuman { reason: string; since: number; overdue: boolean; auto: boolean }
export type BotHandling = { id: string; name: string; mode: "auto" | "draft"; withStaff: boolean; state: "handling" | "suggesting" | "paused" };

// Cài đặt chung của chatbot (tạm dừng toàn bộ, hạn mức ngày)
export async function botGlobal(t?: Transaction): Promise<{ paused?: boolean; dailyCap?: number }> {
  return ((await Setting.findByPk("bot", { transaction: t }))?.value as { paused?: boolean; dailyCap?: number }) ?? {};
}

// Hội thoại cần người: tính bằng một truy vấn (nháp mới nhất mỗi hội thoại, không tính nháp đã bị bỏ).
export async function needHumanMap(now: number, t?: Transaction): Promise<Map<string, NeedHuman>> {
  const rows = await sequelize().query<{ cid: string; at: number; status: string; reason: string | null; bot_ctl: { off?: boolean; at: number; resumeAt?: number } | null; assignee_uid: string | null; auto_assigned: boolean | null; assigned_at: number | null; replied: boolean }>(`
    SELECT d.conversation_id AS cid, d.at, d.status, d.reason, c.bot_ctl, c.assignee_uid, c.auto_assigned, c.assigned_at,
      EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id = d.conversation_id AND m.direction = 'out'
              AND m.internal IS NOT TRUE AND m.bot IS NOT TRUE AND m.at >= d.at) AS replied
    FROM (SELECT DISTINCT ON (conversation_id) conversation_id, at, status, kind, reason FROM bot_drafts
          WHERE status NOT IN ('stale', 'error', 'discarded') ORDER BY conversation_id, at DESC) d
    JOIN conversations c ON c.id = d.conversation_id
    WHERE c.status <> 'resolved' AND d.kind = 'handoff' AND d.status IN ('handed', 'pending')`, { type: QueryTypes.SELECT, transaction: t });
  const out = new Map<string, NeedHuman>();
  for (const r of rows) {
    if (r.bot_ctl?.off && r.bot_ctl.at >= r.at) continue; // nhân viên đã tiếp quản
    if ((r.bot_ctl?.resumeAt ?? 0) >= r.at) continue; // đã giao lại cho chatbot sau lúc chuyển
    if (r.assignee_uid && !r.auto_assigned && (r.assigned_at ?? 0) >= r.at) continue; // có người bấm Nhận hoặc được giao tay sau lúc chuyển
    if (r.replied) continue; // người đã trả lời
    out.set(r.cid, { reason: (r.reason ?? "").trim() || "Chatbot đề nghị người xử lý", since: r.at, overdue: now - r.at >= NEED_HUMAN_WAIT_MIN * 60_000, auto: r.status === "handed" });
  }
  return out;
}

export interface ConvForBot { id: string; channelId: string; status: string; assigneeUid: string | null; autoAssigned: boolean | null; botCtl: { off?: boolean } | null; botSel: { botId?: string; none?: boolean; withStaff?: boolean } | null; stage: string | null }

// Chatbot của từng hội thoại (chỉ những hội thoại truyền vào) và việc nó đang làm.
export async function botHandlers(convs: ConvForBot[], offChannels: Set<string>, now: number, t?: Transaction): Promise<Map<string, BotHandling>> {
  const out = new Map<string, BotHandling>();
  const bots = (await Bot.findAll({ order: [["at", "ASC"]], transaction: t })).map(toBotCfg);
  if (!bots.length || !convs.length) return out;
  const paused = !!(await botGlobal(t)).paused;
  const ids = convs.map((c) => c.id);
  const firsts = await sequelize().query<{ cid: string; first: number }>(
    `SELECT conversation_id AS cid, MIN(at) AS first FROM messages WHERE conversation_id IN (:ids) GROUP BY conversation_id`,
    { type: QueryTypes.SELECT, replacements: { ids }, transaction: t },
  );
  const first = new Map(firsts.map((r) => [r.cid, Number(r.first)]));
  for (const c of convs) {
    if (offChannels.has(c.channelId) || c.status === "resolved") continue;
    const f = first.get(c.id);
    const type: BotType = f == null || now - f <= NEW_CUSTOMER_DAYS * DAY ? "new" : "care";
    const bot = chooseBot(bots.filter((b) => b.channelIds.includes(c.channelId)), c.botSel ?? undefined, type, {}, c.stage ?? undefined);
    if (!bot || (bot.mode !== "auto" && bot.mode !== "draft")) continue;
    const stop = paused || !!c.botCtl?.off;
    out.set(c.id, { id: bot.id, name: bot.name, mode: bot.mode, withStaff: !!(c.assigneeUid && !c.autoAssigned && c.botSel?.withStaff), state: stop ? "paused" : bot.mode === "draft" ? "suggesting" : "handling" });
  }
  return out;
}

export const botStateOf = (convId: string, need: Map<string, NeedHuman>, bots: Map<string, BotHandling>): BotFilterState =>
  need.has(convId) ? "need" : bots.get(convId)?.state ?? "none";

export { Op };
