// Khách, hội thoại, tin nhắn và các phần đi kèm hội thoại (đã đọc, việc cần làm, lịch sử thao tác)
import { DataTypes, Model, type CreationOptional, type InferAttributes, type InferCreationAttributes, type Sequelize } from "sequelize";
import type { Attachment, ConvStatus, Direction, TaskPriority } from "@kp/shared/types";

// Chữ bỏ dấu, chữ thường (tìm kiếm không phân biệt dấu, giống fold() của 2.0)
export const fold = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/đ/g, "d").replace(/Đ/g, "D").toLowerCase();

export class Contact extends Model<InferAttributes<Contact>, InferCreationAttributes<Contact>> {
  declare id: string; // `${channelId}:${externalId}`
  declare companyId: string;
  declare channelId: string;
  declare externalId: string;
  declare name: string;
  declare phone: string | null;
  declare address: string | null;
  declare area: string | null;
  declare avatarUrl: string | null;
  declare lang: string | null;
  declare profileAt: number | null;
  declare nameFold: CreationOptional<string>; // tên bỏ dấu, chữ thường (tìm kiếm); hook tự điền

  static initModel(sequelize: Sequelize) {
    Contact.init({
      id: { type: DataTypes.STRING, primaryKey: true },
      companyId: { type: DataTypes.STRING, allowNull: false },
      channelId: { type: DataTypes.STRING, allowNull: false },
      externalId: { type: DataTypes.STRING, allowNull: false },
      name: { type: DataTypes.STRING, allowNull: false },
      phone: { type: DataTypes.STRING },
      address: { type: DataTypes.STRING },
      area: { type: DataTypes.STRING },
      avatarUrl: { type: DataTypes.TEXT },
      lang: { type: DataTypes.STRING },
      profileAt: { type: DataTypes.BIGINT },
      nameFold: { type: DataTypes.TEXT, allowNull: false, defaultValue: "" },
    }, { sequelize, tableName: "contacts", hooks: { beforeSave: (c) => { c.nameFold = fold(c.name ?? ""); } } });
  }
}

export class Conversation extends Model<InferAttributes<Conversation>, InferCreationAttributes<Conversation>> {
  declare id: string; // `${channelId}:conv:${contactExternalId}`
  declare companyId: string;
  declare channelId: string;
  declare contactId: string;
  declare externalId: string | null;
  declare brandId: string | null;
  declare status: ConvStatus;
  declare assigneeUid: string | null;
  declare autoAssigned: boolean | null;
  declare lastAssigneeUid: string | null;
  declare assignedAt: number | null;
  declare labels: CreationOptional<string[]>;
  declare stage: string | null;
  declare stageAt: number | null;
  declare lostReason: string | null;
  declare lastInboundAt: number | null;
  declare lastInboundHistory: boolean | null;
  declare lastMessageAt: number | null;
  declare escalatedFor: number | null;
  declare typingAt: number | null;
  declare botCtl: { off?: boolean; resumeAt?: number; by?: string; at: number } | null;
  declare botSel: { botId?: string; none?: boolean; withStaff?: boolean; by: string; at: number } | null;

  static initModel(sequelize: Sequelize) {
    Conversation.init({
      id: { type: DataTypes.STRING, primaryKey: true },
      companyId: { type: DataTypes.STRING, allowNull: false },
      channelId: { type: DataTypes.STRING, allowNull: false },
      contactId: { type: DataTypes.STRING, allowNull: false },
      externalId: { type: DataTypes.STRING },
      brandId: { type: DataTypes.STRING },
      status: { type: DataTypes.STRING, allowNull: false },
      assigneeUid: { type: DataTypes.STRING },
      autoAssigned: { type: DataTypes.BOOLEAN },
      lastAssigneeUid: { type: DataTypes.STRING },
      assignedAt: { type: DataTypes.BIGINT },
      labels: { type: DataTypes.ARRAY(DataTypes.TEXT), allowNull: false, defaultValue: [] },
      stage: { type: DataTypes.STRING },
      stageAt: { type: DataTypes.BIGINT },
      lostReason: { type: DataTypes.STRING },
      lastInboundAt: { type: DataTypes.BIGINT },
      lastInboundHistory: { type: DataTypes.BOOLEAN },
      lastMessageAt: { type: DataTypes.BIGINT },
      escalatedFor: { type: DataTypes.BIGINT },
      typingAt: { type: DataTypes.BIGINT },
      botCtl: { type: DataTypes.JSONB },
      botSel: { type: DataTypes.JSONB },
    }, { sequelize, tableName: "conversations" });
  }
}

