// Chatbot: cấu hình chatbot, nháp, kho kiến thức, kịch bản, thương hiệu, bộ câu chấm điểm và các lần chấm
import { DataTypes, Model, type InferAttributes, type InferCreationAttributes, type Sequelize } from "sequelize";
import type { BotMode } from "@kp/shared/types";

export class Bot extends Model<InferAttributes<Bot>, InferCreationAttributes<Bot>> {
  declare id: string;
  declare name: string;
  declare description: string | null;
  declare brandId: string | null;
  declare type: "new" | "care";
  declare channelIds: string[];
  declare stages: string[] | null;
  declare mode: BotMode;
  declare tone: string;
  declare instructions: string;
  declare adviceInline: boolean | null;
  declare docIds: string[];
  declare useTemplates: boolean;
  declare model: string;
  declare handoffMsg: string | null;
  declare intro: string;
  declare at: number;

  static initModel(sequelize: Sequelize) {
    Bot.init({
      id: { type: DataTypes.STRING, primaryKey: true },
      name: { type: DataTypes.STRING, allowNull: false },
      description: { type: DataTypes.STRING },
      brandId: { type: DataTypes.STRING },
      type: { type: DataTypes.STRING, allowNull: false },
      channelIds: { type: DataTypes.ARRAY(DataTypes.TEXT), allowNull: false },
      stages: { type: DataTypes.ARRAY(DataTypes.TEXT) },
      mode: { type: DataTypes.STRING, allowNull: false },
      tone: { type: DataTypes.TEXT, allowNull: false },
      instructions: { type: DataTypes.TEXT, allowNull: false },
      adviceInline: { type: DataTypes.BOOLEAN },
      docIds: { type: DataTypes.ARRAY(DataTypes.TEXT), allowNull: false },
      useTemplates: { type: DataTypes.BOOLEAN, allowNull: false },
      model: { type: DataTypes.STRING, allowNull: false },
      handoffMsg: { type: DataTypes.TEXT },
      intro: { type: DataTypes.TEXT, allowNull: false },
      at: { type: DataTypes.BIGINT, allowNull: false },
    }, { sequelize, tableName: "bots" });
  }
}

export class BotDraft extends Model<InferAttributes<BotDraft>, InferCreationAttributes<BotDraft>> {
  declare id: string;
  declare botId: string | null;
  declare conversationId: string;
  declare channelId: string;
  declare forInboundAt: number;
  declare kind: "reply" | "handoff";
  declare text: string;
  declare note: string | null;
  declare unsure: string | null;
  declare reason: string | null;
  declare status: "pending" | "used" | "edited" | "discarded" | "stale" | "error" | "auto" | "handed";
  declare asked: boolean | null;
  declare shadow: boolean;
  declare model: string | null;
  declare usage: { input: number; output: number } | null;
  declare at: number;
  declare decidedAt: number | null;
  declare decidedBy: string | null;

  static initModel(sequelize: Sequelize) {
    BotDraft.init({
      id: { type: DataTypes.STRING, primaryKey: true },
      botId: { type: DataTypes.STRING },
      conversationId: { type: DataTypes.STRING, allowNull: false },
      channelId: { type: DataTypes.STRING, allowNull: false },
      forInboundAt: { type: DataTypes.BIGINT, allowNull: false },
      kind: { type: DataTypes.STRING, allowNull: false },
      text: { type: DataTypes.TEXT, allowNull: false },
      note: { type: DataTypes.TEXT },
      unsure: { type: DataTypes.TEXT },
      reason: { type: DataTypes.TEXT },
      status: { type: DataTypes.STRING, allowNull: false },
      asked: { type: DataTypes.BOOLEAN },
      shadow: { type: DataTypes.BOOLEAN, allowNull: false },
      model: { type: DataTypes.STRING },
      usage: { type: DataTypes.JSONB },
      at: { type: DataTypes.BIGINT, allowNull: false },
      decidedAt: { type: DataTypes.BIGINT },
      decidedBy: { type: DataTypes.STRING },
    }, { sequelize, tableName: "bot_drafts" });
  }
}

export class KnowledgeDoc extends Model<InferAttributes<KnowledgeDoc>, InferCreationAttributes<KnowledgeDoc>> {
  declare id: string;
  declare title: string;
  declare body: string;
  declare at: number;
  declare source: Record<string, unknown> | null;
  declare category: string | null;
  declare channelIds: string[] | null;
  declare brandId: string | null;
  declare order: number;

  static initModel(sequelize: Sequelize) {
    KnowledgeDoc.init({
      id: { type: DataTypes.STRING, primaryKey: true },
      title: { type: DataTypes.STRING, allowNull: false },
      body: { type: DataTypes.TEXT, allowNull: false },
      at: { type: DataTypes.BIGINT, allowNull: false },
      source: { type: DataTypes.JSONB },
      category: { type: DataTypes.STRING },
      channelIds: { type: DataTypes.ARRAY(DataTypes.TEXT) },
      brandId: { type: DataTypes.STRING },
      order: { type: DataTypes.INTEGER, allowNull: false },
    }, { sequelize, tableName: "knowledge_docs" });
  }
}

