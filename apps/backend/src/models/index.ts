// Khai báo mọi model và quan hệ. Gọi một lần khi tạo Sequelize (config/database.ts).
import type { Sequelize } from "sequelize";
import { Channel, ChannelMember } from "./Channel";
import { Session, Staff } from "./Staff";
import { Contact, Conversation, ConversationLog, ConversationRead, ConversationTask, Message } from "./Conversation";
import { AuditLog, ChannelGroup, LibraryFolder, MediaItem, Setting, Template } from "./Content";
import { Bot, BotDraft, BotScript, Brand, EvalRun, EvalSet, KnowledgeDoc } from "./Bot";

export {
  AuditLog, Bot, BotDraft, BotScript, Brand, Channel, ChannelGroup, ChannelMember, Contact, Conversation, ConversationLog,
  ConversationRead, ConversationTask, EvalRun, EvalSet, KnowledgeDoc, LibraryFolder, MediaItem, Message, Session, Setting, Staff, Template,
};

export function initModels(s: Sequelize) {
  for (const m of [Channel, ChannelMember, Staff, Session, Contact, Conversation, ConversationRead, ConversationTask, ConversationLog, Message,
    Template, LibraryFolder, MediaItem, ChannelGroup, Setting, AuditLog, Bot, BotDraft, KnowledgeDoc, BotScript, Brand, EvalSet, EvalRun]) m.initModel(s);

  Channel.hasMany(ChannelMember, { foreignKey: "channelId", as: "members" });
  Channel.hasMany(Conversation, { foreignKey: "channelId" });
  Conversation.belongsTo(Channel, { foreignKey: "channelId", as: "channel" });
  Conversation.belongsTo(Contact, { foreignKey: "contactId", as: "contact" });
  Conversation.hasMany(Message, { foreignKey: "conversationId", as: "messages" });
  Conversation.hasMany(ConversationRead, { foreignKey: "conversationId", as: "reads" });
  Conversation.hasMany(ConversationTask, { foreignKey: "conversationId", as: "tasks" });
  Conversation.hasMany(ConversationLog, { foreignKey: "conversationId", as: "logs" });
  Message.belongsTo(Conversation, { foreignKey: "conversationId" });
  Staff.hasMany(Session, { foreignKey: "uid" });
  Session.belongsTo(Staff, { foreignKey: "uid" });
  Bot.hasMany(BotDraft, { foreignKey: "botId" });
  BotDraft.belongsTo(Conversation, { foreignKey: "conversationId" });
}
