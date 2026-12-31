import { Router } from "express";
import { z } from "zod";
import { Category, Listing, Order, SellerApplication, User } from "../../models/index.js";
import { optionalAuth, requireAuth, requireApprovedSeller, requireRole } from "../../middleware/auth.js";
import { asyncHandler } from "../../middleware/errorHandler.js";
import { validate } from "../../middleware/validate.js";
import { AppError, paginated, success } from "../../utils/errors.js";
import { notify } from "../../utils/notify.js";

const router = Router();

const createSchema = z.object({
  title: z.string().min(3).max(160),
  description: z.string().min(10).max(4000),
  images: z.array(z.string().url()).max(8).default([]),
  price: z.number().positive().max(100_000_000),
  categoryId: z.string().min(1),
  condition: z.enum(["new", "like-new", "used", "refurbished"]).default("used"),
  location: z.string().min(2).max(120),
});
const patchSchema = createSchema.partial();

const searchQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(12),
  search: z.string().max(120).optional(),
  categoryId: z.string().optional(),
  category_slug: z.string().optional(),
  minPrice: z.coerce.number().min(0).optional(),
  maxPrice: z.coerce.number().min(0).optional(),
  condition: z.enum(["new", "like-new", "used", "refurbished"]).optional(),
  location: z.string().max(120).optional(),
  sort: z.enum(["price-asc", "price-desc", "newest", "popular"]).default("newest").optional(),
  featured: z.coerce.boolean().optional(),
  status: z.enum(["pending", "approved", "rejected", "sold", "active"]).optional(),
  mine: z.coerce.boolean().optional(),
  sellerId: z.string().optional(),
});

const SORTS: Record<string, Record<string, 1 | -1>> = {
  "price-asc": { price: 1 },
  "price-desc": { price: -1 },
  newest: { createdAt: -1 },
  popular: { views: -1, createdAt: -1 },
};

async function assertSellerApproved(userId: string) {
  const app = await SellerApplication.findOne({ userId, status: "approved" }).select("_id").lean();
  const u = await User.findById(userId).select("role sellerStatus").lean();
  if (!app && !(u?.role === "seller" && u.sellerStatus === "approved"))
    throw new AppError("Your seller application is not approved yet", 403);
}

/* ---------------- Public browse / search (MongoDB queries) ---------------- */
router.get("/", validate(searchQuery, "query"), asyncHandler(async (req, res) => {
  const q = (req as any).validatedQuery;
  const filter: Record<string, unknown> = { status: { $in: ["approved", "active"] } };
  if (q.search) filter.$or = [{ title: { $regex: q.search, $options: "i" } }, { description: { $regex: q.search, $options: "i" } }];
  if (q.categoryId) filter.categoryId = q.categoryId;
  if (q.condition) filter.condition = q.condition;
  if (q.location) filter.location = { $regex: q.location, $options: "i" };
  if (q.featured !== undefined) filter.isFeatured = q.featured;
  if (q.sellerId) filter.sellerId = q.sellerId;
  if (q.minPrice !== undefined || q.maxPrice !== undefined) {
    filter.price = {
      ...(q.minPrice !== undefined ? { $gte: q.minPrice } : {}),
      ...(q.maxPrice !== undefined ? { $lte: q.maxPrice } : {}),
    };
  }
  const sort = SORTS[q.sort ?? "newest"] ?? SORTS.newest;
  const [results, total] = await Promise.all([
    Listing.find(filter)
      .populate("categoryId", "name image")
      .populate("sellerId", "name profileImage businessName sellerStatus")
      .sort(sort)
      .skip((q.page - 1) * q.limit)
      .limit(q.limit)
      .lean(),
    Listing.countDocuments(filter),
  ]);
  paginated(res, results, total, q.page, q.limit);
}));

/* Featured for homepage */
router.get("/featured", asyncHandler(async (_req, res) => {
  const results = await Listing.find({ status: { $in: ["approved", "active"] }, isFeatured: true })
    .populate("categoryId", "name image")
    .populate("sellerId", "name businessName profileImage")
    .sort({ views: -1, createdAt: -1 })
    .limit(8)
    .lean();
  success(res, results);
}));

/* My listings (seller dashboard) */
router.get("/mine", requireAuth, asyncHandler(async (req, res) => {
  const q = (req as any).validatedQuery ?? req.query;
  const page = Math.max(1, Number(q.page ?? 1));
  const limit = Math.min(100, Number(q.limit ?? 12) || 12);
  const filter: Record<string, unknown> = { sellerId: req.user!._id };
  if (q.status) filter.status = q.status;
  if (q.search) filter.title = { $regex: q.search, $options: "i" };
  const [results, total] = await Promise.all([
    Listing.find(filter).populate("categoryId", "name").sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
    Listing.countDocuments(filter),
  ]);
  paginated(res, results, total, page, limit);
}));

