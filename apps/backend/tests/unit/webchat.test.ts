// Phần thuần của khung chat web (không cần cơ sở dữ liệu): phiên khách có chữ ký, website được phép, giới hạn tần suất,
// ảnh khách, script nhúng, cổng bảo vệ. Chuyển từ test/webchat.test.ts.
import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
// Ảnh tải lên trong test ghi vào thư mục tạm, không làm bẩn data/media của dự án
process.env.KPCHAT_MEDIA_DIR = mkdtempSync(join(tmpdir(), "kpweb-"));
const { allowedOrigin, cleanInput, newSid, normOrigin, rateHit, validSid, webCfg, webUpload, WEB_LIMITS } = await import("../../src/lib/webchat");
const { readUpload, sniffImage } = await import("@kp/storage");
const { widgetScript } = await import("../../src/lib/webwidget");
const { isPublicPath } = await import("../../src/middlewares/public-paths");

const key = () => randomBytes(16).toString("hex");
const chOf = (input: Parameters<typeof cleanInput>[0]) => { const r = cleanInput({ name: "x", ...input }); assert.ok(r.ok); return { meta: r.meta }; };
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 73, 72, 68, 82]);
const JPG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70, 0, 1, 1]);
const WEBP = new Uint8Array([...Buffer.from("RIFF"), 4, 0, 0, 0, ...Buffer.from("WEBPVP8 ")]);

test("cấu hình khung chat: mặc định hợp lý, kiểm màu và website, chuẩn hóa địa chỉ", () => {
  assert.deepEqual(webCfg(chOf({})), { title: "Chat với shop", greeting: "Xin chào! Mình có thể giúp gì cho bạn?", color: "#1E3A8A", origins: [], position: "right" });
  assert.equal(cleanInput({ name: "" }).ok, false);
  assert.equal(cleanInput({ name: "x", color: "đỏ" }).ok, false);
  assert.equal(cleanInput({ name: "x", origins: "không phải địa chỉ ::" }).ok, false);
  assert.equal(cleanInput({ name: "x", origins: "ftp://a.com" }).ok, false);
  const ok = chOf({ origins: "xuxifruit.com\nhttps://Shop.LabanFood.com/trang?a=1, http://localhost:3000", position: "left", color: "#16A34A" });
  assert.deepEqual(webCfg(ok).origins, ["https://xuxifruit.com", "https://shop.labanfood.com", "http://localhost:3000"]);
  assert.equal(webCfg(ok).position, "left");
  assert.equal(normOrigin("javascript:alert(1)"), null);
});

test("phiên khách: mã có chữ ký, khóa nào chỉ dùng được với khóa đó, giả mạo bị từ chối", () => {
  const a = key(), b = key();
  const sid = newSid(a);
  assert.equal(validSid(a, sid), true);
  assert.equal(validSid(b, sid), false, "phiên của kênh khác không dùng được");
  const [r, sig] = sid.split(".");
  for (const bad of ["", "x", `${r}.`, `.${sig}`, `${r}.${sig}x`, `${r}.${sig}.extra`, `${r}x.${sig}`, `${"A".repeat(24)}.${sig}`, null, undefined, 123, "a".repeat(200)]) assert.equal(validSid(a, bad as never), false, String(bad));
  assert.notEqual(newSid(a), newSid(a));
});

test("website được phép (CORS): trống thì mọi website, có khai thì chỉ các website đó", () => {
  assert.equal(allowedOrigin(chOf({}), "https://bat-ky.com"), "*");
  const c2 = chOf({ origins: "https://xuxifruit.com" });
  assert.equal(allowedOrigin(c2, "https://xuxifruit.com"), "https://xuxifruit.com");
  assert.equal(allowedOrigin(c2, "https://ke-xau.com"), null);
  assert.equal(allowedOrigin(c2, "https://xuxifruit.com.ke-xau.com"), null);
  assert.equal(allowedOrigin(c2, "http://xuxifruit.com"), null, "khác giao thức");
  assert.equal(allowedOrigin(c2, null), "*");
});

test("giới hạn tần suất theo cửa sổ thời gian", () => {
  assert.equal(rateHit("b", 2, 1000, 0), true);
  assert.equal(rateHit("b", 2, 1000, 1), true);
  assert.equal(rateHit("b", 2, 1000, 2), false);
  assert.equal(rateHit("b", 2, 1000, 1500), true);
});

