import { connectDb, disconnectDb } from "../src/config/db.js";
import { env } from "../src/config/env.js";
import { getAuth } from "../src/modules/auth/auth.js";
import { Category, Listing, Order, Review, SellerApplication, User } from "../src/models/index.js";

async function ensureAuthUser(email: string, password: string, name: string, extra: Record<string, unknown> = {}) {
  const auth = getAuth();
  try {
    const res = await auth.api.signUpEmail({ body: { email, password, name, ...extra } as any });
    console.log(`[seed] created auth user ${email}`);
    return (res as any)?.user ?? null;
  } catch (e: any) {
    // Already exists — find via sign-in is not possible without password check; log and continue.
    console.log(`[seed] auth user ${email} may already exist (${e?.message ?? e})`);
    return null;
  }
}

async function main() {
  await connectDb();
  const adminPassword = env.adminPassword || "Admin123!";
  if (!env.adminPassword) console.warn("[seed] ADMIN_PASSWORD not set — using dev default Admin123! (set it in .env for production)");

  // Admin (idempotent: never overwrites an existing admin password)
  await ensureAuthUser(env.adminEmail, adminPassword, env.adminName, { role: "admin" });
  await User.findOneAndUpdate(
    { email: env.adminEmail.toLowerCase() },
    { $set: { name: env.adminName, role: "admin", sellerStatus: "none", isBanned: false }, $setOnInsert: { wishlist: [] } },
    { upsert: true, new: true },
  );

  const categories = [
    { name: "Electronics", description: "Phones, laptops, cameras and gadgets", image: "https://images.unsplash.com/photo-1498049794561-7780e7231661?w=800&q=80" },
    { name: "Furniture", description: "Sofas, tables, beds and storage", image: "https://images.unsplash.com/photo-1555041469-a586c61ea9bc?w=800&q=80" },
    { name: "Vehicles", description: "Cars, motorbikes and bicycles", image: "https://images.unsplash.com/photo-1502877338535-766e1452684a?w=800&q=80" },
    { name: "Books", description: "Textbooks, novels and academic books", image: "https://images.unsplash.com/photo-1481627834876-b7833e8f5570?w=800&q=80" },
    { name: "Fashion", description: "Clothing, shoes and accessories", image: "https://images.unsplash.com/photo-1441986300917-64674bd600d8?w=800&q=80" },
    { name: "Home Appliances", description: "Fridges, TVs, washers and kitchen gear", image: "https://images.unsplash.com/photo-1556911220-bff31c812dba?w=800&q=80" },
  ];
  const catMap = new Map<string, string>();
  for (const c of categories) {
    const doc = await Category.findOneAndUpdate({ name: c.name }, { $set: c }, { upsert: true, new: true });
    catMap.set(c.name, String(doc._id));
  }

  // Demo seller (approved) for sample listings
  await ensureAuthUser("seller@bechedaw.com", "Seller123!", "Demo Seller", { role: "seller", businessName: "Dhaka Deals" });
  const seller = await User.findOneAndUpdate(
    { email: "seller@bechedaw.com" },
    { $set: { name: "Demo Seller", role: "seller", sellerStatus: "approved", businessName: "Dhaka Deals", businessDescription: "Trusted pre-owned electronics and furniture in Dhaka.", phone: "01700000000", address: "Mirpur, Dhaka" }, $setOnInsert: { wishlist: [] } },
    { upsert: true, new: true },
  );
  await SellerApplication.findOneAndUpdate(
    { userId: seller._id },
    { $set: { businessName: "Dhaka Deals", businessDescription: "Trusted pre-owned electronics and furniture in Dhaka.", status: "approved", reviewedBy: null, reviewedAt: new Date() } },
    { upsert: true },
  );

  // Demo buyer
  await ensureAuthUser("buyer@bechedaw.com", "Buyer123!", "Demo Buyer", { role: "user" });
  await User.findOneAndUpdate(
    { email: "buyer@bechedaw.com" },
    { $set: { name: "Demo Buyer", role: "user", sellerStatus: "none" }, $setOnInsert: { wishlist: [] } },
    { upsert: true },
  );

  const samples = [
    { title: "iPhone 13 (128GB) — Battery 89%", description: "Midnight colour iPhone 13 in excellent working condition. Face ID, True Tone all perfect. Selling because upgraded to a newer model. Box and cable included.", price: 42500, categoryId: catMap.get("Electronics"), condition: "like-new", location: "Dhaka", images: ["https://images.unsplash.com/photo-1632661674596-df8be070a5c5?w=900&q=80"], isFeatured: true, views: 320 },
    { title: "HP Laptop 15 — Ryzen 5, 16GB RAM, 512GB SSD", description: "Fast everyday laptop for office and study. Fresh Windows install, battery backup around 4 hours. Great for programming students.", price: 38000, categoryId: catMap.get("Electronics"), condition: "used", location: "Chattogram", images: ["https://images.unsplash.com/photo-1496181133206-80ce9b88a853?w=900&q=80"], isFeatured: true, views: 210 },
    { title: "3-Seater Fabric Sofa — Grey", description: "Comfortable 3-seater sofa, very lightly used in a non-smoking home. No stains or damage. Buyer arranges pickup from Uttara.", price: 18500, categoryId: catMap.get("Furniture"), condition: "like-new", location: "Dhaka", images: ["https://images.unsplash.com/photo-1555041469-a586c61ea9bc?w=900&q=80"], isFeatured: true, views: 140 },
    { title: "Honda CB150R Motorbike (2021)", description: "Well-maintained motorbike with full service history. Papers up to date (Dhaka metro registration). Test ride available in Sylhet.", price: 245000, categoryId: catMap.get("Vehicles"), condition: "used", location: "Sylhet", images: ["https://images.unsplash.com/photo-1558981403-c5f9899a28bc?w=900&q=80"], isFeatured: false, views: 410 },
    { title: "HSC Physics + Chemistry Book Set", description: "Complete HSC science book set (Bangla version). Highlighted a little, all chapters intact. Perfect for HSC 2026 candidates.", price: 1200, categoryId: catMap.get("Books"), condition: "used", location: "Rajshahi", images: ["https://images.unsplash.com/photo-1481627834876-b7833e8f5570?w=900&q=80"], isFeatured: false, views: 65 },
    { title: "Samsung 43\" 4K Smart TV", description: "Crystal UHD 4K TV with remote and wall mount. Panel perfect, no dead pixels. Selling due to moving abroad.", price: 32000, categoryId: catMap.get("Home Appliances"), condition: "like-new", location: "Dhaka", images: ["https://images.unsplash.com/photo-1593359677879-a4bb92f829d1?w=900&q=80"], isFeatured: true, views: 275 },
    { title: "Canon EOS M50 Mirrorless Camera", description: "Ideal vlogging/content camera with 15-45mm kit lens, extra battery and camera bag. Shutter count low.", price: 55000, categoryId: catMap.get("Electronics"), condition: "used", location: "Khulna", images: ["https://images.unsplash.com/photo-1516035069371-29a1b244cc32?w=900&q=80"], isFeatured: false, views: 180 },
    { title: "Samsung Double-Door Fridge 260L", description: "Frost-free fridge working perfectly, cooling strong. Minor outer scratches only. Pickup from Mirpur.", price: 28000, categoryId: catMap.get("Home Appliances"), condition: "refurbished", location: "Dhaka", images: ["https://images.unsplash.com/photo-1571175443880-49e1d25b2bc5?w=900&q=80"], isFeatured: false, views: 95 },
  ];

  for (const s of samples) {
    const exists = await Listing.findOne({ title: s.title });
    if (!exists) {
      await Listing.create({ ...s, sellerId: seller._id, status: "active" });
      console.log(`[seed] listing: ${s.title}`);
    }
  }

  // One delivered demo order + review so testimonials/analytics have real data.
  const buyer = await User.findOne({ email: "buyer@bechedaw.com" });
  const firstListing = await Listing.findOne({ sellerId: seller._id }).sort({ createdAt: 1 });
  if (buyer && firstListing) {
    let demoOrder = await Order.findOne({ buyerId: buyer._id, listingId: firstListing._id });
    if (!demoOrder) {
      demoOrder = await Order.create({
        buyerId: buyer._id,
        sellerId: seller._id,
        listingId: firstListing._id,
        amount: firstListing.price,
        status: "delivered",
        paymentStatus: "paid",
        shippingAddress: { fullName: "Demo Buyer", phone: "01700000001", address: "Road 5, Dhanmondi", city: "Dhaka" },
      });
      console.log("[seed] demo delivered order created");
    }
    const demoReview = await Review.findOne({ orderId: demoOrder._id });
    if (!demoReview) {
      await Review.create({
        orderId: demoOrder._id,
        reviewerId: buyer._id,
        sellerId: seller._id,
        listingId: firstListing._id,
        rating: 5,
        comment: "Product was exactly as described and delivery was quick. Recommended seller!",
      });
      console.log("[seed] demo review created");
    }
  }

  console.log("[seed] done.");
  console.log(`Admin:    ${env.adminEmail} / ${adminPassword}`);
  console.log("Seller:   seller@bechedaw.com / Seller123!");
  console.log("Buyer:    buyer@bechedaw.com / Buyer123!");
  await disconnectDb();
  process.exit(0);
}

main().catch(async (e) => {
  console.error("[seed] failed", e);
  await disconnectDb().catch(() => undefined);
  process.exit(1);
});