/* Admin: all listings */
router.get("/admin", requireAuth, requireRole("admin"), validate(searchQuery, "query"), asyncHandler(async (req, res) => {
  const q = (req as any).validatedQuery;
  const filter: Record<string, unknown> = {};
  if (q.status) filter.status = q.status;
  if (q.categoryId) filter.categoryId = q.categoryId;
  if (q.search) filter.$or = [{ title: { $regex: q.search, $options: "i" } }, { description: { $regex: q.search, $options: "i" } }];
  const [results, total] = await Promise.all([
    Listing.find(filter).populate("categoryId", "name").populate("sellerId", "name email businessName").sort({ createdAt: -1 }).skip((q.page - 1) * q.limit).limit(q.limit).lean(),
    Listing.countDocuments(filter),
  ]);
  paginated(res, results, total, q.page, q.limit);
}));

router.get("/:id", optionalAuth, asyncHandler(async (req, res) => {
  const listing = await Listing.findById(req.params.id)
    .populate("categoryId", "name image description")
    .populate("sellerId", "name profileImage businessName businessDescription createdAt")
    .lean();
  if (!listing) throw new AppError("Listing not found", 404);
  const isPublic = listing.status === "approved" || listing.status === "active" || listing.status === "sold";
  const isOwner = req.user && String(req.user._id) === String((listing.sellerId as any)._id ?? listing.sellerId);
  const isAdmin = req.user?.role === "admin";
  if (!isPublic && !isOwner && !isAdmin) throw new AppError("Listing not found", 404);
  if (isPublic && !isOwner) {
    await Listing.updateOne({ _id: listing._id }, { $inc: { views: 1 } }).catch(() => undefined);
    (listing as any).views += 1;
  }
  const related = await Listing.find({
    categoryId: listing.categoryId,
    status: { $in: ["approved", "active"] },
    _id: { $ne: listing._id },
  }).populate("categoryId", "name").limit(4).lean();
  success(res, { listing, related });
}));

/* ---------------- Seller CRUD ---------------- */
router.post("/", requireAuth, validate(createSchema), asyncHandler(async (req, res) => {
  await assertSellerApproved(String(req.user!._id));
  const cat = await Category.findById(req.body.categoryId);
  if (!cat) throw new AppError("Category not found", 404);
  const listing = await Listing.create({ ...req.body, sellerId: req.user!._id, status: "pending" });
  success(res, listing, "Listing created and sent for moderation", 201);
}));

router.patch("/:id", requireAuth, validate(patchSchema), asyncHandler(async (req, res) => {
  const listing = await Listing.findById(req.params.id);
  if (!listing) throw new AppError("Listing not found", 404);
  const isAdmin = req.user!.role === "admin";
  if (!isAdmin && String(listing.sellerId) !== String(req.user!._id))
    throw new AppError("You do not own this listing", 403);
  const sold = listing.status === "sold";
  if (sold && !isAdmin) throw new AppError("Sold listings cannot be edited", 400);
  Object.assign(listing, req.body);
  if (!isAdmin) listing.status = "pending"; // edits re-enter moderation
  await listing.save();
  success(res, listing, "Listing updated");
}));

router.delete("/:id", requireAuth, asyncHandler(async (req, res) => {
  const listing = await Listing.findById(req.params.id);
  if (!listing) throw new AppError("Listing not found", 404);
  const isAdmin = req.user!.role === "admin";
  if (!isAdmin && String(listing.sellerId) !== String(req.user!._id))
    throw new AppError("You do not own this listing", 403);
  const hasOrders = await Order.exists({ listingId: listing._id });
  if (hasOrders) {
    // Preserve history: soft-remove from public view, keep the record.
    listing.status = "rejected";
    listing.rejectionReason = "Removed by owner (historical record retained)";
    await listing.save();
    return success(res, listing, "Listing removed from marketplace (order history preserved)");
  }
  await listing.deleteOne();
  success(res, null, "Listing deleted");
}));

/* ---------------- Admin moderation ---------------- */
const moderationSchema = z.object({
  status: z.enum(["approved", "rejected", "active"]).optional(),
  isFeatured: z.boolean().optional(),
  rejectionReason: z.string().max(500).optional(),
});

router.patch("/:id/moderate", requireAuth, requireRole("admin"), validate(moderationSchema), asyncHandler(async (req, res) => {
  const listing = await Listing.findById(req.params.id);
  if (!listing) throw new AppError("Listing not found", 404);
  if (req.body.status) listing.status = req.body.status === "approved" ? "active" : req.body.status;
  if (req.body.isFeatured !== undefined) listing.isFeatured = req.body.isFeatured;
  if (req.body.rejectionReason) listing.rejectionReason = req.body.rejectionReason;
  await listing.save();
  if (req.body.status === "approved" || req.body.status === "active")
    await notify(String(listing.sellerId), "listing_approved", "Listing approved", `"${listing.title}" is now live on Bechedaw.com.`, { listingId: listing._id });
  if (req.body.status === "rejected")
    await notify(String(listing.sellerId), "listing_rejected", "Listing rejected", `"${listing.title}" was rejected${listing.rejectionReason ? `: ${listing.rejectionReason}` : "."}`, { listingId: listing._id });
  success(res, listing, "Listing updated");
}));

export default router;
