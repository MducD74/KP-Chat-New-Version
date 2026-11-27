import test from "node:test";
import assert from "node:assert/strict";
import { decryptJson, encryptJson, secretKey, signHmac } from "../src/index";

test("mã hóa rồi giải mã ra đúng dữ liệu", () => {
  const blob = encryptJson({ token: "abc", n: 1 });
  assert.deepEqual(decryptJson(blob), { token: "abc", n: 1 });
});

test("khóa khác không giải mã được", () => {
  const blob = encryptJson({ a: 1 }, secretKey("khoa-thu-nhat-123456"));
  assert.throws(() => decryptJson(blob, secretKey("khoa-thu-hai-1234567")));
});

test("HMAC ổn định theo khóa", () => {
  const k = secretKey("k-1234567890abcdef");
  assert.equal(signHmac("x", k), signHmac("x", k));
  assert.notEqual(signHmac("x", k), signHmac("x", secretKey("k-other-0987654321")));
});
