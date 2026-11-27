// CORS cho giao diện (frontend chạy ở tên miền riêng). Khung chat web tự đặt CORS theo kênh nên bỏ qua /api/web/.
import type { NextFunction, Request, Response } from "express";
import { frontendUrl } from "../config/runtime";

export function cors() {
  const allowed = new Set([frontendUrl(), ...(process.env.CORS_ORIGINS ?? "").split(",").map((x) => x.trim().replace(/\/+$/, "")).filter(Boolean)]);
  return (req: Request, res: Response, next: NextFunction) => {
    if (req.originalUrl.startsWith("/api/web/")) return next();
    const origin = req.headers.origin;
    if (!origin || !allowed.has(origin)) return next();
    res.set({ "access-control-allow-origin": origin, "access-control-allow-credentials": "true", vary: "origin" });
    if (req.method === "OPTIONS") {
      return void res.status(204).set({
        "access-control-allow-methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
        "access-control-allow-headers": "content-type, authorization, if-none-match",
        "access-control-expose-headers": "etag",
        "access-control-max-age": "86400",
      }).end();
    }
    next();
  };
}
