import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { renderPage } from "../worker.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const STATIC_DIR = resolve(ROOT, "static");

export async function buildStaticSite() {
  const data = JSON.parse(await readFile(resolve(STATIC_DIR, "data.json"), "utf8"));
  const html = renderPage(data.overview, {
    staticMode: true,
    staticDataUrl: `/data.json?v=${encodeURIComponent(data.publishedAt)}`,
  });
  await writeFile(resolve(STATIC_DIR, "index.html"), html);
  return { publishedAt: data.publishedAt, bytes: Buffer.byteLength(html) };
}
