import { Router } from "express";
import { z } from "zod";
import { Order, Review } from "../../models/index.js";
import { requireAuth, requireRole } from "../../middleware/auth.js";
import { asyncHandler } from "../../middleware/errorHandler.js";
import { validate } from "../../middleware/validate.js";
import { AppError, paginated, success } from "../../utils/errors.js";
import { notify } from "../../utils/notify.js";

const router = Router();

const createSchema = z.object({
  orderId: z.string().min(1),
  rating: z.number().int().min(1).max(5),
  comment: z.string().max(1000).optional().default(""),
});

/** Only delivered orders, only the buyer, one review per order. */
router.post("/", requireAuth, validate(createSchema), asyncHandler(async (req, res) => {
  const order = await Order.findById(req.body.orderId);
  if (!order) throw new AppError("Order not found", 404);
  if (String(order.buyerId) !== String(req.user!._id)) throw new AppError("Only the buyer can review this order", 403);
  if (order.status !== "delivered") throw new AppError("You can only review delivered orders", 400);
  const existing = await Review.findOne({ orderId: order._id });
  if (existing) throw new AppError("You have already reviewed this order", 409);
  let review;
  try {
    review = await Review.create({
      orderId: order._id,
      reviewerId: order.buyerId,
      sellerId: order.sellerId,
      listingId: order.listingId,
      rating: req.body.rating,
      comment: req.body.comment,
    });
  } catch (e: any) {
    if (e?.code === 11000) throw new AppError("You have already reviewed this order", 409);
    throw e;
  }
  await notify(String(order.sellerId), "new_review", "New review received", `You received a ${req.body.rating}-star review.`, { orderId: order._id });
  success(res, review, "Review submitted", 201);
}));

/** Public recent reviews for the homepage testimonials. */
router.get("/recent", asyncHandler(async (_req, res) => {
  const reviews = await Review.find()
    .populate("reviewerId", "name profileImage")
    .populate("sellerId", "name businessName")
    .populate("listingId", "title")
    .sort({ createdAt: -1 })
    .limit(6)
    .lean();
  success(res, reviews);
}));

router.get("/mine", requireAuth, asyncHandler(async (req, res) => {
  const reviews = await Review.find({ reviewerId: req.user!._id })
    .populate("listingId", "title images")
    .populate("sellerId", "name businessName")
    .sort({ createdAt: -1 })
    .lean();
  success(res, reviews);
}));

/** Public reviews for a seller. */
router.get("/seller/:sellerId", asyncHandler(async (req, res) => {
  const q = req.query;
  const page = Math.max(1, Number(q.page ?? 1));
  const limit = Math.min(100, Number(q.limit ?? 12) || 12);
  const filter = { sellerId: req.params.sellerId };
  const [results, total] = await Promise.all([
    Review.find(filter).populate("reviewerId", "name profileImage").populate("listingId", "title").sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
    Review.countDocuments(filter),
  ]);
  paginated(res, results, total, page, limit);
}));

router.get("/admin/all", requireAuth, requireRole("admin"), asyncHandler(async (req, res) => {
  const q = req.query;
  const page = Math.max(1, Number(q.page ?? 1));
  const limit = Math.min(100, Number(q.limit ?? 20) || 20);
  const [results, total] = await Promise.all([
    Review.find().populate("reviewerId", "name email").populate("sellerId", "name email businessName").populate("listingId", "title").sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
    Review.countDocuments(),
  ]);
  paginated(res, results, total, page, limit);
}));

router.delete("/:id", requireAuth, requireRole("admin"), asyncHandler(async (req, res) => {
  const review = await Review.findByIdAndDelete(req.params.id);
  if (!review) throw new AppError("Review not found", 404);
  success(res, null, "Review removed");
}));

export default router;
