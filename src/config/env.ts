import dotenv from "dotenv";
dotenv.config();

const requiredInProd = ["MONGODB_URI", "BETTER_AUTH_SECRET", "BETTER_AUTH_URL", "CLIENT_URL"] as const;

export const env = {
  port: Number(process.env.PORT ?? 5000),
  nodeEnv: process.env.NODE_ENV ?? "development",
  isProd: process.env.NODE_ENV === "production",
  clientUrl: process.env.CLIENT_URL ?? "http://localhost:3000",
  mongodbUri: process.env.MONGODB_URI ?? "",
  betterAuthSecret: process.env.BETTER_AUTH_SECRET ?? "dev-only-secret-change-me-32-chars-minimum",
  betterAuthUrl: process.env.BETTER_AUTH_URL ?? `http://localhost:${process.env.PORT ?? 5000}`,
  serverUrl: process.env.SERVER_URL ?? process.env.BETTER_AUTH_URL ?? `http://localhost:${process.env.PORT ?? 5000}`,
  adminEmail: process.env.ADMIN_EMAIL ?? "admin@bechedaw.com",
  adminPassword: process.env.ADMIN_PASSWORD ?? "",
  adminName: process.env.ADMIN_NAME ?? "Platform Admin",
  geminiApiKey: process.env.GEMINI_API_KEY ?? "",
  geminiModel: process.env.GEMINI_MODEL ?? "gemini-2.0-flash",
  stripe: {
    secretKey: process.env.STRIPE_SECRET_KEY ?? "",
    webhookSecret: process.env.STRIPE_WEBHOOK_SECRET ?? "",
    currency: (process.env.STRIPE_CURRENCY ?? "bdt").toLowerCase(),
  },
};

export function validateEnv() {
  if (!env.isProd) return;
  const missing = requiredInProd.filter((k) => !process.env[k]);
  if (missing.length) {
    throw new Error(`Missing required production environment variables: ${missing.join(", ")}`);
  }
  if (env.betterAuthSecret.length < 32) {
    throw new Error("BETTER_AUTH_SECRET must be at least 32 characters in production");
  }
  if (!env.stripe.secretKey) {
    console.warn("[warn] STRIPE_SECRET_KEY not set — POST /api/orders/:id/pay will return 503 until Stripe test/live keys are configured (see .env.example)");
  }
  if (!env.stripe.webhookSecret) {
    console.warn("[warn] STRIPE_WEBHOOK_SECRET not set — POST /api/payments/stripe/webhook cannot verify signatures yet (see README: local webhook testing)");
  }
}
