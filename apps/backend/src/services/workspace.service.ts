// Cài đặt dùng chung của không gian làm việc: danh mục nhãn (bảng settings) và nhóm kênh của từng người (bảng channel_groups).
// Chuyển từ getLabelCfg/setLabelCfg/getChannelGroups/setChannelGroups của service.ts của 2.0.
import { cleanChannelGroups, type ChannelGroup as ChannelGroupT } from "@kp/shared/channelgroups";
import { cleanLabelCfg, DEFAULT_LABEL_CFG, type LabelCfg } from "@kp/shared/labels";
import { isAdmin } from "../lib/policy";
import type { Actor } from "../lib/staff";
import { Channel, ChannelGroup, Setting } from "../models";
import { addAudit } from "./audit.service";
import { tx } from "../utils/db";

type Fail = { ok: false; error: string; code?: number };

// Danh mục nhãn: ai cũng xem được, chỉ quản trị sửa
export async function getLabelCfg(): Promise<LabelCfg> {
  return ((await Setting.findByPk("labelCfg"))?.value as LabelCfg | undefined) ?? DEFAULT_LABEL_CFG;
}

export async function setLabelCfg(input: unknown, actor: Actor): Promise<{ ok: true; cfg: LabelCfg } | Fail> {
  if (!isAdmin(actor)) return { ok: false, error: "Chỉ quản trị sửa được danh mục nhãn", code: 403 };
  const r = cleanLabelCfg(input);
  if (!r.ok) return { ...r, code: 400 };
  await tx(async (t) => {
    await Setting.upsert({ key: "labelCfg", value: r.cfg }, { transaction: t });
    await addAudit(actor, "Sửa danh mục nhãn", `${Object.keys(r.cfg.labels).length} nhãn`, Date.now(), t);
  });
  return r;
}

// Nhóm kênh của từng người: ai cũng tự xem và sửa nhóm của mình
export async function getChannelGroups(uid: string): Promise<ChannelGroupT[]> {
  const rows = await ChannelGroup.findAll({ where: { uid }, order: [["order", "ASC"]] });
  return rows.map((g) => ({ id: g.id, name: g.name, channelIds: g.channelIds }));
}

export async function setChannelGroups(uid: string, input: unknown): Promise<{ ok: true; groups: ChannelGroupT[] } | Fail> {
  const known = (await Channel.findAll({ attributes: ["id"] })).map((c) => c.id);
  const r = cleanChannelGroups(input, known);
  if (!r.ok) return { ...r, code: 400 };
  await tx(async (t) => {
    await ChannelGroup.destroy({ where: { uid }, transaction: t });
    if (r.groups.length) await ChannelGroup.bulkCreate(r.groups.map((g, order) => ({ id: g.id, uid, name: g.name, channelIds: g.channelIds, order })), { transaction: t });
  });
  return r;
}
