// Thư viện ảnh (thư mục ảnh) và mẫu trả lời nhiều nội dung (chuyển từ library.ts của 2.0 sang bảng media_items, library_folders, templates).
import { Op } from "sequelize";
import type { MediaItem as MediaItemT, QuickBlock, Template as TemplateT } from "../lib/content";
import { deleteUpload, saveUpload } from "@kp/storage";
import { LibraryFolder, MediaItem, Template } from "../models";
import { compact, tx } from "../utils/db";

export { renderTemplate, VARS } from "../lib/content";

const MAX_BLOCKS = 6, MAX_IMAGES = 10, MAX_TEXT = 2000, MAX_FOLDER = 40;
const KEY_RE = /^[a-z0-9_-]{1,20}$/;
type Res<T = object> = ({ ok: true } & T) | { ok: false; error: string };

const toItem = (m: MediaItem): MediaItemT => compact({ id: m.id, file: m.file, name: m.name, folder: m.folder, fav: m.fav ?? undefined, size: m.size, at: m.at }) as MediaItemT;
const toTemplate = (t: Template): TemplateT => ({ id: t.id, key: t.key, blocks: t.blocks, order: t.order });

// ---------- Ảnh ----------
export async function listLibrary(base: string) {
  const [folders, items] = await Promise.all([LibraryFolder.findAll(), MediaItem.findAll({ order: [["at", "DESC"]] })]);
  return {
    folders: folders.map((f) => f.name).sort((a, b) => a.localeCompare(b)),
    items: items.map((m) => ({ ...toItem(m), url: `${base}/api/media/${m.file}` })),
  };
}

export async function uploadToLibrary(input: { bytes: Uint8Array; mime: string; name: string; folder?: string }): Promise<Res<{ item: MediaItemT }>> {
  const folder = input.folder?.trim() || undefined;
  if (folder && !(await LibraryFolder.findByPk(folder))) return { ok: false, error: "Thư mục không tồn tại" };
  const saved = await saveUpload(input.bytes, input.mime);
  if (!saved.ok) return saved;
  const id = saved.id.replace(/\.(jpg|png)$/, "");
  const row = await MediaItem.create({ id, file: saved.id, name: input.name.replace(/\.[a-z0-9]+$/i, "").slice(0, 80) || "Ảnh", folder: folder ?? null, fav: null, size: input.bytes.byteLength, at: Date.now() });
  return { ok: true, item: toItem(row) };
}

export async function updateMedia(id: string, patch: { name?: string; folder?: string | null; fav?: boolean }): Promise<Res> {
  const m = await MediaItem.findByPk(id);
  if (!m) return { ok: false, error: "Không thấy ảnh" };
  const next: Partial<{ folder: string | null; name: string; fav: boolean }> = {};
  if (patch.folder) {
    if (!(await LibraryFolder.findByPk(patch.folder))) return { ok: false, error: "Thư mục không tồn tại" };
    next.folder = patch.folder;
  } else if (patch.folder === null) next.folder = null;
  if (patch.name !== undefined) {
    const n = String(patch.name).trim().slice(0, 80);
    if (!n) return { ok: false, error: "Tên ảnh không được trống" };
    next.name = n;
  }
  if (patch.fav !== undefined) next.fav = !!patch.fav;
  await m.update(next);
  return { ok: true };
}

// Xóa ảnh: gỡ ảnh khỏi các mẫu đang dùng; nội dung chỉ có ảnh mà hết ảnh thì bỏ luôn nội dung đó
export async function deleteMedia(id: string): Promise<Res> {
  const file = await tx(async (t) => {
    const m = await MediaItem.findByPk(id, { transaction: t });
    if (!m) return null;
    await m.destroy({ transaction: t });
    for (const tp of await Template.findAll({ transaction: t, lock: t.LOCK.UPDATE })) {
      const blocks = tp.blocks.map((b) => ({ ...b, images: b.images.filter((x) => x !== id) })).filter((b) => b.text.trim() || b.images.length);
      if (JSON.stringify(blocks) !== JSON.stringify(tp.blocks)) await tp.update({ blocks }, { transaction: t });
    }
    return m.file;
  });
  if (!file) return { ok: false, error: "Không thấy ảnh" };
  await deleteUpload(file);
  return { ok: true };
}

const folderName = (name: string): string | null => { const n = String(name ?? "").trim(); return n && n.length <= MAX_FOLDER ? n : null; };

export async function createFolder(name: string): Promise<Res> {
  const n = folderName(name);
  if (!n) return { ok: false, error: `Tên thư mục từ 1 đến ${MAX_FOLDER} ký tự` };
  if (await LibraryFolder.findOne({ where: { name: { [Op.iLike]: n } } })) return { ok: false, error: "Thư mục đã có" };
  await LibraryFolder.create({ name: n, order: Date.now() % 2_000_000_000 });
  return { ok: true };
}