export class BotScript extends Model<InferAttributes<BotScript>, InferCreationAttributes<BotScript>> {
  declare id: string;
  declare lib: "sale" | "care";
  declare title: string;
  declare when: string;
  declare body: string;
  declare at: number;
  declare seed: string | null; // mã kịch bản mẫu có sẵn (trống = do người dùng viết)
  declare botId: string | null; // trống = kho mẫu dùng chung
  declare from: string | null;
  declare order: number;

  static initModel(sequelize: Sequelize) {
    BotScript.init({
      id: { type: DataTypes.STRING, primaryKey: true },
      lib: { type: DataTypes.STRING, allowNull: false },
      title: { type: DataTypes.STRING, allowNull: false },
      when: { type: DataTypes.TEXT, allowNull: false },
      body: { type: DataTypes.TEXT, allowNull: false },
      at: { type: DataTypes.BIGINT, allowNull: false },
      seed: { type: DataTypes.TEXT },
      botId: { type: DataTypes.STRING },
      from: { type: DataTypes.STRING },
      order: { type: DataTypes.INTEGER, allowNull: false },
    }, { sequelize, tableName: "bot_scripts" });
  }
}

export class Brand extends Model<InferAttributes<Brand>, InferCreationAttributes<Brand>> {
  declare id: string;
  declare name: string;
  declare note: string | null;
  declare website: string | null;
  declare channelIds: string[];
  declare kind: "retail" | "travel" | null;
  declare profile: Record<string, string> | null;
  declare profileAt: number | null;
  declare at: number;
  declare order: number;

  static initModel(sequelize: Sequelize) {
    Brand.init({
      id: { type: DataTypes.STRING, primaryKey: true },
      name: { type: DataTypes.STRING, allowNull: false },
      note: { type: DataTypes.TEXT },
      website: { type: DataTypes.STRING },
      channelIds: { type: DataTypes.ARRAY(DataTypes.TEXT), allowNull: false },
      kind: { type: DataTypes.STRING },
      profile: { type: DataTypes.JSONB },
      profileAt: { type: DataTypes.BIGINT },
      at: { type: DataTypes.BIGINT, allowNull: false },
      order: { type: DataTypes.INTEGER, allowNull: false },
    }, { sequelize, tableName: "brands" });
  }
}

export class EvalSet extends Model<InferAttributes<EvalSet>, InferCreationAttributes<EvalSet>> {
  declare id: string;
  declare name: string;
  declare botId: string;
  declare items: unknown[];
  declare at: number;
  declare order: number;

  static initModel(sequelize: Sequelize) {
    EvalSet.init({
      id: { type: DataTypes.STRING, primaryKey: true },
      name: { type: DataTypes.STRING, allowNull: false },
      botId: { type: DataTypes.STRING, allowNull: false },
      items: { type: DataTypes.JSONB, allowNull: false },
      at: { type: DataTypes.BIGINT, allowNull: false },
      order: { type: DataTypes.INTEGER, allowNull: false },
    }, { sequelize, tableName: "eval_sets" });
  }
}

export class EvalRun extends Model<InferAttributes<EvalRun>, InferCreationAttributes<EvalRun>> {
  declare id: string;
  declare setId: string;
  declare setName: string;
  declare botId: string;
  declare botName: string;
  declare model: string;
  declare at: number;
  declare judge: boolean;
  declare status: "running" | "done" | "error";
  declare total: number;
  declare results: unknown[];
  declare error: string | null;
  declare finishedAt: number | null;
  declare usage: { input: number; output: number };

  static initModel(sequelize: Sequelize) {
    EvalRun.init({
      id: { type: DataTypes.STRING, primaryKey: true },
      setId: { type: DataTypes.STRING, allowNull: false },
      setName: { type: DataTypes.STRING, allowNull: false },
      botId: { type: DataTypes.STRING, allowNull: false },
      botName: { type: DataTypes.STRING, allowNull: false },
      model: { type: DataTypes.STRING, allowNull: false },
      at: { type: DataTypes.BIGINT, allowNull: false },
      judge: { type: DataTypes.BOOLEAN, allowNull: false },
      status: { type: DataTypes.STRING, allowNull: false },
      total: { type: DataTypes.INTEGER, allowNull: false },
      results: { type: DataTypes.JSONB, allowNull: false },
      error: { type: DataTypes.TEXT },
      finishedAt: { type: DataTypes.BIGINT },
      usage: { type: DataTypes.JSONB, allowNull: false },
    }, { sequelize, tableName: "eval_runs" });
  }
}
