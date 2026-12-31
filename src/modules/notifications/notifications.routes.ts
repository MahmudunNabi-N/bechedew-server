import { Router } from "express";
import { Notification } from "../../models/index.js";
import { requireAuth } from "../../middleware/auth.js";
import { asyncHandler } from "../../middleware/errorHandler.js";
import { paginated, success } from "../../utils/errors.js";

const router = Router();

router.get("/", requireAuth, asyncHandler(async (req, res) => {
  const q = req.query;
  const page = Math.max(1, Number(q.page ?? 1));
  const limit = Math.min(100, Number(q.limit ?? 20) || 20);
  const filter: Record<string, unknown> = { userId: req.user!._id };
  if (q.unread === "true") filter.read = false;
  const [results, total, unread] = await Promise.all([
    Notification.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
    Notification.countDocuments(filter),
    Notification.countDocuments({ userId: req.user!._id, read: false }),
  ]);
  res.json({ success: true, message: "OK", data: { results, total, page, limit, totalPages: Math.max(1, Math.ceil(total / limit)), unread } });
}));

router.get("/unread-count", requireAuth, asyncHandler(async (req, res) => {
  const unread = await Notification.countDocuments({ userId: req.user!._id, read: false });
  success(res, { unread });
}));

router.patch("/read-all", requireAuth, asyncHandler(async (req, res) => {
  await Notification.updateMany({ userId: req.user!._id, read: false }, { $set: { read: true } });
  success(res, null, "All notifications marked as read");
}));

router.patch("/:id/read", requireAuth, asyncHandler(async (req, res) => {
  const n = await Notification.findOneAndUpdate(
    { _id: req.params.id, userId: req.user!._id },
    { $set: { read: true } },
    { new: true },
  ).lean();
  success(res, n, "Notification marked as read");
}));

export default router;
