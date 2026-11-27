// Giao diện adapter kênh (giữ nguyên từ 2.0 src/core/adapter.ts). Mỗi integration cài adapter cho kênh của mình.
import type { Channel, InboundEvent, Attachment } from "@kp/shared/types";

export interface SendInput {
  channel: Channel;
  contactExternalId: string;
  text?: string;
  attachments?: Attachment[];
  conversationExternalId?: string;
  lastInboundAt?: number;
  messageTag?: "HUMAN_AGENT";
  now?: number;
}

export interface SendResult {
  ok: boolean;
  externalId?: string;
  error?: string;
  parts?: Array<{ externalId: string; text?: string; attachment?: Attachment }>;
}

export interface ChannelAdapter {
  readonly id: string;
  verify(headers: Headers, rawBody: string): boolean;
  parse(payload: unknown): InboundEvent[];
  send(input: SendInput): Promise<SendResult>;
  challenge?(params: URLSearchParams): string | null;
  fetchProfile?(channel: Channel, contactExternalId: string): Promise<{ name?: string; avatarUrl?: string; error?: string } | null>;
  refreshToken?(channel: Channel): Promise<void>;
  replyWindowMs: number | null;
  extendedWindowMs?: () => number | null;
  maxRepliesPerWindow?: number;
}

const registry = new Map<string, ChannelAdapter>();
export const registerAdapter = (a: ChannelAdapter) => void registry.set(a.id, a);
export const getAdapter = (id: string) => registry.get(id);
