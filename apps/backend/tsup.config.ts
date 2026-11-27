// Build production: gói mã của backend và các gói @kp/* (mã TypeScript trong monorepo) thành dist/*.js; thư viện npm để ngoài.
import { defineConfig } from "tsup";

export default defineConfig({
  entry: { server: "src/server.ts", worker: "src/worker.ts", migrate: "src/migrate.ts", "staff-create": "scripts/staff-create.ts" },
  format: "esm",
  platform: "node",
  target: "node22",
  outDir: "dist",
  clean: true,
  sourcemap: true,
  // Mã các gói @kp/* (TypeScript trong monorepo) được gói vào; mọi thư viện npm khác để ngoài (npm ci cài ở gốc repo)
  noExternal: [/^@kp\//],
  external: [/^(?!@kp\/)[a-z@]/],
  banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
});
