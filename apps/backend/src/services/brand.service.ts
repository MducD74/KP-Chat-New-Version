// Thương hiệu: Labancorp -> Thương hiệu -> Kết nối kênh (chuyển từ brands.ts của 2.0 sang bảng brands). Mỗi kênh thuộc đúng một thương hiệu;
// chatbot và tài liệu kiến thức mang nhãn thương hiệu, để chatbot của thương hiệu này không bao giờ đọc giá, chính sách của thương hiệu khác.
import { Op, type Transaction } from "sequelize";
import { BRAND_LIMITS, SHARED, type Brand as BrandT } from "../lib/brands";
import { PROFILE_FIELDS, PROFILE_LIMITS, type BrandKind } from "@kp/shared/brandprofile";
import { Bot, Brand, Channel, KnowledgeDoc } from "../models";
import { compact, tx } from "../utils/db";

export { SHARED, BRAND_LIMITS, docAllowed } from "../lib/brands";
type Res<T = object> = ({ ok: true } & T) | { ok: false; error: string };

export const toBrand = (b: Brand): BrandT => compact({
  id: b.id, name: b.name, note: b.note, website: b.website, channelIds: b.channelIds ?? [], at: b.at,
  kind: b.kind ?? undefined, profile: b.profile ?? undefined, profileAt: b.profileAt ?? undefined,
}) as BrandT;

export async function listBrands(t?: Transaction): Promise<BrandT[]> {
  return (await Brand.findAll({ order: [["order", "ASC"], ["at", "ASC"]], transaction: t })).map(toBrand);
}

export async function brandOfChannel(channelId: string, t?: Transaction): Promise<string | undefined> {
  return (await Brand.findOne({ where: { channelIds: { [Op.contains]: [channelId] } }, attributes: ["id"], transaction: t }))?.id;
}

export const brandName = async (id?: string) => (id === SHARED ? "Dùng chung" : id ? (await Brand.findByPk(id, { attributes: ["name"] }))?.name : undefined);

export interface BrandInput { id?: unknown; name?: unknown; note?: unknown; website?: unknown; channelIds?: unknown; kind?: unknown; profile?: unknown }

export async function saveBrand(input: BrandInput, now = Date.now()): Promise<Res<{ brand: BrandT }>> {
  return tx(async (t): Promise<Res<{ brand: BrandT }>> => {
    const rows = await Brand.findAll({ order: [["order", "ASC"], ["at", "ASC"]], transaction: t, lock: t.LOCK.UPDATE });
    const list = rows.map(toBrand);
    const old = typeof input.id === "string" && input.id ? list.find((b) => b.id === input.id) : undefined;
    if (input.id && !old) return { ok: false, error: "Không thấy thương hiệu" };
    const name = String(input.name ?? "").trim();
    if (!name || name.length > BRAND_LIMITS.name) return { ok: false, error: `Tên thương hiệu từ 1 đến ${BRAND_LIMITS.name} ký tự` };
    if (list.some((b) => b.id !== old?.id && b.name.toLowerCase() === name.toLowerCase())) return { ok: false, error: "Đã có thương hiệu trùng tên" };
    if (!old && list.length >= BRAND_LIMITS.count) return { ok: false, error: `Tối đa ${BRAND_LIMITS.count} thương hiệu` };
    const note = String(input.note ?? "").trim().slice(0, BRAND_LIMITS.note);
    const website = String(input.website ?? "").trim().slice(0, BRAND_LIMITS.website);
    const channelIds = [...new Set(Array.isArray(input.channelIds) ? input.channelIds.map(String) : [])];
    const chans = new Map((await Channel.findAll({ where: { id: channelIds }, attributes: ["id", "name"], transaction: t })).map((c) => [c.id, c.name]));
    for (const c of channelIds) {
      if (!chans.has(c)) return { ok: false, error: "Có kênh không còn tồn tại" };
      const other = list.find((b) => b.id !== old?.id && b.channelIds.includes(c));
      if (other) return { ok: false, error: `Kênh "${chans.get(c)}" đã thuộc thương hiệu "${other.name}". Mỗi kênh chỉ thuộc một thương hiệu` };
    }
    if (old) {
      // kênh bị gỡ khỏi thương hiệu mà chatbot của thương hiệu vẫn dùng thì không cho gỡ
      for (const b of await Bot.findAll({ where: { brandId: old.id }, order: [["at", "ASC"]], transaction: t })) {
        const lost = (b.channelIds ?? []).find((c) => !channelIds.includes(c));
        if (lost) return { ok: false, error: `Chatbot "${b.name}" đang dùng kênh "${(await Channel.findByPk(lost, { attributes: ["name"], transaction: t }))?.name ?? lost}". Gỡ kênh khỏi chatbot trước` };
      }
    }
    const kind: BrandKind = input.kind === "travel" ? "travel" : input.kind === "retail" ? "retail" : old?.kind ?? "retail";
    let profile = old?.profile;
    let profileAt = old?.profileAt;
    if (input.profile !== undefined) {
      if (!input.profile || typeof input.profile !== "object" || Array.isArray(input.profile)) return { ok: false, error: "Hồ sơ không hợp lệ" };
      const known = new Set([...PROFILE_FIELDS.retail, ...PROFILE_FIELDS.travel].map((f) => f.key));
      const next: Record<string, string> = {};
      let total = 0;
      for (const [k, v] of Object.entries(input.profile as Record<string, unknown>)) {
        if (!known.has(k)) continue;
        const s = String(v ?? "").trim();
        if (!s) continue;
        if (s.length > PROFILE_LIMITS.field) return { ok: false, error: `Mỗi mục hồ sơ tối đa ${PROFILE_LIMITS.field} ký tự` };
        total += s.length;
        next[k] = s;
      }
      if (total > PROFILE_LIMITS.total) return { ok: false, error: `Tổng hồ sơ tối đa ${PROFILE_LIMITS.total} ký tự` };
      // jsonb không giữ thứ tự khóa: so theo khóa đã sắp xếp
      const same = (a: Record<string, string>) => JSON.stringify(Object.entries(a).sort());
      if (same(next) !== same(old?.profile ?? {})) profileAt = now;
      profile = Object.keys(next).length ? next : undefined;
    }
    const id = old?.id ?? `br-${now.toString(36)}${Math.random().toString(36).slice(2, 5)}`;
    const order = old ? rows.find((r) => r.id === old.id)!.order : Math.max(0, ...rows.map((r) => r.order)) + 1;
    const [row] = await Brand.upsert({
      id, name, note: note || null, website: website || null, channelIds, kind, profile: profile ?? null, profileAt: profileAt ?? null, at: old?.at ?? now, order,
    }, { transaction: t });
    return { ok: true, brand: toBrand(row) };
  });
}

export async function deleteBrand(id: string): Promise<Res> {
  return tx(async (t): Promise<Res> => {
    const b = await Brand.findByPk(id, { transaction: t, lock: t.LOCK.UPDATE });
    if (!b) return { ok: false, error: "Không thấy thương hiệu" };
    const bot = await Bot.findOne({ where: { brandId: id }, order: [["at", "ASC"]], transaction: t });
    if (bot) return { ok: false, error: `Chatbot "${bot.name}" đang thuộc thương hiệu này` };
    const doc = await KnowledgeDoc.findOne({ where: { brandId: id }, order: [["order", "ASC"]], transaction: t });
    if (doc) return { ok: false, error: `Tài liệu "${doc.title}" đang thuộc thương hiệu này` };
    await b.destroy({ transaction: t });
    return { ok: true };
  });
}
