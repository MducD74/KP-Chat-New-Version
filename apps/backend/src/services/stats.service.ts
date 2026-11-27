// Số liệu: trang Tổng quan (việc cần xử lý) và trang Thống kê (theo kênh, nhân viên, SLA). Chỉ đọc.
// Chuyển từ stats.ts của 2.0: đếm bằng truy vấn SQL; chỉ nạp tin của những hội thoại có hoạt động trong kỳ (không quét toàn kho).
// Cách tính lượt chờ, SLA và thời gian nhận khách giữ nguyên như 2.0 (sla.ts của 2.0).
import { QueryTypes } from "sequelize";
import type { ChannelKind, Message } from "@kp/shared/types";
import { addEpisode, avgFrt, avgLater, emptyTally, episodes, rate, waitState, type SlaState, type SlaTally } from "../lib/sla";
import { canView, isAdmin } from "../lib/policy";
import type { Actor } from "../lib/staff";
import { sequelize } from "../config/database";
import { channelMap, channelViews, type ChannelView } from "./channel.service";
import { NEED_HUMAN_WAIT_MIN, needHumanMap } from "./botstatus.service";
import { whereOf } from "./inbox.service";

// ---------- Tổng quan ----------
export interface Overview {
  totals: { open: number; unassigned: number; waiting: number; slaBreach: number; slaSoon: number; slaAny: boolean; unreadAll: number; resolvedToday: number };
  channels: Array<{ id: string; name: string; kind: ChannelKind; status: ChannelView["status"]; sendEnabled: boolean; sla: boolean; open: number; unassigned: number; waiting: number; refreshExpiresAt?: number }>;
  staff: Array<{ uid: string; open: number; waiting: number }>;
  attention: Array<{ id: string; contactName: string; channelName: string; kind: ChannelKind; waitMin: number; assigneeUid?: string; lastText: string; sla?: { state: SlaState; limitMin: number } }>;
  alerts: Array<{ level: "bad" | "warn"; text: string; channelId?: string }>;
  // Chatbot: chỉ hiện khi bot đã từng trả lời hoặc đang có hội thoại chờ người
  bot: { used: boolean; repliesToday: number; need: number; needLate: number };
}

// Tin cuối (không tính ghi chú nội bộ) của mỗi hội thoại đang mở
const OPEN_ROWS = `
  SELECT c.id, c.channel_id, c.assignee_uid, ct.name AS contact_name, lm.direction AS lm_dir, lm.at AS lm_at, left(lm.text, 300) AS lm_text
  FROM conversations c
  JOIN contacts ct ON ct.id = c.contact_id
  JOIN channels ch ON ch.id = c.channel_id
  LEFT JOIN LATERAL (SELECT m.direction, m.at, m.text FROM messages m WHERE m.conversation_id = c.id AND m.internal IS NOT TRUE
    ORDER BY m.at DESC, m.id DESC LIMIT 1) lm ON TRUE
  WHERE c.status <> 'resolved'`;

