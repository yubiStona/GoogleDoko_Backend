import "reflect-metadata";
import dotenv from "dotenv";

dotenv.config();

import app from "./app";
import { appDataSource } from "./config/database";
import lifestyleService from "./services/lifestyle.service";
import checkoutService from "./services/checkout.service";

const PORT = Number(process.env.PORT) || 4000;

const startServer = async (): Promise<void> => {
  try {
    await appDataSource.initialize();

    console.log("Database connected successfully.");

    await appDataSource.runMigrations({ transaction: "all" });
    console.log("Database migrations applied successfully.");
    await lifestyleService.seedInitialLifestyleData(appDataSource);

    const paymentReconciliation = setInterval(() => {
      void checkoutService.reconcileStaleEsewaPayments();
    }, 5 * 60 * 1000);
    paymentReconciliation.unref();

    app.listen(PORT, () => {
      console.log(`GoogleDoko API running on port ${PORT}`);
    });
  } catch (error) {
    console.error("Failed to start the application.");
    console.error(error);
    process.exit(1);
  }
};

startServer();
