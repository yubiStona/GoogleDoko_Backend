import crypto from "crypto";

import {
  orderRepository,
  productRepository,
  userRepository,
  cartRepository,
  couponRepository,
  settingRepository,
  rewardLogRepository,
} from "../repository";

import { Order } from "../entities/order.entity";
import { Product } from "../entities/product.entity";
import { User } from "../entities/user.entity";
import { Cart } from "../entities/cart.entity";
import { Coupon, CouponRedemption } from "../entities/coupon.entity";
import { RewardLog } from "../entities/reward-log.entity";
import { appDataSource } from "../config/database";
import emailService from "./email.service";

export interface CreateOrderInput {
  id?: string;
  items: Array<{ productId?: string; id?: string; quantity: number }>;
  deliveryAddress: string;
  recipientName: string;
  recipientPhone: string;
  paymentMethod?: string;
  couponCode?: string;
  discount?: number;
  fromCart?: boolean;
}

export class OrderService {
  async createCheckoutOrder(
    userId: number,
    userRole: string,
    body: CreateOrderInput
  ): Promise<{ id: string; order: Order; orders: Order[] }> {
    if (userRole !== "customer") {
      throw new Error("FORBIDDEN");
    }

    if (
      !Array.isArray(body.items) ||
      body.items.length === 0 ||
      !body.deliveryAddress ||
      !body.recipientName ||
      !body.recipientPhone
    ) {
      throw new Error("VALIDATION_FAILED");
    }

    const validMethods = [
      "Cash on Delivery",
      "eSewa Mobile Wallet",
      "Khalti Wallet",
      "Direct Bank Transfer",
    ];

    const paymentMethod = validMethods.includes(body.paymentMethod || "")
      ? body.paymentMethod!
      : "Cash on Delivery";
    const isEsewaPayment = paymentMethod === "eSewa Mobile Wallet";

    // Orders always begin as Pending until server-side gateway verification
    const paymentStatus = "Pending";

    const orderId = body.id || `GD-${crypto.randomUUID()}`;

    const existingOrder = await orderRepository.findOne({
      where: { id: orderId },
    });

    if (existingOrder) {
      if (existingOrder.userId === userId) {
        return {
          id: orderId,
          order: existingOrder,
          orders: await orderRepository.find({ where: { userId }, order: { createdAt: "DESC" } }),
        };
      }
      throw new Error("ORDER_ALREADY_EXISTS");
    }

    // Normalize and validate input items
    const normalizedItems: Array<{
      productId: string;
      quantity: number;
      variant?: any;
    }> = [];

    for (const item of body.items) {
      const pid = String(item.productId || (item as any).id || "");
      const q = Number(item.quantity);
      if (!pid || isNaN(q) || q <= 0) {
        throw new Error("VALIDATION_FAILED");
      }
      normalizedItems.push({
        productId: pid,
        quantity: q,
        variant: (item as any).variant || null,
      });
    }

    const savedOrder = await appDataSource.transaction(async (transactionManager) => {
      const txProductRepo = transactionManager.getRepository(Product);
      const txOrderRepo = transactionManager.getRepository(Order);
      const txCartRepo = transactionManager.getRepository(Cart);
      const txCouponRepo = transactionManager.getRepository(Coupon);
      const txUserRepo = transactionManager.getRepository(User);
      const txRewardRepo = transactionManager.getRepository(RewardLog);
      const txRedemptionRepo = transactionManager.getRepository(CouponRedemption);

      const items: any[] = [];

      for (const reqItem of normalizedItems) {
        const { productId, quantity, variant: chosenVariant } = reqItem;
        const product = await txProductRepo
          .createQueryBuilder("product")
          .setLock("pessimistic_write")
          .where("product.id = :id AND product.active = 1", { id: productId })
          .getOne();

        if (!product) {
          throw new Error("PRODUCT_NOT_FOUND");
        }

        // Validate whole-number restriction for discrete items
        if (product.allowDecimals !== 1 && !Number.isInteger(quantity)) {
          throw new Error("VALIDATION_FAILED");
        }

        let effectivePrice = product.price;

        // If a variant is selected, deduct from variant stock
        if (chosenVariant && product.variantsJson) {
          try {
            const variants = JSON.parse(product.variantsJson);
            const foundIdx = variants.findIndex(
              (v: any) => v.id === chosenVariant.id || v.name === chosenVariant.name
            );
            if (foundIdx >= 0) {
              const v = variants[foundIdx];
              if (v.stock !== undefined) {
                if (v.stock < quantity) {
                  throw new Error("INSUFFICIENT_STOCK");
                }
                v.stock -= quantity;
              }
              if (v.price !== undefined) {
                effectivePrice = v.price;
              }
              product.variantsJson = JSON.stringify(variants);
            }
          } catch (e: any) {
            if (e?.message === "INSUFFICIENT_STOCK") throw e;
          }
        }

        if (product.stock < quantity) {
          throw new Error("INSUFFICIENT_STOCK");
        }

        product.stock -= quantity;
        await txProductRepo.save(product);

        items.push({
          productId,
          name: product.name,
          price: effectivePrice,
          image: product.image,
          weight: product.weight,
          sellingUnit: product.sellingUnit || "piece",
          variant: chosenVariant || null,
          quantity,
          vendorId: product.vendorUserId,
          seller: product.seller || "GoogleDoko Store",
          status: "Pending",
        });
      }

      const subtotal = items.reduce(
        (sum, item) => sum + item.price * item.quantity,
        0
      );

      // Fetch delivery settings
      const settings = await settingRepository.find();
      const settingsMap: Record<string, string> = {};
      for (const s of settings) settingsMap[s.key] = s.value;

      const baseDeliveryFee = Number(settingsMap["delivery_fee"] || 50);
      const freeThreshold = Number(settingsMap["free_delivery_threshold"] || 1500);
      const deliveryFee = subtotal >= freeThreshold ? 0 : baseDeliveryFee;

      let discount = 0;
      let appliedCouponCode: string | null = null;

      if (body.couponCode) {
        const cleanCode = body.couponCode.trim().toUpperCase();
        const coupon = await txCouponRepo.findOne({
          where: { code: cleanCode, active: 1 },
        });

        if (coupon) {
          const now = Date.now();
          const notStarted = coupon.startDate && new Date(coupon.startDate).getTime() > now;
          const notExpired = !coupon.expiryDate || new Date(coupon.expiryDate).getTime() >= now;
          const hasUses = coupon.timesUsed < coupon.maxUses;
          const meetsMin = subtotal >= coupon.minOrder;

          // Check per customer limit
          let exceedsCustomerLimit = false;
          if (coupon.perCustomerLimit) {
            const customerUses = await txRedemptionRepo.count({
              where: { couponCode: cleanCode, userId },
            });
            if (customerUses >= coupon.perCustomerLimit) {
              exceedsCustomerLimit = true;
            }
          }

          // Check first order only
          let failsFirstOrder = false;
          if (coupon.firstOrderOnly) {
            const previousOrders = await txOrderRepo.count({ where: { userId } });
            if (previousOrders > 0) {
              failsFirstOrder = true;
            }
          }

          if (!notStarted && notExpired && hasUses && meetsMin && !exceedsCustomerLimit && !failsFirstOrder) {
            discount =
              coupon.discountType === "percentage"
                ? Math.round((subtotal * coupon.discountValue) / 100)
                : Math.min(subtotal, coupon.discountValue);

            if (coupon.maxDiscount && discount > coupon.maxDiscount) {
              discount = coupon.maxDiscount;
            }

            appliedCouponCode = cleanCode;

            // Hold the coupon use with this pending payment. It is released if payment fails.
            coupon.timesUsed += 1;
            await txCouponRepo.save(coupon);
            const redemption = txRedemptionRepo.create({
              couponCode: cleanCode,
              userId,
              orderId,
              discountAmount: discount,
            });
            await txRedemptionRepo.save(redemption);
          }
        }
      }

      // Proportional multi-vendor discount allocation across items
      let remainingDiscount = discount;
      items.forEach((item, idx) => {
        item.orderItemId = `${orderId}-${item.productId}`;
        const lineTotal = item.price * item.quantity;
        if (subtotal > 0 && discount > 0) {
          if (idx === items.length - 1) {
            item.allocatedDiscount = remainingDiscount;
          } else {
            const allocated = Math.round((lineTotal / subtotal) * discount);
            item.allocatedDiscount = Math.min(allocated, remainingDiscount);
            remainingDiscount -= item.allocatedDiscount;
          }
        } else {
          item.allocatedDiscount = 0;
        }
        item.netAmount = Math.max(0, lineTotal - item.allocatedDiscount);
      });

      const total = Math.max(0, subtotal + deliveryFee - discount);

      const order = txOrderRepo.create({
        id: orderId,
        userId,
        date: new Date().toISOString(),
        status: isEsewaPayment ? "Awaiting Payment" : "Pending",
        subtotal,
        deliveryFee,
        discount,
        total,
        paymentMethod,
        paymentStatus,
        esewaTransactionUuid: isEsewaPayment ? `GD-${crypto.randomUUID()}` : null,
        clearCartAfterPayment: body.fromCart !== false,
        deliveryAddress: body.deliveryAddress,
        recipientName: body.recipientName,
        recipientPhone: body.recipientPhone,
        itemsJson: JSON.stringify(items),
      });

      const createdOrder = await txOrderRepo.save(order);

      // Clear from cart
      if (!isEsewaPayment && body.fromCart !== false) {
        for (const item of items) {
          await txCartRepo.delete({
            userId,
            productId: item.productId,
          });
        }
      }

      // Reward points
      const earnedPts = isEsewaPayment ? 0 : Math.floor(total / 10) || 0;
      if (earnedPts > 0) {
        const user = await txUserRepo.findOne({ where: { id: userId } });
        if (user) {
          user.rewardPoints = (user.rewardPoints || 0) + earnedPts;
          await txUserRepo.save(user);

          const rewardLog = txRewardRepo.create({
            userId,
            label: "Order reward",
            points: earnedPts,
          });
          await txRewardRepo.save(rewardLog);
        }
      }

      return createdOrder;
    });

    const userOrders = (await orderRepository.find({
      where: { userId },
      order: { createdAt: "DESC" },
    })).filter((order) => order.paymentMethod !== "eSewa Mobile Wallet" || order.paymentStatus === "Paid");

    const customer = await userRepository.findOne({ where: { id: userId } });
    if (!isEsewaPayment && customer?.email) {
      await emailService.sendOrderConfirmation({
        email: customer.email,
        orderId: savedOrder.id,
        recipientName: savedOrder.recipientName,
        total: savedOrder.total,
        itemsJson: savedOrder.itemsJson,
        deliveryAddress: savedOrder.deliveryAddress,
      }).catch((error) => console.error(`Order confirmation email could not be delivered for order ${savedOrder.id}:`, error));
    }

    return {
      id: orderId,
      order: savedOrder,
      orders: userOrders,
    };
  }

