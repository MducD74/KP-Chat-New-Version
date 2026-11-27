// Bảng của một integration (mỗi integration một schema riêng, khóa mã hóa riêng; backend không đọc được).
import { DataTypes, Model, type CreationOptional, type InferAttributes, type InferCreationAttributes, type Sequelize } from "sequelize";

// Token kênh đã mã hóa. type: static (token Page của Meta), rotating (Zalo OA, TikTok: có hạn, tự làm mới), zalo_session (Zalo cá nhân, đang tắt)
export class ChannelToken extends Model<InferAttributes<ChannelToken>, InferCreationAttributes<ChannelToken>> {
  declare channelId: string;
  declare type: "static" | "rotating" | "zalo_session";
  declare value: string; // encryptJson(...)
  declare accessExpiresAt: number | null;
  declare refreshExpiresAt: number | null;
  declare updatedAt: CreationOptional<Date>;

  static initModel(sequelize: Sequelize) {
    ChannelToken.init({
      channelId: { type: DataTypes.STRING, primaryKey: true },
      type: { type: DataTypes.STRING, primaryKey: true },
      value: { type: DataTypes.TEXT, allowNull: false },
      accessExpiresAt: { type: DataTypes.BIGINT },
      refreshExpiresAt: { type: DataTypes.BIGINT },
      updatedAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
    }, { sequelize, tableName: "channel_tokens", underscored: true, timestamps: false });
  }
}

// Trạng thái OAuth một lần dùng (hết hạn sau 15 phút)
export class OAuthStateRow extends Model<InferAttributes<OAuthStateRow>, InferCreationAttributes<OAuthStateRow>> {
  declare state: string;
  declare value: string; // encryptJson(OAuthState): có code verifier PKCE
  declare createdAt: CreationOptional<Date>;

  static initModel(sequelize: Sequelize) {
    OAuthStateRow.init({
      state: { type: DataTypes.STRING, primaryKey: true },
      value: { type: DataTypes.TEXT, allowNull: false },
      createdAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
    }, { sequelize, tableName: "oauth_states", underscored: true, timestamps: false });
  }
}

// Phiên chọn Page sau khi đăng nhập Facebook (token Page mã hóa, hết hạn sau 15 phút, dùng một lần)
export class MetaPickSession extends Model<InferAttributes<MetaPickSession>, InferCreationAttributes<MetaPickSession>> {
  declare id: string;
  declare value: string;
  declare createdAt: CreationOptional<Date>;

  static initModel(sequelize: Sequelize) {
    MetaPickSession.init({
      id: { type: DataTypes.STRING, primaryKey: true },
      value: { type: DataTypes.TEXT, allowNull: false },
      createdAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
    }, { sequelize, tableName: "meta_pick_sessions", underscored: true, timestamps: false });
  }
}

export function initModels(s: Sequelize) {
  ChannelToken.initModel(s);
  OAuthStateRow.initModel(s);
  MetaPickSession.initModel(s);
}
