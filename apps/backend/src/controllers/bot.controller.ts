// Trang Chatbot (chỉ quản trị: route đặt requireAdmin). Dạng trả về giữ nguyên như 2.0 (src/app/api/bot/**).
import type { Request, Response } from "express";
import { ADVICE_TEMPLATES, BOT_TYPES, DEFAULT_INTRO, DOC_CATEGORIES, TONES, validKeyShape } from "../lib/chatbot";
import { BOT_MODELS, DEFAULT_BOT_MODEL, keySource, providerStatus, verifyKey } from "../lib/botmodel";
import { CRITERIA, EVAL_GROUPS, EVAL_LIMITS, PASS_PERCENT } from "../lib/botevals";
import type { ImportInput } from "../lib/botsource";
import { webCfg } from "../lib/webchat";
import { botHistory, botList, botSettings, botStats, deleteBot, getBot, saveAnthropicKey, saveBot, saveBotSettings, syncBotKey } from "../services/chatbot.service";
import { botOutcomes, deleteEvalSet, evalState, markEvalItem, runSummary, saveEvalSet, startEvalRun, viewRun } from "../services/botevals.service";
import { SCRIPT_LIBS, allScripts, deleteScript, ensureScripts, saveScript } from "../services/script.service";
import { deleteBrand, listBrands, saveBrand } from "../services/brand.service";
import { importDoc, refreshDoc, setDocAuto } from "../services/botsource.service";
import { previewChat } from "../services/botpreview.service";
import { createWebChannel, updateWebChannel } from "../services/webchat.service";
import { listChannels } from "../services/channel.service";
import { baseUrl, body, formOf, out, query } from "../utils/http";

// Khóa API Anthropic: không bao giờ trả khóa về, chỉ nguồn và 4 ký tự cuối
const keyStatus = async () => { const { last4 } = await syncBotKey(); return { source: keySource(), last4 }; };

const view = async (req: Request) => {
  await ensureScripts(); // nạp kịch bản mẫu một lần cho lần đầu mở
  await syncBotKey();
  const now = Date.now();
  const [outcomes, brands, scripts, settings, bots, stats, channels] = await Promise.all([botOutcomes(now), listBrands(), allScripts(), botSettings(), botList(), botStats(now), listChannels()]);
  return {
    outcomes,
    brands,
    adviceTemplates: ADVICE_TEMPLATES(),
    scripts,
    scriptLibs: SCRIPT_LIBS,
    settings,
    bots: await Promise.all(bots.map(async (b) => ({ ...b, stats: await botStats(now, b.id) }))),
    types: BOT_TYPES,
    tones: TONES,
    docCategories: DOC_CATEGORIES,
    models: BOT_MODELS,
    defaults: { model: DEFAULT_BOT_MODEL, intro: DEFAULT_INTRO },
    provider: providerStatus(),
    stats,
    webchats: channels.filter((c) => c.kind === "web" && !c.off).map((c) => ({ id: c.id, name: c.name, key: c.externalId, ...webCfg(c), origins: webCfg(c).origins.join("\n"), position: webCfg(c).position })),
    base: baseUrl(req),
    channels: channels.filter((c) => !c.off).map((c) => ({ id: c.id, name: c.name, kind: c.kind, sendEnabled: c.sendEnabled })),
  };
};

export async function overview(req: Request, res: Response) {
  return view(req);
}

export async function saveSettings(req: Request, res: Response) {
  const r = await saveBotSettings(body(req));
  return res.status(r.ok ? 200 : 400).json(r.ok ? { ok: true, ...(await view(req)) } : r);
}

export async function saveBotCtl(req: Request, res: Response) {
  return out(res, await saveBot(body(req)));
}

export async function deleteBotCtl(req: Request, res: Response) {
  return out(res, await deleteBot(String(body(req).id ?? "")));
}

export async function saveBrandCtl(req: Request, res: Response) {
  return out(res, await saveBrand(body(req)));
}

export async function deleteBrandCtl(req: Request, res: Response) {
  return out(res, await deleteBrand(String(body(req).id ?? "")));
}

export async function addDoc(req: Request, res: Response) {
  let input: ImportInput;
  if (req.is("multipart/form-data")) {
    const form = formOf(req);
    const f = form.files.find((x) => x.field === "file");
    if (!f) return res.status(400).json({ ok: false, error: "Thiếu tệp" });
    let channelIds: string[] = [];
    try { channelIds = JSON.parse(form.fields.channelIds ?? "[]"); } catch { /* bỏ qua */ }
    input = { kind: "file", title: form.fields.title ?? "", category: form.fields.category ?? "", channelIds, brandId: form.fields.brandId ?? "", file: { bytes: f.bytes, mime: f.mime, name: f.name } };
  } else {
    const b = body<{ kind?: string; url?: string; title?: string; category?: string; channelIds?: string[]; brandId?: string }>(req);
    if (b.kind !== "web" && b.kind !== "drive") return res.status(400).json({ ok: false, error: "Loại nguồn không hợp lệ" });
    input = { kind: b.kind, url: b.url, title: b.title, category: b.category, channelIds: b.channelIds, brandId: b.brandId };
  }
  return out(res, await importDoc(input));
}

