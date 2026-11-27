// Nguồn tài liệu cho kho kiến thức của chatbot (chuyển phần ghi của botsource.ts của 2.0 sang bảng knowledge_docs): nhập từ link web,
// Google Drive hoặc tệp tải lên; làm mới từ link; tự làm mới tài liệu đã cũ khi có tin khách. Tải trang, đọc tệp, chặn địa chỉ nội bộ
// ở lib/botsource.ts (không đụng dữ liệu).
import type { Transaction } from "sequelize";
import { AUTO_REFRESH_HOURS, autoRefreshGuard, fit, isAutoDue, newId, readSource, RETRY_AFTER_ERROR_HOURS, type ImportInput } from "../lib/botsource";
import { DOC_CATEGORIES, LIMITS, type DocSource, type KnowledgeDoc as KnowledgeDocT } from "../lib/chatbot";
import { Brand, Channel, KnowledgeDoc } from "../models";
import { tx } from "../utils/db";
import { listDocs, toDoc } from "./chatbot.service";

type Res<T = object> = ({ ok: true } & T) | { ok: false; error: string };
const HOUR = 3_600_000;
const totalBody = (docs: KnowledgeDocT[], except?: string) => docs.reduce((n, d) => n + (d.id === except ? 0 : d.body.length), 0);
// Khóa cả kho kiến thức khi ghi (giới hạn tổng nội dung tính trên mọi tài liệu)
const lockDocs = (t: Transaction) => KnowledgeDoc.findAll({ attributes: ["id"], transaction: t, lock: t.LOCK.UPDATE });
// Bỏ các trường trạng thái cũ của nguồn (lỗi lần trước, bị cắt) trước khi ghi trạng thái mới
const baseSource = (s: DocSource): DocSource => { const { issue: _i, truncated: _t, ...rest } = s; void _i; void _t; return rest; };

export async function importDoc(input: ImportInput): Promise<Res<{ doc: KnowledgeDocT }>> {
  const r = await readSource(input);
  if (!r.ok) return r;
  const f = fit(r.text);
  if (!f) return { ok: false, error: "Không lấy được chữ nào từ nguồn này" };
  const title = (String(input.title ?? "").trim() || r.title).slice(0, LIMITS.docTitle);
  return tx(async (t): Promise<Res<{ doc: KnowledgeDocT }>> => {
    await lockDocs(t);
    const docs = await listDocs(t);
    if (docs.length >= LIMITS.docs) return { ok: false, error: `Tối đa ${LIMITS.docs} tài liệu` };
    if (totalBody(docs) + f.body.length > LIMITS.docsTotal) return { ok: false, error: `Tổng nội dung tài liệu tối đa ${LIMITS.docsTotal} ký tự. Xóa bớt tài liệu cũ` };
    const wanted = [...new Set((input.channelIds ?? []).map(String))];
    const known = new Set((await Channel.findAll({ where: { id: wanted }, attributes: ["id"], transaction: t })).map((c) => c.id));
    const channelIds = wanted.filter((c) => known.has(c));
    const category = input.category && DOC_CATEGORIES.includes(input.category) ? input.category : undefined;
    const brandId = input.brandId === "shared" || (input.brandId && (await Brand.findByPk(input.brandId, { attributes: ["id"], transaction: t }))) ? input.brandId : undefined;
    const source: DocSource = { ...r.source, ...(f.truncated ? { truncated: true } : {}) };
    const order = (((await KnowledgeDoc.max("order", { transaction: t })) as number | null) ?? -1) + 1;
    const row = await KnowledgeDoc.create({
      id: newId(), title, body: f.body, at: Date.now(), source: source as never, category: category ?? null,
      channelIds: channelIds.length ? channelIds : null, brandId: brandId ?? null, order,
    }, { transaction: t });
    return { ok: true, doc: toDoc(row) };
  });
}

// Lấy lại nội dung từ link (web, drive). Giữ tên và id; ghi đè nội dung.
export async function refreshDoc(id: string): Promise<Res<{ doc: KnowledgeDocT }>> {
  const cur = await KnowledgeDoc.findByPk(id);
  if (!cur) return { ok: false, error: "Không thấy tài liệu" };
  const s = cur.source as DocSource | null;
  if (!s || (s.type !== "web" && s.type !== "drive") || !s.url) return { ok: false, error: "Chỉ làm mới được tài liệu từ link web hoặc Drive" };
  const r = await readSource({ kind: s.type, url: s.url });
  if (!r.ok) return r;
  const f = fit(r.text);
  if (!f) return { ok: false, error: "Không lấy được chữ nào từ nguồn này" };
  return tx(async (t): Promise<Res<{ doc: KnowledgeDocT }>> => {
    await lockDocs(t);
    const d = await KnowledgeDoc.findByPk(id, { transaction: t });
    if (!d) return { ok: false, error: "Không thấy tài liệu" };
    if (totalBody(await listDocs(t), id) + f.body.length > LIMITS.docsTotal) return { ok: false, error: `Tổng nội dung tài liệu tối đa ${LIMITS.docsTotal} ký tự` };
    const now = Date.now();
    await d.update({ body: f.body, at: now, source: { ...baseSource(d.source as unknown as DocSource), at: now, checkedAt: now, ...(f.truncated ? { truncated: true } : {}) } as never }, { transaction: t });
    return { ok: true, doc: toDoc(d) };
  });
}

