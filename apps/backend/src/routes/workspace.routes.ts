// Người dùng, nhãn, nhóm kênh, mẫu trả lời, thư viện ảnh, ảnh, thống kê, nhật ký, cảnh báo
import { Router } from "express";
import * as c from "../controllers/workspace.controller";
import { requireAdmin } from "../middlewares/auth.middleware";
import { upload } from "../middlewares/upload.middleware";
import { handle } from "../utils/http";

const r = Router();
r.get("/api/me", handle(c.me));
r.post("/api/staff/ping", handle(c.ping));
r.post("/api/staff/away", handle(c.away));

r.get("/api/labels", handle(c.labels));
r.put("/api/labels", handle(c.saveLabels)); // service tự kiểm quyền quản trị (403 kèm thông báo riêng)
r.get("/api/channel-groups", handle(c.channelGroups));
r.put("/api/channel-groups", handle(c.saveChannelGroups));

r.get("/api/templates", handle(c.templates));
r.post("/api/templates", requireAdmin, handle(c.saveTpl));
r.delete("/api/templates", requireAdmin, handle(c.deleteTpl));
r.post("/api/templates/move", requireAdmin, handle(c.moveTpl));

r.get("/api/library", handle(c.library));
r.post("/api/library", requireAdmin, upload, handle(c.uploadLibrary));
r.post("/api/library/folders", requireAdmin, handle(c.addFolder));
r.patch("/api/library/folders", requireAdmin, handle(c.renameFolderCtl));
r.delete("/api/library/folders", requireAdmin, handle(c.deleteFolderCtl));
r.patch("/api/library/:id", requireAdmin, handle(c.updateItem));
r.delete("/api/library/:id", requireAdmin, handle(c.deleteItem));

r.post("/api/media", upload, handle(c.uploadMedia));
r.get("/api/media/:id", handle(c.media)); // công khai

r.get("/api/overview", requireAdmin, handle(c.overview));
r.get("/api/stats", handle(c.stats)); // nhân viên chỉ thấy số của mình (service tự ép)
r.get("/api/audit", requireAdmin, handle(c.audit));
r.get("/api/alerts", requireAdmin, handle(c.alerts));

r.post("/api/dev/seed", requireAdmin, handle(c.seed));
export default r;
