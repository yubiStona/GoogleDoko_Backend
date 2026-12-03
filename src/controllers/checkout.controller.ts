import { Request, Response } from "express";
import checkoutService from "../services/checkout.service";
import { sendSuccess, sendError } from "../helpers/response.helper";
import { messages } from "../helpers/message.helper";

export class CheckoutController {
  async getSettings(_req: Request, res: Response): Promise<void> {
    try {
      const settings = await checkoutService.getSettings();
      sendSuccess(res, 200, messages.checkout.settingsRetrieved, settings);
    } catch (error) {
      console.error("Get settings error:", error);
      sendError(res, 500, messages.common.internalServerError);
    }
  }

  async validateCoupon(req: Request, res: Response): Promise<void> {
    try {
      const { code, subtotal = 0 } = req.body || {};
      const userId = req.user?.id;
      const result = await checkoutService.validateCoupon(code, subtotal, userId);
      if (!result.valid) {
        sendError(res, 400, result.error || messages.checkout.couponInvalid, { valid: false });
        return;
      }
      sendSuccess(res, 200, messages.checkout.couponValid, result);
    } catch (error) {
      console.error("Validate coupon error:", error);
      sendError(res, 500, messages.common.internalServerError);
    }
  }

  async calculateCheckout(req: Request, res: Response): Promise<void> {
    try {
      const { items = [], couponCode } = req.body || {};
      const userId = req.user?.id;
      const summary = await checkoutService.calculateCheckout(items, couponCode, userId);
      sendSuccess(res, 200, messages.checkout.calculated, summary);
    } catch (error) {
      console.error("Calculate checkout error:", error);
      sendError(res, 500, messages.common.internalServerError);
    }
  }

  async initiateEsewa(req: Request, res: Response): Promise<void> {
    try {
      const orderId = String(req.body?.orderId || "");
      if (!orderId) {
        sendError(res, 400, "Order ID is required.");
        return;
      }
      const result = await checkoutService.initiateEsewaPayment(req.user!.id, orderId);
      sendSuccess(res, 200, "eSewa checkout is ready.", result);
    } catch (error: any) {
      if (error?.message === "ORDER_NOT_FOUND") {
        sendError(res, 404, messages.order.notFound);
        return;
      }
      if (error?.message === "PAYMENT_METHOD_MISMATCH" || error?.message === "ORDER_ALREADY_PAID") {
        sendError(res, 400, error.message);
        return;
      }
      sendError(res, 400, error?.message || "Could not start eSewa checkout.");
    }
  }

  async esewaCallback(req: Request, res: Response, isSuccessCallback: boolean): Promise<void> {
    let orderId = String(req.query.orderId || "");
    let paymentResult: "success" | "failed" | "pending" = "failed";
    const encodedData = typeof req.query.data === "string" ? req.query.data : undefined;
    const transactionUuid = typeof req.query.transaction_uuid === "string"
      ? req.query.transaction_uuid
      : typeof req.params.transactionUuid === "string" ? req.params.transactionUuid : undefined;

    try {
      const result = await checkoutService.handleEsewaCallback(encodedData, transactionUuid, isSuccessCallback);
      orderId = result.orderId;
      paymentResult = result.status;
    } catch (error: any) {
      console.error("eSewa callback verification failed:", error?.message || error);
      if (error?.message === "ESEWA_STATUS_UNAVAILABLE") paymentResult = "pending";
    }

    const frontendUrl = (process.env.FRONTEND_URL || "http://localhost:5173").replace(/\/$/, "");
    const query = new URLSearchParams({ payment: paymentResult });
    if (orderId) query.set("orderId", orderId);
    res.redirect(303, `${frontendUrl}/checkout/confirmation?${query.toString()}`);
  }

  async verifyKhalti(req: Request, res: Response): Promise<void> {
    try {
      const result = await checkoutService.verifyKhaltiPayment(req.body);
      sendSuccess(res, 200, "Khalti payment verified successfully.", result);
    } catch (error: any) {
      if (error?.message === "ORDER_NOT_FOUND") {
        sendError(res, 404, messages.order.notFound);
        return;
      }
      if (error?.message === "PAYMENT_AMOUNT_MISMATCH") {
        sendError(res, 400, "Payment amount does not match the order total.");
        return;
      }
      sendError(res, 400, error?.message || "Khalti payment verification failed.");
    }
  }
}

export default new CheckoutController();
