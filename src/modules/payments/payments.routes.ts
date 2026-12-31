import { Router } from "express";
import { z } from "zod";
import type Stripe from "stripe";
import { Listing, Order, Payment } from "../../models/index.js";
import { requireAuth, requireRole } from "../../middleware/auth.js";
import { asyncHandler } from "../../middleware/errorHandler.js";
import { validate } from "../../middleware/validate.js";
import { AppError, paginated, success } from "../../utils/errors.js";
import { env } from "../../config/env.js";
import { notify } from "../../utils/notify.js";
import { getStripeForWebhook } from "./stripe.js";

const router = Router();

/**
 * Atomically mark a payment + order paid. Conditional updates make this
 * idempotent under duplicate/concurrent webhook deliveries and prevent
 * double-paying the same order.
 */
export async function markPaymentPaidById(paymentId: string, gatewayData: unknown, paymentIntentId?: string) {
  const payment = await Payment.findOneAndUpdate(
    { _id: paymentId, status: "pending" },
    {
      $set: {
        status: "paid",
        gatewayResponse: gatewayData,
        ...(paymentIntentId ? { stripePaymentIntentId: paymentIntentId } : {}),
      },
    },
    { new: true },
  );
  if (!payment) {
    return { alreadyProcessed: true as const };
  }
  const order = await Order.findOneAndUpdate(
    { _id: payment.orderId, paymentStatus: { $in: ["unpaid", "failed"] }, status: { $nin: ["cancelled", "refunded"] } },
    { $set: { paymentStatus: "paid", status: "confirmed" } },
    { new: true },
  );
  if (order) {
    await Listing.updateOne(
      { _id: order.listingId, status: { $in: ["approved", "active"] } },
      { $set: { status: "sold" } },
    );
    await notify(String(order.buyerId), "payment_success", "Payment successful", `Payment confirmed for order #${order._id}.`, { orderId: order._id });
    await notify(String(order.sellerId), "order_paid", "New paid order", `You received a paid order (#${order._id}). Please ship it soon.`, { orderId: order._id });
  }
  return { alreadyProcessed: false as const, payment, order };
}

async function markPaymentFailed(paymentId: string, gatewayData: unknown) {
  const payment = await Payment.findOneAndUpdate(
    { _id: paymentId, status: "pending" },
    { $set: { status: "failed", gatewayResponse: gatewayData } },
    { new: true },
  );
  if (payment) {
    await Order.updateOne(
      { _id: payment.orderId, paymentStatus: "unpaid" },
      { $set: { paymentStatus: "failed" } },
    );
  }
  return payment;
}

async function findPaymentForSession(session: Stripe.Checkout.Session) {
  const meta: any = session.metadata ?? {};
  if (meta.paymentId) {
    const byId = await Payment.findById(meta.paymentId);
    if (byId) return byId;
  }
  if (session.id) {
    const bySession = await Payment.findOne({ stripeSessionId: session.id });
    if (bySession) return bySession;
  }
  if (meta.orderId) {
    return Payment.findOne({ orderId: meta.orderId, status: "pending" }).sort({ createdAt: -1 });
  }
  return null;
}

/**
 * Stripe webhook handler. Mounted in app.ts BEFORE express.json() with a raw
 * body parser so signature verification uses the exact bytes Stripe sent.
 * verifications: signature (STRIPE_WEBHOOK_SECRET), amount, currency, order
 * binding, idempotency via conditional updates.
 */