export async function overview(now = Date.now()): Promise<Overview> {
  const s = sequelize();
  const startOfDay = new Date(now).setHours(0, 0, 0, 0);
  const [views, channels, open, [{ resolved }], [bot], needMap] = await Promise.all([
    channelViews(now),
    channelMap(),
    s.query<{ id: string; channel_id: string; assignee_uid: string | null; contact_name: string; lm_dir: "in" | "out" | null; lm_at: number | null; lm_text: string | null }>(OPEN_ROWS, { type: QueryTypes.SELECT }),
    s.query<{ resolved: number }>(`
      SELECT COUNT(*)::int AS resolved FROM conversations c JOIN contacts ct ON ct.id = c.contact_id JOIN channels ch ON ch.id = c.channel_id
      WHERE c.status = 'resolved' AND COALESCE(c.last_message_at, 0) >= :sod`, { type: QueryTypes.SELECT, replacements: { sod: startOfDay } }),
    s.query<{ total: number; today: number }>(`
      SELECT COUNT(*)::int AS total, (COUNT(*) FILTER (WHERE at >= :sod))::int AS today FROM messages
      WHERE bot IS TRUE AND direction = 'out' AND internal IS NOT TRUE`, { type: QueryTypes.SELECT, replacements: { sod: startOfDay } }),
    needHumanMap(now),
  ]);
  const t = { open: 0, unassigned: 0, waiting: 0, slaBreach: 0, slaSoon: 0, slaAny: Object.values(channels).some((c) => !c.off && c.sla), unreadAll: 0, resolvedToday: resolved };
  const perCh = new Map<string, { open: number; unassigned: number; waiting: number }>();
  const perStaff = new Map<string, { open: number; waiting: number }>();
  const attention: Overview["attention"] = [];
  for (const c of open) {
    const ch = channels[c.channel_id];
    if (!ch) continue;
    t.open++;
    const pc = perCh.get(ch.id) ?? { open: 0, unassigned: 0, waiting: 0 };
    pc.open++;
    if (!c.assignee_uid) { t.unassigned++; pc.unassigned++; }
    const waiting = c.lm_dir === "in";
    if (c.assignee_uid) {
      const ps = perStaff.get(c.assignee_uid) ?? { open: 0, waiting: 0 };
      ps.open++;
      if (waiting) ps.waiting++;
      perStaff.set(c.assignee_uid, ps);
    }
    if (waiting && c.lm_at != null) {
      t.waiting++;
      pc.waiting++;
      const w = waitState(ch, c.assignee_uid ?? undefined, c.lm_at, now);
      if (w?.state === "breach") t.slaBreach++;
      if (w?.state === "soon") t.slaSoon++;
      attention.push({
        id: c.id, contactName: c.contact_name, channelName: ch.name, kind: ch.kind, waitMin: Math.max(0, Math.round((now - c.lm_at) / 60000)),
        ...(c.assignee_uid ? { assigneeUid: c.assignee_uid } : {}), lastText: c.lm_text ?? "", ...(w ? { sla: { state: w.state, limitMin: w.limitMin } } : {}),
      });
    }
    perCh.set(ch.id, pc);
  }
  // Vượt SLA lên đầu, rồi theo thời gian chờ
  const rank = (a: Overview["attention"][number]) => (a.sla?.state === "breach" ? 2 : a.sla?.state === "soon" ? 1 : 0);
  attention.sort((a, b) => rank(b) - rank(a) || b.waitMin - a.waitMin);

  const alerts: Overview["alerts"] = [];
  const chList = views.filter((v) => !v.off).map((v) => {
    const pc = perCh.get(v.id) ?? { open: 0, unassigned: 0, waiting: 0 };
    if (v.status === "expired") alerts.push({ level: "bad", channelId: v.id, text: `${v.name}: quyền truy cập đã hết hạn, cần cấp quyền lại.` });
    else if (v.status === "no_token") alerts.push({ level: "warn", channelId: v.id, text: `${v.name}: chưa có token, chưa nhận được tin.` });
    else if (v.status === "pending") alerts.push({ level: "warn", channelId: v.id, text: `${v.name}: đang chờ cấp quyền.` });
    else {
      if (v.refreshExpiresAt && v.refreshExpiresAt - now < 14 * 86400_000) alerts.push({ level: "warn", channelId: v.id, text: `${v.name}: quyền truy cập sắp hết hạn (${new Date(v.refreshExpiresAt).toLocaleDateString("vi-VN")}), nên cấp quyền lại.` });
      if (!v.sendEnabled) alerts.push({ level: "warn", channelId: v.id, text: `${v.name}: đã kết nối nhưng đang tắt gửi tin, nhân viên chưa trả lời được.` });
    }
    return { id: v.id, name: v.name, kind: v.kind, status: v.status, sendEnabled: v.sendEnabled, sla: !!v.sla, refreshExpiresAt: v.refreshExpiresAt, ...pc };
  });
  if (!chList.length) alerts.push({ level: "warn", text: "Chưa có kênh nào. Thêm kênh ở mục Cài đặt." });
  if (t.slaSoon > 0) alerts.unshift({ level: "warn", text: `${t.slaSoon} khách sắp vượt SLA phản hồi.` });
  if (t.slaBreach > 0) alerts.unshift({ level: "bad", text: `${t.slaBreach} khách đã vượt SLA phản hồi mà chưa được trả lời.` });
  if (t.unassigned > 0) alerts.push({ level: "warn", text: `${t.unassigned} hội thoại chưa có người nhận.` });
  // Hàng đợi cần người: bot đã chuyển hoặc đề nghị chuyển người mà chưa ai xử lý
  const need = [...needMap];
  const needLate = need.filter(([, n]) => n.overdue).length;
  if (need.length - needLate > 0) alerts.unshift({ level: "warn", text: `${need.length - needLate} hội thoại chatbot đã chuyển người, đang chờ nhân viên xử lý.` });
  if (needLate > 0) alerts.unshift({ level: "bad", text: `${needLate} hội thoại chatbot đã chuyển người, chờ quá ${NEED_HUMAN_WAIT_MIN} phút mà chưa ai xử lý.` });

  return {
    totals: t, channels: chList, staff: [...perStaff].map(([uid, v]) => ({ uid, ...v })), attention: attention.slice(0, 12), alerts,
    bot: { used: bot.total > 0 || need.length > 0, repliesToday: bot.today, need: need.length, needLate },
  };
}