test("script nhúng: cú pháp hợp lệ, chứa khóa và địa chỉ, đọc KPS_CHAT, không chèn HTML, không đụng cookie", () => {
  const k = "a1b2c3d4".repeat(4);
  const js = widgetScript("https://chat.example.com/", k);
  assert.doesNotThrow(() => new Function(js), "script phải là JavaScript hợp lệ");
  assert.match(js, /BASE="https:\/\/chat\.example\.com"/, "bỏ dấu / cuối địa chỉ");
  assert.ok(js.includes(`KEY="${k}"`));
  assert.match(js, /window\.KPS_CHAT/);
  for (const l of ["vi", "en", "ko", "zh", "ru"]) assert.ok(js.includes(`${l}:{ph:`), l);
  assert.doesNotMatch(js, /document\.cookie/);
  assert.doesNotMatch(js, /innerHTML\s*=\s*(?!'<svg)/, "chỉ innerHTML cho biểu tượng cố định");
  assert.ok(js.length < 6000 * 3, "gọn");
  // địa chỉ có ký tự lạ không phá được chuỗi
  assert.doesNotThrow(() => new Function(widgetScript('https://a.com/"</script><script>alert(1)//', k)));
});

test("cổng bảo vệ: các API công khai của khung chat mở được khi KP Chat ra Internet, API quản trị vẫn khóa", () => {
  for (const p of ["/api/web/widget.js", "/api/web/session", "/api/web/messages", "/api/web/send", "/api/web/upload", `/api/media/${"a".repeat(32)}.webp`]) assert.equal(isPublicPath(p), true, p);
  for (const p of ["/api/web/", "/api/web/other", "/api/web/send/x", "/api/bot/webchat", "/api/bot", "/api/inbox", "/api/webhook/facebook"]) assert.equal(isPublicPath(p), false, p);
});

test("nhận dạng ảnh theo nội dung thật: jpg, png, webp; gif, svg, html và tệp rỗng bị loại", () => {
  assert.equal(sniffImage(PNG), "png");
  assert.equal(sniffImage(JPG), "jpg");
  assert.equal(sniffImage(WEBP), "webp");
  assert.equal(sniffImage(new Uint8Array(Buffer.from("GIF89a......"))), null);
  assert.equal(sniffImage(new Uint8Array(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>"))), null);
  assert.equal(sniffImage(new Uint8Array(Buffer.from("<html><script>alert(1)</script></html>"))), null);
  assert.equal(sniffImage(new Uint8Array([])), null);
});

test("khách tải ảnh: lưu được và đọc lại; sai loại, quá lớn, rỗng bị từ chối", async () => {
  const sid = newSid(key());
  const up = await webUpload(sid, PNG, "https://kp.example/", "1.1.1.1");
  assert.equal(up.ok, true, JSON.stringify(up));
  const url = up.ok ? up.url : "";
  assert.match(url, /^https:\/\/kp\.example\/api\/media\/[0-9a-f]{32}\.png$/);
  assert.ok(await readUpload(url.split("/").pop() as string), "tệp đã lưu và đọc lại được");
  assert.equal((await webUpload(sid, new Uint8Array(Buffer.from("GIF89a..........")), "https://kp.example")).ok, false);
  assert.equal((await webUpload(sid, new Uint8Array(Buffer.from("<svg onload=alert(1)>")), "https://kp.example")).ok, false);
  assert.equal((await webUpload(sid, new Uint8Array(0), "https://kp.example")).ok, false);
  const big = new Uint8Array(5 * 1024 * 1024 + 1); big.set(PNG);
  assert.equal((await webUpload(sid, big, "https://kp.example")).ok, false);
});

test("tải ảnh lên bị giới hạn tần suất theo phiên và theo địa chỉ IP", async () => {
  const k = key();
  const sid = newSid(k);
  const t = Date.now();
  for (let i = 0; i < WEB_LIMITS.uploadsPerSid10min; i++) assert.equal((await webUpload(sid, PNG, "https://kp.example", "", t)).ok, true, `lần ${i + 1}`);
  const r = await webUpload(sid, PNG, "https://kp.example", "", t);
  assert.equal(r.ok, false);
  assert.equal(r.ok ? 0 : r.status, 429);
  assert.equal((await webUpload(newSid(k), PNG, "https://kp.example", "", t + 600_001)).ok, true, "phiên khác không bị ảnh hưởng");
});

test("script nhúng có nút đính kèm (class riêng .katt, không dùng .kemo), xem trước ảnh, cỡ chữ ô nhập 16px, dùng dvh, giữ nguyên cấu trúc cũ", () => {
  const js = widgetScript("https://chat.example.com", "a".repeat(32));
  assert.doesNotThrow(() => new Function(js));
  assert.match(js, /className="katt"/);
  assert.doesNotMatch(js, /kemo|kepop/);
  assert.match(js, /image\/jpeg,image\/png,image\/webp/);
  assert.doesNotMatch(js, /capture/, "không ép chụp ảnh: điện thoại cho chọn cả máy ảnh lẫn thư viện");
  assert.match(js, /\/api\/web\/upload/);
  assert.match(js, /font-size:16px;outline:none/);
  assert.match(js, /100dvh/);
  for (const l of ["vi", "en", "ko", "zh", "ru"]) assert.match(js.slice(js.indexOf(`${l}:{ph:`)), /att:"[^"]+",ho:"[^"]+",rm:"[^"]+",big:"[^"]+",typ:"[^"]+"/, l);
  // cấu trúc DOM KP Shop dựa vào
  for (const sel of [".fab", ".panel", ".badge", "z-index:2147483000", 'sb.type="submit"', 'document.createElement("form")', 'document.createElement("input")']) assert.ok(js.includes(sel), sel);
  assert.ok(js.indexOf("form.appendChild(inp);form.appendChild(at);form.appendChild(sb)") > 0, "thứ tự trong form: ô nhập, nút ảnh, nút gửi");
});

test("script nhúng: có dòng báo chờ nhân viên (5 ngôn ngữ) và đọc handoff từ máy chủ", () => {
  const js = widgetScript("https://chat.example.com", "a".repeat(32));
  assert.doesNotThrow(() => new Function(js));
  assert.match(js, /r\.handoff/);
  assert.equal((js.match(/,ho:"/g) ?? []).length, 5);
});
