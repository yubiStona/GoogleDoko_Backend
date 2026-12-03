import nodemailer, { type Transporter } from "nodemailer";

export interface SendPasswordResetOptions {
  email: string;
  token: string;
  resetUrl: string;
}

export class EmailService {
  private mailTransporter: Transporter | null = null;

  private escapeHtml(value: unknown): string {
    return String(value ?? "").replace(/[&<>"']/g, (character) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
    })[character] as string);
  }

  private getTransporter(): Transporter {
    if (this.mailTransporter) return this.mailTransporter;
    const resendApiKey = process.env.RESEND_API_KEY;
    const usingResendSmtp = !process.env.SMTP_HOST && Boolean(resendApiKey);
    const host = process.env.SMTP_HOST || (usingResendSmtp ? "smtp.resend.com" : undefined);
    const port = Number(process.env.SMTP_PORT || (usingResendSmtp ? 465 : 587));
    const user = process.env.SMTP_USER || (usingResendSmtp ? "resend" : undefined);
    const pass = process.env.SMTP_PASS || (usingResendSmtp ? resendApiKey : undefined);
    const from = process.env.EMAIL_FROM || user || (usingResendSmtp ? "onboarding@resend.dev" : undefined);
    if (!host || !from || !Number.isFinite(port)) {
      throw new Error("SMTP is not configured. Set SMTP_HOST, SMTP_PORT, and EMAIL_FROM (or SMTP_USER).");
    }
    this.mailTransporter = nodemailer.createTransport({
      host,
      port,
      secure: process.env.SMTP_SECURE === "true" || port === 465,
      ...(user && pass ? { auth: { user, pass } } : {}),
      connectionTimeout: 8000,
      greetingTimeout: 8000,
      socketTimeout: 15000,
    });
    return this.mailTransporter;
  }

  private async sendTransactionalEmail(to: string, subject: string, text: string, html: string): Promise<void> {
    const transporter = this.getTransporter();
    const fromAddress = process.env.EMAIL_FROM || process.env.SMTP_USER || (process.env.RESEND_API_KEY ? "onboarding@resend.dev" : "");
    const testRecipient = process.env.EMAIL_TEST_RECIPIENT?.trim();
    await transporter.sendMail({
      from: `GoogleDoko <${fromAddress}>`,
      to: testRecipient || to,
      ...(testRecipient ? { replyTo: to } : {}),
      subject,
      text,
      html,
    });
  }

  async sendRegistrationEmail(options: { email: string; firstName: string; role: "customer" | "vendor" }): Promise<void> {
    const name = this.escapeHtml(options.firstName || "there");
    const vendor = options.role === "vendor";
    const text = vendor
      ? `Hi ${options.firstName}, welcome to GoogleDoko. We received your vendor registration and will review your farm profile.`
      : `Hi ${options.firstName}, welcome to GoogleDoko. Your customer account is ready.`;
    const detail = vendor
      ? "Your vendor registration is received. Our team will review your farm profile and share an update."
      : "Your account is ready. You can now discover local food and lifestyle products from Nepal.";
    await this.sendTransactionalEmail(options.email, "Welcome to GoogleDoko", text, `<h2>Welcome to GoogleDoko, ${name}!</h2><p>${detail}</p><p>Good things, from close to home.</p>`);
  }

  async sendOrderConfirmation(options: { email: string; orderId: string; recipientName: string; total: number; itemsJson: string; deliveryAddress: string }): Promise<void> {
    let items: Array<{ name?: string; quantity?: number; price?: number }> = [];
    try { items = JSON.parse(options.itemsJson || "[]"); } catch { /* Keep confirmation useful even if legacy order JSON is malformed. */ }
    const rows = items.map((item) => `<li>${this.escapeHtml(item.name || "Product")} × ${Number(item.quantity || 1)} — NPR ${Number(item.price || 0).toLocaleString("en-NP")}</li>`).join("");
    const total = `NPR ${Number(options.total || 0).toLocaleString("en-NP")}`;
    const name = this.escapeHtml(options.recipientName || "there");
    const orderId = this.escapeHtml(options.orderId);
    const address = this.escapeHtml(options.deliveryAddress);
    const text = `Hi ${options.recipientName}, we received order ${options.orderId}. Total: ${total}. Delivery address: ${options.deliveryAddress}.`;
    await this.sendTransactionalEmail(options.email, `GoogleDoko order received: ${options.orderId}`, text, `<h2>Thanks for your order, ${name}!</h2><p>We received order <strong>${orderId}</strong>.</p><ul>${rows}</ul><p><strong>Total: ${total}</strong></p><p>Delivery to: ${address}</p><p>We’ll keep you updated as your order progresses.</p>`);
  }

  async sendNewsletterConfirmation(email: string): Promise<void> {
    await this.sendTransactionalEmail(email, "You’re subscribed to GoogleDoko updates", "Thanks for subscribing to GoogleDoko updates. We’ll email you when new products are added.", "<h2>Thanks for subscribing!</h2><p>You’ll receive occasional GoogleDoko updates, including newly added products from local sellers.</p><p>Good things, from close to home.</p>");
  }

  async sendNewProductAnnouncement(email: string, product: { id: string; name: string; category: string; price: number; description?: string | null }): Promise<void> {
    const name = this.escapeHtml(product.name);
    const category = this.escapeHtml(product.category);
    const description = this.escapeHtml(product.description || "A new local find is now available on GoogleDoko.");
    const price = `NPR ${Number(product.price || 0).toLocaleString("en-NP")}`;
    const siteUrl = (process.env.FRONTEND_URL || "http://localhost:5173").replace(/\/$/, "");
    const productUrl = `${siteUrl}/product/${encodeURIComponent(product.id)}`;
    await this.sendTransactionalEmail(email, `New on GoogleDoko: ${product.name}`, `${product.name} is now available in ${product.category} for ${price}. ${productUrl}`, `<h2>Something new from close to home</h2><h3>${name}</h3><p>${category} · <strong>${price}</strong></p><p>${description}</p><p><a href="${this.escapeHtml(productUrl)}">Explore this product</a></p><p>You received this because you subscribed to GoogleDoko updates.</p>`);
  }

  async sendPasswordResetEmail(options: SendPasswordResetOptions): Promise<boolean> {
    const { email, token, resetUrl } = options;
    const webhookUrl = process.env.RESET_EMAIL_WEBHOOK;
    const resendApiKey = process.env.RESEND_API_KEY;

    if (resendApiKey) {
      try {
        const fromEmail = process.env.EMAIL_FROM || "onboarding@resend.dev";
        const testRecipient = process.env.EMAIL_TEST_RECIPIENT?.trim();
        const response = await fetch("https://api.resend.com/emails", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${resendApiKey}`,
          },
          body: JSON.stringify({
            from: `GoogleDoko Support <${fromEmail}>`,
            to: [testRecipient || email],
            ...(testRecipient ? { reply_to: email } : {}),
            subject: "Your GoogleDoko Password Reset Code",
            html: `
              <h2>GoogleDoko Password Reset</h2>
              <p>You requested a password reset for your GoogleDoko account.</p>
              <p>Your verification code is: <strong>${token}</strong></p>
              <p>Or click the link below to set a new password:</p>
              <p><a href="${resetUrl}">Reset Password</a></p>
              <p>This code will expire in 60 minutes.</p>
              <p>If you did not request this, please ignore this email.</p>
            `,
          }),
        });

        return response.ok;
      } catch (error) {
        console.error("Failed to send reset email via Resend:", error);
        return false;
      }
    }

    if (webhookUrl) {
      try {
        const response = await fetch(webhookUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email, token, resetUrl }),
        });
        return response.ok;
      } catch (error) {
        console.error("Failed to send reset email via webhook:", error);
        return false;
      }
    }

    if (process.env.NODE_ENV !== "production") {
      console.log(`[DEV EMAIL] Password reset token for ${email}: ${token}`);
      console.log(`[DEV EMAIL] Reset URL: ${resetUrl}`);
    }

    return true;
  }
}

export default new EmailService();
