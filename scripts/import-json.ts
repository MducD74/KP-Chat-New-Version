// Chuyển dữ liệu của KP Chat 2.0 (data/chat.json) sang Postgres của 3.0.
//
//   DATABASE_URL=postgresql://...  (không cần ?schema=)
//   OLD_SECRET_KEY=<KPCHAT_SECRET_KEY của 2.0>      giải mã token cũ
//   BACKEND_SECRET_KEY / FB_SECRET_KEY / ZALO_SECRET_KEY / TIKTOK_SECRET_KEY = KPCHAT_SECRET_KEY mới của từng service
//   npm run import:json -- --file ../KP-Chat-2.0/data/chat.json [--media ../KP-Chat-2.0/data/media] [--dry]
//
// Phân chia:
//   backend:            kênh, khách, hội thoại, tin, mẫu, thư viện, nhãn, chatbot, nhật ký... + khóa Anthropic (mã hóa lại).
//                       Ghi vào các bảng chuẩn hóa bằng cùng bộ chép với migration 06 (apps/backend/src/seeders/legacy.ts).
//   integration_fb:     token Page Meta (static:<kênh>)          -> channel_tokens, loại static
//   integration_zalo:   token Zalo OA (<kênh>), phiên Zalo cá nhân (zalo-p:<kênh>, đang tắt theo guardrails) -> rotating, zalo_session
//   integration_tiktok: token TikTok (<kênh>)                     -> rotating
//   Bỏ: trạng thái OAuth và phiên chọn Page đang dở (chỉ sống 15 phút).
// Ảnh (--media): đẩy lên kho ảnh đang cấu hình (R2 nếu có biến R2_*, không thì thư mục KPCHAT_MEDIA_DIR), giữ nguyên tên tệp.
// Chạy lại an toàn: dòng đã có (trùng mã) thì bỏ qua, không tạo trùng. Nhân viên KHÔNG được chuyển (2.0 chỉ có người dùng thử): tạo tài khoản
// bằng npm run staff:create với --uid trùng mã cũ (lan, hai...) để giữ người phụ trách hội thoại.
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { Sequelize } from "sequelize";
import { decryptJson, encryptJson, secretKey } from "@kp/crypto";
import { storage } from "@kp/storage";
import { connect, migrateUp as migrateIntegration } from "../packages/integration-kit/src/db";
import { migrateUp } from "../apps/backend/src/migrations";
import { importLegacy, type LegacyDB } from "../apps/backend/src/seeders/legacy";

const arg = (k: string) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : undefined; };
const dry = process.argv.includes("--dry");
const file = arg("file");
if (!file) { console.error("Cần --file <đường dẫn chat.json>"); process.exit(1); }
const need = (k: string) => { const v = process.env[k]; if (!v) { console.error(`Thiếu biến môi trường ${k}`); process.exit(1); } return v; };

type Rec = Record<string, Record<string, unknown>>;
const db = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown> & { channels: Rec; secrets?: Record<string, string> };
const kindOf = (channelId: string) => (db.channels[channelId] as { kind?: string } | undefined)?.kind;

// ---------- Tách bí mật ----------
const oldKey = secretKey(need("OLD_SECRET_KEY"));
const keys = {
  backend: secretKey(need("BACKEND_SECRET_KEY")),
  integration_fb: secretKey(need("FB_SECRET_KEY")),
  integration_zalo: secretKey(need("ZALO_SECRET_KEY")),
  integration_tiktok: secretKey(need("TIKTOK_SECRET_KEY")),
};
type Target = keyof typeof keys;
type Token = { channelId: string; type: "static" | "rotating" | "zalo_session"; value: string };
const backendSecrets: Record<string, string> = {};
const tokens: Record<Exclude<Target, "backend">, Token[]> = { integration_fb: [], integration_zalo: [], integration_tiktok: [] };
const dropped: string[] = [];
for (const [k, blob] of Object.entries(db.secrets ?? {})) {
  let target: Target | null = null, tok: Omit<Token, "value"> | null = null;
  if (k === "bot:anthropic") target = "backend";
  else if (k.startsWith("static:")) { target = "integration_fb"; tok = { channelId: k.slice(7), type: "static" }; }
  else if (k.startsWith("zalo-p:")) { target = "integration_zalo"; tok = { channelId: k.slice(7), type: "zalo_session" }; }
  else if (k.startsWith("oauth-state:") || k.startsWith("meta-pick:")) { dropped.push(k.split(":")[0]); continue; }
  else if (kindOf(k) === "zalo_oa") { target = "integration_zalo"; tok = { channelId: k, type: "rotating" }; }
  else if (kindOf(k) === "tiktok") { target = "integration_tiktok"; tok = { channelId: k, type: "rotating" }; }
  if (!target) { dropped.push(k); continue; }
  let value: string;
  try {
    value = encryptJson(decryptJson(blob, oldKey), keys[target]);
  } catch {
    console.error(`Không giải mã được ${k}: OLD_SECRET_KEY có đúng khóa của 2.0 không?`);
    process.exit(1);
  }
  if (target === "backend") backendSecrets[k] = value;
  else tokens[target].push({ ...tok!, value });
}

