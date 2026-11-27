import test from "node:test";
import assert from "node:assert/strict";
import { ServiceAuth, generateServiceKeys, memoryReplayGuard, privateKeyFromB64, publicKeyFromB64, routeAllowed, ServiceAuthError } from "../src/index";

const kb = generateServiceKeys(), kf = generateServiceKeys(), kx = generateServiceKeys();
const backend = new ServiceAuth({ name: "backend", privateKey: privateKeyFromB64(kb.privateKey), peers: { "integration-fb": publicKeyFromB64(kf.publicKey) }, replay: memoryReplayGuard() });
const fb = new ServiceAuth({ name: "integration-fb", privateKey: privateKeyFromB64(kf.privateKey), peers: { backend: publicKeyFromB64(kb.publicKey) } });
// Kẻ giả mạo dùng tên integration-fb nhưng khóa khác
const evil = new ServiceAuth({ name: "integration-fb", privateKey: privateKeyFromB64(kx.privateKey), peers: {} });

const req = async (who: ServiceAuth, aud = "backend", method = "POST", path = "/internal/channels/upsert", body = '{"a":1}') =>
  ({ authorization: `Bearer ${await who.signRequest(aud, method, path, body)}`, method, pathWithQuery: path, body });

const rejects = (p: Promise<unknown>, re: RegExp) =>
  assert.rejects(p, (e: unknown) => e instanceof ServiceAuthError && re.test((e as Error).message));

test("token hợp lệ được chấp nhận và biết service gọi", async () => {
  const id = await backend.verifyRequest(await req(fb));
  assert.equal(id.iss, "integration-fb");
});

test("thiếu token, khóa lạ, sai aud bị từ chối", async () => {
  await rejects(backend.verifyRequest({ method: "GET", pathWithQuery: "/internal/x" }), /Thiếu token/);
  await rejects(backend.verifyRequest(await req(evil)), /không hợp lệ/);
  await rejects(backend.verifyRequest(await req(fb, "integration-zalo")), /không hợp lệ/);
  await rejects(backend.verifyRequest({ authorization: "Bearer abc.def.ghi", method: "GET", pathWithQuery: "/" }), /hỏng|tin cậy/);
});

test("đổi method, path hoặc body thì bị từ chối", async () => {
  await rejects(backend.verifyRequest({ ...(await req(fb)), method: "DELETE" }), /method/);
  await rejects(backend.verifyRequest({ ...(await req(fb)), pathWithQuery: "/internal/other" }), /đường dẫn/);
  await rejects(backend.verifyRequest({ ...(await req(fb)), body: '{"a":2}' }), /bị sửa/);
});

test("dùng lại cùng token bị từ chối", async () => {
  const r = await req(fb);
  await backend.verifyRequest(r);
  await rejects(backend.verifyRequest(r), /đã được dùng/);
});

test("phong bì job: đúng nguồn và chữ ký", () => {
  const env = fb.signEnvelope("kp-inbound", { x: 1 });
  assert.deepEqual(backend.openEnvelope("kp-inbound", env, ["integration-fb"]), { x: 1 });
  assert.throws(() => backend.openEnvelope("kp-inbound", env, ["integration-zalo"]), /không được gửi/);
  assert.throws(() => backend.openEnvelope("kp-outbound-fb", env, ["integration-fb"]), /Chữ ký job sai/);
  assert.throws(() => backend.openEnvelope("kp-inbound", { ...env, data: { x: 2 } }, ["integration-fb"]), /Chữ ký job sai/);
  assert.throws(() => backend.openEnvelope("kp-inbound", evil.signEnvelope("kp-inbound", { x: 1 }), ["integration-fb"]), /Chữ ký job sai/);
  const own = backend.signEnvelope("kp-bot", { c: "1" });
  assert.deepEqual(backend.openEnvelope("kp-bot", own, ["backend"]), { c: "1" });
});

test("allow-list route", () => {
  const allow = { "integration-fb": ["POST /internal/channels/upsert", "GET /internal/channels", "* /internal/media/*", "DELETE /internal/c/:id"] };
  assert.ok(routeAllowed(allow, "integration-fb", "POST", "/internal/channels/upsert"));
  assert.ok(routeAllowed(allow, "integration-fb", "GET", "/internal/channels?kind=facebook"));
  assert.ok(routeAllowed(allow, "integration-fb", "DELETE", "/internal/media/abc"));
  assert.ok(routeAllowed(allow, "integration-fb", "DELETE", "/internal/c/x1"));
  assert.ok(!routeAllowed(allow, "integration-fb", "DELETE", "/internal/c/x1/y"));
  assert.ok(!routeAllowed(allow, "integration-fb", "GET", "/internal/channels/upsert"));
  assert.ok(!routeAllowed(allow, "integration-zalo", "GET", "/internal/channels"));
});
