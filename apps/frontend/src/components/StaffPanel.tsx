/* Cài đặt > Nhân viên (mới ở 3.0, chỉ quản trị): thêm tài khoản, đổi tên/vai trò, tắt tài khoản, đặt lại mật khẩu.
   Khuôn thẻ giống Phân quyền (lớp .kcp-*). */
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { useActor } from "./actor";

interface StaffRow { uid: string; email: string; name: string; role: "admin" | "agent"; active: boolean; locked: boolean; at: number }

async function api(url: string, method = "GET", body?: unknown) {
  const r = await fetch(url, { method, headers: body ? { "content-type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined, cache: "no-store" });
  return r.json().catch(() => ({}));
}
const hue = (s: string) => { let h = 0; for (const c of s) h = (h * 31 + c.charCodeAt(0)) % 360; return `hsl(${h} 45% 45%)`; };
const ROLE = { admin: "Quản trị", agent: "Nhân viên" } as const;

export default function StaffPanel() {
  const { me } = useActor();
  const [rows, setRows] = useState<StaffRow[]>([]);
  const [msg, setMsg] = useState<Record<string, string>>({});
  const [form, setForm] = useState({ email: "", name: "", role: "agent", password: "" });
  const [adding, setAdding] = useState(false);
  const [err, setErr] = useState("");
  const load = useCallback(async () => setRows((await api("/api/staff")).staff ?? []), []);
  useEffect(() => { load(); }, [load]);

  async function add(e: FormEvent) {
    e.preventDefault();
    setErr("");
    const r = await api("/api/staff", "POST", form);
    if (!r.ok) return setErr(r.error ?? "Lỗi");
    setForm({ email: "", name: "", role: "agent", password: "" });
    setAdding(false);
    load();
  }
  async function patch(s: StaffRow, body: Record<string, unknown>, done: string) {
    const r = await api(`/api/staff/${encodeURIComponent(s.uid)}`, "PATCH", body);
    setMsg((m) => ({ ...m, [s.uid]: r.ok ? done : r.error ?? "Lỗi" }));
    load();
  }
  function resetPassword(s: StaffRow) {
    const p = prompt(`Mật khẩu mới cho ${s.name} (tối thiểu 10 ký tự). Người này sẽ bị đăng xuất ở mọi nơi.`);
    if (p) void patch(s, { password: p }, "Đã đặt mật khẩu mới");
  }

  return (
    <div className="kcp">
      <p className="kcp-lead">Tài khoản đăng nhập KP Chat. <b>Quản trị</b> thấy và làm mọi thứ; <b>Nhân viên</b> chỉ vào được kênh được thêm ở mục Phân quyền. Tắt tài khoản thì người đó bị đăng xuất ngay, hội thoại họ đang giữ vẫn còn.</p>
      <div className="kcp-list">
        {rows.map((s) => (
          <div key={s.uid} className="kcp-card">
            <header>
              <span className="kcp-pf" style={{ background: s.active ? hue(s.uid) : "#94A3B8" }}>{s.name[0]}</span>
              <div className="kcp-t"><b>{s.name}{s.uid === me.uid ? " (bạn)" : ""}</b><small>{s.email} · {ROLE[s.role]}{s.active ? "" : " · đã tắt"}{s.locked ? " · đang khóa vì sai mật khẩu" : ""}</small></div>
            </header>
            <div className="kcp-ppl">
              <button className="kcp-add" onClick={() => { const n = prompt("Tên hiển thị", s.name); if (n && n !== s.name) void patch(s, { name: n }, "Đã đổi tên"); }}>Đổi tên</button>
              {s.uid !== me.uid && <button className="kcp-add" onClick={() => patch(s, { role: s.role === "admin" ? "agent" : "admin" }, "Đã đổi vai trò")}>{s.role === "admin" ? "Chuyển thành Nhân viên" : "Chuyển thành Quản trị"}</button>}
              <button className="kcp-add" onClick={() => resetPassword(s)}>Đặt lại mật khẩu</button>
              {s.uid !== me.uid && <button className="kcp-add" onClick={() => patch(s, { active: !s.active }, s.active ? "Đã tắt tài khoản" : "Đã bật lại")}>{s.active ? "Tắt tài khoản" : "Bật lại"}</button>}
            </div>
            <div className="kcp-foot"><span className="kcp-msg">{msg[s.uid] ?? ""}</span></div>
          </div>
        ))}
      </div>
      {!adding ? (
        <button className="btn p" style={{ marginTop: 12 }} onClick={() => setAdding(true)}>+ Thêm nhân viên</button>
      ) : (
        <form className="kcp-card kc-staff-form" onSubmit={add}>
          <label>Email<input type="email" required value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></label>
          <label>Tên hiển thị<input required maxLength={60} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
          <label>Vai trò<select value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })}><option value="agent">Nhân viên</option><option value="admin">Quản trị</option></select></label>
          <label>Mật khẩu ban đầu<input type="password" required minLength={10} autoComplete="new-password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} /></label>
          {err && <div className="kc-login-err">{err}</div>}
          <div style={{ display: "flex", gap: 8 }}><button type="submit" className="btn p">Tạo tài khoản</button><button type="button" className="btn" onClick={() => setAdding(false)}>Hủy</button></div>
        </form>
      )}
    </div>
  );
}
