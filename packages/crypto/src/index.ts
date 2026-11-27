// Mã hóa dữ liệu bí mật khi lưu (AES-256-GCM) và chữ ký HMAC. Lấy nguyên từ 2.0 (src/core/secret.ts).
// Mỗi service có KPCHAT_SECRET_KEY riêng (đặt giá trị khác nhau trên Render), nên token của integration này
// không giải mã được bằng khóa của service khác.
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from "node:crypto";

export function secretKey(raw: string | undefined = process.env.KPCHAT_SECRET_KEY): Buffer {
  if (!raw) {
    if (process.env.NODE_ENV === "production") throw new Error("Thiếu KPCHAT_SECRET_KEY");
    // Chỉ để chạy thử local; production bắt buộc đặt khóa riêng.
    return createHash("sha256").update("kp-chat-local-dev-only").digest();
  }
  return createHash("sha256").update(raw).digest();
}

export function encryptJson(value: unknown, key: Buffer = secretKey()): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv);
  const enc = Buffer.concat([c.update(JSON.stringify(value), "utf8"), c.final()]);
  return [iv, c.getAuthTag(), enc].map((b) => b.toString("base64")).join(".");
}

export function decryptJson<T>(blob: string, key: Buffer = secretKey()): T {
  const [iv, tag, enc] = blob.split(".").map((p) => Buffer.from(p, "base64"));
  const d = createDecipheriv("aes-256-gcm", key, iv);
  d.setAuthTag(tag);
  return JSON.parse(Buffer.concat([d.update(enc), d.final()]).toString("utf8")) as T;
}

// Chữ ký HMAC-SHA256 (hex) bằng khóa máy chủ, để ký mã phiên khách trên web mà không cần lưu gì trong kho.
export function signHmac(data: string, key: Buffer = secretKey()): string {
  return createHmac("sha256", key).update(data).digest("hex");
}

export const sha256Hex = (data: string | Uint8Array) => createHash("sha256").update(data).digest("hex");
export const sha256B64u = (data: string | Uint8Array) => createHash("sha256").update(data).digest("base64url");