export async function renameFolder(from: string, to: string): Promise<Res> {
  const n = folderName(to);
  if (!n) return { ok: false, error: `Tên thư mục từ 1 đến ${MAX_FOLDER} ký tự` };
  return tx(async (t): Promise<Res> => {
    const f = await LibraryFolder.findByPk(from, { transaction: t });
    if (!f) return { ok: false, error: "Không thấy thư mục" };
    if (await LibraryFolder.findOne({ where: { name: { [Op.iLike]: n, [Op.ne]: from } }, transaction: t })) return { ok: false, error: "Tên thư mục đã có" };
    await LibraryFolder.create({ name: n, order: f.order }, { transaction: t });
    await MediaItem.update({ folder: n }, { where: { folder: from }, transaction: t });
    await f.destroy({ transaction: t });
    return { ok: true };
  });
}

// Xóa thư mục: ảnh trong đó không bị xóa, chuyển về "chưa phân thư mục".
export async function deleteFolder(name: string): Promise<Res> {
  return tx(async (t): Promise<Res> => {
    const f = await LibraryFolder.findByPk(name, { transaction: t });
    if (!f) return { ok: false, error: "Không thấy thư mục" };
    await MediaItem.update({ folder: null }, { where: { folder: name }, transaction: t });
    await f.destroy({ transaction: t });
    return { ok: true };
  });
}

// ---------- Mẫu trả lời ----------
export async function listTemplates(): Promise<TemplateT[]> {
  return (await Template.findAll({ order: [["order", "ASC"]] })).map(toTemplate);
}

function cleanBlocks(blocks: QuickBlock[], known: Set<string>): Res<{ blocks: QuickBlock[] }> {
  if (!Array.isArray(blocks) || blocks.length === 0) return { ok: false, error: "Cần ít nhất một nội dung" };
  if (blocks.length > MAX_BLOCKS) return { ok: false, error: `Tối đa ${MAX_BLOCKS} nội dung mỗi mẫu` };
  const out: QuickBlock[] = [];
  for (const b of blocks) {
    const text = String(b?.text ?? "").trim();
    const images = [...new Set((b?.images ?? []).map(String))];
    if (text.length > MAX_TEXT) return { ok: false, error: `Mỗi nội dung tối đa ${MAX_TEXT} ký tự` };
    if (images.length > MAX_IMAGES) return { ok: false, error: `Mỗi nội dung tối đa ${MAX_IMAGES} ảnh` };
    if (images.some((i) => !known.has(i))) return { ok: false, error: "Có ảnh không còn trong thư viện" };
    if (!text && !images.length) return { ok: false, error: "Mỗi nội dung cần có chữ hoặc ảnh" };
    out.push({ text, images });
  }
  return { ok: true, blocks: out };
}

export async function saveTemplate(t: { id?: string; key: string; blocks: QuickBlock[] }): Promise<Res<{ template: TemplateT }>> {
  const key = String(t.key ?? "").trim().replace(/^\//, "").toLowerCase();
  if (!KEY_RE.test(key)) return { ok: false, error: "Ký tự tắt gồm chữ không dấu, số, - và _ (tối đa 20 ký tự)" };
  return tx(async (tr): Promise<Res<{ template: TemplateT }>> => {
    const imgIds = (t.blocks ?? []).flatMap((b) => (b?.images ?? []).map(String));
    const known = new Set((await MediaItem.findAll({ where: { id: imgIds }, attributes: ["id"], transaction: tr })).map((m) => m.id));
    const cb = cleanBlocks(t.blocks, known);
    if (!cb.ok) return cb;
    if (await Template.findOne({ where: { key, ...(t.id ? { id: { [Op.ne]: t.id } } : {}) }, transaction: tr })) return { ok: false, error: "Ký tự tắt đã dùng cho mẫu khác" };
    const exist = t.id ? await Template.findByPk(t.id, { transaction: tr }) : null;
    const id = exist?.id ?? `tpl-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
    const order = exist?.order ?? (((await Template.max("order", { transaction: tr })) as number | null) ?? 0) + 1;
    const [row] = await Template.upsert({ id, key, blocks: cb.blocks, order }, { transaction: tr });
    return { ok: true, template: toTemplate(row) };
  });
}

export async function moveTemplate(id: string, dir: -1 | 1): Promise<boolean> {
  return tx(async (t) => {
    const list = await Template.findAll({ order: [["order", "ASC"]], transaction: t, lock: t.LOCK.UPDATE });
    const i = list.findIndex((x) => x.id === id), j = i + dir;
    if (i < 0 || j < 0 || j >= list.length) return false;
    const [a, b] = [list[i].order, list[j].order];
    await list[i].update({ order: b }, { transaction: t });
    await list[j].update({ order: a }, { transaction: t });
    return true;
  });
}

export async function deleteTemplate(id: string): Promise<boolean> {
  return (await Template.destroy({ where: { id } })) > 0;
}
