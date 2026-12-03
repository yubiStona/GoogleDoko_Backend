import { subscriberRepository } from "../repository";
import { Product } from "../entities/product.entity";
import emailService from "./email.service";

export class ProductAnnouncementService {
  async announceIfPublished(product: Product): Promise<void> {
    if (Number(product.active) !== 1) return;
    const subscribers = await subscriberRepository.find({ select: ["email"] });
    if (!subscribers.length) return;

    // Send individually in small batches so addresses stay private and SMTP is not flooded.
    let failures = 0;
    for (let offset = 0; offset < subscribers.length; offset += 10) {
      const batch = subscribers.slice(offset, offset + 10);
      const results = await Promise.allSettled(
        batch.map(({ email }) => emailService.sendNewProductAnnouncement(email, product)),
      );
      failures += results.filter((result) => result.status === "rejected").length;
    }
    if (failures) {
      console.error(`New-product email delivery failed for ${failures} subscriber(s).`);
    }
  }
}

export default new ProductAnnouncementService();
