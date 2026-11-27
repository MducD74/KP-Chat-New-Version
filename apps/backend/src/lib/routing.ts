// Luật chia khách (thuần, không đụng DB). Giữ nguyên cách chọn người của 2.0 (routing.ts của 2.0), chỉ khác là nhận đủ dữ liệu
// qua ngữ cảnh và trả về vị trí xoay vòng mới thay vì sửa thẳng vào kho.
import type { Channel, Conversation, RoutingCfg, RoutingMode } from "@kp/shared/types";
import { cleanHours, workingMs } from "./sla";

export interface RoutingCtx {
  channel: Pick<Channel, "id" | "access" | "routing">;
  agents: string[]; // nhân viên (vai trò agent) theo thứ tự cố định
  now: number;
  openCount(uid: string): number; // số hội thoại đang mở người này giữ ở kênh
  away(uid: string): boolean; // đang tạm nghỉ nhận khách
  online(uid: string): boolean; // đang trực tuyến
}

const inHours = (cfg: RoutingCfg, now: number) => !cfg.hours || workingMs(now, now + 1, cfg.hours) > 0;

// Những người đủ điều kiện nhận khách lúc này, theo thứ tự cố định của danh sách.
export function eligible(x: RoutingCtx): string[] {
  const { channel: ch, now } = x;
  const cfg = ch.routing;
  if (!cfg || cfg.mode === "manual" || !inHours(cfg, now)) return [];
  const base = x.agents.filter((u) => ch.access?.[u] === "send" && !x.away(u));
  if (cfg.mode === "fixed") return cfg.fixedUid && base.includes(cfg.fixedUid) ? [cfg.fixedUid] : [];
  let pool = cfg.pool?.length ? base.filter((u) => cfg.pool!.includes(u)) : base;
  if (cfg.maxOpen) pool = pool.filter((u) => x.openCount(u) < cfg.maxOpen!);
  if (cfg.preferOnline) {
    const on = pool.filter((u) => x.online(u));
    if (on.length) pool = on; // không ai trực tuyến: chia đều cho những người còn lại
  }
  return pool;
}

// Chọn người nhận cho một hội thoại chưa có người phụ trách. uid null = để chưa nhận. cursor: vị trí xoay vòng mới (nếu có đổi).
export function pickAssignee(x: RoutingCtx, conv: Pick<Conversation, "lastAssigneeUid">, exclude?: string): { uid: string | null; cursor?: number } {
  const cfg = x.channel.routing;
  if (!cfg) return { uid: null };
  const list = eligible(x).filter((u) => u !== exclude);
  if (!list.length) return { uid: null };
  if (cfg.mode === "fixed") return { uid: list[0] };
  // khách quay lại: giao lại cho người cũ nếu người đó đủ điều kiện
  if (cfg.sticky && conv.lastAssigneeUid && list.includes(conv.lastAssigneeUid)) return { uid: conv.lastAssigneeUid };
  const w = (u: string) => cfg.weights?.[u] ?? 1;
  const cursor = cfg.cursor ?? 0;
  let chosen: string;
  if (cfg.mode === "least_busy") {
    // ít việc nhất theo tỷ lệ (số hội thoại đang mở ÷ tỷ lệ chia); bằng nhau thì theo vòng
    const start = cursor % list.length;
    const rotated = [...list.slice(start), ...list.slice(0, start)];
    chosen = rotated.reduce((best, u) => (x.openCount(u) / w(u) < x.openCount(best) / w(best) ? u : best), rotated[0]);
  } else {
    // xoay vòng có tỷ lệ: dãy xen kẽ, người có tỷ lệ 2 xuất hiện 2 lần mỗi vòng
    const seq: string[] = [];
    for (let r = 0; r < 10; r++) for (const u of list) if (r < w(u)) seq.push(u);
    chosen = seq[cursor % seq.length];
  }
  return { uid: chosen, cursor: cursor + 1 };
}

// Khách chờ bao nhiêu phút (theo giờ làm việc của chế độ chia khách nếu có)
export const waitMinutes = (cfg: RoutingCfg, since: number, now: number) => (cfg.hours ? workingMs(since, now, cfg.hours) : now - since) / 60_000;

export const ROUTING_MODES: RoutingMode[] = ["manual", "round_robin", "least_busy", "fixed"];


// Kiểm cấu hình do quản trị nhập. agentsWithSend: nhân viên có mức Nhắn tin ở kênh đó, theo thứ tự cố định.
export function cleanRouting(input: unknown, agentsWithSend: string[]): { ok: true; routing: RoutingCfg } | { ok: false; error: string } {
  const r = input as Partial<RoutingCfg> | null;
  if (!r || !ROUTING_MODES.includes(r.mode as RoutingMode)) return { ok: false, error: "Chế độ chia khách không hợp lệ" };
  const out: RoutingCfg = { mode: r.mode as RoutingMode };
  if (out.mode === "manual") return { ok: true, routing: out };
  if (agentsWithSend.length === 0) return { ok: false, error: "Chưa có nhân viên nào có mức Nhắn tin ở kênh này. Thêm ở mục Phân quyền trước." };
  if (out.mode === "fixed") {
    if (!r.fixedUid || !agentsWithSend.includes(r.fixedUid)) return { ok: false, error: "Chọn một nhân viên có mức Nhắn tin ở kênh này" };
    out.fixedUid = r.fixedUid;
  } else {
    if (r.pool?.length) {
      const bad = r.pool.find((u) => !agentsWithSend.includes(u));
      if (bad) return { ok: false, error: `"${bad}" chưa có mức Nhắn tin ở kênh này` };
      out.pool = agentsWithSend.filter((u) => r.pool!.includes(u));
    }
    if (r.weights) {
      out.weights = {};
      for (const [u, w] of Object.entries(r.weights)) {
        if (!agentsWithSend.includes(u)) return { ok: false, error: `"${u}" chưa có mức Nhắn tin ở kênh này` };
        const n = Math.round(Number(w));
        if (!(n >= 1 && n <= 10)) return { ok: false, error: "Tỷ lệ chia mỗi người từ 1 đến 10" };
        out.weights[u] = n;
      }
    }
    if (r.preferOnline) out.preferOnline = true;
    if (r.sticky) out.sticky = true;
  }
  const num = (v: unknown, lo: number, hi: number, msg: string): number | { error: string } => {
    const n = Math.round(Number(v));
    return n >= lo && n <= hi ? n : { error: msg };
  };
  if (r.maxOpen != null) {
    const m = num(r.maxOpen, 1, 500, "Giới hạn hội thoại đang mở phải từ 1 đến 500");
    if (typeof m !== "number") return { ok: false, error: m.error };
    out.maxOpen = m;
  }
  if (r.escalateMin != null && out.mode !== "fixed") {
    const m = num(r.escalateMin, 1, 1440, "Số phút chuyển tiếp phải từ 1 đến 1.440");
    if (typeof m !== "number") return { ok: false, error: m.error };
    out.escalateMin = m;
  }
  if (r.hours) {
    const h = cleanHours(r.hours);
    if (!h.ok) return h;
    out.hours = h.hours;
  }
  if (typeof r.cursor === "number") out.cursor = r.cursor;
  return { ok: true, routing: out };
}
