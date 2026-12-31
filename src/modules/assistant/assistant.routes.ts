import { Router } from "express";
import { z } from "zod";
import { Category, Listing } from "../../models/index.js";
import { asyncHandler } from "../../middleware/errorHandler.js";
import { validate } from "../../middleware/validate.js";
import { AppError, success } from "../../utils/errors.js";
import { env } from "../../config/env.js";

const router = Router();

const chatSchema = z.object({
  message: z.string().min(1).max(1000),
  history: z
    .array(z.object({ role: z.enum(["user", "assistant"]), content: z.string().max(4000) }))
    .max(20)
    .optional()
    .default([]),
});

const CONDITIONS_WORDS: Record<string, string> = {
  new: "new", brand: "new", sealed: "new",
  "like new": "like-new", likenew: "like-new", "like-new": "like-new",
  used: "used", secondhand: "used", "second hand": "used", preowned: "used", "pre-owned": "used",
  refurbished: "refurbished",
};

function extractBudget(text: string): number | undefined {
  const m = text.match(/(\d{1,3}(?:,\d{3})+|\d+)\s*(k|thousand)?\b/i);
  if (!m) return undefined;
  let n = Number(m[1].replace(/,/g, ""));
  if (m[2]) n *= 1000;
  if (n < 100) return undefined; // ignore stray small numbers
  return n;
}

const CITY_HINTS = ["dhaka", "chattogram", "chittagong", "sylhet", "khulna", "rajshahi", "barishal", "rangpur", "mymensingh", "comilla", "narayanganj", "gazipur", "bogra", "coxs"];

function extractLocation(text: string): string | undefined {
  const lower = ` ${text.toLowerCase()} `;
  for (const city of CITY_HINTS) {
    if (lower.includes(city) || lower.includes(`in ${city}`)) return city;
  }
  const m = text.match(/\bin\s+([A-Z][a-zA-Z ]{2,30}?)(?:\bunder\b|\bbelow\b|\.|$)/);
  if (m) return m[1].trim();
  return undefined;
}

function extractCondition(text: string): string | undefined {
  const lower = text.toLowerCase();
  for (const [word, cond] of Object.entries(CONDITIONS_WORDS)) {
    if (lower.includes(word)) return cond;
  }
  return undefined;
}

