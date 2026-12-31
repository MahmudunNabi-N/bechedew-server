import { Router } from "express";
import { z } from "zod";
import { Listing, Order, SellerApplication, User } from "../../models/index.js";
import { requireAuth, requireRole } from "../../middleware/auth.js";
import { asyncHandler } from "../../middleware/errorHandler.js";
import { validate } from "../../middleware/validate.js";
import { AppError, paginated, success } from "../../utils/errors.js";
import { notify } from "../../utils/notify.js";

const router = Router();

const applySchema = z.object({
  businessName: z.string().min(2).max(120),
  businessDescription: z.string().max(2000).default(""),
  nidOrDocument: z.string().max(2000).default(""),
  phone: z.string().max(30).optional().default(""),
});

/** Apply to become a seller (stored as pending for admin review). */
router.post("/apply", requireAuth, validate(applySchema), asyncHandler(async (req, res) => {
  const existing = await SellerApplication.findOne({ userId: req.user!._id }).sort({ createdAt: -1 });
  if (existing && existing.status === "pending") throw new AppError("You already have a pending application", 409);
  if (existing && existing.status === "approved") throw new AppError("You are already an approved seller", 409);
  const application = await SellerApplication.create({ ...req.body, userId: req.user!._id, status: "pending" });
  await User.findByIdAndUpdate(req.user!._id, {
    $set: {
      businessName: req.body.businessName,
      businessDescription: req.body.businessDescription,
      sellerStatus: "pending",
      ...(req.body.phone ? { phone: req.body.phone } : {}),
    },
  });
  success(res, application, "Seller application submitted", 201);
}));

router.get("/my-application", requireAuth, asyncHandler(async (req, res) => {
  const application = await SellerApplication.findOne({ userId: req.user!._id }).sort({ createdAt: -1 }).lean();
  success(res, application);
}));

/* ---------------- Admin seller management ---------------- */
const listQuery = z.object({
  page: z.coerce.number().optional(),
  limit: z.coerce.number().optional(),
  status: z.enum(["pending", "approved", "rejected"]).optional(),
  search: z.string().optional(),
});

router.get("/admin/applications", requireAuth, requireRole("admin"), validate(listQuery, "query"), asyncHandler(async (req, res) => {
  const q = (req as any).validatedQuery;
  const page = q.page ?? 1;
  const limit = q.limit ?? 20;
  const filter: Record<string, unknown> = {};
  if (q.status) filter.status = q.status;
  const [results, total] = await Promise.all([
    SellerApplication.find(filter).populate("userId", "name email profileImage phone role sellerStatus isBanned").sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
    SellerApplication.countDocuments(filter),
  ]);
  paginated(res, results, total, page, limit);
}));

router.get("/admin/sellers", requireAuth, requireRole("admin"), validate(listQuery, "query"), asyncHandler(async (req, res) => {
  const q = (req as any).validatedQuery;
  const page = q.page ?? 1;
  const limit = q.limit ?? 20;
  const filter: Record<string, unknown> = { role: "seller" };
  if (q.status) filter.sellerStatus = q.status;
  if (q.search) filter.$or = [{ name: { $regex: q.search, $options: "i" } }, { email: { $regex: q.search, $options: "i" } }, { businessName: { $regex: q.search, $options: "i" } }];
  const [results, total] = await Promise.all([
    User.find(filter).select("-wishlist").sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
    User.countDocuments(filter),
  ]);
  paginated(res, results, total, page, limit);
}));

const reviewSchema = z.object({
  status: z.enum(["approved", "rejected"]),
  rejectionReason: z.string().max(500).optional().default(""),
});

router.patch("/admin/applications/:id", requireAuth, requireRole("admin"), validate(reviewSchema), asyncHandler(async (req, res) => {
  const application = await SellerApplication.findById(req.params.id);
  if (!application) throw new AppError("Application not found", 404);
  application.status = req.body.status;
  application.reviewedBy = req.user!._id as any;
  application.reviewedAt = new Date();
  application.rejectionReason = req.body.rejectionReason;
  await application.save();

  const approved = req.body.status === "approved";
  await User.findByIdAndUpdate(application.userId, {
    $set: {
      role: approved ? "seller" : "user",
      sellerStatus: req.body.status,
      businessName: application.businessName,
      businessDescription: application.businessDescription,
    },
  });
  await notify(
    String(application.userId),
    approved ? "seller_approved" : "seller_rejected",
    approved ? "Seller application approved" : "Seller application rejected",
    approved
      ? "Congratulations! Your seller account is approved. You can now list products."
      : `Your seller application was rejected${req.body.rejectionReason ? `: ${req.body.rejectionReason}` : "."}`,
    { applicationId: application._id },
  );
  success(res, application, `Application ${req.body.status}`);
}));

/** Suspend / ban an approved seller (admin). */
router.patch("/admin/:sellerId/ban", requireAuth, requireRole("admin"), validate(z.object({ isBanned: z.boolean() })), asyncHandler(async (req, res) => {
  const seller = await User.findById(req.params.sellerId);
  if (!seller) throw new AppError("Seller not found", 404);
  seller.isBanned = req.body.isBanned;
  await seller.save();
  await notify(String(seller._id), "account_banned", req.body.isBanned ? "Account suspended" : "Account reinstated", req.body.isBanned ? "Your seller account has been suspended by an administrator." : "Your seller account has been reinstated.", {});
  success(res, seller, req.body.isBanned ? "Seller suspended" : "Seller reinstated");
}));

router.get("/admin/:sellerId/overview", requireAuth, requireRole("admin"), asyncHandler(async (req, res) => {
  const sellerId = req.params.sellerId;
  const [listings, orders] = await Promise.all([
    Listing.find({ sellerId }).sort({ createdAt: -1 }).limit(20).lean(),
    Order.find({ sellerId }).populate("buyerId", "name email").populate("listingId", "title").sort({ createdAt: -1 }).limit(20).lean(),
  ]);
  success(res, { listings, orders });
}));

export default router;
