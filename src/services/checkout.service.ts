import crypto from "crypto";
import {
  settingRepository,
  couponRepository,
  couponRedemptionRepository,
  productRepository,
  orderRepository,
  homepageSectionRepository,
} from "../repository";
import orderService from "./order.service";

export interface CheckoutSettings {
  deliveryFee: number;
  freeDeliveryThreshold: number;
  supportPhone: string;
  supportEmail: string;
  businessName: string;
  supportAddress: string;
  businessHours: string;
  mapsUrl: string;
  socialLinks: Record<string, string>;
  announcement: string;
  marketplaceStatus: string;
  footerContent: Record<string, string>;
  footerVisible: boolean;
}

export class CheckoutService {
  private getEsewaConfiguration() {
    const isProduction = process.env.ESEWA_MODE === "production" ||
      (!process.env.ESEWA_MODE && process.env.NODE_ENV === "production");
    const formUrl = process.env.ESEWA_FORM_URL || (isProduction
      ? "https://epay.esewa.com.np/api/epay/main/v2/form"
      : "https://rc-epay.esewa.com.np/api/epay/main/v2/form");
    const statusUrl = process.env.ESEWA_STATUS_URL || (isProduction
      ? "https://esewa.com.np/api/epay/transaction/status/"
      : "https://rc.esewa.com.np/api/epay/transaction/status/");
    const productCode = process.env.ESEWA_PRODUCT_CODE || (isProduction ? "" : "EPAYTEST");
    const secretKey = process.env.ESEWA_SECRET_KEY || (isProduction ? "" : "8gBm/:&EnhH.1/q");
    if (!productCode || !secretKey) throw new Error("ESEWA_GATEWAY_NOT_CONFIGURED");
    return { formUrl, statusUrl, productCode, secretKey };
  }

  private signEsewaFields(fields: Record<string, string>, signedFieldNames: string, secretKey: string): string {
    const message = signedFieldNames.split(",").map((field) => `${field}=${fields[field] ?? ""}`).join(",");
    return crypto.createHmac("sha256", secretKey).update(message).digest("base64");
  }

  async initiateEsewaPayment(userId: number, orderId: string) {
    const order = await orderRepository.findOne({ where: { id: orderId, userId } });
    if (!order) throw new Error("ORDER_NOT_FOUND");
    if (!order.paymentMethod.toLowerCase().includes("esewa")) throw new Error("PAYMENT_METHOD_MISMATCH");
    if (order.paymentStatus === "Paid") throw new Error("ORDER_ALREADY_PAID");
    if (order.paymentStatus === "Failed") throw new Error("ORDER_PAYMENT_FAILED");

    const { formUrl, productCode, secretKey } = this.getEsewaConfiguration();
    const amount = Number(order.total);
    if (!Number.isFinite(amount) || amount <= 0) throw new Error("INVALID_ORDER_AMOUNT");

    // Reuse an in-flight attempt to prevent accidental duplicate charges. A fresh UUID is
    // assigned only after eSewa has definitively rejected or expired the prior attempt.
    if (!order.esewaTransactionUuid) {
      order.esewaTransactionUuid = `GD-${crypto.randomUUID()}`;
      await orderRepository.save(order);
    }

    const apiBaseUrl = (process.env.API_PUBLIC_URL || `http://localhost:${process.env.PORT || 4000}`).replace(/\/$/, "");
    const fields: Record<string, string> = {
      amount: amount.toFixed(2),
      tax_amount: "0",
      total_amount: amount.toFixed(2),
      transaction_uuid: order.esewaTransactionUuid,
      product_code: productCode,
      product_service_charge: "0",
      product_delivery_charge: "0",
      success_url: `${apiBaseUrl}/api/checkout/esewa/success/${encodeURIComponent(order.esewaTransactionUuid!)}`,
      failure_url: `${apiBaseUrl}/api/checkout/esewa/failure/${encodeURIComponent(order.esewaTransactionUuid!)}`,
      signed_field_names: "total_amount,transaction_uuid,product_code",
    };
    fields.signature = this.signEsewaFields(fields, fields.signed_field_names, secretKey);
    return { action: formUrl, fields };
  }

