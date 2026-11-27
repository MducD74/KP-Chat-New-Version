// Có phiên đăng nhập (làm mới được bằng cookie) thì vào KP Chat; không thì hiện màn hình đăng nhập.
import { useEffect, useState } from "react";
import Shell from "./components/Shell";
import KpChat from "./components/KpChat";
import Login from "./components/Login";
import { onAuthLost, refreshSession } from "./lib/api";

export default function App() {
  const [state, setState] = useState<"checking" | "in" | "out">("checking");
  useEffect(() => {
    void refreshSession().then((ok) => setState(ok ? "in" : "out"));
    return onAuthLost(() => setState("out"));
  }, []);
  if (state === "checking") return <div className="kc-login"><div className="kv">Đang tải...</div></div>;
  if (state === "out") return <Login onDone={() => setState("in")} />;
  return <Shell><KpChat /></Shell>;
}
