// Xác thực giữa các service KP Chat.
//
// HTTP: bên gọi ký một JWT EdDSA sống 60 giây cho đúng một yêu cầu:
//   iss = service gọi, aud = service nhận, jti = mã ngẫu nhiên, htm = method, htu = path (kèm query), bh = sha256(body)
// Bên nhận kiểm chữ ký theo khóa công khai của iss, aud là mình, còn hạn, khớp method/path/body, jti chưa dùng,
// và iss có được gọi route đó không (allow-list). Lộ khóa của một service không giả mạo được service khác.
//
// Hàng đợi: payload job được bọc phong bì có chữ ký của service gửi (signEnvelope / openEnvelope).
import { randomUUID, sign as edSign, verify as edVerify, type KeyObject } from "node:crypto";
import { SignJWT, jwtVerify, decodeJwt } from "jose";
import { sha256B64u } from "@kp/crypto";
import { parsePeers, privateKeyFromB64 } from "./keys";
import type { ReplayGuard } from "./replay";

export * from "./keys";
export * from "./replay";

export const TOKEN_TTL_SEC = 60;
export const CLOCK_SKEW_SEC = 30;

export class ServiceAuthError extends Error {
  constructor(message: string, readonly status: 401 | 403 = 401) { super(message); }
}

export interface ServiceAuthOptions {
  name: string;
  privateKey: KeyObject;
  peers: Record<string, KeyObject>;
  replay?: ReplayGuard;
}

export interface ServiceIdentity { iss: string; jti: string }
export interface CallInit { method?: string; json?: unknown; timeoutMs?: number }

export class ServiceAuth {
  readonly name: string;
  private readonly key: KeyObject;
  private readonly peers: Record<string, KeyObject>;
  private replay?: ReplayGuard;

  constructor(o: ServiceAuthOptions) {
    this.name = o.name;
    this.key = o.privateKey;
    this.peers = o.peers;
    this.replay = o.replay;
  }

  static fromEnv(env: Record<string, string | undefined> = process.env, replay?: ReplayGuard): ServiceAuth {
    const name = env.SERVICE_NAME;
    const pk = env.SERVICE_PRIVATE_KEY;
    if (!name || !pk) throw new Error("Thiếu SERVICE_NAME hoặc SERVICE_PRIVATE_KEY (chạy npm run keys:gen)");
    return new ServiceAuth({ name, privateKey: privateKeyFromB64(pk), peers: parsePeers(env.SERVICE_PEERS), replay });
  }

  setReplayGuard(r: ReplayGuard) { this.replay = r; }
  knows(peer: string) { return !!this.peers[peer]; }

  // ---------- HTTP ----------
  async signRequest(aud: string, method: string, pathWithQuery: string, body = ""): Promise<string> {
    return new SignJWT({ htm: method.toUpperCase(), htu: pathWithQuery, bh: sha256B64u(body) })
      .setProtectedHeader({ alg: "EdDSA", typ: "kp-svc+jwt" })
      .setIssuer(this.name)
      .setAudience(aud)
      .setJti(randomUUID())
      .setIssuedAt()
      .setExpirationTime(`${TOKEN_TTL_SEC}s`)
      .sign(this.key);
  }

  async verifyRequest(input: { authorization?: string; method: string; pathWithQuery: string; body?: string }): Promise<ServiceIdentity> {
    const m = /^Bearer\s+(.+)$/i.exec(input.authorization ?? "");
    if (!m) throw new ServiceAuthError("Thiếu token service");
    const token = m[1];
    let iss: string | undefined;
    try { iss = decodeJwt(token).iss; } catch { throw new ServiceAuthError("Token service hỏng"); }
    const pub = iss ? this.peers[iss] : undefined;
    if (!iss || !pub) throw new ServiceAuthError("Service gọi không có trong danh sách tin cậy");
    let payload;
    try {
      ({ payload } = await jwtVerify(token, pub, {
        issuer: iss,
        audience: this.name,
        algorithms: ["EdDSA"],
        typ: "kp-svc+jwt",
        clockTolerance: CLOCK_SKEW_SEC,
        maxTokenAge: TOKEN_TTL_SEC + CLOCK_SKEW_SEC,
      }));
    } catch (e) {
      throw new ServiceAuthError(`Token service không hợp lệ: ${(e as Error).message}`);
    }
    if (payload.htm !== input.method.toUpperCase()) throw new ServiceAuthError("Token không dành cho method này");
    if (payload.htu !== input.pathWithQuery) throw new ServiceAuthError("Token không dành cho đường dẫn này");
    if (payload.bh !== sha256B64u(input.body ?? "")) throw new ServiceAuthError("Nội dung yêu cầu đã bị sửa");
    const jti = String(payload.jti ?? "");
    if (!jti) throw new ServiceAuthError("Token thiếu jti");
    if (this.replay && !(await this.replay.claim(`${iss}:${jti}`, TOKEN_TTL_SEC + CLOCK_SKEW_SEC * 2))) {
      throw new ServiceAuthError("Token đã được dùng");
    }
    return { iss, jti };
  }