export async function docAuto(req: Request, res: Response) {
  const { id, auto } = body<{ id?: string; auto?: unknown }>(req);
  return out(res, await setDocAuto(String(id ?? ""), auto === true));
}

export async function docRefresh(req: Request, res: Response) {
  return out(res, await refreshDoc(String(body(req).id ?? "")));
}

export async function evals(req: Request, res: Response) {
  const st = await evalState();
  const runId = query(req).run;
  if (runId) {
    const r = st.runs.find((x) => x.id === runId);
    if (!r) return res.status(404).json({ ok: false, error: "Không thấy lần chạy" });
    const run = viewRun(r);
    return { ok: true, run, summary: runSummary(run) };
  }
  const runs = [...st.runs].reverse().map((r) => { const v = viewRun(r); return { id: v.id, setId: v.setId, setName: v.setName, botId: v.botId, botName: v.botName, model: v.model, at: v.at, judge: v.judge, status: v.status, total: v.total, error: v.error, finishedAt: v.finishedAt, usage: v.usage, summary: runSummary(v) }; });
  return { ok: true, sets: st.sets, runs, groups: EVAL_GROUPS, criteria: CRITERIA, passPercent: PASS_PERCENT, limits: EVAL_LIMITS, ready: providerStatus().ready };
}

export async function evalAction(req: Request, res: Response) {
  const b = body(req);
  let r: { ok: boolean; error?: string } & Record<string, unknown>;
  if (b.action === "save-set") r = await saveEvalSet(b);
  else if (b.action === "delete-set") r = await deleteEvalSet(String(b.id ?? ""));
  else if (b.action === "mark") r = await markEvalItem(String(b.runId ?? ""), String(b.itemId ?? ""), (b.manual ?? null) as never);
  else if (b.action === "run") {
    const x = await startEvalRun(String(b.setId ?? ""), { judge: b.judge === true });
    r = x.ok ? { ok: true, runId: x.runId } : x; // chạy tiếp ở nền, giao diện hỏi lại để xem tiến độ
  } else r = { ok: false, error: "Việc không hợp lệ" };
  return out(res, r);
}

export async function history(req: Request, res: Response) {
  const botId = query(req).botId ?? "";
  if (!(await getBot(botId))) return res.status(404).json({ ok: false, error: "Không thấy chatbot" });
  return { ok: true, rows: await botHistory(botId) };
}

export async function keyGet(req: Request, res: Response) {
  return keyStatus();
}

export async function keyPut(req: Request, res: Response) {
  const k = String(body(req).key ?? "").trim();
  if (!validKeyShape(k)) return res.status(400).json({ ok: false, error: "Khóa Anthropic có dạng sk-ant-... (không có khoảng trắng)" });
  const v = await verifyKey(k);
  if (!v.ok && (v.status === 401 || v.status === 403)) return res.status(400).json({ ok: false, error: v.error });
  const r = await saveAnthropicKey(k);
  return res.status(r.ok ? 200 : 400).json(r.ok ? { ok: true, checked: v.ok, ...(v.ok ? {} : { warning: v.error }), ...(await keyStatus()) } : r);
}

export async function keyDelete(req: Request, res: Response) {
  await saveAnthropicKey(null);
  return { ok: true, ...(await keyStatus()) };
}

export async function preview(req: Request, res: Response) {
  await syncBotKey();
  return out(res, await previewChat(body(req)));
}

export async function saveScriptCtl(req: Request, res: Response) {
  await ensureScripts();
  return out(res, await saveScript(body(req)));
}

export async function deleteScriptCtl(req: Request, res: Response) {
  await ensureScripts();
  return out(res, await deleteScript(String(body(req).id ?? "")));
}

export async function saveWebchat(req: Request, res: Response) {
  const b = body<{ id?: string; name?: unknown; title?: unknown; greeting?: unknown; color?: unknown; origins?: unknown; position?: unknown }>(req);
  const r = b.id ? await updateWebChannel(String(b.id), b) : await createWebChannel(b);
  return res.status(r.ok ? 200 : 400).json(r.ok ? { ok: true, id: r.channel.id } : { ok: false, error: r.error });
}
