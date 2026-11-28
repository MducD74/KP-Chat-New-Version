// Sinh cặp khóa Ed25519 cho từng service và ghi vào apps/<service>/.env (chạy local).
//   npm run keys:gen            ghi khóa cho service nào chưa có
//   npm run keys:gen -- --force sinh lại toàn bộ (mọi service phải nhận khóa mới cùng lúc)
//   npm run keys:gen -- --print chỉ in ra để dán vào Render Dashboard, không ghi tệp
//   npm run keys:gen -- --out deploy/env   ghi deploy/env/<service>.env cho máy chủ Linux (deploy/docker-compose.yml);
//                                          thêm KPCHAT_SECRET_KEY (và AUTH_JWT_SECRET của backend) nếu chưa có, không bao giờ đổi khóa đã có
//
// Ai tin ai (SERVICE_PEERS):
//   backend tin cả ba integration (chúng gọi /internal của backend và gửi job vào kp-inbound, kp-send-result)
//   mỗi integration chỉ tin backend
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { generateServiceKeys } from "../packages/service-auth/src/keys";

const SERVICES: Record<string, { dir: string; peers: string[] }> = {
  backend: { dir: "apps/backend", peers: ["integration-fb", "integration-zalo", "integration-tiktok"] },
  "integration-fb": { dir: "apps/integration-fb", peers: ["backend"] },
  "integration-zalo": { dir: "apps/integration-zalo", peers: ["backend"] },
  "integration-tiktok": { dir: "apps/integration-tiktok", peers: ["backend"] },
};

const force = process.argv.includes("--force");
const print = process.argv.includes("--print");
const root = path.resolve(import.meta.dirname, "..");
const outAt = process.argv.indexOf("--out");
const out = outAt > 0 ? path.resolve(process.argv[outAt + 1]) : null;
const envFile = (name: string, dir: string) => (out ? path.join(out, `${name}.env`) : path.join(root, dir, ".env"));

const readEnv = (file: string) => (existsSync(file) ? readFileSync(file, "utf8") : "");
const getVar = (text: string, k: string) => new RegExp(`^${k}=(.*)$`, "m").exec(text)?.[1];
function setVars(text: string, vars: Record<string, string>) {
  let out = text;
  for (const [k, v] of Object.entries(vars)) {
    const line = `${k}=${v}`;
    out = new RegExp(`^${k}=.*$`, "m").test(out) ? out.replace(new RegExp(`^${k}=.*$`, "m"), line) : out + (out && !out.endsWith("\n") ? "\n" : "") + line + "\n";
  }
  return out;
}

// Khóa hiện có (nếu không --force) để không làm hỏng các service đang chạy
const keys: Record<string, { privateKey: string; publicKey: string }> = {};
for (const [name, s] of Object.entries(SERVICES)) {
  const env = readEnv(envFile(name, s.dir));
  const priv = getVar(env, "SERVICE_PRIVATE_KEY");
  const pub = getVar(env, "SERVICE_PUBLIC_KEY");
  keys[name] = !force && !print && priv && pub ? { privateKey: priv, publicKey: pub } : generateServiceKeys();
}

for (const [name, s] of Object.entries(SERVICES)) {
  const peers = Object.fromEntries(s.peers.map((p) => [p, keys[p].publicKey]));
  const vars = {
    SERVICE_NAME: name,
    SERVICE_PRIVATE_KEY: keys[name].privateKey,
    SERVICE_PUBLIC_KEY: keys[name].publicKey,
    SERVICE_PEERS: JSON.stringify(peers),
  };
  if (print) {
    console.log(`\n# ---- ${name} (Render: ${s.dir}) ----`);
    for (const [k, v] of Object.entries(vars)) console.log(`${k}=${v}`);
    continue;
  }
  const file = envFile(name, s.dir);
  const old = readEnv(file);
  // Khóa mã hóa dữ liệu: chỉ sinh khi chưa có (đổi khóa thì token kênh, khóa AI đã lưu không giải mã được nữa)
  const secret = () => randomBytes(32).toString("base64url");
  if (out && !getVar(old, "KPCHAT_SECRET_KEY")) Object.assign(vars, { KPCHAT_SECRET_KEY: secret() });
  if (out && name === "backend" && !getVar(old, "AUTH_JWT_SECRET")) Object.assign(vars, { AUTH_JWT_SECRET: secret() });
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, setVars(old, vars), { mode: 0o600 });
  console.log(`Đã ghi khóa cho ${name} vào ${path.relative(root, file)}`);
}
if (print) console.log("\nSERVICE_PRIVATE_KEY là bí mật: chỉ dán vào đúng service, không ghi vào mã hay tài liệu.");
