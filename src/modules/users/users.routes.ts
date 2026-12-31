import { Router } from "express";
import { z } from "zod";
import { Listing, Order, Review, User } from "../../models/index.js";
import { requireAuth, requireRole } from "../../middleware/auth.js";
import { asyncHandler } from "../../middleware/errorHandler.js";
import { validate } from "../../middleware/validate.js";
import { AppError, success } from "../../utils/errors.js";

const router = Router();

const profileSchema = z.object({
  name: z.string().min(2).max(100).optional(),
  profileImage: z.string().url().or(z.literal("")).optional(),
  phone: z.string().max(30).optional(),
  address: z.string().max(400).optional(),
  businessName: z.string().max(120).optional(),
  businessDescription: z.string().max(1000).optional(),
});

const wishlistSchema = z.object({ listingId: z.string().min(1) });

/** Current user's app profile (created from Better Auth session/JWT). */
router.get("/me", requireAuth, asyncHandler(async (req, res) => {
  const user = await User.findById(req.user!._id).lean();
  const [totalOrders, totalSpent, reviewCount] = await Promise.all([
    Order.countDocuments({ buyerId: user!._id }),
    Order.aggregate([
      { $match: { buyerId: user!._id, paymentStatus: "paid" } },
      { $group: { _id: null, total: { $sum: "$amount" } } },
    ]),
    Review.countDocuments({ reviewerId: user!._id }),
  ]);
  success(res, {
    ...user,
    stats: {
      totalOrders,
      totalSpent: totalSpent[0]?.total ?? 0,
      wishlistCount: user!.wishlist?.length ?? 0,
      reviewCount,
    },
  });
}));

router.patch("/me", requireAuth, validate(profileSchema), asyncHandler(async (req, res) => {
  const user = await User.findByIdAndUpdate(req.user!._id, { $set: req.body }, { new: true }).lean();
  success(res, user, "Profile updated");
}));

/** Public seller profile (safe fields only). */
router.get("/:id/public", asyncHandler(async (req, res) => {
  const user = await User.findById(req.params.id)
    .select("name profileImage role sellerStatus businessName businessDescription createdAt")
    .lean();
  if (!user) throw new AppError("Seller not found", 404);
  const [listingCount, reviews] = await Promise.all([
    Listing.countDocuments({ sellerId: user._id, status: { $in: ["approved", "active"] } }),
    Review.find({ sellerId: user._id }).sort({ createdAt: -1 }).limit(10).lean(),
  ]);
  success(res, { ...user, listingCount, reviews });
}));

/* ---------------- Wishlist ---------------- */
router.get("/me/wishlist", requireAuth, asyncHandler(async (req, res) => {
  const user = await User.findById(req.user!._id).populate({
    path: "wishlist",
    match: { status: { $in: ["approved", "active"] } },
    populate: { path: "categoryId", select: "name" },
  }).lean();
  success(res, (user!.wishlist ?? []).filter(Boolean));
}));

router.post("/me/wishlist", requireAuth, validate(wishlistSchema), asyncHandler(async (req, res) => {
  const listing = await Listing.findById(req.body.listingId);
  if (!listing) throw new AppError("Listing not found", 404);
  const user = await User.findByIdAndUpdate(
    req.user!._id,
    { $addToSet: { wishlist: listing._id } },
    { new: true },
  ).lean();
  success(res, user!.wishlist, "Added to wishlist");
}));

router.delete("/me/wishlist/:listingId", requireAuth, asyncHandler(async (req, res) => {
  const user = await User.findByIdAndUpdate(
    req.user!._id,
    { $pull: { wishlist: req.params.listingId } },
    { new: true },
  ).lean();
  success(res, user!.wishlist, "Removed from wishlist");
}));

/* ---------------- Admin: manage users ---------------- */
const listQuery = z.object({
  page: z.coerce.number().optional(),
  limit: z.coerce.number().optional(),
  search: z.string().optional(),
  role: z.enum(["admin", "user", "seller"]).optional(),
});

router.get("/", requireAuth, requireRole("admin"), validate(listQuery, "query"), asyncHandler(async (req, res) => {
  const { page = 1, limit = 20 } = (req as any).validatedQuery;
  const { search, role } = (req as any).validatedQuery;
  const filter: Record<string, unknown> = {};
  if (role) filter.role = role;
  if (search) filter.$or = [{ name: { $regex: search, $options: "i" } }, { email: { $regex: search, $options: "i" } }];
  const [results, total] = await Promise.all([
    User.find(filter).select("-wishlist").sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
    User.countDocuments(filter),
  ]);
  res.json({ success: true, message: "OK", data: { results, total, page, limit, totalPages: Math.max(1, Math.ceil(total / limit)) } });
}));

router.get("/:id", requireAuth, requireRole("admin"), asyncHandler(async (req, res) => {
  const user = await User.findById(req.params.id).lean();
  if (!user) throw new AppError("User not found", 404);
  const [orders, listings] = await Promise.all([
    Order.find({ $or: [{ buyerId: user._id }, { sellerId: user._id }] }).sort({ createdAt: -1 }).limit(20).lean(),
    Listing.find({ sellerId: user._id }).sort({ createdAt: -1 }).limit(20).lean(),
  ]);
  success(res, { user, orders, listings });
}));

const adminUpdateSchema = z.object({
  isBanned: z.boolean().optional(),
  role: z.enum(["user", "seller"]).optional(),
});

router.patch("/:id", requireAuth, requireRole("admin"), validate(adminUpdateSchema), asyncHandler(async (req, res) => {
  if (String(req.user!._id) === req.params.id && req.body.isBanned)
    throw new AppError("You cannot ban your own account", 400);
  const update: Record<string, unknown> = { ...req.body };
  if (req.body.role === "seller") update.sellerStatus = "approved";
  if (req.body.role === "user") update.sellerStatus = "none";
  const user = await User.findByIdAndUpdate(req.params.id, { $set: update }, { new: true }).lean();
  if (!user) throw new AppError("User not found", 404);
  success(res, user, "User updated");
}));

export default router;
