// Giao diện không được kéo mã máy chủ vào trình duyệt (2.0: tests/clientsafe.test.ts).
// Lần theo mọi import có giá trị (bỏ "import type" / "export type") từ src/, báo lỗi nếu chạm tới mã của backend,
// integration hay mô-đun node:*. Kiểu dữ liệu API nằm ở packages/shared/src/api.ts nên giao diện không đọc vào thư mục của backend, kể cả kiểu.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

const SRC = path.resolve(import.meta.dirname, "../src");
const ROOT = path.resolve(import.meta.dirname, "../../..");
const SHARED = path.join(ROOT, "packages/shared/src");

const files = (dir: string): string[] => readdirSync(dir).flatMap((f) => {
  const p = path.join(dir, f);
  return statSync(p).isDirectory() ? files(p) : /\.(ts|tsx)$/.test(f) ? [p] : [];
});

function resolve(from: string, spec: string): string | null {
  let base: string;
  if (spec.startsWith("@/")) base = path.join(SRC, spec.slice(2));
  else if (spec.startsWith("@kp/shared/")) base = path.join(SHARED, spec.slice("@kp/shared/".length));
  else if (spec === "@kp/shared") base = path.join(SHARED, "index");
  else if (spec.startsWith(".")) base = path.resolve(path.dirname(from), spec);
  else return null; // thư viện npm (react...)
  for (const c of [base, `${base}.ts`, `${base}.tsx`, path.join(base, "index.ts")]) if (existsSync(c) && statSync(c).isFile()) return c;
  return null;
}

// Import có giá trị: bỏ dòng import type / export type, bỏ chú thích
const valueImports = (code: string) => {
  const out: string[] = [];
  const clean = code.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  for (const m of clean.matchAll(/^\s*(import|export)\s+(?!type\b)[^;]*?from\s+["']([^"']+)["']/gm)) out.push(m[2]);
  for (const m of clean.matchAll(/^\s*import\s+["']([^"']+)["']/gm)) out.push(m[1]);
  for (const m of clean.matchAll(/import\(\s*["']([^"']+)["']\s*\)/g)) out.push(m[1]);
  return out;
};

test("mọi mã giao diện chỉ dùng mã chạy được trên trình duyệt", () => {
  const entry = files(SRC);
  assert.ok(entry.length > 30, "phải thấy đủ các tệp giao diện");
  const seen = new Set<string>();
  const bad: string[] = [];
  const walk = (f: string, chain: string[]) => {
    if (seen.has(f)) return;
    seen.add(f);
    for (const spec of valueImports(readFileSync(f, "utf8"))) {
      if (spec.startsWith("node:")) { bad.push(`${[...chain, f].map((x) => path.relative(ROOT, x)).join(" > ")} > ${spec}`); continue; }
      const r = resolve(f, spec);
      if (!r) continue;
      if (/[\\/]apps[\\/](backend|integration-[a-z]+)[\\/]/.test(r)) { bad.push(`${path.relative(ROOT, f)} > ${path.relative(ROOT, r)}`); continue; }
      if (!r.endsWith(".css")) walk(r, [...chain, f]);
    }
  };
  for (const f of entry) walk(f, []);
  assert.deepEqual(bad, []);
});

test("giao diện không đọc vào thư mục của backend hay integration, kể cả kiểu", () => {
  for (const f of files(SRC)) assert.ok(!/["'](\.\.\/)+(backend|integration-[a-z]+)\//.test(readFileSync(f, "utf8")), path.relative(SRC, f));
});

test("không còn chọn người dùng thử bằng cookie kp_actor", () => {
  for (const f of files(SRC)) assert.ok(!readFileSync(f, "utf8").includes("kp_actor"), path.relative(SRC, f));
});