export async function handleStripeWebhook(rawBody: Buffer, signature: string | undefined) {
  if (!env.stripe.webhookSecret) {
    throw new AppError(
      "Stripe webhook is not configured. Set STRIPE_WEBHOOK_SECRET (local: stripe listen --forward-to … prints whsec_…).",
      503,
    );
  }
  if (!signature) throw new AppError("Missing stripe-signature header", 400);

  let event: Stripe.Event;
  try {
    event = getStripeForWebhook().webhooks.constructEvent(rawBody, signature, env.stripe.webhookSecret);
  } catch (e: any) {
    throw new AppError(`Invalid webhook signature: ${e?.message ?? "verification failed"}`, 400);
  }

  switch (event.type) {
    case "checkout.session.completed":
    case "checkout.session.async_payment_succeeded": {
      const session = event.data.object as Stripe.Checkout.Session;
      const payment = await findPaymentForSession(session);
      if (!payment) {
        console.warn(`[stripe] ${event.type} for unknown session ${session.id} — ignoring`);
        break;
      }
      const order = await Order.findById(payment.orderId);
      if (!order || order.status === "cancelled" || order.status === "refunded") {
        console.warn(`[stripe] ${event.type} for invalid order ${payment.orderId} — ignoring`);
        break;
      }
      // Verify amount + currency against the server-side order before trusting.
      const expectedMinor = Math.round(order.amount * 100);
      const currency = (session.currency ?? "").toLowerCase();
      if (session.amount_total !== null && session.amount_total !== expectedMinor) {
        console.warn(`[stripe] amount mismatch session=${session.amount_total} expected=${expectedMinor} order=${order._id}`);
        break;
      }
      if (currency && currency !== env.stripe.currency) {
        console.warn(`[stripe] currency mismatch ${currency} vs ${env.stripe.currency} order=${order._id}`);
        break;
      }
      const isPaid = session.payment_status === "paid" || event.type === "checkout.session.async_payment_succeeded";
      if (!isPaid) break; // e.g. async payment pending — wait for async_payment_succeeded
      const paymentIntentId =
        typeof session.payment_intent === "string" ? session.payment_intent : session.payment_intent?.id;
      await markPaymentPaidById(String(payment._id), {
        eventType: event.type,
        eventId: event.id,
        sessionId: session.id,
        paymentIntentId: paymentIntentId ?? null,
        amountTotal: session.amount_total,
        currency,
      }, paymentIntentId);
      break;
    }

    case "checkout.session.expired": {
      const session = event.data.object as Stripe.Checkout.Session;
      const payment = await findPaymentForSession(session);
      if (payment) await markPaymentFailed(String(payment._id), { eventType: event.type, eventId: event.id, sessionId: session.id });
      break;
    }

    case "payment_intent.payment_failed": {
      const intent = event.data.object as Stripe.PaymentIntent;
      const meta: any = intent.metadata ?? {};
      const payment =
        (meta.paymentId && (await Payment.findById(meta.paymentId))) ||
        (await Payment.findOne({ stripePaymentIntentId: intent.id }));
      if (payment) await markPaymentFailed(String(payment._id), { eventType: event.type, eventId: event.id, paymentIntentId: intent.id });
      break;
    }

    default:
      // Other event types are acknowledged so Stripe stops retrying them.
      break;
  }
  return { received: true, type: event.type };
}

/* ---------------- Admin: transactions ---------------- */
const listQuery = z.object({
  page: z.coerce.number().optional(),
  limit: z.coerce.number().optional(),
  status: z.string().optional(),
  search: z.string().optional(),
});

router.get("/", requireAuth, requireRole("admin"), validate(listQuery, "query"), asyncHandler(async (req, res) => {
  const q = (req as any).validatedQuery;
  const page = q.page ?? 1;
  const limit = q.limit ?? 20;
  const filter: Record<string, unknown> = {};
  if (q.status) filter.status = q.status;
  if (q.search) {
    filter.$or = [
      { transactionId: { $regex: q.search, $options: "i" } },
      { stripeSessionId: { $regex: q.search, $options: "i" } },
      { stripePaymentIntentId: { $regex: q.search, $options: "i" } },
    ];
  }
  const payments = await Payment.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit);
  const enriched = [];
  for (const p of payments) {
    const order = await Order.findById(p.orderId).select("buyerId sellerId amount status paymentStatus").lean();
    enriched.push({ ...p.toObject(), order });
  }
  const total = await Payment.countDocuments(filter);
  paginated(res, enriched, total, page, limit);
}));

export default router;
