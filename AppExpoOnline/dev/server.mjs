// 本地预览：用 Node 把 worker.js 跑起来（仅开发预览用，部署走 XD Sites Worker）
// 注入模拟 KV，验证历史/去重/变化对比逻辑
import http from "node:http";
import worker from "../worker.js";

const port = Number(process.env.PORT || 8787);
const collectKey = process.env.APPEXPO_COLLECT_KEY || "appexpo-local-test-key";

// ---- 模拟 KV：造两周的快照数据 ----
import { readFileSync as _rf, writeFileSync as _wf, existsSync as _ex, mkdirSync as _mk } from "node:fs";
const KV_FILE = new URL("./kv-store.json", import.meta.url).pathname;
const kvStore = new Map();
try { if (_ex(KV_FILE)) for (const [k, v] of JSON.parse(_rf(KV_FILE, "utf8"))) kvStore.set(k, v); } catch {}
function persistKV() {
  try { _mk(new URL("./", import.meta.url).pathname, { recursive: true }); _wf(KV_FILE, JSON.stringify([...kvStore.entries()])); } catch {}
}
function snapKey(country, date) { return `snap:${country}:${date}`; }
function dayOffset(offset) {
  const d = new Date(Date.now() + offset * 86400000 + 8 * 3600000);
  return d.toISOString().slice(0, 10);
}
function weekOf(date) {
  const d = new Date(date + "T00:00:00Z");
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  return `${d.getUTCFullYear()}-W${String(Math.ceil(((d - yearStart) / 86400000 + 1) / 7)).padStart(2, "0")}`;
}
function item(page, sectionTitle, id, whitelisted, whitelistName, position = 1) {
  return {
    page, mediaMode: sectionTitle.includes("轮播") ? "carousel" : "icon",
    sectionTitle, title: sectionTitle, subtitle: "模拟副标题", id,
    appTitle: "模拟应用", appIcon: "", image: "",
    position, modulePosition: 1, whitelisted, whitelistName,
  };
}
// 上周（-8 天）：CN 有 心动小镇 + 出发吧麦芬；SG 有 心动小镇
// 本周（-1 天）：CN 有 心动小镇（持续）+ 韵律源点（新增）；SG 没采集；TW 新增 香肠派对
// 模拟快照已禁用：启动时空 KV，触发 worker 自动灌入 history_seed.js
const mockKV = {
  async get(key, opts) { return kvStore.get(key) ?? null; },
  async put(key, value) { kvStore.set(key, value); persistKV(); },
  async delete(key) { kvStore.delete(key); persistKV(); },
  async list(opts = {}) {
    const names = [...kvStore.keys()].filter((k) => !opts.prefix || k.startsWith(opts.prefix));
    return { keys: names.map((name) => ({ name })), list_complete: true };
  },
};
const workerEnv = { __kvMock: mockKV, APPEXPO_COLLECT_KEY: collectKey };

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${port}`);
  try {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const reqBody = chunks.length ? Buffer.concat(chunks) : undefined;
    const pending = [];
    const ctx = { waitUntil(promise) { pending.push(Promise.resolve(promise).catch(() => {})); } };
    const requestHeaders = new Headers(req.headers);
    if (!requestHeaders.has("content-type")) requestHeaders.set("content-type", "application/json");
    const response = await worker.fetch(new Request(url, { method: req.method || "GET", body: reqBody, headers: requestHeaders }), workerEnv, ctx);
    const body = await response.arrayBuffer();
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(Buffer.from(body));
    await Promise.all(pending);
  } catch (error) {
    res.writeHead(500, { "content-type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ error: String(error?.stack || error) }));
  }
});

const scheduleIntervalMs = Number(process.env.APPEXPO_ONLINE_SCHEDULE_MS || 60 * 60 * 1000);

server.listen(port, () => {
  console.log(`AppExpo Online preview: http://localhost:${port}`);
  console.log(`Local hourly scheduler: every ${scheduleIntervalMs} ms`);
});

const scheduleTimer = setInterval(async () => {
  const pending = [];
  const ctx = { waitUntil(promise) { pending.push(Promise.resolve(promise).catch(() => {})); } };
  try {
    await worker.scheduled({ cron: "local-hourly" }, workerEnv, ctx);
    await Promise.all(pending);
  } catch (error) {
    console.error("Local scheduled collection failed:", error?.stack || error);
  }
}, scheduleIntervalMs);
if (typeof scheduleTimer.unref === "function") scheduleTimer.unref();
