// Kiểm địa chỉ webhook công khai còn truy cập được từ Internet không (giữ nguyên từ 2.0 src/core/webhookstate.ts).
// Đường hầm tạm hay chết âm thầm: tiến trình vẫn chạy nhưng nền tảng gọi không tới, tin mới không về.
import type { WebhookProbe } from "@kp/shared/health";

export async function probeWebhook(env: { PUBLIC_URL?: string; META_VERIFY_TOKEN?: string }, f: typeof fetch = fetch, timeoutMs = 6000): Promise<WebhookProbe> {
  const base = (env.PUBLIC_URL ?? "").replace(/\/$/, "");
  if (!base || !env.META_VERIFY_TOKEN) return { configured: false };
  const url = `${base}/api/webhook/facebook`;
  const challenge = "kpchat-" + Math.random().toString(36).slice(2, 10);
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(Object.assign(new Error("Quá thời gian chờ"), { name: "TimeoutError" })), timeoutMs);
  try {
    const r = await f(`${url}?${new URLSearchParams({ "hub.mode": "subscribe", "hub.verify_token": env.META_VERIFY_TOKEN, "hub.challenge": challenge })}`, { signal: ctl.signal });
    const text = await r.text().catch(() => "");
    if (r.ok && text === challenge) return { configured: true, reachable: true, url: base };
    return { configured: true, reachable: false, url: base, detail: r.ok ? "Địa chỉ trả lời nhưng không phải KP Chat" : `Địa chỉ trả về mã ${r.status}` };
  } catch (e) {
    return { configured: true, reachable: false, url: base, detail: e instanceof Error && e.name === "TimeoutError" ? "Quá thời gian chờ" : "Không kết nối được" };
  } finally {
    clearTimeout(timer);
  }
}
