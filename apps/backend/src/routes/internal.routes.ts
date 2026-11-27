// API nội bộ cho các integration (token service đã được kiểm ở app.ts)
import { Router } from "express";
import * as c from "../controllers/internal.controller";
import { handle } from "../utils/http";

const r = Router();
r.post("/internal/channels/upsert", handle(c.upsert));
r.post("/internal/channels/:id/conn", handle(c.conn));
r.get("/internal/channels", handle(c.list));
r.get("/internal/channels/:id", handle(c.get));
export default r;
