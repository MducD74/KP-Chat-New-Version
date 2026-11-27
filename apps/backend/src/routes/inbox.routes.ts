// Hộp thư và thao tác trên hội thoại (/api/inbox/*)
import { Router } from "express";
import * as c from "../controllers/inbox.controller";
import { handle } from "../utils/http";

const r = Router();
r.get("/api/inbox", handle(c.list));
r.get("/api/inbox/search", handle(c.search));
r.get("/api/inbox/media", handle(c.tiktokMedia)); // đặt trước /:id
r.get("/api/inbox/:id", handle(c.thread));
r.patch("/api/inbox/:id", handle(c.update));
r.post("/api/inbox/:id/bot", handle(c.bot));
r.get("/api/inbox/:id/draft", handle(c.getDraft));
r.post("/api/inbox/:id/draft", handle(c.postDraft));
r.put("/api/inbox/:id/info", handle(c.info));
r.post("/api/inbox/:id/note", handle(c.note));
r.post("/api/inbox/:id/open", handle(c.open));
r.post("/api/inbox/:id/profile", handle(c.profile));
r.post("/api/inbox/:id/read", handle(c.read));
r.post("/api/inbox/:id/send", handle(c.send));
r.post("/api/inbox/:id/task", handle(c.addTask));
r.patch("/api/inbox/:id/task", handle(c.doneTask));
r.delete("/api/inbox/:id/task", handle(c.removeTask));
r.post("/api/inbox/:id/typing", handle(c.typing));
export default r;
