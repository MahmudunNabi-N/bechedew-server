import type { NextFunction, Request, Response } from "express";
import { ZodError } from "zod";
import { AppError } from "../utils/errors.js";

export function notFound(_req: Request, res: Response) {
  res.status(404).json({ success: false, message: "Route not found" });
}

// eslint-disable-next-line @typescript-eslint/no-unused-vars
export function errorHandler(err: unknown, _req: Request, res: Response, _next: NextFunction) {
  if (err instanceof ZodError) {
    return res.status(400).json({
      success: false,
      message: "Validation failed",
      errors: err.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
    });
  }
  if (err instanceof AppError) {
    return res.status(err.status).json({ success: false, message: err.message });
  }
  const anyErr = err as any;
  if (anyErr?.code === 11000) {
    return res.status(409).json({ success: false, message: "Duplicate record — it already exists" });
  }
  if (anyErr?.name === "CastError") {
    return res.status(400).json({ success: false, message: `Invalid ${anyErr.path ?? "id"}` });
  }
  console.error("[error]", err);
  return res.status(500).json({ success: false, message: "Internal server error" });
}

type AsyncFn = (req: Request, res: Response, next: NextFunction) => Promise<unknown>;
export const asyncHandler =
  (fn: AsyncFn) =>
  (req: Request, res: Response, next: NextFunction) =>
    Promise.resolve(fn(req, res, next)).catch(next);
