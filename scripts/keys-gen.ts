// Sinh cặp khóa Ed25519 cho từng service và ghi vào apps/<service>/.env (chạy local).
//   npm run keys:gen            ghi khóa cho service nào chưa có
//   npm run keys:gen -- --force sinh lại toàn bộ (mọi service phải nhận khóa mới cùng lúc)
//   npm run keys:gen -- --print chỉ in ra để dán vào Render Dashboard, không ghi tệp
//
// Ai tin ai (SERVICE_PEERS):
//   backend tin cả ba integration (chúng gọi /internal của backend và gửi job vào kp-inbound, kp-send-result)
//   mỗi integration chỉ tin backend
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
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
  const env = readEnv(path.join(root, s.dir, ".env"));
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
  const file = path.join(root, s.dir, ".env");
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, setVars(readEnv(file), vars));
  console.log(`Đã ghi khóa cho ${name} vào ${path.relative(root, file)}`);
}
if (print) console.log("\nSERVICE_PRIVATE_KEY là bí mật: chỉ dán vào đúng service, không ghi vào mã hay tài liệu.");
