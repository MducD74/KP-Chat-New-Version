// Thư viện ảnh và mẫu trả lời trên Postgres thật. Chuyển nguyên các ca của test 2.0 library.test.ts.
import test, { after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { NO_DB, useTestDb } from "../helpers/db";

process.env.KPCHAT_MEDIA_DIR = mkdtempSync(path.join(tmpdir(), "kplib-"));
const db = await useTestDb();
const skip = db ? false : NO_DB;
const {
  createFolder, deleteFolder, deleteMedia, deleteTemplate, listLibrary, listTemplates, moveTemplate,
  renameFolder, renderTemplate, saveTemplate, updateMedia, uploadToLibrary,
} = await import("../../src/services/library.service");
const { LibraryFolder, MediaItem } = await import("../../src/models");
after(async () => { await db?.close(); });
beforeEach(async () => { await db?.reset(); });

const png = (n = 3) => ({ bytes: new Uint8Array(n).fill(7), mime: "image/png", name: "Bảng giá.png" });
const must = <T extends { ok: boolean }>(r: T) => { assert.equal(r.ok, true, JSON.stringify(r)); return r as Extract<T, { ok: true }>; };

test("thư mục: tạo, trùng tên, đổi tên (ảnh theo sang tên mới), xóa (ảnh về chưa phân)", { skip }, async () => {
  must(await createFolder("Menu"));
  assert.equal((await createFolder("menu")).ok, false); // trùng, không phân biệt hoa thường
  assert.equal((await createFolder("  ")).ok, false);
  const a = must(await uploadToLibrary({ ...png(), folder: "Menu" }));
  assert.equal(a.item.folder, "Menu");
  must(await renameFolder("Menu", "Thực đơn"));
  assert.equal((await MediaItem.findByPk(a.item.id))!.folder, "Thực đơn");
  assert.equal((await renameFolder("khong-co", "X")).ok, false);
  must(await deleteFolder("Thực đơn"));
  assert.equal((await MediaItem.findByPk(a.item.id))!.folder, null);
  assert.equal(await LibraryFolder.count(), 0);
});

test("ảnh: tải lên (tên bỏ đuôi, thư mục phải có), đổi tên, yêu thích, chuyển thư mục, xóa", { skip }, async () => {
  assert.equal((await uploadToLibrary({ ...png(), folder: "Không có" })).ok, false);
  assert.equal((await uploadToLibrary({ bytes: new Uint8Array([1]), mime: "image/gif", name: "a.gif" })).ok, false);
  const a = must(await uploadToLibrary(png()));
  assert.equal(a.item.name, "Bảng giá");
  assert.ok(existsSync(path.join(process.env.KPCHAT_MEDIA_DIR!, a.item.file)));
  must(await updateMedia(a.item.id, { fav: true, name: "Giá Tết" }));
  must(await createFolder("Giá"));
  must(await updateMedia(a.item.id, { folder: "Giá" }));
  assert.equal((await updateMedia(a.item.id, { folder: "Không có" })).ok, false);
  assert.equal((await updateMedia(a.item.id, { name: " " })).ok, false);
  must(await updateMedia(a.item.id, { folder: null }));
  const l = await listLibrary("http://x");
  assert.equal(l.items[0].url, `http://x/api/media/${a.item.file}`);
  assert.equal(l.items[0].fav, true);
  must(await deleteMedia(a.item.id));
  assert.equal(existsSync(path.join(process.env.KPCHAT_MEDIA_DIR!, a.item.file)), false); // tệp thật cũng bị xóa
  assert.equal((await deleteMedia(a.item.id)).ok, false);
});

test("mẫu nhiều nội dung: kiểm ký tự tắt, số nội dung và ảnh, ảnh phải có trong thư viện, trùng ký tự tắt", { skip }, async () => {
  const img = must(await uploadToLibrary(png()));
  const b = (text: string, images: string[] = []) => ({ text, images });
  assert.equal((await saveTemplate({ key: "Có Dấu", blocks: [b("x")] })).ok, false);
  assert.equal((await saveTemplate({ key: "a", blocks: [] })).ok, false);
  assert.equal((await saveTemplate({ key: "a", blocks: [b("")] })).ok, false); // trống
  assert.equal((await saveTemplate({ key: "a", blocks: Array.from({ length: 7 }, () => b("x")) })).ok, false);
  assert.equal((await saveTemplate({ key: "a", blocks: [b("x", ["khong-co"])] })).ok, false);
  assert.equal((await saveTemplate({ key: "a", blocks: [b("x", Array(6).fill(img.item.id).map((x, i) => x + i))] })).ok, false);
  const t = must(await saveTemplate({ key: "/Gia", blocks: [b("Giá {ten_khach}", [img.item.id]), b("Cảm ơn")] }));
  assert.equal(t.template.key, "gia");
  assert.equal(t.template.blocks.length, 2);
  assert.equal((await saveTemplate({ key: "gia", blocks: [b("khác")] })).ok, false); // trùng
  must(await saveTemplate({ id: t.template.id, key: "gia", blocks: [b("Mới")] })); // sửa chính nó được
  assert.equal((await listTemplates()).length, 1);
  assert.equal(renderTemplate("Chào {ten_khach}, {la}", { ten_khach: "Lan" }), "Chào Lan, {la}");
});

test("sắp xếp mẫu lên xuống; xóa mẫu", { skip }, async () => {
  const mk = async (k: string) => must(await saveTemplate({ key: k, blocks: [{ text: k, images: [] }] })).template.id;
  const [a, b, c] = [await mk("a"), await mk("b"), await mk("c")];
  assert.deepEqual((await listTemplates()).map((t) => t.key), ["a", "b", "c"]);
  assert.equal(await moveTemplate(c, -1), true);
  assert.deepEqual((await listTemplates()).map((t) => t.key), ["a", "c", "b"]);
  assert.equal(await moveTemplate(a, -1), false); // đã ở đầu
  assert.equal(await moveTemplate(b, 1), false); // đã ở cuối
  assert.equal(await deleteTemplate(c), true);
  assert.equal(await deleteTemplate("khong-co"), false);
});

test("xóa ảnh: gỡ khỏi mẫu đang dùng; nội dung chỉ có ảnh mà hết ảnh thì bỏ luôn", { skip }, async () => {
  const x = must(await uploadToLibrary(png())), y = must(await uploadToLibrary(png(4)));
  const t = must(await saveTemplate({ key: "m", blocks: [{ text: "Chào", images: [x.item.id, y.item.id] }, { text: "", images: [x.item.id] }] })).template;
  must(await deleteMedia(x.item.id));
  const after = (await listTemplates()).find((q) => q.id === t.id)!;
  assert.equal(after.blocks.length, 1); // nội dung chỉ có ảnh x đã bị bỏ
  assert.deepEqual(after.blocks[0].images, [y.item.id]);
});

test("mẫu: mỗi nội dung có tối đa 10 ảnh (như giới hạn đính kèm khi gửi), 11 ảnh thì từ chối", { skip }, async () => {
  const ids: string[] = [];
  for (let i = 0; i < 11; i++) ids.push(must(await uploadToLibrary({ ...png(), name: `a${i}.png` })).item.id);
  must(await saveTemplate({ key: "muoi", blocks: [{ text: "10 ảnh", images: ids.slice(0, 10) }] }));
  const r = await saveTemplate({ key: "muoimot", blocks: [{ text: "11 ảnh", images: ids }] });
  assert.equal(r.ok, false);
  assert.match(r.ok ? "" : r.error, /tối đa 10 ảnh/);
});