  async finalizeEsewaPayment(orderId: string): Promise<Order> {
    const result = await appDataSource.transaction(async (manager) => {
      const orders = manager.getRepository(Order);
      const order = await orders.findOne({ where: { id: orderId }, lock: { mode: "pessimistic_write" } });
      if (!order) throw new Error("ORDER_NOT_FOUND");
      if (order.paymentStatus === "Paid") return { order, newlyPaid: false };
      if (order.paymentStatus === "Failed") throw new Error("ESEWA_PAYMENT_ALREADY_FAILED");
      if (order.paymentMethod !== "eSewa Mobile Wallet") throw new Error("PAYMENT_METHOD_MISMATCH");

      order.paymentStatus = "Paid";
      order.status = "Pending";
      await orders.save(order);

      if (order.clearCartAfterPayment) {
        const items: Array<{ productId?: string }> = JSON.parse(order.itemsJson || "[]");
        const carts = manager.getRepository(Cart);
        for (const item of items) {
          if (item.productId) await carts.delete({ userId: order.userId, productId: item.productId });
        }
      }

      const earnedPoints = Math.floor(Number(order.total || 0) / 10);
      if (earnedPoints > 0) {
        const users = manager.getRepository(User);
        const user = await users.findOne({ where: { id: order.userId }, lock: { mode: "pessimistic_write" } });
        if (user) {
          user.rewardPoints = Number(user.rewardPoints || 0) + earnedPoints;
          await users.save(user);
          await manager.getRepository(RewardLog).save(manager.getRepository(RewardLog).create({
            userId: order.userId,
            label: "Order reward",
            points: earnedPoints,
          }));
        }
      }
      return { order, newlyPaid: true };
    });

    if (result.newlyPaid) {
      const customer = await userRepository.findOne({ where: { id: result.order.userId } });
      if (customer?.email) {
        await emailService.sendOrderConfirmation({
          email: customer.email,
          orderId: result.order.id,
          recipientName: result.order.recipientName,
          total: result.order.total,
          itemsJson: result.order.itemsJson,
          deliveryAddress: result.order.deliveryAddress,
        }).catch((error) => console.error(`Order confirmation email could not be delivered for order ${result.order.id}:`, error));
      }
    }
    return result.order;
  }

