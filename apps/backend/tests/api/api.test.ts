// Kiểm API Express qua HTTP (supertest) trên Postgres thật (schema tạm) và Redis của docker:
// đăng nhập và cookie làm mới, quyền, ETag/304 của hộp thư, tải ảnh (tên tiếng Việt), CORS, /internal cần token service.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { generateServiceKeys } from "@kp/service-auth";
import { tempSchema } from "../helpers/pg";

const env = await tempSchema();
const skip = !env ? "chưa có Postgres (docker compose up -d)" : false;
if (env) {
  process.env.DATABASE_URL = `postgresql://kp:kp@localhost:5433/kpchat?schema=${env.schema}`;
  process.env.FRONTEND_URL = "http://localhost:5173";
  process.env.KP_DEMO_STAFF = "0";
  process.env.KPCHAT_MEDIA_DIR = mkdtempSync(path.join(tmpdir(), "kp-media-"));
  // Khóa service tạm cho test (không cần .env)
  if (!process.env.SERVICE_PRIVATE_KEY) Object.assign(process.env, { SERVICE_NAME: "backend", SERVICE_PRIVATE_KEY: generateServiceKeys().privateKey, SERVICE_PEERS: "{}" });
}
const { createApp } = await import("../../src/app");
const { createStaff } = await import("../../src/services/auth.service");
const { closeRuntime } = await import("../../src/config/runtime");
const { closeDb } = await import("../../src/config/database");
const app = env ? createApp() : (null as never);
after(async () => { await closeRuntime(); await closeDb(); await env?.drop(); });

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 73, 72, 68, 82]);
let admin = "", agent = "", cookie = "";

test("chuẩn bị: tạo quản trị và nhân viên", { skip }, async () => {
  const sys = { uid: "system", name: "Hệ thống", role: "admin" as const };
  assert.equal((await createStaff({ uid: "admin", email: "admin@kp.test", name: "Quản trị", role: "admin", password: "mat-khau-quan-tri" }, sys)).ok, true);
  assert.equal((await createStaff({ uid: "lan", email: "lan@kp.test", name: "Lan", role: "agent", password: "mat-khau-cua-lan" }, sys)).ok, true);
});

test("đăng nhập: sai mật khẩu 401; đúng thì có token và cookie làm mới (httpOnly, chỉ /api/auth, 30 ngày)", { skip }, async () => {
  assert.equal((await request(app).post("/api/auth/login").send({ email: "admin@kp.test", password: "sai-mat-khau" })).status, 401);
  const r = await request(app).post("/api/auth/login").send({ email: "admin@kp.test", password: "mat-khau-quan-tri" });
  assert.equal(r.status, 200);
  admin = r.body.accessToken;
  const set = String(r.headers["set-cookie"]);
  assert.match(set, /kp_rt=/);
  assert.match(set, /HttpOnly/);
  assert.match(set, /Path=\/api\/auth/);
  assert.match(set, /Max-Age=2592000/);
  cookie = set.split(";")[0];
  agent = (await request(app).post("/api/auth/login").send({ email: "lan@kp.test", password: "mat-khau-cua-lan" })).body.accessToken;
});

test("làm mới phiên bằng cookie; dùng lại cookie cũ thì bị từ chối", { skip }, async () => {
  const r = await request(app).post("/api/auth/refresh").set("cookie", cookie);
  assert.equal(r.status, 200);
  assert.ok(r.body.accessToken);
  await new Promise((x) => setTimeout(x, 11_000)); // quá thời gian cho phép hai tab làm mới cùng lúc
  assert.equal((await request(app).post("/api/auth/refresh").set("cookie", cookie)).status, 401);
});

test("không token: 401; /api/health công khai; quyền quản trị", { skip }, async () => {
  assert.equal((await request(app).get("/api/inbox")).status, 401);
  assert.equal((await request(app).get("/api/health")).status, 200);
  assert.equal((await request(app).get("/api/channels").set("authorization", `Bearer ${agent}`)).status, 403);
  assert.equal((await request(app).get("/api/channels").set("authorization", `Bearer ${admin}`)).status, 200);
});

test("hộp thư: có ETag, hỏi lại khi không đổi thì 304", { skip }, async () => {
  const H = { authorization: `Bearer ${admin}` };
  assert.equal((await request(app).post("/api/dev/seed").set(H)).status, 200);
  const a = await request(app).get("/api/inbox?status=all").set(H);
  assert.equal(a.status, 200);
  assert.equal(a.body.total, 4);
  const etag = a.headers.etag;
  assert.match(etag, /^W\//);
  assert.equal((await request(app).get("/api/inbox?status=all").set(H).set("if-none-match", etag)).status, 304);
  const t = await request(app).get(`/api/inbox/${encodeURIComponent("demo-fb:conv:u1")}`).set(H);
  assert.equal(t.status, 200);
  assert.equal(t.body.contact.name, "Nguyễn Minh Anh");
});

test("tải ảnh: tên tiếng Việt giữ nguyên, ảnh công khai đọc lại đúng nội dung", { skip }, async () => {
  const r = await request(app).post("/api/media").set("authorization", `Bearer ${admin}`).attach("file", PNG, { filename: "ảnh khách.png", contentType: "image/png" });
  assert.equal(r.status, 200);
  assert.equal(r.body.name, "ảnh khách.png");
  const p = new URL(r.body.url).pathname;
  const g = await request(app).get(p).buffer(true);
  assert.equal(g.status, 200);
  assert.equal(g.headers["content-type"], "image/png");
  assert.deepEqual(Buffer.from(g.body), PNG);
  assert.equal((await request(app).post("/api/media").set("authorization", `Bearer ${admin}`)).status, 400);
});

test("CORS: giao diện được phép, nơi khác không có header", { skip }, async () => {
  const ok = await request(app).options("/api/inbox").set("origin", "http://localhost:5173").set("access-control-request-method", "GET");
  assert.equal(ok.status, 204);
  assert.equal(ok.headers["access-control-allow-origin"], "http://localhost:5173");
  assert.match(String(ok.headers["access-control-expose-headers"]), /etag/);
  const bad = await request(app).get("/api/health").set("origin", "https://la.example");
  assert.equal(bad.headers["access-control-allow-origin"], undefined);
});

test("/internal cần token service; JSON hỏng 400; đường không có 404", { skip }, async () => {
  assert.equal((await request(app).get("/internal/channels")).status, 401);
  const bad = await request(app).post("/api/auth/login").set("content-type", "application/json").send("{hỏng");
  assert.equal(bad.status, 400);
  assert.equal((await request(app).get("/api/khong-co").set("authorization", `Bearer ${admin}`)).status, 404);
  const w = await request(app).get("/api/web/widget.js?key=khong-co");
  assert.equal(w.status, 404);
  assert.match(String(w.headers["content-type"]), /javascript/);
});
