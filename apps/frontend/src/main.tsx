// Điểm vào của giao diện. Giữ nguyên KpChat và Shell của 2.0; thêm lớp đăng nhập ở ngoài.
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles/kpf-base.css";
import "./components/pages/chat.css";
import "./styles/auth.css";
import { installApiFetch } from "./lib/api";
import App from "./App";

installApiFetch();
createRoot(document.getElementById("root")!).render(<StrictMode><App /></StrictMode>);