// Thời điểm mỗi nhân viên đọc hội thoại lần cuối (thay readBy của 2.0)
export class ConversationRead extends Model<InferAttributes<ConversationRead>, InferCreationAttributes<ConversationRead>> {
  declare conversationId: string;
  declare uid: string;
  declare readAt: number;

  static initModel(sequelize: Sequelize) {
    ConversationRead.init({
      conversationId: { type: DataTypes.STRING, primaryKey: true },
      uid: { type: DataTypes.STRING, primaryKey: true },
      readAt: { type: DataTypes.BIGINT, allowNull: false },
    }, { sequelize, tableName: "conversation_reads" });
  }
}

export class ConversationTask extends Model<InferAttributes<ConversationTask>, InferCreationAttributes<ConversationTask>> {
  declare id: string;
  declare conversationId: string;
  declare text: string;
  declare due: string | null;
  declare time: string | null;
  declare priority: TaskPriority | null;
  declare owner: string | null;
  declare note: string | null;
  declare done: boolean | null;
  declare by: string;
  declare at: number;

  static initModel(sequelize: Sequelize) {
    ConversationTask.init({
      id: { type: DataTypes.STRING, primaryKey: true },
      conversationId: { type: DataTypes.STRING, allowNull: false },
      text: { type: DataTypes.STRING(500), allowNull: false },
      due: { type: DataTypes.STRING },
      time: { type: DataTypes.STRING },
      priority: { type: DataTypes.STRING },
      owner: { type: DataTypes.STRING },
      note: { type: DataTypes.STRING(500) },
      done: { type: DataTypes.BOOLEAN },
      by: { type: DataTypes.STRING, allowNull: false },
      at: { type: DataTypes.BIGINT, allowNull: false },
    }, { sequelize, tableName: "conversation_tasks" });
  }
}

export class ConversationLog extends Model<InferAttributes<ConversationLog>, InferCreationAttributes<ConversationLog>> {
  declare id: CreationOptional<number>;
  declare conversationId: string;
  declare at: number;
  declare by: string | null;
  declare text: string;

  static initModel(sequelize: Sequelize) {
    ConversationLog.init({
      id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
      conversationId: { type: DataTypes.STRING, allowNull: false },
      at: { type: DataTypes.BIGINT, allowNull: false },
      by: { type: DataTypes.STRING },
      text: { type: DataTypes.TEXT, allowNull: false },
    }, { sequelize, tableName: "conversation_logs" });
  }
}

export class Message extends Model<InferAttributes<Message>, InferCreationAttributes<Message>> {
  declare id: string; // `${channelId}:${externalId}` (chống trùng)
  declare companyId: string;
  declare conversationId: string;
  declare externalId: string;
  declare direction: Direction;
  declare text: string;
  declare attachments: CreationOptional<Attachment[]>;
  declare at: number;
  declare senderUid: string | null;
  declare internal: boolean | null;
  declare history: boolean | null;
  declare bot: boolean | null;
  declare textFold: CreationOptional<string>; // chữ bỏ dấu, chữ thường: tìm kiếm

  static initModel(sequelize: Sequelize) {
    Message.init({
      id: { type: DataTypes.STRING, primaryKey: true },
      companyId: { type: DataTypes.STRING, allowNull: false },
      conversationId: { type: DataTypes.STRING, allowNull: false },
      externalId: { type: DataTypes.STRING, allowNull: false },
      direction: { type: DataTypes.STRING, allowNull: false },
      text: { type: DataTypes.TEXT, allowNull: false, defaultValue: "" },
      attachments: { type: DataTypes.JSONB, allowNull: false, defaultValue: [] },
      at: { type: DataTypes.BIGINT, allowNull: false },
      senderUid: { type: DataTypes.STRING },
      internal: { type: DataTypes.BOOLEAN },
      history: { type: DataTypes.BOOLEAN },
      bot: { type: DataTypes.BOOLEAN },
      textFold: { type: DataTypes.TEXT, allowNull: false, defaultValue: "" },
    }, { sequelize, tableName: "messages", hooks: { beforeSave: (m) => { m.textFold = fold(m.text ?? ""); } } });
  }
}
