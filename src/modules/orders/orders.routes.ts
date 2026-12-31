import { Router } from "express";
import { z } from "zod";
import { Listing, Order, Payment } from "../../models/index.js";
import { requireAuth, requireRole } from "../../middleware/auth.js";
import { asyncHandler } from "../../middleware/errorHandler.js";
import { validate } from "../../middleware/validate.js";
import { AppError, paginated, success } from "../../utils/errors.js";
import { notify } from "../../utils/notify.js";
import { initiateSslcommerzPayment } from "../payments/sslcommerz.js";

const router = Router();

const shippingSchema = z.object({
  fullName: z.string().min(2).max(100),
  phone: z.string().min(6).max(30),
  address: z.string().min(5).max(400),
  city: z.string().min(2).max(80),
  notes: z.string().max(500).optional().default(""),
});

const createSchema = z.object({
  listingId: z.string().min(1),
  shippingAddress: shippingSchema,
});

function populateOrder(query: any) {
  return query
    .populate("listingId", "title images price condition location status")
    .populate("buyerId", "name email profileImage phone")
    .populate("sellerId", "name email profileImage businessName phone");
}

/** Create a pending order. Amount is ALWAYS taken from the database listing. */
router.post("/", requireAuth, validate(createSchema), asyncHandler(async (req, res) => {
  const listing = await Listing.findById(req.body.listingId);
  if (!listing) throw new AppError("Listing not found", 404);
  if (!["approved", "active"].includes(listing.status)) throw new AppError("This listing is not available for purchase", 400);
  if (String(listing.sellerId) === String(req.user!._id)) throw new AppError("You cannot buy your own listing", 400);

  // Reuse an existing unpaid order for the same buyer+listing (idempotent retry).
  const existing = await Order.findOne({ buyerId: req.user!._id, listingId: listing._id, paymentStatus: "unpaid", status: "pending" });
  if (existing) return success(res, existing, "Existing pending order returned");

  const order = await Order.create({
    buyerId: req.user!._id,
    sellerId: listing.sellerId,
    listingId: listing._id,
    amount: listing.price, // server-side price — never trust the client
    status: "pending",
    paymentStatus: "unpaid",
    shippingAddress: req.body.shippingAddress,
  });
  await notify(String(listing.sellerId), "order_created", "New order placed", `A buyer started checkout for "${listing.title}".`, { orderId: order._id });
  success(res, order, "Order created", 201);
}));

/** Initiate SSLCommerz payment for an unpaid order owned by the buyer. */
router.post("/:id/pay", requireAuth, asyncHandler(async (req, res) => {
  const order = await Order.findById(req.params.id).populate("buyerId", "name email").populate("listingId", "title");
  if (!order) throw new AppError("Order not found", 404);
  if (String(order.buyerId._id ?? order.buyerId) !== String(req.user!._id)) throw new AppError("This order does not belong to you", 403);
  if (order.status === "cancelled" || order.status === "refunded") throw new AppError("This order can no longer be paid", 400);
  if (order.paymentStatus === "paid") throw new AppError("This order is already paid", 400);

  const transactionId = `BCH-${order._id}-${Date.now()}`;
  // Idempotent: one pending payment per order at a time. A retry rotates the
  // transaction ID so the gateway callback always matches the stored record.
  const existingPending = await Payment.findOne({ orderId: order._id, status: "pending" });
  if (existingPending) {
    existingPending.transactionId = transactionId;
    existingPending.amount = order.amount;
    existingPending.gatewayResponse = {};
    await existingPending.save();
  } else {
    await Payment.create({
      orderId: order._id,
      transactionId,
      amount: order.amount,
      method: "sslcommerz",
      status: "pending",
      gatewayResponse: {},
    });
  }

  const buyer: any = order.buyerId;
  const listing: any = order.listingId;
  const { gatewayUrl, gatewayResponse } = await initiateSslcommerzPayment({
    orderId: String(order._id),
    transactionId,
    amount: order.amount,
    customerName: buyer.name,
    customerEmail: buyer.email,
    productName: listing?.title ?? "Marketplace item",
    shipping: order.shippingAddress,
  });
  await Payment.updateOne({ transactionId }, { $set: { gatewayResponse } });
  success(res, { gatewayUrl, transactionId, orderId: order._id, sandbox: !process.env.SSLCOMMERZ_STORE_ID });
}));

const listQuery = z.object({
  page: z.coerce.number().optional(),
  limit: z.coerce.number().optional(),
  as: z.enum(["buyer", "seller"]).optional(),
  status: z.string().optional(),
  paymentStatus: z.string().optional(),
  search: z.string().optional(),
});

