// Chống dùng lại token (jti): mỗi jti chỉ được chấp nhận một lần trong thời gian sống của token.
export interface ReplayGuard {
  // true nếu jti mới (lần đầu thấy), false nếu đã dùng rồi
  claim(jti: string, ttlSec: number): Promise<boolean>;
}

// Dùng Redis (ioredis: set(key, val, "EX", ttl, "NX") trả "OK" khi đặt được)
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export interface RedisLike { set(...args: any[]): Promise<unknown> }
export const redisReplayGuard = (redis: RedisLike, prefix = "svcauth:jti:"): ReplayGuard => ({
  async claim(jti, ttlSec) {
    const r = await redis.set(prefix + jti, "1", "EX", ttlSec, "NX");
    return r === "OK";
  },
});

// Trong bộ nhớ: chỉ dùng cho test hoặc khi chạy một tiến trình
export function memoryReplayGuard(): ReplayGuard {
  const seen = new Map<string, number>();
  return {
    async claim(jti, ttlSec) {
      const now = Date.now();
      for (const [k, exp] of seen) if (exp < now) seen.delete(k);
      if (seen.has(jti)) return false;
      seen.set(jti, now + ttlSec * 1000);
      return true;
    },
  };
}
