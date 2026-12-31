import { Notification } from "../models/index.js";

export async function notify(
  userId: string | undefined | null,
  type: string,
  title: string,
  message: string,
  metadata: Record<string, unknown> = {},
) {
  if (!userId) return;
  await Notification.create({ userId, type, title, message, metadata }).catch((e: unknown) =>
    console.error("[notify] failed", e),
  );
}
