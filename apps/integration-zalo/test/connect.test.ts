// URL cấp quyền Zalo OA và ràng buộc Zalo cá nhân (zca-js) đang tắt.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { zaloAuthUrl } from "../src/auth-url";
import { ZALO_PERSONAL_ENABLED } from "@kp/shared/guardrails";

test("URL cấp quyền Zalo có app_id, redirect_uri, code_challenge và state", () => {
  const u = new URL(zaloAuthUrl("APP", "https://x/cb", "CH", "ST"));
  assert.equal(u.searchParams.get("app_id"), "APP");
  assert.equal(u.searchParams.get("redirect_uri"), "https://x/cb");
  assert.equal(u.searchParams.get("code_challenge"), "CH");
  assert.equal(u.searchParams.get("state"), "ST");
});

test("Zalo cá nhân: tắt, không nạp zca-js, mọi API nội bộ từ chối", () => {
  assert.equal(ZALO_PERSONAL_ENABLED, false);
  const src = readFileSync(new URL("../src/main.ts", import.meta.url), "utf8");
  assert.ok(!/zca-js/.test(src.replace(/\/\/.*$/gm, "")), "không được nạp zca-js");
  assert.match(src, /app\.all\("\/internal\/zalo-personal\{\*rest\}"[^\n]*403/);
});