// ---------- Thống kê ----------
export interface StatFilter { from: number; to: number; channelId?: string; staffUid?: string }
export interface SlaRow { configured: boolean; rate: number | null; avgFrtMin: number | null; answered: number; within: number; breached: number; missed: number; avgLaterMin: number | null }
const slaRow = (t: SlaTally, configured: boolean): SlaRow => ({ configured, rate: rate(t), avgFrtMin: avgFrt(t), answered: t.answered, within: t.within, breached: t.breached, missed: t.missed, avgLaterMin: avgLater(t) });

export interface Statistics {
  range: { from: number; to: number };
  scope: "all" | "self"; // nhân viên chỉ thấy số của mình
  cards: { conversations: number; open: number; unanswered: number; unassigned: number; done: number; withPhone: number; slaRate: number | null; avgFrtMin: number | null; missed: number; avgClaimMin: number | null; slaAny: boolean };
  byChannel: Array<{ id: string; name: string; kind: ChannelKind; conversations: number; open: number; unanswered: number; done: number; unassigned: number; sla: SlaRow }>;
  byStaff: Array<{ uid: string; conversations: number; open: number; unanswered: number; done: number; sla: SlaRow; avgClaimMin: number | null }>;
  slaDetail: Array<{ uid: string; channelId: string; channelName: string; limitMin: number; hours: boolean; sla: SlaRow }>;
  cross: Array<{ channelName: string; counts: Record<string, number> }>;
  byLabel: Array<[string, number]>;
  byDay: Array<[string, number]>; // số tin khách theo ngày (giờ Việt Nam)
}

const vnDay = (t: number) => new Date(t + 7 * 3600_000).toISOString().slice(0, 10);
type StatConv = { id: string; channel_id: string; status: string; assignee_uid: string | null; assigned_at: number | null; labels: string[]; last_message_at: number | null; phone: string | null };
type StatMsg = { cid: string; direction: "in" | "out"; at: number; sender_uid: string | null; bot: boolean | null };

