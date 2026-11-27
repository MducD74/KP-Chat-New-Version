// Phần dùng chung cho mọi service Node (Express 5): tạo ứng dụng (giữ raw body để kiểm chữ ký), bảo vệ /internal/* bằng
// token service, xử lý lỗi, kết nối Redis, đọc cổng, tắt êm.
import express, { type Express, type NextFunction, type Request, type Response } from "express";
import type { Server } from "node:http";
import { Redis } from "ioredis";
import { ServiceAuth, ServiceAuthError, redisReplayGuard, routeAllowed, type AllowList } from "@kp/service-auth";

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      rawBody?: string; // body gốc (chuỗi) của JSON và text/plain: kiểm chữ ký webhook, băm body của token service
      caller?: string; // service đã gọi (khi qua /internal)
    }
  }
}

export const portOf = (fallback: number) => Number(process.env.PORT || fallback);

export function redisClient(url = process.env.REDIS_URL ?? "redis://localhost:6379"): Redis {
  return new Redis(url, { maxRetriesPerRequest: null, lazyConnect: false });
}

// Lỗi có mã HTTP: ném ra trong route, errorHandler trả { ok:false, error } với đúng mã
export class HttpError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

export interface KitOptions {
  name: string;
  bodyLimit?: string; // ví dụ "5mb"
}

// Giữ chuỗi gốc của body (express.json/text gọi verify trước khi parse)
const keepRaw = (req: Request, _res: Response, buf: Buffer) => { req.rawBody = buf.toString("utf8"); };

export function createServer(o: KitOptions): Express {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", true); // Render đứng sau proxy: dùng X-Forwarded-* cho địa chỉ, giao thức, IP
  app.set("etag", false); // route tự quyết ETag (hộp thư tự tính và trả 304)
  app.set("query parser", "simple");
  const limit = o.bodyLimit ?? "2mb";
  app.use(express.json({ limit, verify: keepRaw }));
  app.use(express.text({ limit, type: "text/plain", verify: keepRaw }));
  // Không có body thì vẫn có rawBody rỗng (để băm token service khớp)
  app.use((req, _res, next) => { req.rawBody ??= ""; next(); });
  return app;
}

// Ghi nhật ký mỗi yêu cầu (một dòng), tắt khi chạy test
export function requestLog(name: string) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (process.env.NODE_ENV === "test") return next();
    const t = performance.now();
    res.on("finish", () => {
      if (process.env.LOG_LEVEL === "warn" && res.statusCode < 400) return;
      console.info(`[${name}] ${req.method} ${req.originalUrl.split("?")[0]} ${res.statusCode} ${Math.round(performance.now() - t)}ms`);
    });
    next();
  };
}

// Đặt SAU cùng: route không có thì 404, lỗi thì trả { ok:false, error } với đúng mã
export function finalHandlers(app: Express) {
  app.use((req: Request, res: Response) => {
    res.status(404).json({ ok: false, error: `Không có ${req.method} ${req.originalUrl.split("?")[0]}` });
  });
  app.use((err: Error & { status?: number; statusCode?: number; type?: string }, req: Request, res: Response, _next: NextFunction) => {
    let status = err instanceof ServiceAuthError ? err.status : err instanceof HttpError ? err.status : err.statusCode ?? err.status ?? 500;
    let message = err.message;
    if (err.type === "entity.parse.failed") { status = 400; message = "JSON không hợp lệ"; }
    if (err.type === "entity.too.large") { status = 413; message = "Nội dung gửi lên quá lớn"; }
    if (status >= 500) console.error(`[lỗi] ${req.method} ${req.originalUrl}:`, err);
    if (res.headersSent) return;
    res.status(status).json({ ok: false, error: status >= 500 && process.env.NODE_ENV === "production" ? "Lỗi máy chủ" : message });
  });
}

// Bảo vệ mọi route /internal/*: phải có token service hợp lệ, và service gọi phải được phép gọi route đó.
// Đặt sau bước đọc body (cần rawBody để kiểm băm body).
export function protectInternal(auth: ServiceAuth, allow: AllowList, prefix = "/internal/") {
  return async (req: Request, _res: Response, next: NextFunction) => {
    if (!req.originalUrl.startsWith(prefix)) return next();
    const id = await auth.verifyRequest({
      authorization: req.headers.authorization,
      method: req.method,
      pathWithQuery: req.originalUrl,
      body: req.rawBody ?? "",
    });
    if (!routeAllowed(allow, id.iss, req.method, req.originalUrl)) throw new ServiceAuthError(`${id.iss} không được gọi ${req.method} ${req.originalUrl.split("?")[0]}`, 403);
    req.caller = id.iss;
    next();
  };
}

// ServiceAuth đọc từ env, chống dùng lại token bằng Redis
export function serviceAuthFromEnv(redis?: Redis): ServiceAuth {
  return ServiceAuth.fromEnv(process.env, redis ? redisReplayGuard(redis) : undefined);
}

// Địa chỉ công khai của chính service (link webhook, link chuyển hướng OAuth, link ảnh)
export function publicBaseOf(req: Request, envUrl?: string): string {
  if (envUrl) return envUrl.replace(/\/+$/, "");
  const proto = String(req.headers["x-forwarded-proto"] ?? "").split(",")[0] || req.protocol;
  const host = (req.headers["x-forwarded-host"] as string | undefined) ?? req.headers.host ?? "localhost";
  return `${proto}://${host}`;
}

// Chuỗi query gốc (giữ nguyên mã hóa) của yêu cầu, không có dấu "?"
export const rawQuery = (req: Request) => (req.originalUrl.includes("?") ? req.originalUrl.slice(req.originalUrl.indexOf("?") + 1) : "");

// Lắng nghe cổng và trả về server (để đóng khi tắt)
export function listen(app: Express, port: number): Promise<Server> {
  return new Promise((resolve, reject) => {
    const s = app.listen(port, "0.0.0.0", (err?: Error) => (err ? reject(err) : resolve(s)));
  });
}
export const closeServer = (s: Server) => new Promise<void>((r) => s.close(() => r()));

// Tắt êm khi Render gửi SIGTERM (deploy mới): đóng server và các tài nguyên
export function onShutdown(fn: () => Promise<unknown>) {
  let done = false;
  const run = async () => {
    if (done) return;
    done = true;
    try { await fn(); } finally { process.exit(0); }
  };
  process.once("SIGTERM", run);
  process.once("SIGINT", run);
}

// Đọc biến môi trường bắt buộc
export function need(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Thiếu biến môi trường ${name}`);
  return v;
}

// Bọc handler bất đồng bộ: giá trị trả về (nếu chưa gửi gì) được gửi dạng JSON. Lỗi ném ra tới errorHandler (Express 5).
export const handle = (fn: (req: Request, res: Response) => unknown) => async (req: Request, res: Response) => {
  const out = await fn(req, res);
  if (out !== undefined && out !== res && !res.headersSent) res.json(out);
};
