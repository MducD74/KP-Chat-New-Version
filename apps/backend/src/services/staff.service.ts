// Danh sách nhân viên đang làm việc. Lõi nghiệp vụ cũ đọc STAFF (mảng sống, staff.ts của 2.0) một cách đồng bộ, nên mỗi lần
// cần thì nạp lại từ bảng staff (đệm vài giây). Trạng thái tạm nghỉ (away) và lần cuối trực tuyến (seen) cũng nằm ở bảng staff.
import { Op } from "sequelize";
import { setStaff, STAFF, type Actor } from "../lib/staff";
import { Staff } from "../models";

const FRESH_MS = 3000;
let loadedAt = 0;
let loading: Promise<void> | null = null;

export async function refreshStaff(force = false): Promise<Actor[]> {
  if (!force && Date.now() - loadedAt < FRESH_MS) return STAFF;
  loading ??= (async () => {
    // Quản trị trước, rồi theo thứ tự tạo tài khoản: thứ tự này cố định để chia khách xoay vòng ổn định khi thêm người mới
    const rows = await Staff.findAll({ where: { active: true }, attributes: ["uid", "name", "role", "at"], order: [["at", "ASC"], ["uid", "ASC"]] });
    setStaff(rows.map((r) => ({ uid: r.uid, name: r.name, role: r.role })).sort((a, b) => Number(b.role === "admin") - Number(a.role === "admin")));
    loadedAt = Date.now();
  })().finally(() => { loading = null; });
  await loading;
  return STAFF;
}

export const invalidateStaff = () => { loadedAt = 0; };

// Tạm nghỉ (true) theo mã nhân viên
export async function awayMap(): Promise<Record<string, boolean>> {
  const rows = await Staff.findAll({ where: { away: true }, attributes: ["uid"] });
  return Object.fromEntries(rows.map((r) => [r.uid, true]));
}

// Lần cuối mở KP Chat (ms) theo mã nhân viên
export async function seenMap(): Promise<Record<string, number>> {
  const rows = await Staff.findAll({ where: { seenAt: { [Op.ne]: null } }, attributes: ["uid", "seenAt"] });
  return Object.fromEntries(rows.map((r) => [r.uid, r.seenAt as number]));
}

// Ai đang trực tuyến (mở KP Chat trong 2,5 phút gần nhất và không tạm nghỉ). Đọc một lần, dùng cho cả lượt tính.
export const ONLINE_MS = 150_000;
export interface Presence { away: Record<string, boolean>; seen: Record<string, number> }
export async function presence(t?: import("sequelize").Transaction): Promise<Presence> {
  const rows = await Staff.findAll({ attributes: ["uid", "away", "seenAt"], transaction: t });
  const away: Record<string, boolean> = {}, seen: Record<string, number> = {};
  for (const r of rows) { if (r.away) away[r.uid] = true; if (r.seenAt) seen[r.uid] = r.seenAt; }
  return { away, seen };
}
export const isOnlineIn = (p: Presence, uid: string, now: number) => !p.away[uid] && now - (p.seen[uid] ?? 0) < ONLINE_MS;

// Tạm nghỉ hoặc nhận lại khách tự động. Nhân viên đổi cho chính mình; quản trị đổi cho bất kỳ ai.
export async function setAway(actor: { uid: string; role: string }, uid: string, away: boolean) {
  if (actor.uid !== uid && actor.role !== "admin") return { ok: false as const, error: "Bạn chỉ đổi được trạng thái của chính mình" };
  const st = await Staff.findByPk(uid);
  if (!st || st.role !== "agent" || !st.active) return { ok: false as const, error: "Không phải nhân viên" };
  await st.update({ away });
  return { ok: true as const };
}

// Ghi nhận nhân viên đang mở KP Chat (để biết ai trực tuyến). Bỏ qua nếu vừa ghi gần đây để đỡ ghi DB.
export async function touchSeen(uid: string, now = Date.now()) {
  await Staff.update({ seenAt: now }, { where: { uid, [Op.or]: [{ seenAt: null }, { seenAt: { [Op.lt]: now - 30_000 } }] } });
}
