import mongoose from "mongoose";
import { MongoClient } from "mongodb";
import { env } from "./env.js";

let mongoClient: MongoClient | null = null;
let memoryMongo: { stop: () => Promise<unknown> } | null = null;

export async function resolveMongoUri(): Promise<string> {
  if (env.mongodbUri) return env.mongodbUri;
  if (env.isProd) throw new Error("MONGODB_URI is required in production");
  // Dev fallback: spin up an in-memory MongoDB so the app runs without Atlas.
  // A persistent dbPath lets `npm run seed` and the server share the same local data.
  const { MongoMemoryServer } = await import("mongodb-memory-server");
  const path = await import("node:path");
  const fs = await import("node:fs");
  const dbPath = path.join(process.cwd(), ".local-mongo");
  fs.mkdirSync(dbPath, { recursive: true });
  const mongod = await MongoMemoryServer.create({
    instance: { dbPath, port: 27018 },
  });
  memoryMongo = mongod;
  const uri = mongod.getUri("bechedaw");
  console.warn(`[dev] MONGODB_URI not set — using in-memory MongoDB: ${uri}`);
  return uri;
}

export async function connectDb() {
  const uri = await resolveMongoUri();
  mongoClient = new MongoClient(uri);
  await mongoClient.connect();
  await mongoose.connect(uri);
  console.log("[db] MongoDB connected (mongoose + driver)");
  return { uri, client: mongoClient };
}

export function getMongoClient(): MongoClient {
  if (!mongoClient) throw new Error("MongoDB client not initialised. Call connectDb() first.");
  return mongoClient;
}

export async function disconnectDb() {
  await mongoose.disconnect().catch(() => undefined);
  await mongoClient?.close().catch(() => undefined);
  await memoryMongo?.stop().catch(() => undefined);
}
