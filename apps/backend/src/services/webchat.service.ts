// Khung chat nhúng trên web (chuyển phần đọc ghi của webchat.ts của 2.0 sang model): tạo và sửa kênh web, tìm kênh theo khóa công khai,
// tin của một phiên khách, khách nhắn tin (qua ingest như mọi kênh), báo "đang chờ nhân viên". Phần thuần ở lib/webchat.ts.
import { randomBytes } from "node:crypto";
import { Op } from "sequelize";
import type { Channel as ChannelT } from "@kp/shared/types";
import { cleanImages, cleanInput, KEY_RE, rateHit, WEB_LANGS, WEB_LIMITS, type Res, type WebInput, type WebMsg } from "../lib/webchat";
import { Channel, Contact, Message } from "../models";
import { getChannel } from "./channel.service";
import { ingest } from "./ingest.service";
import { needHumanMap } from "./botstatus.service";
import { toChannel } from "./mappers";

export async function createWebChannel(input: WebInput): Promise<Res<{ channel: ChannelT }>> {
  const c = cleanInput(input);
  if (!c.ok) return c;
  const row = await Channel.create({
    id: `web-${randomBytes(4).toString("hex")}`, companyId: "default", kind: "web", externalId: randomBytes(16).toString("hex"), name: c.name,
    sendEnabled: true, off: false, meta: c.meta, sla: null, routing: null, conn: null,
  });
  return { ok: true, channel: toChannel(row) };
}

export async function updateWebChannel(id: string, input: WebInput): Promise<Res<{ channel: ChannelT }>> {
  const ch = await getChannel(id);
  if (!ch || ch.kind !== "web") return { ok: false, error: "Không thấy khung chat" };
  const c = cleanInput(input, ch);
  if (!c.ok) return c;
  await Channel.update({ name: c.name, meta: c.meta }, { where: { id } });
  return { ok: true, channel: { ...ch, name: c.name, meta: c.meta } };
}

// Tìm kênh theo khóa công khai: sai định dạng, không có, đã tắt hoặc khác loại đều trả null
export async function webChannel(key: unknown): Promise<ChannelT | null> {
  if (typeof key !== "string" || !KEY_RE.test(key)) return null;
  const row = await Channel.findOne({ where: { kind: "web", externalId: key, off: { [Op.not]: true } } });
  return row ? toChannel(row) : null;
}

// Tin của đúng phiên này (không có ghi chú nội bộ), tối đa WEB_LIMITS.messages tin mới nhất
export async function webMessages(ch: ChannelT, sid: string, after = 0): Promise<WebMsg[]> {
  const rows = await Message.findAll({
    where: { conversationId: `${ch.id}:conv:${sid}`, internal: { [Op.not]: true }, at: { [Op.gt]: after } },
    order: [["at", "DESC"], ["id", "DESC"]], limit: WEB_LIMITS.messages,
  });
  return rows.reverse().map((m) => ({
    id: m.id, from: m.direction === "in" ? "visitor" as const : m.bot ? "bot" as const : "agent" as const, text: m.text,
    images: (m.attachments ?? []).filter((a) => a.type === "image").map((a) => a.url), at: m.at,
  }));
}

// Khách đang chờ nhân viên (bot đã chuyển người, chưa ai trả lời): khung chat báo "nhân viên sẽ trả lời sớm".
export async function webHandoff(ch: ChannelT, sid: string, now = Date.now()): Promise<boolean> {
  return (await needHumanMap(now)).has(`${ch.id}:conv:${sid}`);
}

export async function webSend(ch: ChannelT, sid: string, input: { text?: unknown; name?: unknown; lang?: unknown; images?: unknown }, ip = "", now = Date.now(), base = ""): Promise<Res<{ message: WebMsg }>> {
  const text = String(input.text ?? "").replace(/\r\n?/g, "\n").trim();
  const im = await cleanImages(input.images, base);
  if (!im.ok) return im;
  if (!text && !im.urls.length) return { ok: false, error: "Tin rỗng", status: 400 };
  if (text.length > WEB_LIMITS.text) return { ok: false, error: `Tin tối đa ${WEB_LIMITS.text} ký tự`, status: 400 };
  if (!rateHit(`sid:${sid}`, WEB_LIMITS.perSid10min, 600_000, now) || (ip && !rateHit(`ip:${ip}`, WEB_LIMITS.perIp10min, 600_000, now))) return { ok: false, error: "Bạn nhắn quá nhanh, vui lòng thử lại sau ít phút", status: 429 };
  const name = String(input.name ?? "").replace(/\s+/g, " ").trim().slice(0, WEB_LIMITS.visitorName) || `Khách web ${sid.slice(0, 4)}`;
  const id = `w-${now.toString(36)}${randomBytes(4).toString("hex")}`;
  const attachments = im.urls.map((url) => ({ type: "image" as const, url }));
  const r = await ingest("web", [{ channelExternalId: ch.externalId, contact: { externalId: sid, name }, message: { externalId: id, direction: "in", text, attachments, at: now } }]);
  if (r.stored !== 1) return { ok: false, error: "Không gửi được", status: 500 };
  const lang = String(input.lang ?? "").toLowerCase();
  if (WEB_LANGS.includes(lang)) await Contact.update({ lang }, { where: { id: `${ch.id}:${sid}`, lang: { [Op.or]: [{ [Op.ne]: lang }, { [Op.is]: null }] } } });
  return { ok: true, message: { id: `${ch.id}:${id}`, from: "visitor", text, images: im.urls, at: now } };
}
