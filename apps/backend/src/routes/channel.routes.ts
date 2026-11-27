// Cài đặt > Kênh và cấp quyền kênh (chỉ quản trị)
import { Router } from "express";
import * as c from "../controllers/channel.controller";
import { requireAdmin } from "../middlewares/auth.middleware";
import { handle } from "../utils/http";

const r = Router();
r.use(["/api/channels", "/api/connect"], requireAdmin);
r.get("/api/channels", handle(c.list));
r.post("/api/channels", handle(c.create));
r.patch("/api/channels", handle(c.patch));
r.post("/api/channels/catchup", handle(c.catchup));
r.get("/api/channels/health", handle(c.health));
r.get("/api/channels/webhook-status", handle(c.webhookStatus));
r.delete("/api/channels/:id", handle(c.remove));
r.put("/api/channels/:id/access", handle(c.access));
r.put("/api/channels/:id/sla", handle(c.sla));
r.put("/api/channels/:id/routing", handle(c.routing));
r.post("/api/channels/:id/routing", handle(c.routeNow));
r.post("/api/channels/:id/meta", handle(c.meta));
r.get("/api/channels/:id/history", handle(c.historyGet));
r.post("/api/channels/:id/history", handle(c.historyStart));
r.delete("/api/channels/:id/history", handle(c.historyStop));

r.get("/api/connect/meta/start", handle(c.metaStart));
r.get("/api/connect/meta/pages", handle(c.metaPages));
r.post("/api/connect/meta/pages", handle(c.metaConnectPages));
r.get("/api/connect/meta/check", handle(c.metaCheck));
r.post("/api/connect/meta/check", handle(c.metaConfigure));
r.get("/api/connect/zalo/start", handle(c.zaloStart));
r.get("/api/connect/tiktok/start", handle(c.tiktokStart));
r.post("/api/connect/tiktok/webhook", handle(c.tiktokWebhook));
r.all(["/api/connect/zalo-personal", "/api/connect/zalo-personal/groups"], handle(c.zaloPersonal));
export default r;
