// Trường gắn thêm vào Request của Express (rawBody, caller khai báo ở @kp/server-kit)
import type { Actor } from "../lib/staff";

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      actor?: Actor; // nhân viên đã đăng nhập (middlewares/auth.middleware.ts)
    }
  }
}

export {};
