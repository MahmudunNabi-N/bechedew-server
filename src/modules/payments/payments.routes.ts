import { Router } from "express";
import { z } from "zod";
import { Listing, Order, Payment } from "../../models/index.js";
import { requireAuth, requireRole } from "../../middleware/auth.js";
import { asyncHandler } from "../../middleware/errorHandler.js";
import { validate } from "../../middleware/validate.js";
import { AppError, paginated, success } from "../../utils/errors.js";
import { env } from "../../config/env.js";
import { notify } from "../../utils/notify.js";
import { validateSslcommerzTransaction } from "./sslcommerz.js";

const router = Router();

export async function markPaymentPaid(transactionId: string, gatewayData: unknown) {
  // Atomic conditional updates prevent duplicate payments under concurrency.
  const payment = await Payment.findOneAndUpdate(
    { transactionId, status: "pending" },
    { $set: { status: "paid", gatewayResponse: gatewayData } },
    { new: true },
  );
  if (!payment) {
    return { alreadyProcessed: true };
  }
  const order = await Order.findOneAndUpdate(
    { _id: payment.orderId, paymentStatus: { $in: ["unpaid", "failed"] } },
    { $set: { paymentStatus: "paid", status: "confirmed" } },
    { new: true },
  );
  if (order) {
    await Listing.updateOne({ _id: order.listingId, status: { $in: ["approved", "active"] } }, { $set: { status: "sold" } });
    await notify(String(order.buyerId), "payment_success", "Payment successful", `Payment confirmed for order #${order._id}.`, { orderId: order._id });
    await notify(String(order.sellerId), "order_paid", "New paid order", `You received a paid order (#${order._id}). Please ship it soon.`, { orderId: order._id });
  }
  return { alreadyProcessed: false, payment, order };
}

async function handleCallback(source: string, body: any, res: any) {
  const clientOk = env.clientUrl.replace(/\/$/, "");
  const orderId = body?.value_a as string | undefined;
  const tranId = body?.tran_id as string | undefined;
  const valId = body?.val_id as string | undefined;
  const amount = Number(body?.amount ?? NaN);

  if (source === "success" || source === "ipn") {
    if (!tranId || !valId) return res.redirect(`${clientOk}/checkout/failed`);
    let valid = false;
    let gatewayData: any = body;
    try {
      const result = await validateSslcommerzTransaction(valId);
      valid = result.valid;
      gatewayData = result.data;
    } catch {
      valid = false;
    }
    if (!valid) return res.redirect(`${clientOk}/checkout/failed`);
    // Amount + transaction binding checks (never trust the browser redirect alone).
    const payment = await Payment.findOne({ transactionId: tranId });
    if (!payment) return res.redirect(`${clientOk}/checkout/failed`);
    if (!Number.isNaN(amount) && Math.abs(amount - payment.amount) > 0.01)
      return res.redirect(`${clientOk}/checkout/failed`);
    const order = await Order.findById(payment.orderId);
    if (!order || order.status === "cancelled" || order.status === "refunded")
      return res.redirect(`${clientOk}/checkout/failed`);
    await markPaymentPaid(tranId, gatewayData);
    return res.redirect(`${clientOk}/checkout/success?orderId=${payment.orderId}&transactionId=${tranId}`);
  }

  // fail / cancel
  if (tranId) {
    const payment = await Payment.findOneAndUpdate(
      { transactionId: tranId, status: "pending" },
      { $set: { status: "failed", gatewayResponse: body } },
      { new: true },
    );
    if (payment) {
      await Order.updateOne(
        { _id: payment.orderId, paymentStatus: "unpaid" },
        { $set: { paymentStatus: "failed" } },
      );
    }
  }
  if (source === "ipn") return res.status(200).json({ ok: true });
  const target = orderId ? `&orderId=${orderId}` : "";
  return res.redirect(`${clientOk}/checkout/failed?reason=${source}${target}`);
}

for (const name of ["success", "fail", "cancel", "ipn"] as const) {
  router.all(`/sslcommerz/${name}`, asyncHandler(async (req, res) => {
    await handleCallback(name, { ...req.query, ...req.body }, res);
  }));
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
  if (q.search) filter.transactionId = { $regex: q.search, $options: "i" };
  const payments = await Payment.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit);
  const enriched = [];
  for (const p of payments) {
    const order = await Order.findById(p.orderId).select("buyerId sellerId amount status").lean();
    enriched.push({ ...p.toObject(), order });
  }
  const total = await Payment.countDocuments(filter);
  paginated(res, enriched, total, page, limit);
}));

export default router;
