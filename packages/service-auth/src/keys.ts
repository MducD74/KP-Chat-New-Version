// Khóa Ed25519 của từng service. Lưu trong biến môi trường dạng base64 một dòng (DER), để dán vào Render cho tiện:
//   SERVICE_PRIVATE_KEY = base64(PKCS8 DER) của chính service
//   SERVICE_PEERS       = JSON {"tên-service": "base64(SPKI DER)"}: khóa công khai của các service mà service này tin
import { createPrivateKey, createPublicKey, generateKeyPairSync, type KeyObject } from "node:crypto";

export const privateKeyFromB64 = (b64: string): KeyObject =>
  createPrivateKey({ key: Buffer.from(b64.trim(), "base64"), format: "der", type: "pkcs8" });
export const publicKeyFromB64 = (b64: string): KeyObject =>
  createPublicKey({ key: Buffer.from(b64.trim(), "base64"), format: "der", type: "spki" });

export function generateServiceKeys(): { privateKey: string; publicKey: string } {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  return {
    privateKey: privateKey.export({ format: "der", type: "pkcs8" }).toString("base64"),
    publicKey: publicKey.export({ format: "der", type: "spki" }).toString("base64"),
  };
}

export function parsePeers(json: string | undefined): Record<string, KeyObject> {
  if (!json?.trim()) return {};
  let raw: unknown;
  try { raw = JSON.parse(json); } catch { throw new Error("SERVICE_PEERS không phải JSON hợp lệ"); }
  const out: Record<string, KeyObject> = {};
  for (const [name, b64] of Object.entries(raw as Record<string, string>)) out[name] = publicKeyFromB64(b64);
  return out;
}
