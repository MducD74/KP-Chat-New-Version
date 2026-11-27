// Giao diện KP Chat (React). Chạy local: npm run dev -w @kp/frontend (cổng 5173), /api được chuyển tiếp sang backend (cổng 4000)
// nên trình duyệt chỉ thấy một địa chỉ (cookie đăng nhập dùng được ngay). Build: VITE_API_URL = địa chỉ backend.
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import path from "node:path";

export default defineConfig({
  plugins: [react()],
  resolve: { alias: { "@": path.resolve(import.meta.dirname, "src") } },
  server: {
    port: 5173,
    proxy: { "/api": { target: process.env.BACKEND_DEV_URL ?? "http://localhost:4000", changeOrigin: false, xfwd: true } },
  },
  build: { outDir: "dist", sourcemap: true },
});
