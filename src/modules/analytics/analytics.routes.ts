import { Router } from "express";
import mongoose from "mongoose";
import { Listing, Order, SellerApplication, User } from "../../models/index.js";
import { requireAuth, requireApprovedSeller, requireRole } from "../../middleware/auth.js";
import { asyncHandler } from "../../middleware/errorHandler.js";
import { success } from "../../utils/errors.js";

const router = Router();

const monthBucket = {
  $dateToString: { format: "%Y-%m", date: "$createdAt" },
};

/** Admin platform analytics — all computed with MongoDB aggregation. */
router.get("/admin", requireAuth, requireRole("admin"), asyncHandler(async (_req, res) => {
  const [
    totalUsers, totalSellers, pendingSellers, pendingListings,
    totalListings, totalOrders, revenueAgg,
    monthlyListings, monthlyOrders, monthlyRevenue,
    statusDist, categoryPopularity, approvalTrends,
  ] = await Promise.all([
    User.countDocuments(),
    User.countDocuments({ role: "seller" }),
    SellerApplication.countDocuments({ status: "pending" }),
    Listing.countDocuments({ status: "pending" }),
    Listing.countDocuments(),
    Order.countDocuments(),
    Order.aggregate([{ $match: { paymentStatus: "paid" } }, { $group: { _id: null, total: { $sum: "$amount" } } }]),
    Listing.aggregate([
      { $group: { _id: { $dateToString: { format: "%Y-%m", date: "$createdAt" } }, count: { $sum: 1 } } },
      { $sort: { _id: 1 } }, { $limit: 12 },
    ]),
    Order.aggregate([
      { $group: { _id: monthBucket, count: { $sum: 1 } } },
      { $sort: { _id: 1 } }, { $limit: 12 },
    ]),
    Order.aggregate([
      { $match: { paymentStatus: "paid" } },
      { $group: { _id: monthBucket, revenue: { $sum: "$amount" } } },
      { $sort: { _id: 1 } }, { $limit: 12 },
    ]),
    Listing.aggregate([{ $group: { _id: "$status", count: { $sum: 1 } } }, { $sort: { count: -1 } }]),
    Listing.aggregate([
      { $group: { _id: "$categoryId", count: { $sum: 1 } } },
      { $lookup: { from: "categories", localField: "_id", foreignField: "_id", as: "category" } },
      { $unwind: { path: "$category", preserveNullAndEmptyArrays: true } },
      { $project: { _id: 0, categoryId: "$_id", name: "$category.name", count: 1 } },
      { $sort: { count: -1 } }, { $limit: 8 },
    ]),
    SellerApplication.aggregate([
      { $group: { _id: { month: { $dateToString: { format: "%Y-%m", date: "$reviewedAt" } }, status: "$status" }, count: { $sum: 1 } } },
      { $match: { "_id.month": { $ne: null } } },
      { $sort: { "_id.month": 1 } },
    ]),
  ]);

  success(res, {
    totals: {
      totalUsers,
      totalSellers,
      pendingSellerApplications: pendingSellers,
      pendingListings,
      totalListings,
      totalOrders,
      totalRevenue: revenueAgg[0]?.total ?? 0,
    },
    monthlyListings: monthlyListings.map((r: any) => ({ month: r._id, count: r.count })),
    monthlyOrders: monthlyOrders.map((r: any) => ({ month: r._id, count: r.count })),
    monthlyRevenue: monthlyRevenue.map((r: any) => ({ month: r._id, revenue: r.revenue })),
    listingStatusDistribution: statusDist.map((r: any) => ({ status: r._id, count: r.count })),
    popularCategories: categoryPopularity,
    sellerApprovalTrends: approvalTrends.map((r: any) => ({ month: r._id.month, status: r._id.status, count: r.count })),
  });
}));

/** Seller analytics — per-seller aggregations. */
router.get("/seller", requireAuth, requireApprovedSeller, asyncHandler(async (req, res) => {
  const sellerOid = new mongoose.Types.ObjectId(String(req.user!._id));
  const [byStatus, revenueByMonth, orderCounts, totals] = await Promise.all([
    Listing.aggregate([
      { $match: { sellerId: sellerOid } },
      { $group: { _id: "$status", count: { $sum: 1 } } },
    ]),
    Order.aggregate([
      { $match: { sellerId: sellerOid, paymentStatus: "paid" } },
      { $group: { _id: monthBucket, revenue: { $sum: "$amount" }, orders: { $sum: 1 } } },
      { $sort: { _id: 1 } }, { $limit: 12 },
    ]),
    Order.aggregate([
      { $match: { sellerId: sellerOid } },
      { $group: { _id: "$status", count: { $sum: 1 } } },
    ]),
    Order.aggregate([
      { $match: { sellerId: sellerOid, paymentStatus: "paid" } },
      { $group: { _id: null, revenue: { $sum: "$amount" }, orders: { $sum: 1 } } },
    ]),
  ]);
  const totalListings = await Listing.countDocuments({ sellerId: sellerOid });
  const pendingShipments = await Order.countDocuments({ sellerId: sellerOid, status: "confirmed", paymentStatus: "paid" });

  success(res, {
    totalListings,
    pendingShipments,
    totalRevenue: totals[0]?.revenue ?? 0,
    totalPaidOrders: totals[0]?.orders ?? 0,
    listingsByStatus: byStatus.map((r: any) => ({ status: r._id, count: r.count })),
    ordersByStatus: orderCounts.map((r: any) => ({ status: r._id, count: r.count })),
    revenueByMonth: revenueByMonth.map((r: any) => ({ month: r._id, revenue: r.revenue, orders: r.orders })),
  });
}));

export default router;
