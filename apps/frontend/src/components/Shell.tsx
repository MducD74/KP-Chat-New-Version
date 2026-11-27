/* Khung trang giống Shell của KPF (menu trái, thanh trên có #top-slot cho TopTabs). Khi gắn vào KPF dùng Shell của KPF.
   3.0: người dùng là tài khoản đã đăng nhập (không còn chọn người dùng thử bằng cookie); góc phải có tên và nút Đăng xuất. */
import { useEffect, useState, type ReactNode } from "react";
import { ActorContext, type ActorCtx } from "./actor";
import { Ic, usePersist } from "./ui";
import { logout } from "@/lib/api";

export default function Shell({ children }: { children: ReactNode }) {
  const [ctx, setCtx] = useState<ActorCtx | null>(null);
  const [rail, setRail] = usePersist<boolean>("kc.rail", false); // menu trái thu thành thanh biểu tượng để có thêm chỗ cho hộp thư (như menu của KPF)
  useEffect(() => {
    fetch("/api/me", { cache: "no-store" }).then((r) => r.json()).then(setCtx).catch(() => undefined);
  }, []);

  // Nhân viên: báo đang trực tuyến mỗi phút (để chia khách ưu tiên người trực tuyến)
  useEffect(() => {
    if (ctx?.me.role !== "agent") return;
    const ping = () => { if (!document.hidden) fetch("/api/staff/ping", { method: "POST" }).catch(() => undefined); };
    ping();
    const t = setInterval(ping, 60_000);
    return () => clearInterval(t);
  }, [ctx?.me.role, ctx?.me.uid]);
  const setAway = async (away: boolean) => {
    if (!ctx) return;
    const r = await fetch("/api/staff/away", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ away }) }).then((x) => x.json()).catch(() => ({}));
    if (r.ok) setCtx({ ...ctx, away: { ...ctx.away, [ctx.me.uid]: away } });
  };

  // Tự đổi mật khẩu
  const changePassword = async () => {
    const current = prompt("Mật khẩu hiện tại");
    if (!current) return;
    const next = prompt("Mật khẩu mới (tối thiểu 10 ký tự)");
    if (!next) return;
    const r = await fetch("/api/auth/password", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ current, password: next }) }).then((x) => x.json()).catch(() => ({}));
    alert(r.ok ? "Đã đổi mật khẩu. Hãy đăng nhập lại." : r.error ?? "Không đổi được mật khẩu");
    if (r.ok) void logout();
  };

  return (
    <div className={`app nodock${rail ? " noside" : ""}`}>
      <aside className="side">
        <div className="logo"><b>K</b><span className="nl">KP Chat</span><button type="button" className="sbt" aria-pressed={rail} title={rail ? "Mở rộng menu" : "Thu gọn menu"} aria-label={rail ? "Mở rộng menu" : "Thu gọn menu"} onClick={() => setRail(!rail)}>{rail ? "›" : "‹"}</button></div>
        <a className="nav on" href="/" title="KP Chat"><Ic n="chat" /><span className="nl">KP Chat</span></a>
        <div className="kv nl" style={{ padding: "12px 10px 0", color: "#7f8fc4" }}>Bản 3.0<br />Chưa nối vào KPF</div>
      </aside>

      <section className="main">
        <div className="top">
          <h1>KP Chat</h1>
          <div id="top-slot" className="top-slot" />
          <span className="sp" />
          {ctx?.me.role === "agent" && (
            <label className="fresh" title="Tắt thì hệ thống không chia khách tự động cho bạn (khách đang giữ vẫn là của bạn)">
              <input type="checkbox" checked={!ctx.away?.[ctx.me.uid]} onChange={(e) => setAway(!e.target.checked)} /> Đang nhận khách
            </label>
          )}
          {ctx && (
            <span className="fresh kc-me">
              <span className="hide-m" title={ctx.me.role === "admin" ? "Quản trị" : "Nhân viên"}>{ctx.me.name}</span>
              <button type="button" className="btn sm" onClick={changePassword} title="Đổi mật khẩu">Mật khẩu</button>
              <button type="button" className="btn sm" onClick={() => void logout()}>Đăng xuất</button>
            </span>
          )}
        </div>
        <div className="page">
          {ctx ? <ActorContext.Provider value={ctx}>{children}</ActorContext.Provider> : <div className="kv">Đang tải...</div>}
        </div>
      </section>

      <nav className="bn" aria-label="Điều hướng">
        <a href="/" className="on"><Ic n="chat" />KP Chat</a>
      </nav>
    </div>
  );
}
