// Trang Chatbot (chỉ quản trị)
import { Router } from "express";
import * as c from "../controllers/bot.controller";
import { requireAdmin } from "../middlewares/auth.middleware";
import { upload } from "../middlewares/upload.middleware";
import { handle } from "../utils/http";

const r = Router();
r.use("/api/bot", requireAdmin);
r.get("/api/bot", handle(c.overview));
r.put("/api/bot", handle(c.saveSettings));
r.post("/api/bot/bots", handle(c.saveBotCtl));
r.delete("/api/bot/bots", handle(c.deleteBotCtl));
r.post("/api/bot/brands", handle(c.saveBrandCtl));
r.delete("/api/bot/brands", handle(c.deleteBrandCtl));
r.post("/api/bot/docs", upload, handle(c.addDoc)); // tệp (multipart) hoặc link (JSON)
r.post("/api/bot/docs/auto", handle(c.docAuto));
r.post("/api/bot/docs/refresh", handle(c.docRefresh));
r.get("/api/bot/evals", handle(c.evals));
r.post("/api/bot/evals", handle(c.evalAction));
r.get("/api/bot/history", handle(c.history));
r.get("/api/bot/key", handle(c.keyGet));
r.put("/api/bot/key", handle(c.keyPut));
r.delete("/api/bot/key", handle(c.keyDelete));
r.post("/api/bot/preview", handle(c.preview));
r.post("/api/bot/scripts", handle(c.saveScriptCtl));
r.delete("/api/bot/scripts", handle(c.deleteScriptCtl));
r.post("/api/bot/webchat", handle(c.saveWebchat));
export default r;
