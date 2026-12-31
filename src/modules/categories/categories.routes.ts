import { Router } from "express";
import { z } from "zod";
import { Category, Listing } from "../../models/index.js";
import { requireAuth, requireRole } from "../../middleware/auth.js";
import { asyncHandler } from "../../middleware/errorHandler.js";
import { validate } from "../../middleware/validate.js";
import { AppError, success } from "../../utils/errors.js";

const router = Router();

const schema = z.object({
  name: z.string().min(2).max(80),
  description: z.string().max(500).optional().default(""),
  image: z.string().url().or(z.literal("")).optional().default(""),
  isActive: z.boolean().optional().default(true),
});
const patchSchema = schema.partial();

router.get("/", asyncHandler(async (_req, res) => {
  const results = await Category.aggregate([
    { $match: { isActive: true } },
    { $lookup: { from: "listings", localField: "_id", foreignField: "categoryId", as: "listings" } },
    { $addFields: { listingCount: { $size: { $filter: { input: "$listings", cond: { $in: ["$$this.status", ["approved", "active"]] } } } } } },
    { $project: { listings: 0 } },
    { $sort: { name: 1 } },
  ]);
  success(res, results);
}));

router.get("/:id", asyncHandler(async (req, res) => {
  const cat = await Category.findById(req.params.id).lean();
  if (!cat) throw new AppError("Category not found", 404);
  success(res, cat);
}));

router.post("/", requireAuth, requireRole("admin"), validate(schema), asyncHandler(async (req, res) => {
  const cat = await Category.create(req.body);
  success(res, cat, "Category created", 201);
}));

router.patch("/:id", requireAuth, requireRole("admin"), validate(patchSchema), asyncHandler(async (req, res) => {
  const cat = await Category.findByIdAndUpdate(req.params.id, { $set: req.body }, { new: true }).lean();
  if (!cat) throw new AppError("Category not found", 404);
  success(res, cat, "Category updated");
}));

router.delete("/:id", requireAuth, requireRole("admin"), asyncHandler(async (req, res) => {
  const attached = await Listing.countDocuments({ categoryId: req.params.id });
  if (attached > 0) throw new AppError("Cannot delete a category that has listings attached", 400);
  const cat = await Category.findByIdAndDelete(req.params.id);
  if (!cat) throw new AppError("Category not found", 404);
  success(res, null, "Category deleted");
}));

export default router;
