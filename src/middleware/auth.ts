import type { NextFunction, Request, Response } from "express";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { env } from "../config/env.js";
import { getAuth } from "../modules/auth/auth.js";
import { User, type UserDoc } from "../models/index.js";
import { AppError } from "../utils/errors.js";
import type { Role } from "../types/index.js";

let jwks: ReturnType<typeof createRemoteJWKSet> | null = null;
function getJwks() {
  if (!jwks) {
    // Better Auth's JWT plugin publishes JWKS at {baseURL}/api/auth/jwks by default.
    const url = new URL("/api/auth/jwks", env.serverUrl);
    jwks = createRemoteJWKSet(url);
  }
  return jwks;
}

async function loadAppUser(authId?: string, email?: string): Promise<UserDoc | null> {
  if (authId) {
    const byId = await User.findOne({ authId });
    if (byId) return byId.toObject() as UserDoc;
  }
  if (email) {
    const byEmail = await User.findOne({ email: email.toLowerCase() });
    return byEmail ? (byEmail.toObject() as UserDoc) : null;
  }
  return null;
}

/** Verify a Better Auth JWT (signature via JWKS) or fall back to the session cookie. */
export async function requireAuth(req: Request, _res: Response, next: NextFunction) {
  try {
    const header = req.headers.authorization;
    if (header?.startsWith("Bearer ")) {
      const token = header.slice(7);
      const { payload } = await jwtVerify(token, getJwks(), {
        issuer: env.betterAuthUrl,
        audience: env.betterAuthUrl,
      }).catch(async () => {
        // Some Better Auth versions omit iss/aud — retry signature-only verification.
        return jwtVerify(token, getJwks());
      });
      const authId = typeof payload.sub === "string" ? payload.sub : undefined;
      const email = typeof (payload as any).email === "string" ? (payload as any).email : undefined;
      req.authUserId = authId;
      req.authEmail = email;
      const appUser = await loadAppUser(authId, email);
      if (!appUser) throw new AppError("User profile not found. Please register again.", 401);
      req.user = appUser as unknown as typeof req.user;
      if (appUser.isBanned && req.method !== "GET") throw new AppError("Your account has been banned.", 403);
      return next();
    }

    // Session-cookie fallback (same server, browser credentials)
    const session = await getAuth().api.getSession({ headers: req.headers }).catch(() => null);
    if (!session?.user) throw new AppError("Authentication required", 401);
    req.authUserId = session.user.id;
    req.authEmail = session.user.email;
    const appUser = await loadAppUser(session.user.id, session.user.email);
    if (!appUser) throw new AppError("User profile not found. Please register again.", 401);
    req.user = appUser as unknown as typeof req.user;
    if (appUser.isBanned && req.method !== "GET") throw new AppError("Your account has been banned.", 403);
    return next();
  } catch (e) {
    if (e instanceof AppError) return next(e);
    return next(new AppError("Invalid or expired token", 401));
  }
}

/** Optional auth: attaches user when a valid token/session is present, never rejects. */
export async function optionalAuth(req: Request, _res: Response, next: NextFunction) {
  try {
    await requireAuth(req, _res, () => undefined);
  } catch {
    /* ignore */
  }
  next();
}

export function requireRole(...roles: Role[]) {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!req.user) return next(new AppError("Authentication required", 401));
    if (!roles.includes(req.user.role)) return next(new AppError("You do not have permission to perform this action", 403));
    return next();
  };
}

/** Approved sellers only (role=seller && sellerStatus=approved) or admin. */
export function requireApprovedSeller(req: Request, _res: Response, next: NextFunction) {
  if (!req.user) return next(new AppError("Authentication required", 401));
  if (req.user.role === "admin") return next();
  if (req.user.role === "seller" && req.user.sellerStatus === "approved") return next();
  return next(new AppError("Only approved sellers can perform this action", 403));
}
