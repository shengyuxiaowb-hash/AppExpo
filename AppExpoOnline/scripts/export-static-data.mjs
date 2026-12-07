import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import worker from "../worker.js";
import GAMES from "../games.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const KV_FILE = resolve(ROOT, "dev/kv-store.json");
const STATIC_DIR = resolve(ROOT, "static");
const COUNTRY_CODES = Object.keys(JSON.parse(await readFile(resolve(ROOT, "config.json"), "utf8")).countries);

async function loadKvStore() {
  const store = new Map();
  try {
    for (const [key, value] of JSON.parse(await readFile(KV_FILE, "utf8"))) store.set(key, value);
  } catch {}
  return store;
}

function createKv(store) {
  return {
    async get(key) { return store.get(key) ?? null; },
    async put(key, value) { store.set(key, value); },
    async delete(key) { store.delete(key); },
    async list(options = {}) {
      const names = [...store.keys()].filter((key) => !options.prefix || key.startsWith(options.prefix));
      return { keys: names.map((name) => ({ name })), list_complete: true };
    },
  };
}

async function request(workerEnv, path) {
  const response = await worker.fetch(new Request(`http://static-export${path}`), workerEnv, {});
  const body = await response.json();
  if (!response.ok) throw new Error(`${path}: ${JSON.stringify(body)}`);
  return body;
}

export async function exportStaticData() {
  const store = await loadKvStore();
  const workerEnv = { __kvMock: createKv(store) };
  const overview = await request(workerEnv, "/api/overview");
  const placements = {};
  for (const code of COUNTRY_CODES) placements[code] = await request(workerEnv, `/api/placements?country=${code}`);
  const historyPages = {};
  for (const game of GAMES) {
    historyPages[game.key] = await request(workerEnv, `/api/history-page?key=${encodeURIComponent(game.key)}`);
  }
  const payload = {
    schemaVersion: 1,
    publishedAt: overview.at || Date.now(),
    overview,
    placements,
    historyPages,
  };
  await mkdir(STATIC_DIR, { recursive: true });
  await writeFile(resolve(STATIC_DIR, "data.json"), JSON.stringify(payload));
  return payload;
}
