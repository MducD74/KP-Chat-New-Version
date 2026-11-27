// Đăng nhập nhân viên (3.0). Thay khóa truy cập chung + chọn người qua cookie của 2.0.
// - Mật khẩu băm argon2id, sai 5 lần liền thì khóa 15 phút.
// - Access token: JWT HS256 sống 15 phút, giao diện giữ trong bộ nhớ, gửi bằng header Authorization.
// - Refresh token: chuỗi ngẫu nhiên trong cookie httpOnly (chỉ gửi tới /api/auth), lưu bản băm. Mỗi lần dùng thì đổi token mới;
//   token cũ bị dùng lại (bị lộ) thì hủy cả họ phiên.
// Vai trò và trạng thái lấy từ bảng staff mỗi lần gọi (đệm vài giây), không tin vai trò trong token.
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { hash, verify } from "@node-rs/argon2";
import { SignJWT, jwtVerify } from "jose";
import { Op } from "sequelize";
import { STAFF, type Actor, type Role, type StaffRecord } from "../lib/staff";
import { addAudit } from "./audit.service";
import { Session, Staff } from "../models";
import { invalidateStaff, refreshStaff } from "./staff.service";

export const ACCESS_TTL_SEC = 15 * 60;
export const REFRESH_TTL_DAYS = 30;
const MAX_FAILS = 5;
const LOCK_MS = 15 * 60_000;

function jwtKey(): Uint8Array {
  const k = process.env.AUTH_JWT_SECRET;
  if (!k || k.length < 32) {
    if (process.env.NODE_ENV === "production") throw new Error("Thiếu AUTH_JWT_SECRET (tối thiểu 32 ký tự)");
    return new TextEncoder().encode("kp-chat-local-dev-only-jwt-secret-000");
  }
  return new TextEncoder().encode(k);
}
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

export async function issueAccess(a: Actor): Promise<string> {
  return new SignJWT({ name: a.name, role: a.role })
    .setProtectedHeader({ alg: "HS256", typ: "kp-user+jwt" })
    .setSubject(a.uid)
    .setIssuer("kp-backend")
    .setIssuedAt()
    .setExpirationTime(`${ACCESS_TTL_SEC}s`)
    .sign(jwtKey());
}

// Người đang dùng từ access token. Nhân viên đã bị tắt hoặc xóa thì không còn trong danh sách: từ chối.
export async function actorFromAccess(authorization: string | undefined): Promise<Actor | null> {
  const m = /^Bearer\s+(.+)$/i.exec(authorization ?? "");
  if (!m) return null;
  try {
    const { payload } = await jwtVerify(m[1], jwtKey(), { issuer: "kp-backend", algorithms: ["HS256"], typ: "kp-user+jwt" });
    const staff = await refreshStaff();
    return staff.find((s) => s.uid === payload.sub) ?? null;
  } catch {
    return null;
  }
}

type LoginFail = { ok: false; error: string; status: number };
type Tokens = { ok: true; accessToken: string; refreshToken: string; me: Actor; expiresIn: number };

async function newSession(uid: string, family: string, userAgent?: string) {
  const refreshToken = randomBytes(32).toString("base64url");
  await Session.create({ id: randomUUID(), uid, tokenHash: sha(refreshToken), family, expiresAt: new Date(Date.now() + REFRESH_TTL_DAYS * 86400_000), userAgent: userAgent?.slice(0, 300) ?? null, rotatedAt: null, revokedAt: null });
  return refreshToken;
}

const toActor = (s: Staff): Actor => ({ uid: s.uid, name: s.name, role: s.role });