  private decodeEsewaResponse(encodedData: string): Record<string, string> {
    try {
      const decoded = JSON.parse(Buffer.from(encodedData, "base64").toString("utf8"));
      if (!decoded || typeof decoded !== "object" || Array.isArray(decoded)) throw new Error();
      return decoded;
    } catch {
      throw new Error("INVALID_ESEWA_RESPONSE");
    }
  }

  private verifyEsewaResponseSignature(response: Record<string, string>, secretKey: string): void {
    const requiredFields = ["status", "total_amount", "transaction_uuid", "product_code", "signed_field_names"];
    const signedFieldNames = String(response.signed_field_names || "");
    const fields = signedFieldNames.split(",");
    if (requiredFields.some((field) => !fields.includes(field)) || !response.signature) {
      throw new Error("INVALID_ESEWA_SIGNATURE");
    }
    const expected = this.signEsewaFields(response, signedFieldNames, secretKey);
    const expectedBuffer = Buffer.from(expected);
    const actualBuffer = Buffer.from(String(response.signature));
    if (expectedBuffer.length !== actualBuffer.length || !crypto.timingSafeEqual(expectedBuffer, actualBuffer)) {
      throw new Error("INVALID_ESEWA_SIGNATURE");
    }
  }

  async handleEsewaCallback(
    encodedData: string | undefined,
    fallbackUuid: string | undefined,
    isSuccessCallback: boolean,
  ) {
    const { statusUrl, productCode, secretKey } = this.getEsewaConfiguration();
    const response = encodedData ? this.decodeEsewaResponse(encodedData) : null;
    if (isSuccessCallback && !response) throw new Error("INVALID_ESEWA_RESPONSE");
    if (response) this.verifyEsewaResponseSignature(response, secretKey);

    const transactionUuid = String(response?.transaction_uuid || fallbackUuid || "");
    if (!transactionUuid) throw new Error("INVALID_ESEWA_RESPONSE");
    const order = await orderRepository.findOne({ where: { esewaTransactionUuid: transactionUuid } });
    if (!order) throw new Error("ORDER_NOT_FOUND");
    if (!order.paymentMethod.toLowerCase().includes("esewa")) throw new Error("PAYMENT_METHOD_MISMATCH");

    const expectedAmount = Number(order.total);
    if (response) {
      const callbackAmount = Number(String(response.total_amount).replace(/,/g, ""));
      if (response.product_code !== productCode || Math.abs(callbackAmount - expectedAmount) > 0.01) {
        throw new Error("PAYMENT_AMOUNT_MISMATCH");
      }
    }

    const query = new URLSearchParams({
      product_code: productCode,
      total_amount: expectedAmount.toFixed(2),
      transaction_uuid: transactionUuid,
    });
    const statusResponse = await fetch(`${statusUrl}?${query.toString()}`, { signal: AbortSignal.timeout(10000) });
    if (!statusResponse.ok) throw new Error("ESEWA_STATUS_UNAVAILABLE");
    const gatewayStatus: any = await statusResponse.json();
    const gatewayAmount = Number(String(gatewayStatus.total_amount ?? "").replace(/,/g, ""));
    if (
      gatewayStatus.product_code !== productCode ||
      gatewayStatus.transaction_uuid !== transactionUuid ||
      !Number.isFinite(gatewayAmount) ||
      Math.abs(gatewayAmount - expectedAmount) > 0.01
    ) {
      throw new Error("ESEWA_STATUS_MISMATCH");
    }

    const status = String(gatewayStatus.status || "").toUpperCase();
    if (status === "COMPLETE") {
      await orderService.finalizeEsewaPayment(order.id);
      return { orderId: order.id, status: "success" as const };
    }

    if (["CANCELED", "NOT_FOUND"].includes(status)) {
      await orderService.failEsewaPayment(order.id);
      return { orderId: order.id, status: "failed" as const };
    }
    return { orderId: order.id, status: "pending" as const };
  }

  async reconcileStaleEsewaPayments(): Promise<void> {
    const cutoff = new Date(Date.now() - 30 * 60 * 1000);
    const pendingOrders = await orderRepository.find({
      where: { paymentMethod: "eSewa Mobile Wallet", paymentStatus: "Pending", status: "Awaiting Payment" },
    });
    for (const order of pendingOrders) {
      if (!order.esewaTransactionUuid || !order.createdAt || order.createdAt > cutoff) continue;
      try {
        await this.handleEsewaCallback(undefined, order.esewaTransactionUuid, false);
      } catch (error: any) {
        console.warn(`Could not reconcile stale eSewa checkout ${order.id}:`, error?.message || error);
      }
    }
  }

