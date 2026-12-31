import type { NextFunction, Request, Response } from "express";
import type { ZodTypeAny } from "zod";

export function validate(schema: ZodTypeAny, source: "body" | "query" = "body") {
  return (req: Request, _res: Response, next: NextFunction) => {
    try {
      const parsed = schema.parse(source === "body" ? req.body : req.query);
      if (source === "body") req.body = parsed;
      else (req as any).validatedQuery = parsed;
      next();
    } catch (e) {
      next(e);
    }
  };
}

export function paginationParams(req: Request) {
  const q = (req as any).validatedQuery ?? req.query;
  const page = Math.max(1, Number(q.page ?? 1) || 1);
  const limit = Math.min(100, Math.max(1, Number(q.limit ?? 12) || 12));
  return { page, limit, skip: (page - 1) * limit };
}