export async function login(emailRaw: string, password: string, userAgent?: string): Promise<Tokens | LoginFail> {
  const email = emailRaw.trim().toLowerCase();
  const generic: LoginFail = { ok: false, error: "Email hoặc mật khẩu không đúng", status: 401 };
  if (!email || !password) return generic;
  const st = await Staff.findOne({ where: { email } });
  if (!st) { await hash("chong-do-thoi-gian"); return generic; } // tốn thời gian như khi có tài khoản
  if (st.lockedUntil && st.lockedUntil.getTime() > Date.now()) return { ok: false, error: "Sai mật khẩu nhiều lần, tài khoản tạm khóa 15 phút", status: 429 };
  const good = await verify(st.passwordHash, password).catch(() => false);
  if (!good) {
    const fails = st.failedCount + 1;
    await st.update({ failedCount: fails >= MAX_FAILS ? 0 : fails, lockedUntil: fails >= MAX_FAILS ? new Date(Date.now() + LOCK_MS) : null });
    return generic;
  }
  if (!st.active) return { ok: false, error: "Tài khoản đã bị tắt", status: 403 };
  await st.update({ failedCount: 0, lockedUntil: null });
  const me = toActor(st);
  const refreshToken = await newSession(st.uid, randomUUID(), userAgent);
  await addAudit(me, "Đăng nhập");
  return { ok: true, accessToken: await issueAccess(me), refreshToken, me, expiresIn: ACCESS_TTL_SEC };
}

export async function refresh(refreshToken: string | undefined, userAgent?: string): Promise<Tokens | LoginFail> {
  const fail: LoginFail = { ok: false, error: "Phiên đăng nhập đã hết, hãy đăng nhập lại", status: 401 };
  if (!refreshToken) return fail;
  const s = await Session.findOne({ where: { tokenHash: sha(refreshToken) } });
  if (!s || s.revokedAt || s.expiresAt.getTime() < Date.now()) return fail;
  if (s.rotatedAt) {
    // Token đã đổi rồi mà còn bị dùng: có thể bị lộ. Hủy cả họ phiên (cho phép lệch 10 giây khi hai tab cùng làm mới).
    if (Date.now() - s.rotatedAt.getTime() > 10_000) await Session.update({ revokedAt: new Date() }, { where: { family: s.family, revokedAt: null } });
    return fail;
  }
  const st = await Staff.findByPk(s.uid);
  if (!st || !st.active) { await s.update({ revokedAt: new Date() }); return fail; }
  const [claimed] = await Session.update({ rotatedAt: new Date() }, { where: { id: s.id, rotatedAt: null } });
  if (!claimed) return fail;
  const next = await newSession(s.uid, s.family, userAgent);
  const me = toActor(st);
  return { ok: true, accessToken: await issueAccess(me), refreshToken: next, me, expiresIn: ACCESS_TTL_SEC };
}

export async function logout(refreshToken: string | undefined) {
  if (!refreshToken) return;
  const s = await Session.findOne({ where: { tokenHash: sha(refreshToken) } });
  if (s) await Session.update({ revokedAt: new Date() }, { where: { family: s.family, revokedAt: null } });
}

// ---------- Quản lý nhân viên (quản trị) ----------
const ROLES: Role[] = ["admin", "agent"];
const UID_RE = /^[a-z0-9][a-z0-9._-]{1,31}$/;
export const PASSWORD_MIN = 10;

export interface StaffView extends StaffRecord { locked: boolean }
const view = (s: Staff): StaffView => ({ uid: s.uid, email: s.email, name: s.name, role: s.role, active: s.active, at: s.at, locked: !!s.lockedUntil && s.lockedUntil.getTime() > Date.now() });
const record = (s: Staff): StaffRecord => ({ uid: s.uid, email: s.email, name: s.name, role: s.role, active: s.active, at: s.at });

export async function listStaff(): Promise<StaffView[]> {
  const rows = await Staff.findAll();
  return rows.map(view).sort((a, b) => a.name.localeCompare(b.name, "vi"));
}

export async function staffEmail(uid: string): Promise<string> {
  return (await Staff.findByPk(uid, { attributes: ["email"] }))?.email ?? "";
}

