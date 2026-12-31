export class AppError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

export function success(res: any, data: unknown, message = "OK", status = 200) {
  return res.status(status).json({ success: true, message, data });
}

export function paginated(res: any, results: unknown[], total: number, page: number, limit: number, message = "OK") {
  return res.status(200).json({
    success: true,
    message,
    data: { results, total, page, limit, totalPages: Math.max(1, Math.ceil(total / limit)) },
  });
}
