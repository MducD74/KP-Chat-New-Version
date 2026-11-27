// Bảng theo dõi hàng đợi (Bull Board) tại /admin/queues. Chỉ bật khi đặt QUEUE_BOARD_PASSWORD (tối thiểu 12 ký tự);
// đăng nhập bằng HTTP Basic (tên admin). Trang này là ứng dụng riêng của Bull Board nên không dùng token đăng nhập của KP Chat.
import { timingSafeEqual } from "node:crypto";
import { Router } from "express";
import { createBullBoard } from "@bull-board/api";
import { BullMQAdapter } from "@bull-board/api/bullMQAdapter";
import { ExpressAdapter } from "@bull-board/express";
import { Q, queue } from "../config/runtime";

const BASE = "/admin/queues";
const safeEq = (a: string, b: string) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); };

export function queueBoard(): Router {
  const r = Router();
  const pass = process.env.QUEUE_BOARD_PASSWORD;
  if (!pass) return r;
  if (pass.length < 12) {
    // Mật khẩu quá ngắn: không bật bảng, nhưng báo rõ thay vì để trang trả 404
    const why = `QUEUE_BOARD_PASSWORD quá ngắn (${pass.length} ký tự, cần tối thiểu 12): bảng theo dõi hàng đợi đang tắt`;
    console.warn(`[queues] ${why}`);
    r.get(BASE, (_req, res) => { res.status(503).type("text/plain; charset=utf-8").send(why); });
    return r;
  }
  const server = new ExpressAdapter();
  server.setBasePath(BASE);
  createBullBoard({ queues: Object.values(Q).map((n) => new BullMQAdapter(queue(n).queue)), serverAdapter: server });
  r.use(BASE, (req, res, next) => {
    const m = /^Basic\s+(.+)$/i.exec(req.headers.authorization ?? "");
    const [user, pw] = m ? Buffer.from(m[1], "base64").toString("utf8").split(":") : [];
    if (user === "admin" && pw !== undefined && safeEq(pw, pass)) return next();
    res.status(401).set("www-authenticate", 'Basic realm="KP Chat queues"').send("Cần đăng nhập");
  }, server.getRouter());
  return r;
}
