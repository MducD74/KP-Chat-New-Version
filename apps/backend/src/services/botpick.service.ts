// Chatbot nào phụ trách một hội thoại (chuyển từ pickBot/audienceOf của chatbot.ts của 2.0). Luật chọn (chooseBot) giữ nguyên.
import { Op, type Transaction } from "sequelize";
import { NEW_CUSTOMER_DAYS, chooseBot, type BotCfg, type BotType } from "../lib/chatbot";
import { Bot, Conversation, Message } from "../models";
import { toBotCfg } from "./mappers";

const DAY = 24 * 3600_000;

// Chatbot gắn với một kênh, theo thứ tự tạo
export async function botsOfChannel(channelId: string, t?: Transaction): Promise<BotCfg[]> {
  const rows = await Bot.findAll({ where: { channelIds: { [Op.contains]: [channelId] } }, order: [["at", "ASC"]], transaction: t });
  return rows.map(toBotCfg);
}

// Khách mới hay khách cũ: theo tin đầu tiên (không tính ghi chú nội bộ) của hội thoại
export async function audienceOf(convId: string, now: number, t?: Transaction): Promise<BotType> {
  const first = await Message.min("at", { where: { conversationId: convId, internal: { [Op.not]: true } }, transaction: t }) as number | null;
  return first == null || now - first <= NEW_CUSTOMER_DAYS * DAY ? "new" : "care";
}

export async function pickBot(convId: string, now: number, opts: { any?: boolean } = {}, t?: Transaction): Promise<BotCfg | null> {
  const conv = await Conversation.findByPk(convId, { attributes: ["channelId", "botSel", "stage"], transaction: t });
  if (!conv) return null;
  return chooseBot(await botsOfChannel(conv.channelId, t), conv.botSel ?? undefined, await audienceOf(convId, now, t), opts, conv.stage ?? undefined);
}
