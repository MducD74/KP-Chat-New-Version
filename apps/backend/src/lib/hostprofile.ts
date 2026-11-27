// Hồ sơ khách từ các hệ thống nối ngoài, theo đúng thứ KP Chat 1 hiện ở cột phải: lead KP CRM (giai đoạn, việc tiếp), trạng thái chăm sóc,
// khách KiotViet và lịch sử đơn hàng từ POS. Đây là "cổng" để khi nối vào KPF thì thay hàm hostProfile bằng hàm gọi KPF
// (crmProfile, đơn hàng POS); giao diện không đổi. Bản chạy riêng chưa nối: lead là giai đoạn lưu ngay trong hội thoại, chưa có khách KiotViet và đơn hàng.
import type { Contact, Conversation } from "@kp/shared/types";
import { stageOf } from "@kp/shared/convmeta";

import type { HostProfile } from "@kp/shared/api";
export type { HostProfile };

export function hostProfile(conv: Conversation, _contact: Contact): HostProfile {
  void _contact;
  const stage = stageOf(conv.stage);
  const next = (conv.tasks ?? []).filter((t) => !t.done).sort((a, b) => (a.due ?? "9999").localeCompare(b.due ?? "9999"))[0];
  return {
    linked: { crm: false, pos: false },
    lead: stage ? { id: conv.id, stage: stage.key, stageName: stage.name, core: stage.core, nextAction: next?.text, nextDue: next?.due } : undefined,
  };
}