  async failEsewaPayment(orderId: string): Promise<void> {
    await appDataSource.transaction(async (manager) => {
      const orders = manager.getRepository(Order);
      const order = await orders.findOne({ where: { id: orderId }, lock: { mode: "pessimistic_write" } });
      if (!order || order.paymentStatus === "Paid" || order.paymentStatus === "Failed") return;
      if (order.paymentMethod !== "eSewa Mobile Wallet") throw new Error("PAYMENT_METHOD_MISMATCH");

      const products = manager.getRepository(Product);
      const items: Array<{ productId?: string; quantity?: number; variant?: { id?: string; name?: string } }> =
        JSON.parse(order.itemsJson || "[]");
      for (const item of items) {
        if (!item.productId) continue;
        const product = await products.findOne({ where: { id: item.productId }, lock: { mode: "pessimistic_write" } });
        if (!product) continue;
        const quantity = Number(item.quantity || 0);
        product.stock = Number(product.stock || 0) + quantity;
        if (item.variant && product.variantsJson) {
          try {
            const variants = JSON.parse(product.variantsJson);
            const variant = variants.find((entry: any) => entry.id === item.variant?.id || entry.name === item.variant?.name);
            if (variant && variant.stock !== undefined) variant.stock = Number(variant.stock || 0) + quantity;
            product.variantsJson = JSON.stringify(variants);
          } catch { /* Preserve the product's existing variant data if it is malformed. */ }
        }
        await products.save(product);
      }

      const redemptions = manager.getRepository(CouponRedemption);
      const heldRedemptions = await redemptions.find({ where: { orderId } });
      const coupons = manager.getRepository(Coupon);
      for (const redemption of heldRedemptions) {
        const coupon = await coupons.findOne({ where: { code: redemption.couponCode }, lock: { mode: "pessimistic_write" } });
        if (coupon) {
          coupon.timesUsed = Math.max(0, Number(coupon.timesUsed || 0) - 1);
          await coupons.save(coupon);
        }
      }
      if (heldRedemptions.length) await redemptions.remove(heldRedemptions);

      order.paymentStatus = "Failed";
      order.status = "Cancelled";
      await orders.save(order);
    });
  }

