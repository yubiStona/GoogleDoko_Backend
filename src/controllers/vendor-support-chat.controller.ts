import { Request, Response } from "express";
import { sendError, sendSuccess } from "../helpers/response.helper";
import { messages } from "../helpers/message.helper";
import vendorSupportChatService from "../services/vendor-support-chat.service";

export class VendorSupportChatController {
  async getVendorUnreadCount(req: Request, res: Response): Promise<void> {
    try {
      sendSuccess(res, 200, "Unread support messages loaded.", { count: await vendorSupportChatService.getVendorUnreadCount(req.user!.id) });
    } catch (error) {
      console.error("Load vendor support unread count error:", error);
      sendError(res, 500, messages.common.internalServerError);
    }
  }

  async getVendorThread(req: Request, res: Response): Promise<void> {
    try {
      sendSuccess(res, 200, "Support conversation loaded.", await vendorSupportChatService.getVendorThread(req.user!.id));
    } catch (error) {
      console.error("Load vendor support conversation error:", error);
      sendError(res, 500, messages.common.internalServerError);
    }
  }

  async sendVendorMessage(req: Request, res: Response): Promise<void> {
    try {
      const message = await vendorSupportChatService.sendVendorMessage(req.user!.id, req.user!.id, String(req.body.body || ""));
      sendSuccess(res, 201, "Message sent.", message);
    } catch (error: any) {
      if (error?.message === "INVALID_MESSAGE") {
        sendError(res, 400, "Enter a message of 1 to 2,000 characters.");
        return;
      }
      console.error("Send vendor support message error:", error);
      sendError(res, 500, messages.common.internalServerError);
    }
  }

  async listAdminConversations(_req: Request, res: Response): Promise<void> {
    try {
      sendSuccess(res, 200, "Vendor conversations loaded.", await vendorSupportChatService.listAdminConversations());
    } catch (error) {
      console.error("List vendor support conversations error:", error);
      sendError(res, 500, messages.common.internalServerError);
    }
  }

  async getAdminThread(req: Request, res: Response): Promise<void> {
    try {
      sendSuccess(res, 200, "Vendor conversation loaded.", await vendorSupportChatService.getAdminThread(Number(req.params.id)));
    } catch (error: any) {
      if (error?.message === "CONVERSATION_NOT_FOUND") {
        sendError(res, 404, "Conversation not found.");
        return;
      }
      console.error("Load admin vendor conversation error:", error);
      sendError(res, 500, messages.common.internalServerError);
    }
  }

  async sendAdminMessage(req: Request, res: Response): Promise<void> {
    try {
      const message = await vendorSupportChatService.sendAdminMessage(Number(req.params.id), req.user!.id, String(req.body.body || ""));
      sendSuccess(res, 201, "Reply sent.", message);
    } catch (error: any) {
      if (error?.message === "CONVERSATION_NOT_FOUND") {
        sendError(res, 404, "Conversation not found.");
        return;
      }
      if (error?.message === "INVALID_MESSAGE") {
        sendError(res, 400, "Enter a message of 1 to 2,000 characters.");
        return;
      }
      console.error("Send admin vendor conversation reply error:", error);
      sendError(res, 500, messages.common.internalServerError);
    }
  }

  async updateStatus(req: Request, res: Response): Promise<void> {
    try {
      const conversation = await vendorSupportChatService.setConversationStatus(Number(req.params.id), req.body.status);
      sendSuccess(res, 200, "Conversation status updated.", { id: conversation.id, status: conversation.status });
    } catch (error: any) {
      if (error?.message === "CONVERSATION_NOT_FOUND") {
        sendError(res, 404, "Conversation not found.");
        return;
      }
      console.error("Update vendor support conversation status error:", error);
      sendError(res, 500, messages.common.internalServerError);
    }
  }
}

export default new VendorSupportChatController();
