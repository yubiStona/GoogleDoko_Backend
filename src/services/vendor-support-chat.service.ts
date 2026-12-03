import { In, IsNull } from "typeorm";
import {
  userRepository,
  vendorRepository,
  vendorSupportConversationRepository,
  vendorSupportMessageRepository,
} from "../repository";
import type { VendorSupportConversation, VendorSupportMessage } from "../entities";

export interface SupportChatMessageDto {
  id: number;
  senderUserId: number;
  senderRole: "vendor" | "admin";
  body: string;
  createdAt: Date;
}

export interface SupportChatSummaryDto {
  id: number;
  vendorUserId: number;
  vendorName: string;
  businessName: string;
  email: string;
  status: "open" | "resolved";
  updatedAt: Date;
  lastMessage: string;
  unreadCount: number;
}

export class VendorSupportChatService {
  async getVendorUnreadCount(vendorUserId: number): Promise<number> {
    const conversation = await vendorSupportConversationRepository.findOne({ where: { vendorUserId } });
    if (!conversation) return 0;
    return vendorSupportMessageRepository.count({
      where: { conversationId: conversation.id, senderRole: "admin", readAt: IsNull() },
    });
  }

  private async getOrCreateConversation(vendorUserId: number): Promise<VendorSupportConversation> {
    const existing = await vendorSupportConversationRepository.findOne({ where: { vendorUserId } });
    if (existing) return existing;

    try {
      return await vendorSupportConversationRepository.save(
        vendorSupportConversationRepository.create({ vendorUserId, status: "open" }),
      );
    } catch (error: any) {
      // Two tabs can open the first chat at once. The unique vendor key makes
      // this safe; reuse the conversation created by the other request.
      if (error?.code === "ER_DUP_ENTRY") {
        const created = await vendorSupportConversationRepository.findOne({ where: { vendorUserId } });
        if (created) return created;
      }
      throw error;
    }
  }

  private async markUnreadRead(conversationId: number, senderRole: "vendor" | "admin") {
    await vendorSupportMessageRepository.update(
      { conversationId, senderRole, readAt: IsNull() },
      { readAt: new Date() },
    );
  }

  private toMessageDto(message: VendorSupportMessage): SupportChatMessageDto {
    return {
      id: message.id,
      senderUserId: message.senderUserId,
      senderRole: message.senderRole,
      body: message.body,
      createdAt: message.createdAt,
    };
  }

  async getVendorThread(vendorUserId: number) {
    const conversation = await vendorSupportConversationRepository.findOne({ where: { vendorUserId } });
    if (!conversation) return { conversation: null, messages: [] as SupportChatMessageDto[] };

    await this.markUnreadRead(conversation.id, "admin");
    const messages = await vendorSupportMessageRepository.find({
      where: { conversationId: conversation.id },
      order: { id: "ASC" },
    });
    return {
      conversation: { id: conversation.id, status: conversation.status, updatedAt: conversation.updatedAt },
      messages: messages.map((message) => this.toMessageDto(message)),
    };
  }

  async sendVendorMessage(vendorUserId: number, senderUserId: number, body: string) {
    const conversation = await this.getOrCreateConversation(vendorUserId);
    await this.sendMessage(conversation, senderUserId, "vendor", body);
    return this.getVendorThread(vendorUserId);
  }

