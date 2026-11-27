// Kho ảnh/tệp của KP Chat. 2.0 ghi vào data/media trên ổ đĩa; 3.0 các service không dùng chung ổ đĩa nên dùng
// object storage (Cloudflare R2, API giống S3). Khi chạy local không đặt R2 thì dùng thư mục (giống 2.0).
//
// Tên tệp giữ đúng quy tắc cũ: 32 ký tự hex ngẫu nhiên + đuôi (jpg/png/webp). Ảnh được phục vụ công khai qua
// backend tại /api/media/<tên>, nên link ảnh trong tin cũ vẫn dùng được.
import { promises as fs } from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { S3Client, GetObjectCommand, PutObjectCommand, DeleteObjectCommand, HeadObjectCommand } from "@aws-sdk/client-s3";

export interface StorageDriver {
  put(key: string, bytes: Uint8Array, mime: string): Promise<void>;
  get(key: string): Promise<Buffer | null>;
  delete(key: string): Promise<void>;
  exists(key: string): Promise<boolean>;
}

export function localDriver(dir: string): StorageDriver {
  const p = (k: string) => path.join(dir, k);
  return {
    async put(k, bytes) { await fs.mkdir(dir, { recursive: true }); await fs.writeFile(p(k), bytes); },
    async get(k) { try { return await fs.readFile(p(k)); } catch { return null; } },
    async delete(k) { await fs.rm(p(k), { force: true }); },
    async exists(k) { return fs.stat(p(k)).then((s) => s.isFile(), () => false); },
  };
}

// R2: R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET (hoặc S3_ENDPOINT cho nhà cung cấp S3 khác)
export function s3Driver(o: { endpoint: string; bucket: string; accessKeyId: string; secretAccessKey: string; region?: string; prefix?: string }): StorageDriver {
  const s3 = new S3Client({ endpoint: o.endpoint, region: o.region ?? "auto", credentials: { accessKeyId: o.accessKeyId, secretAccessKey: o.secretAccessKey } });
  const key = (k: string) => (o.prefix ?? "media/") + k;
  return {
    async put(k, bytes, mime) {
      await s3.send(new PutObjectCommand({ Bucket: o.bucket, Key: key(k), Body: bytes, ContentType: mime, CacheControl: "public, max-age=31536000, immutable" }));
    },
    async get(k) {
      try {
        const r = await s3.send(new GetObjectCommand({ Bucket: o.bucket, Key: key(k) }));
        return r.Body ? Buffer.from(await r.Body.transformToByteArray()) : null;
      } catch (e) {
        if ((e as { name?: string }).name === "NoSuchKey") return null;
        throw e;
      }
    },
    async delete(k) { await s3.send(new DeleteObjectCommand({ Bucket: o.bucket, Key: key(k) })); },
    async exists(k) {
      try { await s3.send(new HeadObjectCommand({ Bucket: o.bucket, Key: key(k) })); return true; } catch { return false; }
    },
  };
}

let driver: StorageDriver | undefined;
export function storage(): StorageDriver {
  if (driver) return driver;
  const env = process.env;
  const endpoint = env.S3_ENDPOINT || (env.R2_ACCOUNT_ID ? `https://${env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com` : "");
  if (endpoint && env.R2_BUCKET && env.R2_ACCESS_KEY_ID && env.R2_SECRET_ACCESS_KEY) {
    driver = s3Driver({ endpoint, bucket: env.R2_BUCKET, accessKeyId: env.R2_ACCESS_KEY_ID, secretAccessKey: env.R2_SECRET_ACCESS_KEY });
  } else {
    if (env.NODE_ENV === "production" && env.KPCHAT_ALLOW_LOCAL_MEDIA !== "1") throw new Error("Thiếu cấu hình R2 (R2_ACCOUNT_ID, R2_BUCKET, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY)");
    driver = localDriver(env.KPCHAT_MEDIA_DIR ?? path.join(process.cwd(), "data", "media"));
  }
  return driver;
}
export const setStorage = (d: StorageDriver | undefined) => void (driver = d);

