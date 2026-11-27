// Sau khi nhận tin: lấy tên, ảnh khách từ kênh (qua integration) và tải ảnh khách gửi về kho ảnh của KP Chat.
// Chuyển từ profile.ts của 2.0 và inboundmedia.ts của 2.0. Lỗi không làm hỏng việc nhận tin (tin đã ghi).
import { getAdapter } from "../lib/adapter";
import { canView } from "../lib/policy";
import type { Actor } from "../lib/staff";
import { allowedMediaUrl, download, type PendingMedia } from "../lib/inboundmedia";
import { saveVisitorImage } from "@kp/storage";
import { Contact, Conversation, Message } from "../models";
import { getChannel } from "./channel.service";
import type { IngestResult } from "./ingest.service";
import { tx } from "../utils/db";

export async function enrichProfiles(kind: string, need: IngestResult["needProfile"]): Promise<number> {
  const adapter = getAdapter(kind);
  if (!adapter?.fetchProfile || !need.length) return 0;
  let updated = 0;
  for (const n of need) {
    const ch = await getChannel(n.channelId);
    if (!ch) continue;
    const p = await adapter.fetchProfile(ch, n.externalId).catch(() => null);
    const ct = await Contact.findByPk(n.contactId);
    if (!ct) continue;
    // ghi profileAt cả khi lỗi để không gọi lại liên tục; chỉ điền tên khi chưa có tên thật (không đè tên kênh gửi kèm tin)
    await ct.update({ profileAt: Date.now(), ...(p?.name && ct.name === ct.externalId ? { name: p.name } : {}), ...(p?.avatarUrl ? { avatarUrl: p.avatarUrl } : {}) });
    if (p?.name || p?.avatarUrl) updated++;
  }
  return updated;
}

// Bấm "Lấy lại ảnh": gọi kênh ngay (bỏ qua giới hạn mỗi giờ một lần) và trả lý do nếu kênh không trả.
export async function refreshProfile(convId: string, actor: Actor): Promise<{ ok: true; avatarUrl?: string; name: string } | { ok: false; error: string }> {
  const conv = await Conversation.findByPk(convId);
  const ch = conv && (await getChannel(conv.channelId));
  if (!conv || !ch || !canView(actor, { assigneeUid: conv.assigneeUid ?? undefined }, ch)) return { ok: false, error: "Không tìm thấy hội thoại" };
  const ct = await Contact.findByPk(conv.contactId);
  const adapter = getAdapter(ch.kind);
  if (!ct || !adapter?.fetchProfile) return { ok: false, error: "Kênh này không hỗ trợ lấy hồ sơ khách" };
  type P = { name?: string; avatarUrl?: string; error?: string } | null;
  const p: P = await adapter.fetchProfile(ch, ct.externalId).catch((e): P => ({ error: e instanceof Error ? e.message : "Lỗi khi gọi kênh" }));
  await ct.update({ profileAt: Date.now(), ...(p?.name && ct.name === ct.externalId ? { name: p.name } : {}), ...(p?.avatarUrl ? { avatarUrl: p.avatarUrl } : {}) });
  if (!p?.avatarUrl) return { ok: false, error: p?.error ?? "Kênh không trả ảnh của khách này" };
  return { ok: true, name: ct.name, ...(ct.avatarUrl ? { avatarUrl: ct.avatarUrl } : {}) };
}

// Ảnh khách gửi qua Messenger/Instagram là link CDN của Meta, hết hạn sau một thời gian: tải về kho ảnh, đổi link của tin.
export async function localizeMedia(items: PendingMedia[], f: typeof fetch = fetch): Promise<number> {
  let done = 0;
  for (const it of items) {
    if (!allowedMediaUrl(it.url)) continue;
    const bytes = await download(it.url, f);
    if (!bytes) continue;
    const saved = await saveVisitorImage(bytes); // kiểm định dạng thật (jpg, png, webp) và dung lượng
    if (!saved.ok) continue;
    const ok = await tx(async (t) => {
      const m = await Message.findByPk(it.messageId, { transaction: t, lock: t.LOCK.UPDATE });
      const atts = m?.attachments ?? [];
      if (!m || atts[it.index]?.url !== it.url) return false;
      await m.update({ attachments: atts.map((a, i) => (i === it.index ? { ...a, url: `/api/media/${saved.id}` } : a)) }, { transaction: t });
      return true;
    });
    if (ok) done++;
  }
  return done;
}
