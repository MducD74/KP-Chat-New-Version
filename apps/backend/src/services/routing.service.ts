// Chia khách tự động (chuyển từ routing.ts của 2.0 + routeUnassigned/runEscalations của service.ts của 2.0).
// Mỗi lần chia khóa dòng kênh (SELECT ... FOR UPDATE) để con trỏ xoay vòng không bị hai lượt cùng đọc một giá trị.
import { Op, fn, col, type Transaction } from "sequelize";
import type { Channel as ChannelT } from "@kp/shared/types";
import { agentUids } from "../lib/staff";
import { Channel, ChannelMember, Conversation, Message } from "../models";
import { pickAssignee, waitMinutes, type RoutingCtx } from "../lib/routing";
import { toChannel } from "./mappers";
import { isOnlineIn, presence, type Presence } from "./staff.service";
import { tx } from "../utils/db";

type ChannelRow = Channel;

// Ngữ cảnh chia khách của một kênh, đọc trong giao dịch t (thấy cả các lượt giao vừa làm trong cùng giao dịch)
async function ctxFor(ch: ChannelRow, now: number, t: Transaction, p?: Presence): Promise<RoutingCtx & { channelT: ChannelT }> {
  const members = await ChannelMember.findAll({ where: { channelId: ch.id }, transaction: t });
  const channelT = toChannel(ch, members);
  const rows = (await Conversation.findAll({
    attributes: ["assigneeUid", [fn("COUNT", col("id")), "n"]],
    where: { channelId: ch.id, status: { [Op.ne]: "resolved" }, assigneeUid: { [Op.ne]: null } },
    group: ["assigneeUid"], raw: true, transaction: t,
  })) as unknown as Array<{ assigneeUid: string; n: string }>;
  const open = new Map(rows.map((r) => [r.assigneeUid, Number(r.n)]));
  const pres = p ?? await presence(t);
  return {
    channelT, channel: channelT, agents: agentUids(), now,
    openCount: (u) => open.get(u) ?? 0,
    away: (u) => !!pres.away[u],
    online: (u) => isOnlineIn(pres, u, now),
  };
}

// Chia cho một hội thoại chưa có người phụ trách (trong giao dịch t). Trả true nếu đã giao.
export async function applyRouting(conv: Conversation, now: number, t: Transaction): Promise<boolean> {
  if (conv.assigneeUid || conv.status === "resolved") return false;
  const ch = await Channel.findByPk(conv.channelId, { transaction: t, lock: t.LOCK.UPDATE });
  if (!ch?.routing) return false;
  const x = await ctxFor(ch, now, t);
  const r = pickAssignee(x, { lastAssigneeUid: conv.lastAssigneeUid ?? undefined });
  if (r.cursor !== undefined) await ch.update({ routing: { ...ch.routing, cursor: r.cursor } }, { transaction: t });
  if (!r.uid) return false;
  await conv.update({ assigneeUid: r.uid, assignedAt: now, autoAssigned: true }, { transaction: t });
  return true;
}

// Chia lại các hội thoại đang mở chưa có người nhận (sau khi đổi cấu hình, hoặc khi có người quay lại làm việc)
export async function routeUnassigned(channelId: string, now = Date.now()) {
  return tx(async (t) => {
    const ch = await Channel.findByPk(channelId, { transaction: t });
    if (!ch?.routing || ch.routing.mode === "manual") return { ok: false as const, error: "Kênh này chưa bật chia khách tự động" };
    const waiting = await Conversation.findAll({
      where: { channelId, assigneeUid: null, status: { [Op.ne]: "resolved" } },
      order: [[col("last_inbound_at"), "ASC NULLS FIRST"]], transaction: t, lock: t.LOCK.UPDATE,
    });
    let n = 0;
    for (const c of waiting) if (await applyRouting(c, now, t)) n++;
    return { ok: true as const, assigned: n, left: waiting.length - n };
  });
}

// Chuyển tiếp: khách do hệ thống tự chia mà chờ quá escalateMin phút chưa được trả lời thì giao người khác
// (một lần cho mỗi tin của khách). Hội thoại do người bấm Nhận hoặc quản trị giao tay thì không bị chuyển.
export async function runEscalations(now = Date.now()): Promise<number> {
  const chans = await Channel.findAll({ where: { routing: { escalateMin: { [Op.ne]: null } } as never }, attributes: ["id"] });
  if (!chans.length) return 0;
  return tx(async (t) => {
    const stale = await Conversation.findAll({
      where: {
        channelId: chans.map((c) => c.id), autoAssigned: true, assigneeUid: { [Op.ne]: null }, status: { [Op.ne]: "resolved" },
        lastInboundAt: { [Op.ne]: null }, [Op.or]: [{ escalatedFor: null }, { escalatedFor: { [Op.ne]: col("last_inbound_at") } }],
      },
      transaction: t, lock: t.LOCK.UPDATE, skipLocked: true,
    });
    let n = 0;
    const p = await presence(t);
    for (const c of stale) {
      const ch = await Channel.findByPk(c.channelId, { transaction: t, lock: t.LOCK.UPDATE });
      const cfg = ch?.routing;
      if (!ch || !cfg?.escalateMin) continue;
      // chỉ khi tin cuối là của khách (chưa ai trả lời)
      const answered = await Message.count({ where: { conversationId: c.id, direction: "out", internal: { [Op.not]: true }, at: { [Op.gte]: c.lastInboundAt! } }, transaction: t });
      if (answered) continue;
      if (waitMinutes(cfg, c.lastInboundAt!, now) < cfg.escalateMin) continue;
      const x = await ctxFor(ch, now, t, p);
      const r = pickAssignee(x, { lastAssigneeUid: c.lastAssigneeUid ?? undefined }, c.assigneeUid!);
      if (r.cursor !== undefined) await ch.update({ routing: { ...cfg, cursor: r.cursor } }, { transaction: t });
      // dù có người nhận hay không cũng không thử lại cho tin này
      await c.update({ escalatedFor: c.lastInboundAt, ...(r.uid ? { lastAssigneeUid: c.assigneeUid, assigneeUid: r.uid, assignedAt: now } : {}) }, { transaction: t });
      if (r.uid) n++;
    }
    return n;
  });
}
