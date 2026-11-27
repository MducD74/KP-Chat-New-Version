/* Màn hình đăng nhập (mới ở 3.0). Dùng lại bảng màu và kiểu nút của KPF (kpf-base.css). */
import { useState, type FormEvent } from "react";
import { login } from "@/lib/api";

export default function Login({ onDone }: { onDone: () => void }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr("");
    const r = await login(email, password);
    setBusy(false);
    if (r.ok) onDone();
    else setErr(r.error);
  }

  return (
    <div className="kc-login">
      <form className="card kc-login-card" onSubmit={submit}>
        <div className="kc-login-logo"><b>K</b><span>KP Chat</span></div>
        <h2>Đăng nhập</h2>
        <label>Email<input type="email" autoComplete="username" required autoFocus value={email} onChange={(e) => setEmail(e.target.value)} /></label>
        <label>Mật khẩu<input type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} /></label>
        {err && <div className="kc-login-err" role="alert">{err}</div>}
        <button type="submit" className="btn p" disabled={busy}>{busy ? "Đang đăng nhập..." : "Đăng nhập"}</button>
        <p className="kv">Chưa có tài khoản hoặc quên mật khẩu: nhờ quản trị tạo hoặc đặt lại ở Cài đặt &gt; Nhân viên.</p>
      </form>
    </div>
  );
}
