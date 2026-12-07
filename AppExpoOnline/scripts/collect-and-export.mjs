import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import worker from "../worker.js";
import { exportStaticData } from "./export-static-data.mjs";
import { buildStaticSite } from "./build-static-site.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const KV_FILE = resolve(ROOT, "dev/kv-store.json");
const store = new Map();
try {
  for (const [key, value] of JSON.parse(await readFile(KV_FILE, "utf8"))) store.set(key, value);
} catch {}

async function persist() {
  await mkdir(dirname(KV_FILE), { recursive: true });
  await writeFile(KV_FILE, JSON.stringify([...store.entries()]));
}

const kv = {
  async get(key) { return store.get(key) ?? null; },
  async put(key, value) { store.set(key, value); await persist(); },
  async delete(key) { store.delete(key); await persist(); },
  async list(options = {}) {
    const names = [...store.keys()].filter((key) => !options.prefix || key.startsWith(options.prefix));
    return { keys: names.map((name) => ({ name })), list_complete: true };
  },
};

const summary = [];
await worker.scheduled({ cron: "static-collector" }, { __kvMock: kv }, { waitUntil() {} });
const data = await exportStaticData();
const page = await buildStaticSite();
for (const [code, value] of Object.entries(data.placements)) {
  summary.push({ country: code, count: value.items?.length || 0 });
}
console.log(JSON.stringify({ publishedAt: data.publishedAt, hitGames: data.overview.games?.filter((game) => game.total > 0).length || 0, pageBytes: page.bytes, countries: summary }, null, 2));
