import cors from "cors";
import express from "express";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import { toNodeHandler } from "better-auth/node";
import { env, validateEnv } from "./config/env.js";
import { getAuth } from "./modules/auth/auth.js";
import analyticsRouter from "./modules/analytics/analytics.routes.js";
import assistantRouter from "./modules/assistant/assistant.routes.js";
import categoriesRouter from "./modules/categories/categories.routes.js";
import listingsRouter from "./modules/listings/listings.routes.js";
import notificationsRouter from "./modules/notifications/notifications.routes.js";
import ordersRouter from "./modules/orders/orders.routes.js";
import paymentsRouter, { handleStripeWebhook } from "./modules/payments/payments.routes.js";
import reviewsRouter from "./modules/reviews/reviews.routes.js";
import sellersRouter from "./modules/sellers/sellers.routes.js";
import usersRouter from "./modules/users/users.routes.js";
import { errorHandler, notFound } from "./middleware/errorHandler.js";
import { success } from "./utils/errors.js";

validateEnv();

export function createApp() {
  const app = express();

  app.use(helmet({ crossOriginResourcePolicy: { policy: "cross-origin" } }));
  app.use(
    cors({
      origin: [env.clientUrl, env.serverUrl].filter(Boolean),
      credentials: true,
      methods: ["GET", "POST", "PATCH", "PUT", "DELETE", "OPTIONS"],
      allowedHeaders: ["Content-Type", "Authorization"],
    }),
  );
  // Stripe webhook MUST use the raw body for signature verification —
  // mount it before express.json() AND before rate limiting (Stripe retries
  // come from shared egress IPs and must never be throttled).
  app.post(
    "/api/payments/stripe/webhook",
    express.raw({ type: "application/json", limit: "1mb" }),
    async (req, res, next) => {
      try {
        const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.from(JSON.stringify(req.body ?? {}));
        const signature = req.headers["stripe-signature"] as string | undefined;
        const result = await handleStripeWebhook(rawBody, signature);
        res.status(200).json({ received: true, type: result.type });
      } catch (e) {
        next(e);
      }
    },
  );

  app.use(
    rateLimit({
      windowMs: 15 * 60 * 1000,
      limit: env.isProd ? 300 : 1000,
      standardHeaders: true,
      legacyHeaders: false,
      message: { success: false, message: "Too many requests, please try again later" },
    }),
  );
  app.use(
    "/api/assistant",
    rateLimit({
      windowMs: 15 * 60 * 1000,
      limit: 30,
      standardHeaders: true,
      legacyHeaders: false,
      message: { success: false, message: "Too many assistant requests, please slow down" },
    }),
  );

  // Better Auth (mounted before JSON parsing so body streams work correctly)
  app.all("/api/auth/*", toNodeHandler(getAuth()));

  app.use(express.json({ limit: "2mb" }));
  app.use(express.urlencoded({ extended: true }));

  app.get("/health", (_req, res) => success(res, { status: "ok", uptime: process.uptime(), env: env.nodeEnv }));
  app.get("/api/health", (_req, res) => success(res, { status: "ok", uptime: process.uptime(), env: env.nodeEnv }));

  app.use("/api/users", usersRouter);
  app.use("/api/categories", categoriesRouter);
  app.use("/api/listings", listingsRouter);
  app.use("/api/orders", ordersRouter);
  app.use("/api/payments", paymentsRouter);
  app.use("/api/reviews", reviewsRouter);
  app.use("/api/sellers", sellersRouter);
  app.use("/api/notifications", notificationsRouter);
  app.use("/api/analytics", analyticsRouter);
  app.use("/api/assistant", assistantRouter);

  app.use(notFound);
  app.use(errorHandler);
  return app;
}
