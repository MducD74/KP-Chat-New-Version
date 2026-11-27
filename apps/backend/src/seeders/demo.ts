// Dữ liệu mẫu để xem giao diện khi chưa nối kênh thật (chuyển từ seedDemo của service.ts của 2.0). Chạy lại không tạo trùng.
import { Channel, ChannelMember, Contact, Conversation, Message, Template } from "../models";
import { tx } from "../utils/db";

export async function seedDemo(): Promise<{ seeded: boolean }> {
  return tx(async (t) => {
    if (await Channel.findByPk("demo-fb", { transaction: t })) return { seeded: false };
    const co = "demo";
    const now = Date.now();
    const min = 60_000;
    await Channel.bulkCreate([
      { id: "demo-fb", companyId: co, kind: "facebook", externalId: "PAGE_DEMO", name: "Fanpage demo", sendEnabled: false, off: false, meta: null, sla: null, routing: null, conn: null },
      { id: "demo-ig", companyId: co, kind: "instagram", externalId: "IG_DEMO", name: "Instagram demo", sendEnabled: false, off: false, meta: { pageId: "PAGE_DEMO" }, sla: null, routing: null, conn: null },
    ], { transaction: t });
    await ChannelMember.bulkCreate([
      { channelId: "demo-fb", uid: "lan", level: "send" }, { channelId: "demo-fb", uid: "hai", level: "send" },
      { channelId: "demo-ig", uid: "lan", level: "send" }, { channelId: "demo-ig", uid: "hai", level: "view" },
    ], { transaction: t });
    const people: Array<[string, string, string, Array<["in" | "out", string, number]>]> = [
      ["demo-fb", "u1", "Nguyễn Minh Anh", [["in", "Chào shop, tour Đà Nẵng 3 ngày 2 đêm giá bao nhiêu ạ?", 42], ["out", "Dạ chào chị, tour Đà Nẵng hiện từ 3.290.000đ/khách ạ.", 40], ["in", "Có bao gồm vé máy bay không em?", 3]]],
      ["demo-fb", "u2", "Trần Quốc Bảo", [["in", "Mình muốn đặt 4 hộp quà Tết, giao Quận 7", 130]]],
      ["demo-ig", "u3", "lan.pham.studio", [["in", "Cho mình xin báo giá combo nhé", 600], ["out", "Dạ shop gửi chị báo giá qua tin nhắn ạ.", 590]]],
      ["demo-fb", "u4", "Lê Hoài Thu", [["in", "Cảm ơn shop nhiều nha", 2000]]],
    ];
    for (const [chId, uid, name, msgs] of people) {
      const cid = `${chId}:${uid}`, convId = `${chId}:conv:${uid}`;
      await Contact.create({ id: cid, companyId: co, channelId: chId, externalId: uid, name, phone: null, address: null, area: null, avatarUrl: null, lang: null, profileAt: null }, { transaction: t });
      let lastMessageAt = 0, lastInboundAt = 0;
      for (const [, , ago] of msgs) lastMessageAt = Math.max(lastMessageAt, now - ago * min);
      for (const [dir, , ago] of msgs) if (dir === "in") lastInboundAt = Math.max(lastInboundAt, now - ago * min);
      const assignee = uid === "u1" ? "lan" : uid === "u2" ? "hai" : null;
      await Conversation.create({
        id: convId, companyId: co, channelId: chId, contactId: cid, externalId: null, brandId: null, status: uid === "u4" ? "resolved" : "open",
        assigneeUid: assignee, autoAssigned: null, lastAssigneeUid: null, assignedAt: assignee ? now - 30 * min : null, labels: uid === "u1" ? ["Tour"] : [],
        stage: null, stageAt: null, lostReason: null, lastInboundAt: lastInboundAt || null, lastInboundHistory: null, lastMessageAt, escalatedFor: null, typingAt: null, botCtl: null, botSel: null,
      }, { transaction: t });
      for (const [i, [dir, text, ago]] of msgs.entries()) {
        await Message.create({ id: `${chId}:${uid}-${i}`, companyId: co, conversationId: convId, externalId: `${uid}-${i}`, direction: dir, text, attachments: [], at: now - ago * min, senderUid: null, internal: null, history: null, bot: null }, { transaction: t });
      }
    }
    await Template.destroy({ where: {}, transaction: t });
    await Template.bulkCreate([
      { id: "tpl-chao", key: "chao", order: 1, blocks: [{ text: "Dạ chào {ten_khach}, em {ten_nhan_vien} xin hỗ trợ mình ạ. Mình cần tư vấn nội dung nào ạ?", images: [] }] },
      { id: "tpl-cam-on", key: "camon", order: 2, blocks: [{ text: "Dạ em cảm ơn {ten_khach} đã quan tâm.", images: [] }, { text: "Cần hỗ trợ thêm mình nhắn em nhé ạ!", images: [] }] },
    ], { transaction: t });
    return { seeded: true };
  });
}
