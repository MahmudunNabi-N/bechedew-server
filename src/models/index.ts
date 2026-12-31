import mongoose, { Schema, type InferSchemaType } from "mongoose";

/* ---------------- Users ---------------- */
const userSchema = new Schema(
  {
    authId: { type: String, unique: true, sparse: true, index: true },
    name: { type: String, required: true, trim: true, maxlength: 100 },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true, index: true },
    profileImage: { type: String, default: "" },
    phone: { type: String, default: "", maxlength: 30 },
    address: { type: String, default: "", maxlength: 400 },
    role: { type: String, enum: ["admin", "user", "seller"], default: "user", index: true },
    sellerStatus: { type: String, enum: ["none", "pending", "approved", "rejected"], default: "none", index: true },
    businessName: { type: String, default: "" },
    businessDescription: { type: String, default: "" },
    isBanned: { type: Boolean, default: false, index: true },
    wishlist: [{ type: Schema.Types.ObjectId, ref: "Listing" }],
  },
  { timestamps: true, collection: "users" },
);
export type UserDoc = InferSchemaType<typeof userSchema>;
export const User: any = mongoose.models.User ?? mongoose.model("User", userSchema);

/* ---------------- Categories ---------------- */
const categorySchema = new Schema(
  {
    name: { type: String, required: true, trim: true, unique: true },
    description: { type: String, default: "" },
    image: { type: String, default: "" },
    isActive: { type: Boolean, default: true, index: true },
  },
  { timestamps: true, collection: "categories" },
);
export type CategoryDoc = InferSchemaType<typeof categorySchema>;
export const Category: any = mongoose.models.Category ?? mongoose.model("Category", categorySchema);

/* ---------------- Listings ---------------- */
const CONDITIONS = ["new", "like-new", "used", "refurbished"] as const;
const LISTING_STATUSES = ["pending", "approved", "rejected", "sold", "active"] as const;

const listingSchema = new Schema(
  {
    title: { type: String, required: true, trim: true, maxlength: 160 },
    description: { type: String, required: true, maxlength: 4000 },
    images: { type: [String], default: [] },
    price: { type: Number, required: true, min: 0 },
    categoryId: { type: Schema.Types.ObjectId, ref: "Category", required: true, index: true },
    condition: { type: String, enum: CONDITIONS, default: "used", index: true },
    location: { type: String, required: true, trim: true, index: true },
    sellerId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    status: { type: String, enum: LISTING_STATUSES, default: "pending", index: true },
    isFeatured: { type: Boolean, default: false, index: true },
    views: { type: Number, default: 0 },
    rejectionReason: { type: String, default: "" },
  },
  { timestamps: true, collection: "listings" },
);
listingSchema.index({ title: "text", description: "text" });
listingSchema.index({ status: 1, isFeatured: 1, createdAt: -1 });
export type ListingDoc = InferSchemaType<typeof listingSchema>;
export const Listing: any = mongoose.models.Listing ?? mongoose.model("Listing", listingSchema);

/* ---------------- Orders ---------------- */
const orderSchema = new Schema(
  {
    buyerId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    sellerId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    listingId: { type: Schema.Types.ObjectId, ref: "Listing", required: true, index: true },
    amount: { type: Number, required: true, min: 0 },
    status: {
      type: String,
      enum: ["pending", "confirmed", "shipped", "delivered", "cancelled", "refunded"],
      default: "pending",
      index: true,
    },
    paymentStatus: { type: String, enum: ["unpaid", "paid", "failed", "refunded"], default: "unpaid", index: true },
    shippingAddress: {
      fullName: { type: String, default: "" },
      phone: { type: String, default: "" },
      address: { type: String, default: "" },
      city: { type: String, default: "" },
      notes: { type: String, default: "" },
    },
    refundRequested: { type: Boolean, default: false },
  },
  { timestamps: true, collection: "orders" },
);
export type OrderDoc = InferSchemaType<typeof orderSchema>;
export const Order: any = mongoose.models.Order ?? mongoose.model("Order", orderSchema);

/* ---------------- Payments ---------------- */
const paymentSchema = new Schema(
  {
    orderId: { type: Schema.Types.ObjectId, ref: "Order", required: true, index: true },
    transactionId: { type: String, required: true, unique: true, index: true },
    amount: { type: Number, required: true, min: 0 },
    method: { type: String, default: "stripe" },
    stripeSessionId: { type: String, default: "", index: true },
    stripePaymentIntentId: { type: String, default: "", index: true },
    status: { type: String, enum: ["pending", "paid", "failed", "refunded"], default: "pending", index: true },
    gatewayResponse: { type: Schema.Types.Mixed, default: {} },
  },
  { timestamps: true, collection: "payments" },
);
export type PaymentDoc = InferSchemaType<typeof paymentSchema>;
export const Payment: any = mongoose.models.Payment ?? mongoose.model("Payment", paymentSchema);

/* ---------------- Reviews ---------------- */
const reviewSchema = new Schema(
  {
    orderId: { type: Schema.Types.ObjectId, ref: "Order", required: true, unique: true },
    reviewerId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    sellerId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    listingId: { type: Schema.Types.ObjectId, ref: "Listing", required: true },
    rating: { type: Number, required: true, min: 1, max: 5 },
    comment: { type: String, default: "", maxlength: 1000 },
  },
  { timestamps: true, collection: "reviews" },
);
export type ReviewDoc = InferSchemaType<typeof reviewSchema>;
export const Review: any = mongoose.models.Review ?? mongoose.model("Review", reviewSchema);

/* ---------------- Seller applications ---------------- */
const applicationSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    businessName: { type: String, required: true },
    businessDescription: { type: String, default: "" },
    nidOrDocument: { type: String, default: "" },
    phone: { type: String, default: "" },
    status: { type: String, enum: ["pending", "approved", "rejected"], default: "pending", index: true },
    reviewedBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
    reviewedAt: { type: Date, default: null },
    rejectionReason: { type: String, default: "" },
  },
  { timestamps: true, collection: "sellerApplications" },
);
export type ApplicationDoc = InferSchemaType<typeof applicationSchema>;
export const SellerApplication: any =
  mongoose.models.SellerApplication ?? mongoose.model("SellerApplication", applicationSchema);

/* ---------------- Notifications ---------------- */
const notificationSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    type: { type: String, required: true, index: true },
    title: { type: String, required: true },
    message: { type: String, required: true },
    read: { type: Boolean, default: false, index: true },
    metadata: { type: Schema.Types.Mixed, default: {} },
  },
  { timestamps: true, collection: "notifications" },
);
notificationSchema.index({ userId: 1, read: 1, createdAt: -1 });
export type NotificationDoc = InferSchemaType<typeof notificationSchema>;
export const Notification: any =
  mongoose.models.Notification ?? mongoose.model("Notification", notificationSchema);

export async function ensureIndexes() {
  await Promise.all([
    User.init(), Category.init(), Listing.init(), Order.init(),
    Payment.init(), Review.init(), SellerApplication.init(), Notification.init(),
  ]);
}
