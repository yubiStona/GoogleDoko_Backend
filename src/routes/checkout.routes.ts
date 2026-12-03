import { Router } from "express";
import checkoutController from "../controllers/checkout.controller";
import { validateRequest } from "../middleware/validation.middleware";
import { authenticate, optionalAuthenticate } from "../middleware/auth.middleware";
import {
  calculateCheckoutValidator,
  validateCouponValidator,
} from "../validations/checkout.validator";

const router = Router();

router.get("/settings", checkoutController.getSettings);

router.post(
  "/calculate",
  optionalAuthenticate,
  calculateCheckoutValidator,
  validateRequest,
  checkoutController.calculateCheckout
);

router.post(
  "/coupons/validate",
  optionalAuthenticate,
  validateCouponValidator,
  validateRequest,
  checkoutController.validateCoupon
);

router.post("/esewa/initiate", authenticate, checkoutController.initiateEsewa);
router.get("/esewa/success", (req, res) => checkoutController.esewaCallback(req, res, true));
router.get("/esewa/success/:transactionUuid", (req, res) => checkoutController.esewaCallback(req, res, true));
router.get("/esewa/failure", (req, res) => checkoutController.esewaCallback(req, res, false));
router.get("/esewa/failure/:transactionUuid", (req, res) => checkoutController.esewaCallback(req, res, false));

router.post("/verify-khalti", checkoutController.verifyKhalti);

export default router;