function extractKeywords(text: string, categories: string[]): string {
  let cleaned = text
    .toLowerCase()
    .replace(/\b(find|search|looking for|show me|i want|want|buy|need|please|under|below|within|budget|max|in|from|bdt|taka|tk|used|new|like new|refurbished|second hand|pre-owned|preowned|condition|a|an|the|me|some|any)\b/g, " ")
    .replace(/[\d,]+(k|thousand)?/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  for (const c of categories) cleaned = cleaned.replace(c.toLowerCase(), " ").trim();
  return cleaned;
}

export async function searchListingsForAssistant(message: string) {
  const categories = await Category.find({ isActive: true }).select("name _id").lean();
  const keywords = extractKeywords(message, categories.map((c: any) => String(c.name)));
  const budget = extractBudget(message);
  const location = extractLocation(message);
  const condition = extractCondition(message);

  const filter: Record<string, unknown> = { status: { $in: ["approved", "active"] } };
  if (keywords) {
    const words = keywords.split(/\s+/).filter((w) => w.length > 2);
    if (words.length)
      filter.$or = words.map((w) => ({ $or: [{ title: { $regex: w, $options: "i" } }, { description: { $regex: w, $options: "i" } }] }));
    // simpler fallback if composed regex too strict is handled by OR above
  }
  if (budget) filter.price = { $lte: budget };
  if (condition) filter.condition = condition;
  if (location) filter.location = { $regex: location, $options: "i" };

  let results = await Listing.find(filter)
    .populate("categoryId", "name")
    .sort({ isFeatured: -1, views: -1, createdAt: -1 })
    .limit(6)
    .lean();

  // Relax filters progressively if nothing matched (still real DB data only).
  if (results.length === 0 && keywords) {
    const relaxed = { status: { $in: ["approved", "active"] }, title: { $regex: keywords.split(/\s+/)[0], $options: "i" } } as Record<string, unknown>;
    if (budget) relaxed.price = { $lte: budget };
    results = await Listing.find(relaxed).populate("categoryId", "name").sort({ views: -1 }).limit(6).lean();
  }
  return { results, budget, location, condition, keywords, categories };
}

function publicListingView(l: any) {
  return {
    id: String(l._id),
    title: l.title,
    price: l.price,
    condition: l.condition,
    location: l.location,
    category: l.categoryId?.name ?? "General",
    image: l.images?.[0] ?? "",
    description: String(l.description ?? "").slice(0, 160),
  };
}

function templateReply(message: string, found: Awaited<ReturnType<typeof searchListingsForAssistant>>) {
  const lower = message.toLowerCase();
  const items = found.results.map(publicListingView);
  if (items.length) {
    const lines = items.map((i: any, idx: number) => `${idx + 1}. ${i.title} — ৳${i.price.toLocaleString("en-IN")} (${i.condition}) in ${i.location}`).join("\n");
    return {
      reply: `I found ${items.length} matching listing${items.length > 1 ? "s" : ""} on Bechedaw.com:\n${lines}\n\nTap a result below to view details, check the seller, and pay securely via Stripe Checkout. Prices shown are the live marketplace prices.`,
      listings: items,
    };
  }
  if (/(sell|selling|list)/.test(lower))
    return { reply: "To sell on Bechedaw.com: create an account, apply from the \"Become a Seller\" page, wait for admin approval, then open Seller Dashboard → Listings → Create. New listings are moderated before they go live.", listings: [] };
  if (/(pay|payment|stripe|card)/.test(lower))
    return { reply: "Payments are processed securely through Stripe Checkout (card payments). Your order is only confirmed after Stripe's webhook is verified on our server, and the payment is recorded in your order history.", listings: [] };
  if (/(review|rating)/.test(lower))
    return { reply: "You can review a seller once your order is marked delivered. Go to Dashboard → My Orders → open the order → leave a rating. One review per order.", listings: [] };
  if (/(deliver|ship|shipping)/.test(lower))
    return { reply: "Sellers ship after payment is confirmed. You can track the status in Dashboard → My Orders and mark the order delivered when it arrives.", listings: [] };
  return {
    reply: "I couldn't find exact matches for that in the live marketplace right now. Try browsing categories (Electronics, Furniture, Vehicles, Books, Fashion, Home Appliances) or tell me a product, budget in BDT, condition, and city — e.g. \"Find a used iPhone under 30000 BDT in Dhaka\".",
    listings: [],
  };
}

async function geminiReply(message: string, history: { role: string; content: string }[], listings: ReturnType<typeof publicListingView>[]) {
  if (!env.geminiApiKey) return null;
  const { GoogleGenAI } = await import("@google/genai");
  const ai = new GoogleGenAI({ apiKey: env.geminiApiKey });
  const system = [
    "You are the Bechedaw.com shopping assistant for a Bangladeshi pre-owned marketplace.",
    "STRICT RULES: Only mention listings/products/prices that appear in the LIVE LISTINGS JSON below. Never invent listings, prices, sellers, or availability. If no live listings are relevant, say so clearly and suggest categories or asking with a budget/city.",
    "Explain product conditions briefly when helpful: new = brand new; like-new = barely used; used = normal wear; refurbished = restored/tested.",
    "Help with buying, selling, Stripe Checkout payments, delivery and reviews using Bechedaw flows. Keep answers concise, friendly, in BDT (৳).",
    `LIVE LISTINGS (only source of product truth): ${JSON.stringify(listings)}`,
  ].join("\n");
  const contents = [
    ...history.slice(-10).map((h) => ({ role: h.role === "assistant" ? "model" : "user", parts: [{ text: h.content }] })),
    { role: "user", parts: [{ text: message }] },
  ];
  const response = await ai.models.generateContent({
    model: env.geminiModel,
    contents,
    config: { systemInstruction: system, temperature: 0.4 },
  });
  return response.text ?? null;
}

router.post("/chat", validate(chatSchema), asyncHandler(async (req, res) => {
  const { message, history } = req.body;
  const found = await searchListingsForAssistant(message);
  const listings = found.results.map(publicListingView);

  let reply: string | null = null;
  try {
    reply = await geminiReply(message, history, listings);
  } catch (e) {
    console.warn("[assistant] Gemini unavailable, using grounded fallback:", (e as Error).message);
    reply = null;
  }
  if (!reply) {
    const t = templateReply(message, found);
    reply = t.reply;
  }
  success(res, {
    reply,
    listings,
    categories: found.categories.map((c: any) => ({ id: String(c._id), name: c.name })),
    aiAvailable: Boolean(env.geminiApiKey),
  });
}));

router.get("/health", asyncHandler(async (_req, res) => {
  success(res, { geminiConfigured: Boolean(env.geminiApiKey), model: env.geminiModel });
}));

export default router;