export async function setDocAuto(id: string, auto: boolean): Promise<Res<{ doc: KnowledgeDocT }>> {
  return tx(async (t): Promise<Res<{ doc: KnowledgeDocT }>> => {
    const d = await KnowledgeDoc.findByPk(id, { transaction: t, lock: t.LOCK.UPDATE });
    if (!d) return { ok: false, error: "Không thấy tài liệu" };
    const s = d.source as DocSource | null;
    if (!s || (s.type !== "web" && s.type !== "drive") || !s.url) return { ok: false, error: "Chỉ tài liệu từ link web hoặc Drive mới tự làm mới được" };
    const { issue: _i, ...rest } = s;
    void _i;
    await d.update({ source: { ...rest, auto, ...(auto ? { checkedAt: Date.now() } : {}) } as never }, { transaction: t });
    return { ok: true, doc: toDoc(d) };
  });
}

// ---------- Tự làm mới ----------
// Tài liệu bật "Tự làm mới" (web, drive) được lấy lại khi có tin khách đến mà bản chép đã cũ hơn AUTO_REFRESH_HOURS. Nội dung rỗng,
// lỗi tải, hoặc khác bản cũ quá nhiều thì GIỮ BẢN CŨ và ghi lý do (hiện ở Kiến thức), người quản trị bấm Làm mới nếu muốn lấy.
let autoRun: Promise<void> | null = null;

export async function autoRefreshDocs(now = Date.now()): Promise<{ refreshed: string[]; kept: string[] }> {
  const out = { refreshed: [] as string[], kept: [] as string[] };
  const due = (await listDocs()).filter((d) => isAutoDue(d.source, now));
  for (const cur of due) {
    const s = cur.source as DocSource;
    const r = await readSource({ kind: s.type as "web" | "drive", url: s.url });
    const f = r.ok ? fit(r.text) : null;
    const issue = !r.ok ? `Lần tự làm mới gần nhất lỗi: ${r.error}. Đang dùng bản cũ` : !f ? "Nội dung lấy về rỗng, giữ bản cũ" : autoRefreshGuard(cur.body.length, f.body.length);
    await tx(async (t) => {
      await lockDocs(t);
      const d = await KnowledgeDoc.findByPk(cur.id, { transaction: t });
      const src = d?.source as DocSource | null | undefined;
      if (!d || !src) return;
      if (issue || !f) {
        // lỗi mạng thử lại sau 1 giờ; nội dung bất thường thì chờ chu kỳ sau
        const retry = !r.ok ? now - (AUTO_REFRESH_HOURS - RETRY_AFTER_ERROR_HOURS) * HOUR : now;
        await d.update({ source: { ...src, checkedAt: retry, issue: issue ?? "Không lấy được nội dung" } as never }, { transaction: t });
        out.kept.push(d.id);
        return;
      }
      if (totalBody(await listDocs(t), d.id) + f.body.length > LIMITS.docsTotal) {
        await d.update({ source: { ...src, checkedAt: now, issue: `Tổng nội dung tài liệu vượt ${LIMITS.docsTotal.toLocaleString("vi-VN")} ký tự, giữ bản cũ` } as never }, { transaction: t });
        out.kept.push(d.id);
        return;
      }
      const changed = d.body !== f.body;
      await d.update({
        ...(changed ? { body: f.body, at: now } : {}),
        source: { ...baseSource(src), ...(changed ? { at: now } : {}), checkedAt: now, ...(f.truncated ? { truncated: true } : {}) } as never,
      }, { transaction: t });
      if (changed) out.refreshed.push(d.id);
    });
  }
  return out;
}

// Gọi trước khi soạn trả lời. Chờ tối đa waitMs để tin đầu tiên trong ngày đã dùng bản mới; quá hạn thì vẫn chạy nền. Chỉ một lượt chạy cùng lúc.
export async function maybeAutoRefreshDocs(now = Date.now(), waitMs = 6000): Promise<void> {
  try {
    if (!autoRun) {
      if (!(await listDocs()).some((d) => isAutoDue(d.source, now))) return;
      autoRun = autoRefreshDocs(now).then(() => undefined, () => undefined).finally(() => { autoRun = null; });
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([autoRun, new Promise<void>((res) => { timer = setTimeout(res, waitMs); })]);
    clearTimeout(timer);
  } catch { /* không để lỗi làm hỏng việc trả lời khách */ }
}
