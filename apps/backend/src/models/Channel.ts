// Kênh (Page Messenger, tài khoản Instagram, Zalo OA, TikTok, khung chat web)
import { DataTypes, Model, type CreationOptional, type InferAttributes, type InferCreationAttributes, type Sequelize } from "sequelize";
import type { ChannelConn, ChannelKind, RoutingCfg, SlaCfg } from "@kp/shared/types";

export class Channel extends Model<InferAttributes<Channel>, InferCreationAttributes<Channel>> {
  declare id: string;
  declare companyId: CreationOptional<string>;
  declare kind: ChannelKind;
  declare externalId: CreationOptional<string>; // pageId / oaId / open_id / khóa khung chat
  declare name: string;
  declare sendEnabled: CreationOptional<boolean>;
  declare off: CreationOptional<boolean>;
  declare meta: Record<string, string> | null; // Instagram: pageId của Page liên kết; web: cấu hình khung chat
  declare sla: SlaCfg | null;
  declare routing: RoutingCfg | null; // gồm con trỏ xoay vòng (cursor)
  declare conn: ChannelConn | null; // tình trạng kết nối do integration báo về

  static initModel(sequelize: Sequelize) {
    Channel.init({
      id: { type: DataTypes.STRING, primaryKey: true },
      companyId: { type: DataTypes.STRING, allowNull: false, defaultValue: "default" },
      kind: { type: DataTypes.STRING, allowNull: false },
      externalId: { type: DataTypes.STRING, allowNull: false, defaultValue: "" },
      name: { type: DataTypes.STRING, allowNull: false },
      sendEnabled: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
      off: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
      meta: { type: DataTypes.JSONB },
      sla: { type: DataTypes.JSONB },
      routing: { type: DataTypes.JSONB },
      conn: { type: DataTypes.JSONB },
    }, { sequelize, tableName: "channels" });
  }
}

// Phân quyền theo kênh: nhân viên nào được vào kênh, mức Nhắn tin (send) hoặc Chỉ xem (view)
export class ChannelMember extends Model<InferAttributes<ChannelMember>, InferCreationAttributes<ChannelMember>> {
  declare channelId: string;
  declare uid: string;
  declare level: "send" | "view";

  static initModel(sequelize: Sequelize) {
    ChannelMember.init({
      channelId: { type: DataTypes.STRING, primaryKey: true },
      uid: { type: DataTypes.STRING, primaryKey: true },
      level: { type: DataTypes.STRING, allowNull: false },
    }, { sequelize, tableName: "channel_members" });
  }
}