  // Gọi một service khác với token đã ký. baseUrl lấy từ env (BACKEND_URL, INTEGRATION_FB_URL...).
  async fetch(aud: string, baseUrl: string, pathWithQuery: string, init: CallInit = {}): Promise<Response> {
    const method = (init.method ?? (init.json === undefined ? "GET" : "POST")).toUpperCase();
    const body = init.json === undefined ? "" : JSON.stringify(init.json);
    const token = await this.signRequest(aud, method, pathWithQuery, body);
    return fetch(baseUrl.replace(/\/+$/, "") + pathWithQuery, {
      method,
      headers: { authorization: `Bearer ${token}`, ...(body ? { "content-type": "application/json" } : {}) },
      body: body || undefined,
      signal: AbortSignal.timeout(init.timeoutMs ?? 15_000),
    });
  }

  // Gọi và đọc JSON. Trả về không phải JSON thì gói thành { ok:false, error }.
  async call<T = unknown>(aud: string, baseUrl: string, pathWithQuery: string, init: CallInit = {}): Promise<{ status: number; body: T }> {
    const r = await this.fetch(aud, baseUrl, pathWithQuery, init);
    const text = await r.text();
    let body: unknown = {};
    try { body = text ? JSON.parse(text) : {}; } catch { body = { ok: false, error: text.slice(0, 300) }; }
    return { status: r.status, body: body as T };
  }

  // ---------- Hàng đợi ----------
  signEnvelope<T>(queue: string, data: T): Envelope<T> {
    const ts = Date.now();
    const sig = edSign(null, Buffer.from(envelopeBytes(queue, this.name, ts, data)), this.key).toString("base64url");
    return { v: 1, src: this.name, ts, data, sig };
  }

  // Mở phong bì: kiểm service gửi có được phép đẩy vào hàng đợi này và chữ ký đúng. Trả về dữ liệu bên trong.
  openEnvelope<T>(queue: string, env: unknown, allowedSources: readonly string[]): T {
    const e = env as Envelope<T>;
    if (!e || e.v !== 1 || typeof e.src !== "string" || typeof e.sig !== "string" || typeof e.ts !== "number") {
      throw new ServiceAuthError("Job không có phong bì hợp lệ");
    }
    if (!allowedSources.includes(e.src)) throw new ServiceAuthError(`Service ${e.src} không được gửi vào ${queue}`, 403);
    const bytes = Buffer.from(envelopeBytes(queue, e.src, e.ts, e.data));
    const sig = Buffer.from(e.sig, "base64url");
    let ok: boolean;
    if (e.src === this.name) {
      // Job do chính service này gửi (ví dụ kp-bot): Ed25519 tất định nên ký lại phải ra đúng chữ ký
      ok = edSign(null, bytes, this.key).equals(sig);
    } else {
      const pub = this.peers[e.src];
      ok = !!pub && edVerify(null, bytes, pub, sig);
    }
    if (!ok) throw new ServiceAuthError("Chữ ký job sai");
    return e.data;
  }
}

export interface Envelope<T> { v: 1; src: string; ts: number; data: T; sig: string }
const envelopeBytes = (queue: string, src: string, ts: number, data: unknown) => `${queue}\n${src}\n${ts}\n${JSON.stringify(data)}`;

// ---------- Allow-list route ----------
// Mẫu dạng "POST /internal/channels/upsert", "GET /internal/history/*", "* /internal/zalo-personal/*" (":id" = một đoạn)
export type AllowList = Record<string, string[]>;
const escapeRe = (s: string) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
export function routeAllowed(allow: AllowList, iss: string, method: string, path: string): boolean {
  const p = path.split("?")[0];
  return (allow[iss] ?? []).some((pat) => {
    const [pm, pp = ""] = pat.trim().split(/\s+/, 2);
    if (pm !== "*" && pm.toUpperCase() !== method.toUpperCase()) return false;
    const re = new RegExp("^" + pp.split("*").map((s) => escapeRe(s).replace(/:[A-Za-z_]+/g, "[^/]+")).join(".*") + "$");
    return re.test(p);
  });
}