  async getSettings(): Promise<CheckoutSettings> {
    const settingsList = await settingRepository.find();
    const settingsMap: Record<string, string> = {};

    for (const item of settingsList) {
      settingsMap[item.key] = item.value;
    }

    let footerRow: any = null;
    try {
      footerRow = await homepageSectionRepository.findOne({ where: { key: "food_home_footer" } })
        || await homepageSectionRepository.findOne({ where: { key: "footer" } });
    } catch { /* optional CMS content may be absent in legacy/test data sources */ }
    const footerPublished = footerRow?.publishedContent;
    let footerContent: Record<string, string> = {};
    try { footerContent = (typeof footerPublished === "string" ? JSON.parse(footerPublished) : footerPublished) || {}; } catch { footerContent = {}; }
    return {
      deliveryFee: Number(settingsMap["delivery_fee"] || 50),
      freeDeliveryThreshold: Number(settingsMap["free_delivery_threshold"] || 1500),
      supportPhone: settingsMap["support_phone"] || "+977 980-123-4567",
      supportEmail: settingsMap["support_email"] || "support@googledoko.com",
      businessName: settingsMap["business_name"] || "GoogleDoko",
      supportAddress: settingsMap["support_address"] || "Kathmandu, Nepal",
      businessHours: settingsMap["business_hours"] || "",
      mapsUrl: settingsMap["google_maps_url"] || "",
      socialLinks: Object.fromEntries(["facebook", "instagram", "tiktok"].map((name) => [name, settingsMap[`social_${name}`] || ""])),
      announcement: settingsMap["announcement"] || "",
      marketplaceStatus: settingsMap["marketplace_status"] || "active",
      footerContent,
      footerVisible: footerRow?.publishedVisible !== 0,
    };
  }

  async validateCoupon(code: string, subtotal: number = 0, userId?: number) {
    if (!code) {
      return { valid: false, error: "Please enter a promo code." };
    }

    const cleanCode = code.trim().toUpperCase();
    let coupon = await couponRepository.findOne({
      where: { code: cleanCode, active: 1 },
    });

    if (!coupon && cleanCode === "FESTIVE10") {
      try {
        const created = couponRepository.create({
          code: "FESTIVE10",
          discountType: "percentage",
          discountValue: 10,
          minOrder: 500,
          maxUses: 1000,
          timesUsed: 0,
          expiryDate: "2026-12-31",
          active: 1,
        });
        coupon = await couponRepository.save(created);
      } catch {
        coupon = await couponRepository.findOne({ where: { code: "FESTIVE10" } });
      }
    }

    if (!coupon) {
      return { valid: false, error: `Invalid promo code "${cleanCode}".` };
    }

    // Date range validation
    if (coupon.startDate && new Date(coupon.startDate).getTime() > Date.now()) {
      return { valid: false, error: `Promo code "${cleanCode}" is not active yet.` };
    }

    if (coupon.expiryDate && new Date(coupon.expiryDate).getTime() < Date.now()) {
      return { valid: false, error: `Promo code "${cleanCode}" has expired.` };
    }

    if (coupon.timesUsed >= coupon.maxUses) {
      return { valid: false, error: `Promo code "${cleanCode}" usage limit has been reached.` };
    }

    // Per-customer usage limit
    if (userId && coupon.perCustomerLimit) {
      try {
        const redemptions = await couponRedemptionRepository.count({
          where: { couponCode: cleanCode, userId },
        });
        if (redemptions >= coupon.perCustomerLimit) {
          return {
            valid: false,
            error: `You have already used promo code "${cleanCode}" the maximum allowed times.`,
          };
        }
      } catch {
        // Continue if table query fails
      }
    }

    // First order only
    if (userId && coupon.firstOrderOnly) {
      try {
        const previousOrders = await orderRepository.count({
          where: { userId },
        });
        if (previousOrders > 0) {
          return {
            valid: false,
            error: `Promo code "${cleanCode}" is valid for first-time orders only.`,
          };
        }
      } catch {
        // Continue
      }
    }

    const sub = Number(subtotal) || 0;
    if (sub < coupon.minOrder) {
      const remaining = Math.max(0, coupon.minOrder - sub);
      return {
        valid: false,
        error: `Add Rs. ${remaining.toLocaleString()} more to your order to use promo code "${cleanCode}". (Minimum order: Rs. ${coupon.minOrder.toLocaleString()})`,
      };
    }

    let discountAmount =
      coupon.discountType === "percentage"
        ? Math.round((sub * coupon.discountValue) / 100)
        : Math.min(sub, coupon.discountValue);

    if (coupon.maxDiscount && discountAmount > coupon.maxDiscount) {
      discountAmount = coupon.maxDiscount;
    }

    return {
      valid: true,
      code: coupon.code,
      discountType: coupon.discountType,
      discountValue: coupon.discountValue,
      discountAmount,
      maxDiscount: coupon.maxDiscount,
      minOrder: coupon.minOrder,
      message: `Promo code "${coupon.code}" applied! ${
        coupon.discountType === "percentage"
          ? `${coupon.discountValue}% discount`
          : `Rs. ${coupon.discountValue} discount`
      }${coupon.maxDiscount ? ` (up to Rs. ${coupon.maxDiscount})` : ""}`,
    };
  }

