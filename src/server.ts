import { connectDb, disconnectDb } from "./config/db.js";
import { env } from "./config/env.js";
import { ensureIndexes } from "./models/index.js";
import { createApp } from "./app.js";

async function main() {
  await connectDb();
  await ensureIndexes();
  const app = createApp();
  const server = app.listen(env.port, () => {
    console.log(`[server] Bechedaw API listening on ${env.serverUrl} (port ${env.port}, ${env.nodeEnv})`);
  });

  const shutdown = async (signal: string) => {
    console.log(`[server] ${signal} received — shutting down`);
    server.close(async () => {
      await disconnectDb().catch(() => undefined);
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 10000).unref();
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("unhandledRejection", (reason) => console.error("[server] unhandledRejection", reason));
  process.on("uncaughtException", (e) => console.error("[server] uncaughtException", e));
}

main().catch((e) => {
  console.error("[server] failed to start", e);
  process.exit(1);
});