export async function createStaff(input: { uid?: unknown; email?: unknown; name?: unknown; role?: unknown; password?: unknown }, by?: Actor): Promise<{ ok: true; staff: StaffRecord } | LoginFail> {
  const email = String(input.email ?? "").trim().toLowerCase();
  const name = String(input.name ?? "").replace(/\s+/g, " ").trim();
  const role = String(input.role ?? "agent") as Role;
  const password = String(input.password ?? "");
  const uid = String(input.uid ?? "").trim().toLowerCase() || email.split("@")[0].replace(/[^a-z0-9._-]/g, "").slice(0, 32);
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return { ok: false, error: "Email không hợp lệ", status: 400 };
  if (!name || name.length > 60) return { ok: false, error: "Tên từ 1 đến 60 ký tự", status: 400 };
  if (!ROLES.includes(role)) return { ok: false, error: "Vai trò không hợp lệ", status: 400 };
  if (!UID_RE.test(uid)) return { ok: false, error: "Mã nhân viên chỉ gồm chữ thường, số, dấu chấm, gạch (2 đến 32 ký tự)", status: 400 };
  if (password.length < PASSWORD_MIN) return { ok: false, error: `Mật khẩu tối thiểu ${PASSWORD_MIN} ký tự`, status: 400 };
  if (await Staff.findOne({ where: { [Op.or]: [{ email }, { uid }] } })) return { ok: false, error: "Email hoặc mã nhân viên đã có", status: 409 };
  const st = await Staff.create({ uid, email, name, role, active: true, passwordHash: await hash(password), lockedUntil: null, seenAt: null, at: Date.now() });
  invalidateStaff();
  if (by) await addAudit(by, "Thêm nhân viên", `${name} (${role === "admin" ? "quản trị" : "nhân viên"})`);
  return { ok: true, staff: record(st) };
}

export async function updateStaff(uid: string, input: { name?: unknown; role?: unknown; active?: unknown; password?: unknown }, by: Actor): Promise<{ ok: true; staff: StaffRecord } | LoginFail> {
  const cur = await Staff.findByPk(uid);
  if (!cur) return { ok: false, error: "Không thấy nhân viên", status: 404 };
  const patch: { name?: string; role?: Role; active?: boolean } = {};
  if (input.name !== undefined) {
    const n = String(input.name).replace(/\s+/g, " ").trim();
    if (!n || n.length > 60) return { ok: false, error: "Tên từ 1 đến 60 ký tự", status: 400 };
    patch.name = n;
  }
  if (input.role !== undefined) {
    if (!ROLES.includes(input.role as Role)) return { ok: false, error: "Vai trò không hợp lệ", status: 400 };
    patch.role = input.role as Role;
  }
  if (input.active !== undefined) patch.active = !!input.active;
  // Không tự hạ quyền hay tự tắt chính mình (tránh không còn ai quản trị)
  if (uid === by.uid && (patch.role === "agent" || patch.active === false)) return { ok: false, error: "Không tự hạ quyền hoặc tự tắt tài khoản của chính mình", status: 400 };
  const next = { role: patch.role ?? cur.role, active: patch.active ?? cur.active };
  const otherAdmins = await Staff.count({ where: { active: true, role: "admin", uid: { [Op.ne]: uid } } });
  if (!otherAdmins && !(next.active && next.role === "admin")) return { ok: false, error: "Phải còn ít nhất một quản trị đang hoạt động", status: 400 };
  let passwordHash: string | undefined;
  if (input.password !== undefined) {
    const p = String(input.password);
    if (p.length < PASSWORD_MIN) return { ok: false, error: `Mật khẩu tối thiểu ${PASSWORD_MIN} ký tự`, status: 400 };
    passwordHash = await hash(p);
  }
  await cur.update({ ...patch, ...(passwordHash ? { passwordHash, failedCount: 0, lockedUntil: null } : {}) });
  // Tắt tài khoản hoặc đổi mật khẩu: đăng xuất mọi nơi
  if (patch.active === false || passwordHash) await Session.update({ revokedAt: new Date() }, { where: { uid, revokedAt: null } });
  invalidateStaff();
  const what = [patch.name && "tên", patch.role && "vai trò", patch.active !== undefined && (patch.active ? "bật" : "tắt"), passwordHash && "mật khẩu"].filter(Boolean).join(", ");
  await addAudit(by, "Sửa nhân viên", `${cur.name}: ${what}`);
  return { ok: true, staff: record(cur) };
}

export { STAFF };