  async calculateCheckout(items: any[] = [], couponCode?: string, userId?: number) {
    if (!Array.isArray(items) || items.length === 0) {
      return {
        valid: false,
        items: [],
        subtotal: 0,
        deliveryFee: 0,
        discount: 0,
        total: 0,
        coupon: null,
        message: "No items in checkout",
      };
    }

    const validatedItems: any[] = [];
    let subtotal = 0;
    let hasStockError = false;

    for (const item of items) {
      const pid = String(item.productId || item.id || "");
      const rawQty = Number(item.quantity);
      let qty = isNaN(rawQty) || rawQty <= 0 ? 1 : rawQty;
      const product = await productRepository.findOne({
        where: { id: pid },
      });

      if (!product || product.active !== 1) {
        hasStockError = true;
        validatedItems.push({
          productId: pid,
          name: product?.name || "Unavailable Product",
          price: product?.price || 0,
          quantity: qty,
          weight: product?.weight || "",
          sellingUnit: "piece",
          image: product?.image || "",
          available: false,
          stock: 0,
          lineTotal: 0,
          allocatedDiscount: 0,
          netLineTotal: 0,
          error: "Product is no longer available",
        });
        continue;
      }

      // Check decimal precision validation
      let qtyError: string | undefined = undefined;
      const allowsDecimals = product.allowDecimals === 1;
      if (!allowsDecimals && !Number.isInteger(qty)) {
        hasStockError = true;
        qtyError = `Fractional quantities not permitted for ${product.name} (sold per ${product.sellingUnit || "piece"})`;
        qty = Math.round(qty);
      }

      // Check variant stock if variant is chosen
      let availableStock = product.stock;
      let effectivePrice = product.price;
      const chosenVariant = item.variant;

      if (chosenVariant && product.variantsJson) {
        try {
          const variants = JSON.parse(product.variantsJson);
          const found = variants.find(
            (v: any) => v.id === chosenVariant.id || v.name === chosenVariant.name
          );
          if (found) {
            if (found.stock !== undefined) availableStock = found.stock;
            if (found.price !== undefined) effectivePrice = found.price;
          }
        } catch (_) {}
      }

      const actualQty = Math.min(qty, availableStock);
      if (qty > availableStock) {
        hasStockError = true;
        qtyError = qtyError || `Only ${availableStock} ${product.sellingUnit || "units"} available in stock`;
      }

      const lineTotal = effectivePrice * actualQty;
      subtotal += lineTotal;

      validatedItems.push({
        productId: product.id,
        name: product.name,
        price: effectivePrice,
        quantity: actualQty,
        requestedQuantity: qty,
        weight: product.weight,
        sellingUnit: product.sellingUnit || "piece",
        allowDecimals: product.allowDecimals ?? 0,
        variant: chosenVariant || null,
        image: product.image,
        seller: product.seller,
        stock: availableStock,
        available: availableStock > 0,
        lineTotal,
        allocatedDiscount: 0,
        netLineTotal: lineTotal,
        error: qtyError,
      });
    }

    const settings = await this.getSettings();
    const deliveryFee =
      subtotal >= settings.freeDeliveryThreshold || subtotal === 0
        ? 0
        : settings.deliveryFee;

    let discount = 0;
    let couponResult: any = null;

    if (couponCode) {
      couponResult = await this.validateCoupon(couponCode, subtotal, userId);
      if (couponResult.valid) {
        discount = couponResult.discountAmount;
      }
    }

    // Multi-vendor proportional discount allocation
    if (subtotal > 0 && discount > 0) {
      let remainingDiscount = discount;
      validatedItems.forEach((it, idx) => {
        if (idx === validatedItems.length - 1) {
          it.allocatedDiscount = remainingDiscount;
        } else {
          const allocated = Math.round((it.lineTotal / subtotal) * discount);
          it.allocatedDiscount = Math.min(allocated, remainingDiscount);
          remainingDiscount -= it.allocatedDiscount;
        }
        it.netLineTotal = Math.max(0, it.lineTotal - it.allocatedDiscount);
      });
    }

    const total = Math.max(0, subtotal + deliveryFee - discount);

    return {
      valid: !hasStockError && subtotal > 0,
      items: validatedItems,
      subtotal,
      deliveryFee,
      discount,
      total,
      coupon: couponResult?.valid ? couponResult : null,
      freeDeliveryThreshold: settings.freeDeliveryThreshold,
      awayFromFreeDelivery: Math.max(0, settings.freeDeliveryThreshold - subtotal),
    };
  }

