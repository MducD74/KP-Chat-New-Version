// Nhân viên. 2.0 dùng danh sách thử cố định (DEMO_STAFF); 3.0 nhân viên có tài khoản thật (bảng staff, services/auth.service.ts).
// STAFF là danh sách đang dùng để luật phân quyền đọc đồng bộ, nạp lại từ bảng staff bằng refreshStaff() (services/staff.service.ts).
export type Role = "admin" | "agent";
export interface Actor { uid: string; name: string; role: Role }
export interface StaffRecord extends Actor { email: string; active: boolean; at: number }

// Người dùng thử của 2.0: chỉ dùng cho test và dữ liệu mẫu khi chạy local
export const DEMO_LIST: Actor[] = [
  { uid: "admin", name: "Quản trị (thử)", role: "admin" },
  { uid: "lan", name: "Lan", role: "agent" },
  { uid: "hai", name: "Hải", role: "agent" },
];

// Danh sách nhân viên đang làm việc (mảng sống: được thay nội dung tại chỗ, không đổi đối tượng).
// KP_DEMO_STAFF=1 (chỉ test và chạy thử local) thì bắt đầu bằng người dùng thử.
export const STAFF: Actor[] = process.env.KP_DEMO_STAFF === "1" ? [...DEMO_LIST] : [];
// Tên cũ của 2.0, giữ để mã nghiệp vụ không phải đổi
export const DEMO_STAFF = STAFF;

export function setStaff(list: Actor[]) {
  STAFF.splice(0, STAFF.length, ...list);
}

// Nhân viên đang hoạt động trong kho, quản trị đứng trước, rồi theo tên
export function staffFromDb(db: { staff?: Record<string, StaffRecord> }): Actor[] {
  return Object.values(db.staff ?? {})
    .filter((s) => s.active)
    .sort((a, b) => Number(b.role === "admin") - Number(a.role === "admin") || a.name.localeCompare(b.name, "vi"))
    .map(({ uid, name, role }) => ({ uid, name, role }));
}

export const agentUids = () => STAFF.filter((s) => s.role === "agent").map((s) => s.uid);
export const staffName = (uid?: string) => STAFF.find((s) => s.uid === uid)?.name ?? uid ?? "";