// Kho trong bộ nhớ (test)
export function memoryDriver(): StorageDriver & { files: Map<string, Buffer> } {
  const files = new Map<string, Buffer>();
  return {
    files,
    async put(k, b) { files.set(k, Buffer.from(b)); },
    async get(k) { return files.get(k) ?? null; },
    async delete(k) { files.delete(k); },
    async exists(k) { return files.has(k); },
  };
}

// ---------- Quy tắc ảnh (giữ nguyên từ 2.0 src/core/media.ts) ----------
export const MAX_UPLOAD = 3 * 1024 * 1024; // 3MB (giới hạn ảnh của TikTok; Zalo chỉ 1MB)
export const MAX_VISITOR_IMAGE = 5 * 1024 * 1024; // ảnh khách gửi từ khung chat web hoặc ảnh tải về từ kênh
const TYPES: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png" };
export const MIME: Record<string, string> = { jpg: "image/jpeg", png: "image/png", webp: "image/webp" };
const NAME = /^[0-9a-f]{32}\.(jpg|png|webp)$/;
export const isMediaName = (id: string) => NAME.test(id);
const newName = (ext: string) => randomBytes(16).toString("hex") + "." + ext;

export async function saveUpload(bytes: Uint8Array, mime: string): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  const ext = TYPES[mime];
  if (!ext) return { ok: false, error: "Chỉ nhận ảnh jpg hoặc png" };
  if (bytes.byteLength > MAX_UPLOAD) return { ok: false, error: "Ảnh lớn hơn 3MB" };
  if (bytes.byteLength === 0) return { ok: false, error: "Tệp rỗng" };
  const id = newName(ext);
  await storage().put(id, bytes, MIME[ext]);
  return { ok: true, id };
}

export async function readUpload(id: string): Promise<{ bytes: Buffer; mime: string } | null> {
  const m = NAME.exec(id); // chặn đường dẫn lạ
  if (!m) return null;
  const bytes = await storage().get(id).catch(() => null);
  return bytes ? { bytes, mime: MIME[m[1]] } : null;
}

export async function deleteUpload(file: string): Promise<void> {
  if (!NAME.test(file)) return;
  await storage().delete(file);
}

// Nhận dạng định dạng ảnh theo nội dung thật của tệp (không tin loại tệp khách khai): jpg, png, webp.
export function sniffImage(b: Uint8Array): "jpg" | "png" | "webp" | null {
  if (b.length > 11 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "jpg";
  if (b.length > 11 && [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((v, i) => b[i] === v)) return "png";
  const tag = (o: number, t: string) => [...t].every((c, i) => b[o + i] === c.charCodeAt(0));
  if (b.length > 11 && tag(0, "RIFF") && tag(8, "WEBP")) return "webp";
  return null;
}

// Ảnh khách tải lên (web chat) hoặc ảnh tải về từ CDN của kênh: jpg, png hoặc webp, tối đa 5MB.
export async function saveVisitorImage(bytes: Uint8Array): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  if (bytes.byteLength === 0) return { ok: false, error: "Tệp rỗng" };
  if (bytes.byteLength > MAX_VISITOR_IMAGE) return { ok: false, error: "Ảnh lớn hơn 5MB" };
  const ext = sniffImage(bytes);
  if (!ext) return { ok: false, error: "Chỉ nhận ảnh jpg, png hoặc webp" };
  const id = newName(ext);
  await storage().put(id, bytes, MIME[ext]);
  return { ok: true, id };
}

export async function uploadExists(id: string): Promise<boolean> {
  if (!NAME.test(id)) return false;
  return storage().exists(id).catch(() => false);
}

// Địa chỉ công khai của ảnh (backend phục vụ /api/media/<id>)
export const mediaUrl = (backendPublicUrl: string, id: string) => `${backendPublicUrl.replace(/\/+$/, "")}/api/media/${id}`;
