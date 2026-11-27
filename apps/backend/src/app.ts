// Ứng dụng Express của backend: middleware chung, đăng nhập, token service cho /internal, các router. Không listen (xem server.ts),
// để test gọi thẳng bằng supertest.
import type { Express } from "express";
import cookieParser from "cookie-parser";
import helmet from "helmet";
import { createServer, finalHandlers, protectInternal, requestLog } from "@kp/server-kit";
import { bootstrap } from "./config/bootstrap";
import { serviceAuth } from "./config/runtime";
import { sequelize } from "./config/database";
import { cors } from "./middlewares/cors.middleware";
import { authenticate } from "./middlewares/auth.middleware";
import { INTERNAL_ALLOW } from "./controllers/internal.controller";
import { routes } from "./routes";

export function createApp(): Express {
  bootstrap();
  const app = createServer({ name: "backend", bodyLimit: "5mb" });
  app.use(requestLog("backend"));
  // Header bảo mật; ảnh /api/media và script khung chat được trang khác nhúng nên cho phép tải chéo nguồn
  app.use(helmet({ crossOriginResourcePolicy: { policy: "cross-origin" }, contentSecurityPolicy: false }));
  app.use(cookieParser());
  app.use(cors());

  app.get("/api/health", async (_req, res) => {
    try {
      await sequelize().query("SELECT 1");
      res.json({ ok: true });
    } catch {
      res.status(503).json({ ok: false, error: "Không kết nối được cơ sở dữ liệu" });
    }
  });

  app.use(authenticate); // /api/* (trừ đường công khai) cần đăng nhập
  app.use(protectInternal(serviceAuth(), INTERNAL_ALLOW)); // /internal/* chỉ integration gọi được
  app.use(routes());
  finalHandlers(app);
  return app;
}
