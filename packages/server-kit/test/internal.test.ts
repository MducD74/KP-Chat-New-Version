// Kiểm /internal/* qua HTTP thật (supertest): thiếu token, sai route, sửa body, đúng route.
import test from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import { ServiceAuth, generateServiceKeys, memoryReplayGuard, privateKeyFromB64, publicKeyFromB64 } from "@kp/service-auth";
import { createServer, finalHandlers, protectInternal } from "../src/index";

const kb = generateServiceKeys(), kf = generateServiceKeys(), kz = generateServiceKeys();
const backend = new ServiceAuth({ name: "backend", privateKey: privateKeyFromB64(kb.privateKey), peers: { "integration-fb": publicKeyFromB64(kf.publicKey), "integration-zalo": publicKeyFromB64(kz.publicKey) }, replay: memoryReplayGuard() });
const fb = new ServiceAuth({ name: "integration-fb", privateKey: privateKeyFromB64(kf.privateKey), peers: {} });
const zalo = new ServiceAuth({ name: "integration-zalo", privateKey: privateKeyFromB64(kz.privateKey), peers: {} });

const app = createServer({ name: "backend" });
app.use(protectInternal(backend, { "integration-fb": ["POST /internal/channels/upsert"], "integration-zalo": [] }));
app.post("/internal/channels/upsert", (req, res) => { res.json({ ok: true, caller: req.caller, body: req.body }); });
app.get("/api/health", (_req, res) => { res.json({ ok: true }); });
finalHandlers(app);

const call = async (who: ServiceAuth | null, body: unknown, tamper?: string) => {
  const raw = JSON.stringify(body);
  const r = request(app).post("/internal/channels/upsert").set("content-type", "application/json");
  if (who) r.set("authorization", `Bearer ${await who.signRequest("backend", "POST", "/internal/channels/upsert", raw)}`);
  return r.send(tamper ?? raw);
};

test("route công khai không cần token", async () => {
  assert.equal((await request(app).get("/api/health")).status, 200);
});

test("không token: 401", async () => {
  assert.equal((await call(null, { a: 1 })).status, 401);
});

test("đúng service, đúng route: 200 và biết ai gọi", async () => {
  const r = await call(fb, { a: 1 });
  assert.equal(r.status, 200);
  assert.equal(r.body.caller, "integration-fb");
  assert.deepEqual(r.body.body, { a: 1 });
});

test("body bị sửa: 401", async () => {
  assert.equal((await call(fb, { a: 1 }, JSON.stringify({ a: 2 }))).status, 401);
});

test("service không được phép route này: 403", async () => {
  assert.equal((await call(zalo, { a: 1 })).status, 403);
});

test("JSON hỏng: 400 kèm thông báo tiếng Việt; route không có: 404", async () => {
  const r = await request(app).post("/api/health").set("content-type", "application/json").send("{hỏng");
  assert.equal(r.status, 400);
  assert.equal(r.body.error, "JSON không hợp lệ");
  assert.equal((await request(app).get("/khong-co")).status, 404);
});
