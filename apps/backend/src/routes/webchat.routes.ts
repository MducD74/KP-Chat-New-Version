// Khung chat trên website (công khai)
import { Router } from "express";
import * as c from "../controllers/webchat.controller";
import { upload } from "../middlewares/upload.middleware";
import { handle } from "../utils/http";

const r = Router();
r.options(["/api/web/session", "/api/web/send", "/api/web/messages", "/api/web/upload"], c.preflight);
r.post("/api/web/session", handle(c.session));
r.post("/api/web/send", handle(c.send));
r.get("/api/web/messages", handle(c.messages));
r.post("/api/web/upload", upload, handle(c.upload));
r.get("/api/web/widget.js", handle(c.widget));
export default r;