  async listAdminConversations(): Promise<SupportChatSummaryDto[]> {
    const conversations = await vendorSupportConversationRepository.find({ order: { updatedAt: "DESC" } });
    if (!conversations.length) return [];

    const conversationIds = conversations.map(({ id }) => id);
    const vendorUserIds = conversations.map(({ vendorUserId }) => vendorUserId);
    const [users, vendors, allMessages, unreadRows] = await Promise.all([
      userRepository.findBy({ id: In(vendorUserIds) }),
      vendorRepository.findBy({ userId: In(vendorUserIds) }),
      vendorSupportMessageRepository.find({
        where: { conversationId: In(conversationIds) },
        order: { id: "DESC" },
      }),
      vendorSupportMessageRepository.createQueryBuilder("message")
        .select("message.conversationId", "conversationId")
        .addSelect("COUNT(*)", "unreadCount")
        .where("message.conversationId IN (:...conversationIds)", { conversationIds })
        .andWhere("message.senderRole = :senderRole", { senderRole: "vendor" })
        .andWhere("message.readAt IS NULL")
        .groupBy("message.conversationId")
        .getRawMany<{ conversationId: number; unreadCount: string }>(),
    ]);

    const userById = new Map(users.map((user) => [user.id, user]));
    const vendorById = new Map(vendors.map((vendor) => [vendor.userId, vendor]));
    const lastMessageByConversation = new Map<number, VendorSupportMessage>();
    for (const message of allMessages) {
      if (!lastMessageByConversation.has(message.conversationId)) {
        lastMessageByConversation.set(message.conversationId, message);
      }
    }
    const unreadByConversation = new Map(unreadRows.map((row) => [Number(row.conversationId), Number(row.unreadCount)]));

    return conversations.map((conversation) => {
      const user = userById.get(conversation.vendorUserId);
      const vendor = vendorById.get(conversation.vendorUserId);
      const fullName = `${user?.firstName || ""} ${user?.lastName || ""}`.trim();
      return {
        id: conversation.id,
        vendorUserId: conversation.vendorUserId,
        vendorName: fullName || vendor?.businessName || "Vendor",
        businessName: vendor?.businessName || "Vendor shop",
        email: user?.email || "",
        status: conversation.status,
        updatedAt: conversation.updatedAt,
        lastMessage: lastMessageByConversation.get(conversation.id)?.body || "No messages yet",
        unreadCount: unreadByConversation.get(conversation.id) || 0,
      };
    });
  }

  async getAdminThread(conversationId: number) {
    const conversation = await vendorSupportConversationRepository.findOne({ where: { id: conversationId } });
    if (!conversation) throw new Error("CONVERSATION_NOT_FOUND");

    await this.markUnreadRead(conversation.id, "vendor");
    const [messages, user, vendor] = await Promise.all([
      vendorSupportMessageRepository.find({ where: { conversationId }, order: { id: "ASC" } }),
      userRepository.findOne({ where: { id: conversation.vendorUserId } }),
      vendorRepository.findOne({ where: { userId: conversation.vendorUserId } }),
    ]);
    const fullName = `${user?.firstName || ""} ${user?.lastName || ""}`.trim();
    return {
      conversation: {
        id: conversation.id,
        vendorUserId: conversation.vendorUserId,
        vendorName: fullName || vendor?.businessName || "Vendor",
        businessName: vendor?.businessName || "Vendor shop",
        email: user?.email || "",
        status: conversation.status,
        updatedAt: conversation.updatedAt,
      },
      messages: messages.map((message) => this.toMessageDto(message)),
    };
  }

  async sendAdminMessage(conversationId: number, adminUserId: number, body: string) {
    const conversation = await vendorSupportConversationRepository.findOne({ where: { id: conversationId } });
    if (!conversation) throw new Error("CONVERSATION_NOT_FOUND");
    return this.sendMessage(conversation, adminUserId, "admin", body);
  }

  async setConversationStatus(conversationId: number, status: "open" | "resolved") {
    const conversation = await vendorSupportConversationRepository.findOne({ where: { id: conversationId } });
    if (!conversation) throw new Error("CONVERSATION_NOT_FOUND");
    conversation.status = status;
    return vendorSupportConversationRepository.save(conversation);
  }

  private async sendMessage(
    conversation: VendorSupportConversation,
    senderUserId: number,
    senderRole: "vendor" | "admin",
    body: string,
  ) {
    const normalizedBody = body.trim();
    if (!normalizedBody || normalizedBody.length > 2000) throw new Error("INVALID_MESSAGE");

    const message = vendorSupportMessageRepository.create({
      conversationId: conversation.id,
      senderUserId,
      senderRole,
      body: normalizedBody,
      readAt: null,
    });
    await vendorSupportMessageRepository.save(message);
    conversation.status = "open";
    await vendorSupportConversationRepository.save(conversation);

    return this.toMessageDto(message);
  }
}

export default new VendorSupportChatService();
