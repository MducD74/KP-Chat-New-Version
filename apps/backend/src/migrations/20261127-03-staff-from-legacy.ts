// Chép tài khoản nhân viên từ chỗ cũ sang bảng staff/sessions:
// - bảng credential, session (Prisma): email, mật khẩu băm, khóa sai mật khẩu, phiên đăng nhập
// - doc "staff" (PgStore): tên, vai trò, bật/tắt; doc "away" và "seen": tạm nghỉ, lần cuối trực tuyến
// Cơ sở dữ liệu mới (không có bảng cũ) thì không làm gì.
import type { Migration } from "./types";

export const staffFromLegacy: Migration = {
  name: "20261127-03-staff-from-legacy",
  async up({ context: q }) {
    const [[r]] = (await q.sequelize.query("SELECT to_regclass('credential') IS NOT NULL AS has")) as [Array<{ has: boolean }>, unknown];
    if (!r?.has) return;
    await q.sequelize.query(`
      INSERT INTO staff (uid, email, name, role, active, password_hash, failed_count, locked_until, away, seen_at, at)
      SELECT c.uid, c.email,
        COALESCE(s.data -> c.uid ->> 'name', c.uid),
        COALESCE(s.data -> c.uid ->> 'role', 'agent'),
        COALESCE((s.data -> c.uid ->> 'active')::boolean, true),
        c.password_hash, c.failed_count, c.locked_until,
        COALESCE((a.data ->> c.uid)::boolean, false),
        (n.data ->> c.uid)::bigint,
        COALESCE((s.data -> c.uid ->> 'at')::bigint, (extract(epoch FROM c.created_at) * 1000)::bigint)
      FROM credential c
      LEFT JOIN doc s ON s.key = 'staff' AND NOT s.deleted
      LEFT JOIN doc a ON a.key = 'away' AND NOT a.deleted
      LEFT JOIN doc n ON n.key = 'seen' AND NOT n.deleted
      ON CONFLICT (uid) DO NOTHING;
      INSERT INTO sessions (id, uid, token_hash, family, expires_at, created_at, rotated_at, revoked_at, user_agent)
      SELECT id, uid, token_hash, family, expires_at, created_at, rotated_at, revoked_at, user_agent FROM session
      WHERE uid IN (SELECT uid FROM staff)
      ON CONFLICT (id) DO NOTHING;
    `);
  },
  async down() {
    // Không xóa: bảng cũ vẫn còn nguyên
  },
};