export async function statistics(actor: Actor, f: StatFilter, now = Date.now()): Promise<Statistics> {
  const self = !isAdmin(actor);
  const s = sequelize();
  const rep: Record<string, unknown> = { from: f.from, to: f.to };
  let where = whereOf({ actor }, rep);
  if (f.channelId) { where += ` AND c.channel_id = :channelId`; rep.channelId = f.channelId; }
  // Hội thoại có hoạt động trong kỳ: tin cuối trong kỳ, hoặc có tin khách trong kỳ (lượt chờ bắt đầu bằng tin khách)
  const [channels, convs] = await Promise.all([
    channelMap(),
    s.query<StatConv>(`
      SELECT c.id, c.channel_id, c.status, c.assignee_uid, c.assigned_at, c.labels, c.last_message_at, ct.phone
      FROM conversations c JOIN contacts ct ON ct.id = c.contact_id
      WHERE ${where} AND (COALESCE(c.last_message_at, 0) BETWEEN :from AND :to OR EXISTS (
        SELECT 1 FROM messages m WHERE m.conversation_id = c.id AND m.direction = 'in' AND m.history IS NOT TRUE AND m.internal IS NOT TRUE AND m.at BETWEEN :from AND :to))`,
      { type: QueryTypes.SELECT, replacements: rep }),
  ]);
  // Tin lịch sử tải về và ghi chú nội bộ không tính vào thống kê
  const msgsBy = new Map<string, Message[]>();
  if (convs.length) {
    const rows = await s.query<StatMsg>(`
      SELECT conversation_id AS cid, direction, at, sender_uid, bot FROM messages
      WHERE conversation_id IN (:ids) AND history IS NOT TRUE AND internal IS NOT TRUE ORDER BY at`,
      { type: QueryTypes.SELECT, replacements: { ids: convs.map((c) => c.id) } });
    for (const m of rows) {
      const msg = { conversationId: m.cid, direction: m.direction, at: m.at, senderUid: m.sender_uid ?? undefined, bot: m.bot ?? undefined } as Message;
      const l = msgsBy.get(m.cid);
      if (l) l.push(msg); else msgsBy.set(m.cid, [msg]);
    }
  }

  const inRange = (t: number) => t >= f.from && t <= f.to;
  const staffFilter = self ? actor.uid : f.staffUid;
  const tallyAll = emptyTally();
  const chRows = new Map<string, Statistics["byChannel"][number]>();
  const chTally = new Map<string, SlaTally>();
  const stRows = new Map<string, Statistics["byStaff"][number]>();
  const stTally = new Map<string, SlaTally>();
  const stClaim = new Map<string, { n: number; sum: number }>();
  const detail = new Map<string, { uid: string; channelId: string; channelName: string; limitMin: number; hours: boolean; t: SlaTally }>();
  const cross = new Map<string, Record<string, number>>();
  const labels = new Map<string, number>();
  const days = new Map<string, number>();
  let claimN = 0, claimSum = 0;
  const cards = { conversations: 0, open: 0, unanswered: 0, unassigned: 0, done: 0, withPhone: 0 };
  const slaAny = Object.values(channels).some((c) => !c.off && c.sla);

  const getCh = (id: string) => {
    const ch = channels[id];
    if (!chRows.has(id)) chRows.set(id, { id, name: ch.name, kind: ch.kind, conversations: 0, open: 0, unanswered: 0, done: 0, unassigned: 0, sla: slaRow(emptyTally(), !!ch.sla) });
    if (!chTally.has(id)) chTally.set(id, emptyTally());
    return chRows.get(id)!;
  };
  const getSt = (uid: string) => {
    if (!stRows.has(uid)) stRows.set(uid, { uid, conversations: 0, open: 0, unanswered: 0, done: 0, sla: slaRow(emptyTally(), false), avgClaimMin: null });
    if (!stTally.has(uid)) stTally.set(uid, emptyTally());
    return stRows.get(uid)!;
  };

  for (const c of convs) {
    const ch = channels[c.channel_id];
    const assigneeUid = c.assignee_uid ?? undefined;
    if (!ch || !canView(actor, { assigneeUid }, ch)) continue;
    const msgs = msgsBy.get(c.id) ?? [];
    const eps = episodes(msgs, { assigneeUid });
    const active = inRange(c.last_message_at ?? 0) || eps.some((e) => inRange(e.start));
    if (!active) continue;
    const mine = !staffFilter || c.assignee_uid === staffFilter;

    // Số liệu theo lượt chờ: gán cho người trả lời; lượt đang chờ gán cho người phụ trách
    for (const e of eps) {
      if (!inRange(e.start)) continue;
      const who = e.by;
      if (staffFilter && who !== staffFilter) continue;
      addEpisode(tallyAll, e, ch, now);
      getCh(c.channel_id);
      addEpisode(chTally.get(c.channel_id)!, e, ch, now);
      if (who) {
        getSt(who);
        addEpisode(stTally.get(who)!, e, ch, now);
        if (ch.sla) {
          const k = `${who}|${ch.id}`;
          if (!detail.has(k)) detail.set(k, { uid: who, channelId: ch.id, channelName: ch.name, limitMin: ch.sla.perUser?.[who] ?? ch.sla.firstResponseMin, hours: !!ch.sla.hours, t: emptyTally() });
          addEpisode(detail.get(k)!.t, e, ch, now);
        }
      }
    }

    if (!mine) continue;
    const row = getCh(c.channel_id);
    const lm = msgs[msgs.length - 1];
    const waiting = c.status !== "resolved" && lm?.direction === "in";
    row.conversations++; cards.conversations++;
    if (c.status === "resolved") { row.done++; cards.done++; } else { row.open++; cards.open++; }
    if (waiting) { row.unanswered++; cards.unanswered++; }
    if (c.status !== "resolved" && !c.assignee_uid) { row.unassigned++; cards.unassigned++; }
    if (c.phone) cards.withPhone++;
    const sk = c.assignee_uid ?? "";
    if (sk) {
      const st = getSt(sk);
      st.conversations++;
      if (c.status === "resolved") st.done++; else st.open++;
      if (waiting) st.unanswered++;
    }
    const firstIn = msgs.find((m) => m.direction === "in");
    if (c.assigned_at && firstIn && inRange(firstIn.at) && c.assigned_at >= firstIn.at) {
      const min = (c.assigned_at - firstIn.at) / 60_000;
      claimN++; claimSum += min;
      if (sk) { const cl = stClaim.get(sk) ?? { n: 0, sum: 0 }; cl.n++; cl.sum += min; stClaim.set(sk, cl); }
    }
    if (c.status !== "resolved") {
      const cr = cross.get(ch.name) ?? {};
      cr[sk] = (cr[sk] ?? 0) + 1;
      cross.set(ch.name, cr);
    }
    for (const l of c.labels ?? []) labels.set(l, (labels.get(l) ?? 0) + 1);
    for (const m of msgs) if (m.direction === "in" && inRange(m.at)) days.set(vnDay(m.at), (days.get(vnDay(m.at)) ?? 0) + 1);
  }

  for (const [id, row] of chRows) row.sla = slaRow(chTally.get(id) ?? emptyTally(), !!channels[id].sla);
  for (const [uid, row] of stRows) {
    row.sla = slaRow(stTally.get(uid) ?? emptyTally(), slaAny);
    const cl = stClaim.get(uid);
    row.avgClaimMin = cl ? cl.sum / cl.n : null;
  }
  return {
    range: { from: f.from, to: f.to },
    scope: self ? "self" : "all",
    cards: { ...cards, slaRate: rate(tallyAll), avgFrtMin: avgFrt(tallyAll), missed: tallyAll.missed, avgClaimMin: claimN ? claimSum / claimN : null, slaAny },
    byChannel: [...chRows.values()].sort((a, b) => b.conversations - a.conversations),
    byStaff: [...stRows.values()].sort((a, b) => b.conversations - a.conversations),
    slaDetail: [...detail.values()].map(({ t, ...d }) => ({ ...d, sla: slaRow(t, true) })).sort((a, b) => a.channelName.localeCompare(b.channelName) || a.uid.localeCompare(b.uid)),
    cross: [...cross].map(([channelName, counts]) => ({ channelName, counts })),
    byLabel: [...labels].sort((a, b) => b[1] - a[1]).slice(0, 12),
    byDay: [...days].sort((a, b) => (a[0] < b[0] ? 1 : -1)).slice(0, 14),
  };
}