// ---------- Kênh: tình trạng kết nối (3.0 lưu ở kênh, do integration báo; lúc chuyển thì suy từ token có sẵn) ----------
for (const [id, ch] of Object.entries(db.channels)) {
  const c = ch as { kind: string; externalId?: string; conn?: unknown };
  if (c.kind === "facebook" || c.kind === "instagram") c.conn = { status: db.secrets?.[`static:${id}`] ? "connected" : "no_token", at: Date.now() };
  else if ((c.kind === "zalo_oa" || c.kind === "tiktok") && db.secrets?.[id]) {
    const t = decryptJson<{ accessExpiresAt: number; refreshExpiresAt: number }>(db.secrets[id], oldKey);
    c.conn = { status: "connected", accessExpiresAt: t.accessExpiresAt, refreshExpiresAt: t.refreshExpiresAt, at: Date.now() };
  }
}

const count = (k: string) => Object.keys((db[k] as object) ?? {}).length;
console.log(`Đọc ${file}: ${count("channels")} kênh, ${count("contacts")} khách, ${count("conversations")} hội thoại, ${count("messages")} tin`);
console.log(`Bí mật: backend ${Object.keys(backendSecrets).length}, fb ${tokens.integration_fb.length}, zalo ${tokens.integration_zalo.length}, tiktok ${tokens.integration_tiktok.length}; bỏ ${dropped.length} (${[...new Set(dropped)].join(", ") || "không"})`);
if (dry) { console.log("--dry: không ghi gì"); process.exit(0); }

// ---------- Ghi ----------
const base = new URL(need("DATABASE_URL"));
base.searchParams.delete("schema");
const urlOf = (schema: string) => { const u = new URL(base); u.searchParams.set("schema", schema); return u.toString(); };
try {
  // Backend: chạy migration còn thiếu rồi chép vào bảng chuẩn hóa trong một giao dịch
  const be = new Sequelize(base.toString(), { dialect: "postgres", logging: false, dialectOptions: { options: "-c search_path=backend" } });
  await migrateUp(be, "backend", false);
  const counts = await be.transaction((t) => importLegacy(be.getQueryInterface(), { ...db, secrets: backendSecrets } as unknown as LegacyDB, t));
  for (const [table, n] of Object.entries(counts)) if (n) console.log(`  backend.${table}: ${n}`);
  await be.close();
  // Integration: chạy migration của từng integration rồi ghi token đã mã hóa lại bằng khóa của service đó
  for (const schema of ["integration_fb", "integration_zalo", "integration_tiktok"] as const) {
    const { sequelize: s } = connect(urlOf(schema));
    await migrateIntegration(s, schema);
    for (const k of tokens[schema]) {
      await s.query(
        "INSERT INTO channel_tokens (channel_id, type, value, updated_at) VALUES (:channelId, :type, :value, now()) ON CONFLICT (channel_id, type) DO NOTHING",
        { replacements: k },
      );
    }
    if (tokens[schema].length) console.log(`  ${schema}.channel_tokens: ${tokens[schema].length}`);
    await s.close();
  }
  console.log("Đã ghi xong.");
} catch (e) {
  console.error(`Lỗi khi ghi: ${(e as Error).message}`);
  process.exitCode = 1;
}

// ---------- Ảnh ----------
const mediaDir = arg("media");
if (mediaDir && !process.exitCode) {
  const files = readdirSync(mediaDir).filter((f) => /^[0-9a-f]{32}\.(jpg|png|webp)$/.test(f));
  const mime: Record<string, string> = { jpg: "image/jpeg", png: "image/png", webp: "image/webp" };
  let n = 0;
  for (const f of files) {
    if (await storage().exists(f)) continue;
    await storage().put(f, readFileSync(path.join(mediaDir, f)), mime[f.split(".")[1]]);
    n++;
  }
  console.log(`Ảnh: đẩy ${n}/${files.length} tệp lên kho ảnh`);
}
