// Build production: gói mã của integration và các gói @kp/* thành dist/main.js; thư viện npm để ngoài.
import { defineConfig } from "tsup";

export default defineConfig({
  entry: { main: "src/main.ts" },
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
