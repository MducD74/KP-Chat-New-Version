// Dữ liệu integration trên Postgres thật (schema tạm): chép từ bảng kv cũ, token tĩnh và xoay vòng, OAuth dùng một lần, gỡ kênh.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import pg from "pg";
import { encryptJson } from "@kp/crypto";
import { connect, migrateUp } from "../src/db";
import { sqlCtx } from "../src/ctx";
import { beginOAuth, consumeOAuth } from "../src/oauth";
import { staticTokens, storeBackedTokens } from "../src/tokens";
import type { BackendClient } from "../src/backend";

const URL_ = process.env.TEST_DATABASE_URL ?? "postgresql://kp:kp@localhost:5433/kpchat";
const admin = new pg.Pool({ connectionString: URL_, max: 1 });
const up = await admin.query("select 1").then(() => true, () => false);
const schema = "kp_itest_" + randomBytes(4).toString("hex");
const skip = up ? false : "chưa có Postgres (docker compose up -d)";

const backend: BackendClient = {
  async upsertChannel() { throw new Error("không dùng"); },
  async reportConn() {},
  async listChannels() { return [{ id: "c1", companyId: "co", kind: "facebook", externalId: "P1", name: "Page", sendEnabled: true }]; },
  async getChannel() { return null; },
};

let db: ReturnType<typeof connect> | undefined;
after(async () => {
  await db?.sequelize.close();
  if (up) await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
  await admin.end();
});

test("bảng kv cũ được chép sang bảng mới theo tiền tố khóa", { skip }, async () => {
  await admin.query(`CREATE SCHEMA ${schema}`);
  await admin.query(`CREATE TABLE ${schema}.kv (key text PRIMARY KEY, value text NOT NULL, updated_at timestamptz NOT NULL DEFAULT now())`);
  const ins = (k: string, v: unknown) => admin.query(`INSERT INTO ${schema}.kv (key, value) VALUES ($1, $2)`, [k, encryptJson(v)]);
  await ins("static:c1", { token: "PAGE-TOKEN" });
  await ins("z1", { accessToken: "a", refreshToken: "r", accessExpiresAt: 1, refreshExpiresAt: 2 });
  await ins("oauth-state:abc", { channelId: "z1", kind: "zalo_oa", at: Date.now() });
  await ins("meta-pick:p1", { at: Date.now(), pages: [] });
  db = connect(`${URL_}?schema=${schema}`);
  await migrateUp(db.sequelize, schema);
  const ctx = sqlCtx(backend, ["facebook"]);
  assert.equal(await staticTokens(ctx).get("c1"), "PAGE-TOKEN");
  assert.equal((await storeBackedTokens(ctx).get("z1"))?.refreshToken, "r");
  assert.equal((await consumeOAuth(ctx, "abc", "zalo_oa"))?.channelId, "z1");
  assert.ok(await ctx.picks.get("p1"));
  await migrateUp(db.sequelize, schema); // chạy lại không lỗi, không chép trùng
});

test("token lưu mã hóa; gỡ kênh xóa hết token của kênh", { skip }, async () => {
  const ctx = sqlCtx(backend, ["facebook"]);
  await staticTokens(ctx).save("c2", "BI-MAT");
  await storeBackedTokens(ctx).save("c2", { accessToken: "a2", refreshToken: "r2", accessExpiresAt: 10, refreshExpiresAt: 20 });
  const raw = await admin.query(`SELECT value, refresh_expires_at FROM ${schema}.channel_tokens WHERE channel_id = 'c2' ORDER BY type`);
  assert.ok(raw.rows.every((r) => !String(r.value).includes("BI-MAT") && !String(r.value).includes("r2")));
  assert.equal(Number(raw.rows.find((r) => r.refresh_expires_at)?.refresh_expires_at), 20);
  await ctx.tokens.removeChannel("c2");
  assert.equal(await staticTokens(ctx).get("c2"), null);
  assert.equal(await storeBackedTokens(ctx).get("c2"), null);
});

test("OAuth: state dùng đúng một lần kể cả khi hai lượt cùng lúc; sai loại kênh bị từ chối", { skip }, async () => {
  const ctx = sqlCtx(backend, ["facebook"]);
  const b = await beginOAuth(ctx, "z9", "zalo_oa", true);
  const [x, y] = await Promise.all([consumeOAuth(ctx, b.state, "zalo_oa"), consumeOAuth(ctx, b.state, "zalo_oa")]);
  assert.equal([x, y].filter(Boolean).length, 1);
  const b2 = await beginOAuth(ctx, "z9", "zalo_oa", false);
  assert.equal(await consumeOAuth(ctx, b2.state, "tiktok"), null);
});

test("kênh lấy từ backend (đệm)", { skip }, async () => {
  const ctx = sqlCtx(backend, ["facebook"]);
  assert.deepEqual(Object.keys(await ctx.channels()), ["c1"]);
});
