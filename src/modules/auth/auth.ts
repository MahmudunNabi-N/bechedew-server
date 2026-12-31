import { betterAuth } from "better-auth";
import { mongodbAdapter } from "better-auth/adapters/mongodb";
import { jwt } from "better-auth/plugins";
import { getMongoClient } from "../../config/db.js";
import { env } from "../../config/env.js";
import { User } from "../../models/index.js";

let authInstance: ReturnType<typeof createAuth> | null = null;

function createAuth() {
  const client = getMongoClient();
  const db = client.db();
  return betterAuth({
    appName: "Bechedaw.com",
    secret: env.betterAuthSecret,
    baseURL: env.betterAuthUrl,
    database: mongodbAdapter(db),
    emailAndPassword: {
      enabled: true,
      minPasswordLength: 6,
      maxPasswordLength: 128,
      requireEmailVerification: false,
    },
    // Google OAuth is only enabled when real credentials are provided.
    ...(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET
      ? {
          socialProviders: {
            google: {
              clientId: process.env.GOOGLE_CLIENT_ID,
              clientSecret: process.env.GOOGLE_CLIENT_SECRET,
            },
          },
        }
      : {}),
    session: {
      expiresIn: 60 * 60 * 24 * 7,
      updateAge: 60 * 60 * 24,
      cookieCache: { enabled: true, maxAge: 5 * 60 },
    },
    trustedOrigins: [env.clientUrl, env.serverUrl],
    // Production: the Vercel frontend and Render API are on different sites,
    // so session cookies must be SameSite=None; Secure to be sent by browsers.
    ...(env.isProd
      ? { advanced: { defaultCookieAttributes: { sameSite: "none" as const, secure: true } } }
      : {}),
    user: {
      additionalFields: {
        role: { type: "string", required: false, defaultValue: "user", input: true },
        phone: { type: "string", required: false, input: true },
        businessName: { type: "string", required: false, input: true },
        businessDescription: { type: "string", required: false, input: true },
      },
    },
    databaseHooks: {
      user: {
        create: {
          after: async (user) => {
            // Mirror the auth identity into the app `users` collection.
            const role = (user as any).role === "seller" ? "seller" : (user as any).role === "admin" ? "admin" : "user";
            await User.findOneAndUpdate(
              { email: user.email.toLowerCase() },
              {
                $setOnInsert: {
                  authId: user.id,
                  name: user.name,
                  email: user.email.toLowerCase(),
                  profileImage: (user as any).image ?? "",
                  phone: (user as any).phone ?? "",
                  businessName: (user as any).businessName ?? "",
                  businessDescription: (user as any).businessDescription ?? "",
                  role,
                  sellerStatus: role === "seller" ? "pending" : "none",
                  isBanned: false,
                  wishlist: [],
                },
              },
              { upsert: true, setDefaultsOnInsert: true },
            ).catch((e: unknown) => console.error("[auth] profile mirror failed", e));
          },
        },
      },
    },
    plugins: [jwt()],
  });
}

export function getAuth() {
  if (!authInstance) authInstance = createAuth();
  return authInstance;
}
