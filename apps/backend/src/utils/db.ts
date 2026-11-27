// Tiện ích dữ liệu cho service: giao dịch, bỏ trường null (để JSON trả về giống 2.0: trường không có thì không xuất hiện).
import type { Transaction } from "sequelize";
import { sequelize } from "../config/database";

export type Tx = Transaction | undefined;

// Chạy fn trong một giao dịch. Đang ở trong giao dịch (t có sẵn) thì dùng luôn giao dịch đó.
export async function tx<T>(fn: (t: Transaction) => Promise<T>, t?: Transaction): Promise<T> {
  if (t) return fn(t);
  return sequelize().transaction(fn);
}

// Bỏ các trường null/undefined của một đối tượng phẳng (dòng DB → kiểu nghiệp vụ)
export function compact<T extends object>(o: T): T {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(o)) if (v !== null && v !== undefined) out[k] = v;
  return out as T;
}

// Mảng rỗng → undefined (2.0 không lưu mảng rỗng ở một số trường tùy chọn)
export const emptyToUndef = <T>(a: T[] | null | undefined): T[] | undefined => (a && a.length ? a : undefined);