  async getUserOrders(userId: number): Promise<Order[]> {
    const orders = await orderRepository.find({
      where: { userId },
      order: { createdAt: "DESC" },
    });
    return orders.filter((order) => order.paymentMethod !== "eSewa Mobile Wallet" || order.paymentStatus === "Paid");
  }

  async getOrderById(id: string, userId?: number, role?: string): Promise<Order> {
    const order = await orderRepository.findOne({
      where: { id },
    });

    if (!order) {
      throw new Error("ORDER_NOT_FOUND");
    }

    if (role !== "admin" && userId && order.userId !== userId) {
      throw new Error("FORBIDDEN");
    }

    return order;
  }

  async getAllOrders(): Promise<Order[]> {
    return await orderRepository.find({
      order: { createdAt: "DESC" },
    });
  }

  async updateOrderStatus(
    id: string,
    status: string,
    paymentStatus?: string
  ): Promise<Order> {
    const order = await orderRepository.findOne({
      where: { id },
    });

    if (!order) {
      throw new Error("ORDER_NOT_FOUND");
    }

    // If order was cancelled, restock products
    if (status === "Cancelled" && order.status !== "Cancelled") {
      try {
        const items = JSON.parse(order.itemsJson || "[]");
        for (const item of items) {
          if (item.productId && item.quantity) {
            const product = await productRepository.findOne({
              where: { id: item.productId },
            });
            if (product) {
              product.stock += Number(item.quantity);
              await productRepository.save(product);
            }
          }
        }
      } catch {
        // Continue if items JSON was malformed
      }
    }

    order.status = status;
    if (paymentStatus) {
      order.paymentStatus = paymentStatus;
    } else if (status === "Delivered") {
      order.paymentStatus = "Paid";
    }

    return await orderRepository.save(order);
  }

  async getOrderTracking(orderId: string, userId?: number): Promise<any> {
    const order = await this.getOrderById(orderId, userId);
    const status = order.status || "Pending";
    const steps = [
      { step: "Order Placed", date: order.date, status: "complete" },
      {
        step: "Confirmed by Farmer",
        date: status !== "Pending" && status !== "Cancelled" ? order.date : "Pending",
        status: ["Processing", "Shipped", "Delivered"].includes(status)
          ? "complete"
          : status === "Pending"
          ? "current"
          : "pending",
      },
      {
        step: "Shipped & In Transit",
        date: ["Shipped", "Delivered"].includes(status) ? order.date : "Pending",
        status: ["Shipped", "Delivered"].includes(status)
          ? "complete"
          : status === "Processing"
          ? "current"
          : "pending",
      },
      {
        step: "Delivered",
        date: status === "Delivered" ? order.date : "Pending",
        status: status === "Delivered" ? "complete" : status === "Shipped" ? "current" : "pending",
      },
    ];

    return {
      orderId: order.id,
      status: order.status,
      paymentStatus: order.paymentStatus,
      paymentMethod: order.paymentMethod,
      recipientName: order.recipientName,
      deliveryAddress: order.deliveryAddress,
      recipientPhone: order.recipientPhone,
      items: JSON.parse(order.itemsJson || "[]"),
      total: order.total,
      subtotal: order.subtotal,
      deliveryFee: order.deliveryFee,
      discount: order.discount,
      steps,
    };
  }
}

export default new OrderService();