  async verifyKhaltiPayment(data: {
    pidx?: string;
    orderId?: string;
    amount?: number;
  }) {
    let orderId = data.orderId;
    let pidx = data.pidx;
    const amount = data.amount;

    if (!orderId && !pidx) {
      throw new Error("INVALID_PAYMENT_PAYLOAD");
    }

    if (orderId && !pidx) {
      pidx = `KHALTI-${Date.now()}`;
    }

    if (!orderId && pidx && (pidx.startsWith("GD-") || pidx.includes("-"))) {
      orderId = pidx;
      pidx = `KHALTI-${Date.now()}`;
    }

    if (!orderId) {
      throw new Error("INVALID_PAYMENT_PAYLOAD: orderId is required");
    }

    const order = await orderRepository.findOne({
      where: { id: orderId },
    });

    if (!order) {
      throw new Error("ORDER_NOT_FOUND");
    }

    if (order.paymentStatus === "Paid") {
      return {
        success: true,
        message: "Order has already been verified and marked as Paid.",
        orderId: order.id,
        paymentStatus: order.paymentStatus,
      };
    }

    const secretKey = process.env.KHALTI_SECRET_KEY;
    if (!secretKey) {
      if (process.env.NODE_ENV === "production") {
        throw new Error("KHALTI_GATEWAY_NOT_CONFIGURED: Missing KHALTI_SECRET_KEY");
      }
    } else {
      const lookupUrl =
        process.env.KHALTI_LOOKUP_URL ||
        "https://a.khalti.com/api/v2/epayment/lookup/";

      const response = await fetch(lookupUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Key ${secretKey}`,
        },
        body: JSON.stringify({ pidx }),
      });

      const resData: any = await response.json().catch(() => ({}));

      if (!response.ok || resData.status !== "Completed") {
        throw new Error(`KHALTI_VERIFICATION_FAILED: ${resData.detail || resData.status || "Failed"}`);
      }

      const expectedPaisa = Math.round(Number(order.total) * 100);
      if (resData.total_amount && Math.abs(Number(resData.total_amount) - expectedPaisa) > 5) {
        throw new Error("PAYMENT_AMOUNT_MISMATCH");
      }
    }

    if (amount !== undefined && Math.abs(Number(order.total) - Number(amount)) > 0.05) {
      throw new Error("PAYMENT_AMOUNT_MISMATCH");
    }

    order.paymentStatus = "Paid";
    order.paymentMethod = "Khalti Wallet";
    await orderRepository.save(order);

    return {
      success: true,
      orderId: order.id,
      paymentStatus: "Paid",
      transactionReference: pidx,
    };
  }
}

export default new CheckoutService();
