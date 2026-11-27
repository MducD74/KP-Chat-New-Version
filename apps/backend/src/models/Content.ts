// Mẫu trả lời nhanh, thư viện ảnh, nhóm kênh, cài đặt chung, nhật ký thao tác
import { DataTypes, Model, type CreationOptional, type InferAttributes, type InferCreationAttributes, type Sequelize } from "sequelize";
import type { QuickBlock } from "../lib/content";

export class Template extends Model<InferAttributes<Template>, InferCreationAttributes<Template>> {
  declare id: string;
  declare key: string; // ký tự tắt: gõ /key để chèn
  declare blocks: QuickBlock[];
  declare order: number;

  static initModel(sequelize: Sequelize) {
    Template.init({
      id: { type: DataTypes.STRING, primaryKey: true },
      key: { type: DataTypes.STRING, allowNull: false },
      blocks: { type: DataTypes.JSONB, allowNull: false },
      order: { type: DataTypes.INTEGER, allowNull: false },
    }, { sequelize, tableName: "templates" });
  }
}

export class LibraryFolder extends Model<InferAttributes<LibraryFolder>, InferCreationAttributes<LibraryFolder>> {
  declare name: string;
  declare order: number;

  static initModel(sequelize: Sequelize) {
    LibraryFolder.init({
      name: { type: DataTypes.STRING, primaryKey: true },
      order: { type: DataTypes.INTEGER, allowNull: false },
    }, { sequelize, tableName: "library_folders" });
  }
}

export class MediaItem extends Model<InferAttributes<MediaItem>, InferCreationAttributes<MediaItem>> {
  declare id: string; // mã ảnh (= tên tệp không đuôi)
  declare file: string; // tên tệp trong kho ảnh
  declare name: string;
  declare folder: string | null;
  declare fav: boolean | null;
  declare size: number;
  declare at: number;

  static initModel(sequelize: Sequelize) {
    MediaItem.init({
      id: { type: DataTypes.STRING, primaryKey: true },
      file: { type: DataTypes.STRING, allowNull: false },
      name: { type: DataTypes.STRING, allowNull: false },
      folder: { type: DataTypes.STRING },
      fav: { type: DataTypes.BOOLEAN },
      size: { type: DataTypes.INTEGER, allowNull: false },
      at: { type: DataTypes.BIGINT, allowNull: false },
    }, { sequelize, tableName: "media_items" });
  }
}

// Nhóm kênh của từng người (gộp vài kênh để chọn một lần ở hộp thư)
export class ChannelGroup extends Model<InferAttributes<ChannelGroup>, InferCreationAttributes<ChannelGroup>> {
  declare id: string;
  declare uid: string;
  declare name: string;
  declare channelIds: string[];
  declare order: number;

  static initModel(sequelize: Sequelize) {
    ChannelGroup.init({
      id: { type: DataTypes.STRING, primaryKey: true },
      uid: { type: DataTypes.STRING, primaryKey: true },
      name: { type: DataTypes.STRING, allowNull: false },
      channelIds: { type: DataTypes.ARRAY(DataTypes.TEXT), allowNull: false },
      order: { type: DataTypes.INTEGER, allowNull: false },
    }, { sequelize, tableName: "channel_groups" });
  }
}

// Cài đặt chung dạng khóa-giá trị: labelCfg (danh mục nhãn), botSettings (tạm dừng, hạn mức ngày), anthropicKey (đã mã hóa)
export class Setting extends Model<InferAttributes<Setting>, InferCreationAttributes<Setting>> {
  declare key: string;
  declare value: unknown;

  static initModel(sequelize: Sequelize) {
    Setting.init({
      key: { type: DataTypes.STRING, primaryKey: true },
      value: { type: DataTypes.JSONB, allowNull: false },
    }, { sequelize, tableName: "settings" });
  }
}

export class AuditLog extends Model<InferAttributes<AuditLog>, InferCreationAttributes<AuditLog>> {
  declare id: CreationOptional<number>;
  declare at: number;
  declare uid: string;
  declare who: string;
  declare action: string;
  declare target: string | null;

  static initModel(sequelize: Sequelize) {
    AuditLog.init({
      id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
      at: { type: DataTypes.BIGINT, allowNull: false },
      uid: { type: DataTypes.STRING, allowNull: false },
      who: { type: DataTypes.STRING, allowNull: false },
      action: { type: DataTypes.STRING, allowNull: false },
      target: { type: DataTypes.TEXT },
    }, { sequelize, tableName: "audit_logs" });
  }
}
