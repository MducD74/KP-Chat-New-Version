// Chỉ lấy kiểu dữ liệu từ backend (bị xóa khi build). connectConfig ở backend/src/services/integration.service.ts (ghép từ các integration).
export type * from "../../../backend/src/services/channel.service";
import type { connectConfig as build } from "../../../backend/src/services/integration.service";
export declare const connectConfig: (base: string) => Awaited<ReturnType<typeof build>>;
