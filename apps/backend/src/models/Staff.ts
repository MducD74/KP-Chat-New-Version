// Nhân viên (tài khoản đăng nhập) và phiên đăng nhập
import { DataTypes, Model, type CreationOptional, type InferAttributes, type InferCreationAttributes, type Sequelize } from "sequelize";

export class Staff extends Model<InferAttributes<Staff>, InferCreationAttributes<Staff>> {
  declare uid: string;
  declare email: string;
  declare name: string;
  declare role: "admin" | "agent";
  declare active: CreationOptional<boolean>;
  declare passwordHash: string;
  declare failedCount: CreationOptional<number>;
  declare lockedUntil: Date | null;
  declare away: CreationOptional<boolean>; // tạm nghỉ nhận khách tự động
  declare seenAt: number | null; // lần cuối mở KP Chat (ms), để biết ai đang trực tuyến
  declare at: number; // lúc tạo (ms)

  static initModel(sequelize: Sequelize) {
    Staff.init({
      uid: { type: DataTypes.STRING, primaryKey: true },
      email: { type: DataTypes.STRING, allowNull: false, unique: true },
      name: { type: DataTypes.STRING, allowNull: false },
      role: { type: DataTypes.STRING, allowNull: false },
      active: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
      passwordHash: { type: DataTypes.STRING, allowNull: false },
      failedCount: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
      lockedUntil: { type: DataTypes.DATE },
      away: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
      seenAt: { type: DataTypes.BIGINT },
      at: { type: DataTypes.BIGINT, allowNull: false },
    }, { sequelize, tableName: "staff" });
  }
}

// Phiên đăng nhập: refresh token xoay vòng, chỉ lưu bản băm; family để hủy cả họ khi token cũ bị dùng lại
export class Session extends Model<InferAttributes<Session>, InferCreationAttributes<Session>> {
  declare id: string;
  declare uid: string;
  declare tokenHash: string;
  declare family: string;
  declare expiresAt: Date;
  declare createdAt: CreationOptional<Date>;
  declare rotatedAt: Date | null;
  declare revokedAt: Date | null;
  declare userAgent: string | null;

  static initModel(sequelize: Sequelize) {
    Session.init({
      id: { type: DataTypes.STRING, primaryKey: true },
      uid: { type: DataTypes.STRING, allowNull: false },
      tokenHash: { type: DataTypes.STRING, allowNull: false, unique: true },
      family: { type: DataTypes.STRING, allowNull: false },
      expiresAt: { type: DataTypes.DATE, allowNull: false },
      createdAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
      rotatedAt: { type: DataTypes.DATE },
      revokedAt: { type: DataTypes.DATE },
      userAgent: { type: DataTypes.STRING(300) },
    }, { sequelize, tableName: "sessions" });
  }
}
