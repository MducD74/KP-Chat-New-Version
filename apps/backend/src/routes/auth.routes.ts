// Đăng nhập và quản lý nhân viên
import { Router } from "express";
import * as c from "../controllers/auth.controller";
import { requireAdmin } from "../middlewares/auth.middleware";
import { handle } from "../utils/http";

const r = Router();
r.post("/api/auth/login", handle(c.login));
r.post("/api/auth/refresh", handle(c.refresh));
r.post("/api/auth/logout", handle(c.logout));
r.post("/api/auth/password", handle(c.changePassword));
r.get("/api/staff", requireAdmin, handle(c.listStaff));
r.post("/api/staff", requireAdmin, handle(c.createStaff));
r.patch("/api/staff/:uid", requireAdmin, handle(c.updateStaff));
export default r;
