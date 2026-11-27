// Kiểu dữ liệu API dùng chung với backend: nằm ở packages/shared/src/api.ts. connectConfig chỉ khai báo kiểu (Cài đặt > Kênh đọc ReturnType).
import type { ConnectConfig } from "@kp/shared/api";
export type * from "@kp/shared/api";
export declare const connectConfig: (base: string) => ConnectConfig;
