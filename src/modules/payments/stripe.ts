import Stripe from "stripe";
import { env } from "../../config/env.js";
import { AppError } from "../../utils/errors.js";

/**
 * Stripe integration (hosted Checkout).
 * - Requires STRIPE_SECRET_KEY (test `sk_test_...` or live `sk_live_...`).
 * - When unconfigured, payment initiation refuses with 503 — it never simulates success.
 */
let stripeInstance: Stripe | null = null;

export function getStripe(): Stripe {
  if (!env.stripe.secretKey) {
    throw new AppError(
      "Stripe is not configured. Set STRIPE_SECRET_KEY (test key: sk_test_...) in the server .env — see .env.example and README.",
      503,
    );
  }
  if (!stripeInstance) {
    stripeInstance = new Stripe(env.stripe.secretKey, {
      apiVersion: "2024-12-18.acacia" as any,
    });
  }
  return stripeInstance;
}

export function isStripeConfigured() {
  return Boolean(env.stripe.secretKey);
}

/**
 * Webhook signature verification (`constructEvent`) is purely local crypto —
 * it does not need a real API key. Fall back to a placeholder key so webhook
 * verification works whenever STRIPE_WEBHOOK_SECRET is configured.
 */
export function getStripeForWebhook(): Stripe {
  if (env.stripe.secretKey) return getStripe();
  return new Stripe("sk_test_webhook_verification_only", { apiVersion: "2024-12-18.acacia" as any });
}

export function isStripeTestMode() {
  return env.stripe.secretKey.startsWith("sk_test_");
}

export interface CreateCheckoutInput {
  orderId: string;
  paymentId: string;
  transactionId: string;
  amount: number; // minor units are derived server-side
  productName: string;
  customerEmail?: string;
}

/**
 * Create a Stripe Checkout Session for an order. The amount/currency here
 * always come from the server-side order record — never from the client.
 */
export async function createStripeCheckoutSession(input: CreateCheckoutInput) {
  const stripe = getStripe();
  const unitAmount = Math.round(input.amount * 100);
  const clientRoot = env.clientUrl.replace(/\/$/, "");
  const session = await stripe.checkout.sessions.create({
    mode: "payment",
    line_items: [
      {
        quantity: 1,
        price_data: {
          currency: env.stripe.currency,
          unit_amount: unitAmount,
          product_data: {
            name: input.productName.slice(0, 250),
          },
        },
      },
    ],
    customer_email: input.customerEmail || undefined,
    success_url: `${clientRoot}/checkout/success?session_id={CHECKOUT_SESSION_ID}&orderId=${input.orderId}`,
    cancel_url: `${clientRoot}/checkout/failed?reason=cancelled&orderId=${input.orderId}`,
    metadata: {
      orderId: input.orderId,
      paymentId: input.paymentId,
      transactionId: input.transactionId,
      source: "bechedaw-marketplace",
    },
    payment_intent_data: {
      metadata: {
        orderId: input.orderId,
        paymentId: input.paymentId,
        transactionId: input.transactionId,
      },
    },
  });
  if (!session.url) {
    throw new AppError("Stripe did not return a checkout URL", 502);
  }
  return session;
}