router.get("/", requireAuth, validate(listQuery, "query"), asyncHandler(async (req, res) => {
  const q = (req as any).validatedQuery;
  const page = q.page ?? 1;
  const limit = q.limit ?? 12;
  const filter: Record<string, unknown> = {};
  if (req.user!.role === "admin") {
    // admin sees all
  } else if (q.as === "seller") {
    filter.sellerId = req.user!._id;
  } else {
    filter.buyerId = req.user!._id;
  }
  if (q.status) filter.status = q.status;
  if (q.paymentStatus) filter.paymentStatus = q.paymentStatus;
  const [results, total] = await Promise.all([
    populateOrder(Order.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit)).lean(),
    Order.countDocuments(filter),
  ]);
  paginated(res, results, total, page, limit);
}));

router.get("/:id", requireAuth, asyncHandler(async (req, res) => {
  const order = await populateOrder(Order.findById(req.params.id)).lean();
  if (!order) throw new AppError("Order not found", 404);
  const isParty =
    req.user!.role === "admin" ||
    String((order.buyerId as any)._id) === String(req.user!._id) ||
    String((order.sellerId as any)._id) === String(req.user!._id);
  if (!isParty) throw new AppError("You do not have access to this order", 403);
  const payment = await Payment.findOne({ orderId: order._id }).sort({ createdAt: -1 }).lean();
  success(res, { order, payment });
}));

/* ---------------- Status transitions ---------------- */
const TRANSITIONS: Record<string, string[]> = {
  shipped: ["confirmed"],
  delivered: ["shipped", "confirmed"],
  cancelled: ["pending", "confirmed"],
};

async function transition(req: any, res: any, action: "shipped" | "delivered" | "cancelled") {
  const order = await Order.findById(req.params.id);
  if (!order) throw new AppError("Order not found", 404);
  const uid = String(req.user._id);
  const isBuyer = String(order.buyerId) === uid;
  const isSeller = String(order.sellerId) === uid;
  const isAdmin = req.user.role === "admin";

  if (action === "shipped" && !(isSeller || isAdmin)) throw new AppError("Only the seller can mark an order as shipped", 403);
  if (action === "delivered" && !(isBuyer || isSeller || isAdmin)) throw new AppError("Only the buyer or seller can confirm delivery", 403);
  if (action === "cancelled" && !(isBuyer || isSeller || isAdmin)) throw new AppError("You cannot cancel this order", 403);
  if (action === "cancelled" && order.paymentStatus === "paid" && !isAdmin)
    throw new AppError("Paid orders must be refunded by an administrator", 400);
  if (!TRANSITIONS[action].includes(order.status))
    throw new AppError(`Order cannot move from "${order.status}" to "${action}"`, 400);

  order.status = action;
  await order.save();

  const otherParty = isBuyer ? order.sellerId : order.buyerId;
  await notify(String(otherParty), "order_status", "Order status updated", `Order #${order._id} is now "${action}".`, { orderId: order._id });
  success(res, order, `Order marked as ${action}`);
}

router.patch("/:id/ship", requireAuth, asyncHandler(async (req, res) => transition(req, res, "shipped")));
router.patch("/:id/deliver", requireAuth, asyncHandler(async (req, res) => transition(req, res, "delivered")));
router.patch("/:id/cancel", requireAuth, asyncHandler(async (req, res) => transition(req, res, "cancelled")));

/* ---------------- Admin refund ---------------- */
router.post("/:id/refund", requireAuth, requireRole("admin"), asyncHandler(async (req, res) => {
  const order = await Order.findById(req.params.id);
  if (!order) throw new AppError("Order not found", 404);
  if (order.paymentStatus !== "paid") throw new AppError("Only paid orders can be refunded", 400);
  const payment = await Payment.findOne({ orderId: order._id, status: "paid" }).sort({ createdAt: -1 });
  order.paymentStatus = "refunded";
  order.status = "refunded";
  order.refundRequested = false;
  await order.save();
  if (payment) {
    payment.status = "refunded";
    payment.gatewayResponse = { ...(payment.gatewayResponse ?? {}), adminRefundAt: new Date().toISOString(), note: "Refund recorded by admin. For SSLCommerz live refunds, also process via merchant panel / refund API." };
    await payment.save();
  }
  await notify(String(order.buyerId), "order_refunded", "Refund processed", `Your refund for order #${order._id} has been recorded.`, { orderId: order._id });
  success(res, order, "Refund recorded");
}));

router.post("/:id/refund-request", requireAuth, asyncHandler(async (req, res) => {
  const order = await Order.findById(req.params.id);
  if (!order) throw new AppError("Order not found", 404);
  if (String(order.buyerId) !== String(req.user!._id)) throw new AppError("Only the buyer can request a refund", 403);
  if (order.paymentStatus !== "paid") throw new AppError("Only paid orders can be refunded", 400);
  order.refundRequested = true;
  await order.save();
  success(res, order, "Refund requested");
}));

export default router;
