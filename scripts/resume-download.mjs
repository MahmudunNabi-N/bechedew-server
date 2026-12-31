import { createWriteStream, existsSync, statSync, renameSync } from "node:fs";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import os from "node:os";
import path from "node:path";

const URL_ZIP = "https://fastdl.mongodb.org/windows/mongodb-windows-x86_64-7.0.24.zip";
const dir = path.join(os.homedir(), ".cache", "mongodb-binaries");
const partial = path.join(dir, "mongodb-windows-x86_64-7.0.24.zip.downloading");
const finalZip = path.join(dir, "mongodb-windows-x86_64-7.0.24.zip");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

if (existsSync(finalZip)) {
  console.log("zip already complete:", finalZip);
  process.exit(0);
}

let total = 0;
for (let attempt = 1; attempt <= 20; attempt++) {
  try {
    const start = existsSync(partial) ? statSync(partial).size : 0;
    if (attempt === 1 || total === 0) {
      const head = await fetch(URL_ZIP, { method: "HEAD", redirect: "follow" });
      total = Number(head.headers.get("content-length") ?? 0);
      console.log("total bytes:", total, "resuming from:", start);
    }
    if (total > 0 && start >= total) break;
    const res = await fetch(URL_ZIP, {
      headers: start > 0 ? { Range: `bytes=${start}-` } : {},
      redirect: "follow",
    });
    if (!res.ok && res.status !== 206) throw new Error(`status ${res.status}`);
    const append = res.status === 206 && start > 0;
    const ws = createWriteStream(partial, { flags: append ? "a" : "w" });
    await pipeline(Readable.fromWeb(res.body), ws);
    const size = statSync(partial).size;
    console.log(`attempt ${attempt}: bytes now ${size}/${total}`);
    if (total > 0 && size >= total) break;
  } catch (e) {
    const size = existsSync(partial) ? statSync(partial).size : 0;
    console.log(`attempt ${attempt} failed (${e?.cause?.code ?? e?.message}); have ${size} bytes, retrying…`);
    await sleep(5000);
  }
}

const size = existsSync(partial) ? statSync(partial).size : 0;
console.log("final bytes:", size, "expected:", total);
if (total > 0 && size !== total) {
  console.error("incomplete — partial kept for resume");
  process.exit(2);
}
renameSync(partial, finalZip);
console.log("complete:", finalZip);
