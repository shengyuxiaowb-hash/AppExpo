// AppExpo Online —— XD Sites Worker
// 纯 JS 实现：展示 App Store 游戏页推荐展位，按 TTL 定时采集（无后端数据库）。
// 部署为 worker-only 入口：export default { fetch }

import GAMES from "../games.js";
import { createRuntime } from "../vendor/worker-sdk/dist/worker/index.js";
import DATA_SNAPSHOTS from "../data.js";

const COUNTRIES = {
  US: { path: "us", locale: "en-US", storefront: "143441-1,29", label: "United States", localName: "美国" },
  JP: { path: "jp", locale: "ja", storefront: "143462-9,29", label: "Japan", localName: "日本" },
  KR: { path: "kr", locale: "ko", storefront: "143466-13,29", label: "South Korea", localName: "韩国" },
  CN: { path: "cn", locale: "zh-Hans-CN", storefront: "143465-19,29", label: "China mainland", localName: "中国大陆" },
  GB: { path: "gb", locale: "en-GB", storefront: "143444-2,29", label: "United Kingdom", localName: "英国" },
  TW: { path: "tw", locale: "zh-Hant-TW", storefront: "143470-18,29", label: "Taiwan", localName: "中国台湾" },
  HK: { path: "hk", locale: "zh-Hant-HK", storefront: "143463-18,29", label: "Hong Kong", localName: "中国香港" },
  SG: { path: "sg", locale: "en-GB", storefront: "143464-2,29", label: "Singapore", localName: "新加坡" },
  DE: { path: "de", locale: "de-DE", storefront: "143443-4,29", label: "Germany", localName: "德国" },
  FR: { path: "fr", locale: "fr-FR", storefront: "143442-3,29", label: "France", localName: "法国" },
  IN: { path: "in", locale: "en-IN", storefront: "143467-10,29", label: "India", localName: "印度" },
  BR: { path: "br", locale: "pt-BR", storefront: "143455-5,29", label: "Brazil", localName: "巴西" },
  CA: { path: "ca", locale: "en-CA", storefront: "143459-6,29", label: "Canada", localName: "加拿大" },
  MX: { path: "mx", locale: "es-MX", storefront: "143468-11,29", label: "Mexico", localName: "墨西哥" },
  SA: { path: "sa", locale: "ar-SA", storefront: "143461-8,29", label: "Saudi Arabia", localName: "沙特" },
  AU: { path: "au", locale: "en-AU", storefront: "143460-7,29", label: "Australia", localName: "澳大利亚" },
  NZ: { path: "nz", locale: "en-NZ", storefront: "143471-17,29", label: "New Zealand", localName: "新西兰" },
  ZA: { path: "za", locale: "en-ZA", storefront: "143473-15,29", label: "South Africa", localName: "南非" },
};

const GAMES_COLLECTION_ID = "1842456901";
const COLLECTIONS_PAGE_QUERY = "platform=web&extend%5Beditorial-items%5D=editorialArtwork&extend%5Beditorial-pages%5D=editorialArtwork&sparseLimit%5Bcard-contents%5D=0&previewPlatform=iphone";
const TODAY_PAGE_QUERY = "platform=web&additionalPlatforms=appletv%2Cipad%2Ciphone%2Cmac%2CrealityDevice%2Cwatch&extend=ageRating%2CcustomArtwork%2CcustomDeepLink%2CcustomIconArtwork%2CeditorialArtwork%2CeditorialClientParams%2CeditorialVideo%2CenrichedEditorialNotes%2CheaderBadge%2CheaderName%2CheaderTagline%2CiconArtwork%2CminimumOSVersion%2CrequiredCapabilities%2CshortEditorialNotes&extend%5Beditorial-item-groups%5D=editorialClientParams&extend%5Bapp-events%5D=description%2CproductArtwork%2CproductVideo&include%5Beditorial-items%5D=header-contents%2Cmarketing-items%2Cprimary-content&include%5Beditorial-item-groups%5D=header-contents&include%5Bapp-events%5D=app&meta%5Bmarketing-items%5D=metrics&associate%5Beditorial-item-groups%5D=editorial-cards%2Crecommendations&associate%5Beditorial-items%5D=editorial-cards&sparseLimit=40&sparseCount=40&previewPlatform=iphone&meta=personalizationData&with=editorialItemGroups%2CappEvents%2CheroStyles";
const CACHE_TTL_MS = 60 * 60 * 1000; // 同一国家 1 小时内复用缓存
const FETCH_SLEEP_MS = 900;
const SNAPSHOT_TTL_SECONDS = 40 * 24 * 3600; // KV 快照保留 40 天
const HOURLY_COLLECT_MARKER = "collect:hourMarker";
const COLLECT_LOCK_KEY = "collect:lock";
const COLLECT_LOCK_TTL_MS = 55 * 60 * 1000;
const COLLECT_KEY_HEADER = "x-appexpo-collect-key";
const OVERVIEW_VERSION_KEY = "collect:overviewVersion";
const PUBLISHED_COLLECTION_KEY = "collect:published";
const ICON_CACHE_PREFIX = "icon:";
const ICON_CACHE_TTL_SECONDS = 365 * 24 * 3600;

// ---------- KV 持久化（XD Sites 托管 KV；本地预览无网关时自动降级） ----------
let kvInstance = null;
let kvTried = false;

function getKv(env, request) {
  if (env && env.__kvMock) return env.__kvMock; // 测试钩子：仅本地开发注入
  if (kvTried) return kvInstance;
  kvTried = true;
  try {
    kvInstance = createRuntime({ env, request }).kv;
  } catch {
    kvInstance = null; // 本地预览或网关不可用
  }
  return kvInstance;
}

function localDateStr(offsetDays = 0) {
  const d = new Date(Date.now() + offsetDays * 86400000 + 8 * 3600000); // 按东八区日期（UTC+8）
  return d.toISOString().slice(0, 10);
}

function beijingHourStr(now = new Date()) {
  return new Date(now.getTime() + 8 * 3600000).toISOString().slice(0, 13);
}

function collectKeyFromRequest(request) {
  const header = request?.headers?.get(COLLECT_KEY_HEADER) || "";
  const authorization = request?.headers?.get("authorization") || "";
  return header || authorization.replace(/^Bearer\s+/i, "");
}

function collectKeyConfigured(env) {
  return String(env?.APPEXPO_COLLECT_KEY || "");
}

function hasCollectKey(request, env) {
  const expected = collectKeyConfigured(env);
  return Boolean(expected && collectKeyFromRequest(request) === expected);
}

async function maybeHourlyCollect(env, request) {
  const kv = getKv(env, request);
  if (!kv) return null;
  const hour = beijingHourStr();
  let marker = null;
  try { marker = await kv.get(HOURLY_COLLECT_MARKER, { type: "json" }); } catch {}
  if (marker && marker.hour === hour) return { status: "skipped", reason: "already-collected", hour };

  const now = Date.now();
  let currentLock = null;
  try { currentLock = await kv.get(COLLECT_LOCK_KEY, { type: "json" }); } catch {}
  if (currentLock && Number(currentLock.expiresAt || 0) > now) {
    return { status: "skipped", reason: "locked", hour };
  }
  const token = `${hour}:${now}:${Math.random().toString(36).slice(2)}`;
  await kv.put(COLLECT_LOCK_KEY, { token, hour, acquiredAt: new Date(now).toISOString(), expiresAt: now + COLLECT_LOCK_TTL_MS });
  try {
    const summary = await captureAll(true, kv);
    const failed = summary.filter((item) => item.error);
    if (failed.length) {
      return { status: "partial", hour, summary, failed: failed.length };
    }
    await kv.put(HOURLY_COLLECT_MARKER, { hour, at: new Date().toISOString(), countries: summary.length });
    cache.clear();
    overviewCache = null;
    return { status: "completed", hour, summary };
  } catch (error) {
    return { status: "failed", hour, error: String((error && error.message) || error).slice(0, 200) };
  } finally {
    try {
      const lock = await kv.get(COLLECT_LOCK_KEY, { type: "json" });
      if (!lock || lock.token === token) await kv.delete(COLLECT_LOCK_KEY);
    } catch {}
  }
}

// 统计周固定为周一 → 周日。
function isoWeekOf(dateStr) {
  const d = new Date(dateStr + "T00:00:00Z");
  const dow = d.getUTCDay() || 7; // 周一=1 ... 周日=7
  d.setUTCDate(d.getUTCDate() - (dow - 1));
  return d.toISOString().slice(0, 10); // 该统计周的周一日期
}

// 创意图资产标识：去掉 mzstatic URL 里的尺寸段，同图不同尺寸视为同一创意
function imageAsset(url) {
  const text = String(url || "");
  const m = text.match(/image\/thumb\/(.+?)\/[\d{}x]+bb/);
  return m ? m[1] : text;
}

function placementKey(item) {
  // 判断键：页面 + 展位名称 + 游戏名称 + 展位标题；图片 URL 不参与去重。
  const cleanKey = (value) => String(value || "").replace(/\s+/g, " ").trim().toLowerCase();
  return [
    cleanKey(item.page),
    cleanKey(item.sectionTitle),
    cleanKey(item.appTitle || item.whitelistName || item.id),
    cleanKey(item.title),
  ].join("\x1f");
}

function isExcludedPlacement(item) {
  const sectionTitle = String(item?.sectionTitle || "").trim();
  return sectionTitle === "顶部轮播"
    || sectionTitle === "smallLockup"
    || sectionTitle === "appTrailerLockup"
    || (item?.mediaMode === "carousel" && !sectionTitle);
}

function snapshotItem(item) {
  return {
    page: item.page, mediaMode: item.mediaMode, sectionTitle: item.sectionTitle, sectionSubtitle: item.sectionSubtitle,
    title: item.title, subtitle: item.subtitle, id: item.id, appTitle: item.appTitle, appSubtitle: item.appSubtitle,
    appIcon: item.appIcon, image: item.image, video: item.video || "", position: item.position, modulePosition: item.modulePosition,
    capturedAt: item.capturedAt || "",
    whitelisted: Boolean(item.whitelisted), whitelistName: item.whitelistName || "",
  };
}

function makeSnapshot(countryCode, items, date = localDateStr()) {
  const serializedItems = (items || []).map(snapshotItem);
  return {
    date,
    week: isoWeekOf(date),
    country: countryCode,
    keys: [...new Set(serializedItems.map(placementKey))],
    items: serializedItems,
  };
}

async function saveSnapshot(kv, countryCode, items, capturedAt = new Date().toISOString()) {
  if (!kv) return items || [];
  const date = localDateStr();
  const key = `snap:${countryCode}:${date}`;
  const merged = new Map();
  try {
    const existing = await kv.get(key, { type: "json" });
    for (const item of existing?.items || []) {
      if (!isExcludedPlacement(item)) merged.set(placementKey(item), item);
    }
  } catch { /* KV 写入失败不影响采集 */ }
  for (const item of items || []) {
    const id = placementKey(item);
    const previous = merged.get(id) || {};
    merged.set(id, {
      ...previous,
      ...item,
      capturedAt: item.capturedAt || capturedAt || previous.capturedAt || "",
      appIcon: item.appIcon || previous.appIcon || "",
      image: item.image || previous.image || "",
      video: item.video || previous.video || "",
    });
  }
  const mergedItems = [...merged.values()];
  try {
    await kv.put(key, makeSnapshot(countryCode, mergedItems, date), { type: "json", expirationTtl: SNAPSHOT_TTL_SECONDS });
  } catch { /* KV 写入失败不影响采集 */ }
  return mergedItems;
}

async function publishCollection(kv, captured) {
  if (!kv || !captured?.length) return;
  const date = localDateStr();
  const snapshots = captured.map(({ country, items }) => ({
    key: `snap:${country}:${date}`,
    ...makeSnapshot(country, items, date),
  }));
  const updatedAt = Date.now();
  // 先写完整汇总，再更新版本号；读取方只认这一份已完成的集合。
  await kv.put(PUBLISHED_COLLECTION_KEY, { date, updatedAt, snapshots }, { type: "json", expirationTtl: SNAPSHOT_TTL_SECONDS });
  await kv.put(OVERVIEW_VERSION_KEY, { updatedAt, date }, { type: "json", expirationTtl: SNAPSHOT_TTL_SECONDS });
}

async function listKvKeys(kv, prefix) {
  const keys = [];
  let cursor = "";
  const seenCursors = new Set();
  while (true) {
    const options = { prefix, limit: 500 };
    if (cursor) options.cursor = cursor;
    const page = await kv.list(options);
    keys.push(...(page.keys || []));
    if (page.list_complete || !page.cursor || seenCursors.has(page.cursor)) break;
    seenCursors.add(page.cursor);
    cursor = page.cursor;
  }
  return keys;
}

async function loadHistory(kv) {
  // 返回 { week -> Set(placementKey) }，不含今天（避免把当前采集算进历史）
  const history = new Map();
  const today = localDateStr();
  // 打包基线（data.js）
  for (const s of bundledSnapshots()) {
    if (s.date === today) continue;
    const week = s.week || isoWeekOf(s.date);
    if (!history.has(week)) history.set(week, new Set());
    for (const key of s.keys) history.get(week).add(key);
  }
  try {
    const keys = await listKvKeys(kv, "snap:");
    const dates = keys.map((k) => k.name).filter((name) => !name.endsWith(`:${today}`));
    await Promise.all(dates.map(async (name) => {
      try {
        const snap = await kv.get(name, { type: "json" });
        if (!snap || !Array.isArray(snap.keys)) return;
        const week = isoWeekOf(snap.date);
        if (!history.has(week)) history.set(week, new Set());
        for (const key of snap.keys) history.get(week).add(key);
      } catch { /* 单个快照损坏忽略 */ }
    }));
  } catch { /* KV 不可用 */ }
  return history;
}

// 打包基线快照（data.js）+ KV 实时快照合并：同键 KV 优先
function bundledSnapshots() {
  return (DATA_SNAPSHOTS || []).map((s) => ({
    key: s.key,
    country: s.country || (s.key || "").split(":")[1] || "",
    date: s.date,
    // 重新按日期计算，避免旧的打包快照残留周五轮换规则。
    week: isoWeekOf(s.date),
    keys: [...new Set((s.items || []).map(placementKey))],
    items: s.items || [],
  }));
}

let bundledIconCache = null;
function bundledIconForAppId(appId) {
  if (!bundledIconCache) {
    bundledIconCache = new Map();
    for (const snapshot of bundledSnapshots()) {
      for (const item of snapshot.items || []) {
        if (item.id && item.appIcon && !bundledIconCache.has(String(item.id))) {
          bundledIconCache.set(String(item.id), item.appIcon);
        }
      }
    }
  }
  return bundledIconCache.get(String(appId || "")) || "";
}

// 图标单独持久化，避免某次 Apple 返回空图标时覆盖掉之前已经验证过的图标。
const persistentIconCache = new Map();
async function loadPersistentIcon(kv, appId) {
  const id = String(appId || "");
  if (!id) return "";
  if (persistentIconCache.has(id)) return persistentIconCache.get(id) || "";
  if (!kv) return "";
  try {
    const record = await kv.get(`${ICON_CACHE_PREFIX}${id}`, { type: "json" });
    const icon = String(record?.appIcon || "");
    persistentIconCache.set(id, icon);
    return icon;
  } catch {
    persistentIconCache.set(id, "");
    return "";
  }
}

async function rememberPersistentIcons(kv, items) {
  if (!kv) return;
  const icons = new Map();
  for (const item of items || []) {
    const id = String(item?.id || "");
    const icon = String(item?.appIcon || "");
    if (id && icon) icons.set(id, icon);
  }
  await Promise.all([...icons].map(async ([id, icon]) => {
    const previous = persistentIconCache.get(id);
    persistentIconCache.set(id, icon);
    if (previous === icon) return;
    try {
      await kv.put(`${ICON_CACHE_PREFIX}${id}`, { appIcon: icon, updatedAt: new Date().toISOString() }, { type: "json", expirationTtl: ICON_CACHE_TTL_SECONDS });
    } catch {}
  }));
}

async function hydrateItemIcons(kv, countryCode, items) {
  await Promise.all((items || []).map(async (item) => {
    if (item.appIcon) return;
    item.appIcon = await loadPersistentIcon(kv, item.id);
    if (item.appIcon) return;
    item.appIcon = bundledIconForAppId(item.id);
    if (item.appIcon) return;
    item.appIcon = await fetchItunesIcon(item.id, countryCode);
  }));
  await rememberPersistentIcons(kv, items);
}

export async function loadAllSnapshots(kv) {
  const merged = new Map(); // key -> snap
  for (const s of bundledSnapshots()) merged.set(s.key, s);
  if (kv) {
    try {
      const keys = await listKvKeys(kv, "snap:");
      await Promise.all(keys.map(async (k) => {
        try {
          const snap = await kv.get(k.name, { type: "json" });
          if (!snap || !Array.isArray(snap.items)) return;
          const parts = k.name.split(":");
          merged.set(k.name, { key: k.name, country: parts[1] || "", date: snap.date || parts[2] || "", week: isoWeekOf(snap.date || parts[2]), keys: [...new Set(snap.items.map(placementKey))], items: snap.items });
        } catch { /* 单个快照损坏忽略 */ }
      }));
    } catch { /* KV 不可用 */ }
    // 已完成的一轮采集覆盖同日分国家快照，避免读取到采集中的半成品。
    try {
      const published = await kv.get(PUBLISHED_COLLECTION_KEY, { type: "json" });
      for (const snap of published?.snapshots || []) {
        if (!snap || !snap.country || !snap.date || !Array.isArray(snap.items)) continue;
        const key = snap.key || `snap:${snap.country}:${snap.date}`;
        merged.set(key, {
          key, country: snap.country, date: snap.date, week: isoWeekOf(snap.date),
          keys: [...new Set(snap.items.map(placementKey))], items: snap.items,
        });
      }
    } catch { /* 已发布汇总不可用时继续使用分国家快照 */ }
  }
  const snaps = [...merged.values()];
  snaps.sort((a, b) => b.date.localeCompare(a.date));
  return snaps;
}

export async function loadSnapshots(kv) {
  return loadAllSnapshots(kv);
}

export async function loadSnapshotsLegacy(kv) {
  // 返回所有快照（含国家、日期、完整条目），用于历史回放和变化对比
  const snaps = [];
  if (!kv) return snaps;
  try {
    const keys = await listKvKeys(kv, "snap:");
    await Promise.all(keys.map(async (k) => {
      try {
        const snap = await kv.get(k.name, { type: "json" });
        if (!snap || !Array.isArray(snap.items)) return;
        const parts = k.name.split(":"); // snap:{country}:{date}
        snaps.push({ country: parts[1] || "", date: snap.date || parts[2] || "", week: isoWeekOf(snap.date), items: snap.items });
      } catch { /* 单个快照损坏忽略 */ }
    }));
  } catch { /* KV 不可用 */ }
  snaps.sort((a, b) => b.date.localeCompare(a.date));
  return snaps;
}

function classifyItems(items, historyByCountry, countryCode) {
  const currentWeek = isoWeekOf(localDateStr());
  const history = countryCode ? (historyByCountry?.get(countryCode) || new Map()) : (historyByCountry || new Map());
  const weeks = [...history.keys()].sort();
  // 上一个自然周：历史里除本周以外最近的那个周
  const prevWeeks = weeks.filter((w) => w < currentWeek);
  const prevWeek = prevWeeks.length ? prevWeeks[prevWeeks.length - 1] : null;
  const seenEver = new Set();
  for (const set of history.values()) for (const key of set) seenEver.add(key);
  const seenLastWeek = prevWeek ? history.get(prevWeek) : new Set();
  return items.map((item) => {
    const key = placementKey(item);
    let status = "new"; // 本周新上榜
    if (seenLastWeek && seenLastWeek.has(key)) status = "ongoing"; // 上周就有，重复上榜
    else if (seenEver.has(key)) status = "return"; // 历史上出现过，本周重新上榜
    return { ...item, status };
  });
}

// ---------- 内存缓存（Worker 实例级） ----------
const cache = new Map(); // country -> { at, items, error }
const inflight = new Map();

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

// ---------- Apple 请求 ----------
function appleHeaders(country, editorial) {
  const base = {
    "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15",
    "accept": "application/json,text/plain,*/*",
    "accept-language": `${country.locale},zh-CN;q=0.9,en;q=0.8`,
    "cache-control": "no-cache, max-age=0",
    "pragma": "no-cache",
  };
  if (editorial) {
    return {
      "user-agent": base["user-agent"],
      "accept": base["accept"],
      "accept-language": base["accept-language"],
      "cookie": "geo=SG",
      "cache-control": "no-cache, max-age=0",
      "pragma": "no-cache",
    };
  }
  base["origin"] = "https://apps.apple.com";
  base["referer"] = `https://apps.apple.com/${country.path}/iphone/games?l=${encodeURIComponent(country.locale)}`;
  base["x-apple-store-front"] = country.storefront;
  return base;
}

function editorialUrl(countryCode, page = "games") {
  const c = COUNTRIES[countryCode];
  const resource = page === "today" ? "today" : `collections/${GAMES_COLLECTION_ID}/contents`;
  const query = page === "today" ? TODAY_PAGE_QUERY : COLLECTIONS_PAGE_QUERY;
  const url = new URL(`https://apps.apple.com/api/apps/v1/editorial/${c.path}/${resource}`);
  for (const [k, v] of new URLSearchParams(query)) url.searchParams.set(k, v);
  url.searchParams.set("l", c.locale);
  return url.toString();
}

async function fetchEditorialJson(countryCode, page = "games", retries = 3) {
  const country = COUNTRIES[countryCode];
  const headers = appleHeaders(country, true);
  let lastError = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const response = await fetch(editorialUrl(countryCode, page), { headers });
      const text = await response.text();
      if (response.status === 429 || /^API capacity exceeded/i.test(text)) {
        throw new Error(`HTTP 429: ${text.slice(0, 160)}`);
      }
      if (!response.ok) throw new Error(`HTTP ${response.status}: ${text.slice(0, 160)}`);
      const data = JSON.parse(text);
      if (/capacity exceeded/i.test(JSON.stringify(data).slice(0, 600))) {
        throw new Error("Apple API capacity exceeded");
      }
      return data;
    } catch (error) {
      lastError = error;
      if (attempt < retries) await sleep(/429|capacity/i.test(String(error)) ? 1400 + attempt * 2200 : 650 + attempt * 650);
    }
  }
  throw lastError;
}

// ---------- 工具函数 ----------
function clean(value, max = 200) {
  const text = String(value ?? "").replace(/\s+/g, " ").trim();
  return text.slice(0, max);
}

function isArtworkUrl(value) {
  const text = String(value ?? "");
  return text.includes("{w}") || text.includes("mzstatic.com/image/") || /\.(png|jpe?g|webp)(\?|$)/i.test(text);
}

function fillArtworkTemplate(url, width, height) {
  const h = height || width;
  return String(url)
    .replace("{w}", String(width))
    .replace("{h}", String(h))
    .replace("{f}", "jpg")
    .replace("{c}", "bb")
    .replace(/\{[^}]+\}/g, "");
}

function resolveArtwork(value, size = 720) {
  if (!value) return "";
  if (typeof value === "string") return isArtworkUrl(value) ? fillArtworkTemplate(value, size, size) : "";
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = resolveArtwork(item, size);
      if (found) return found;
    }
    return "";
  }
  if (typeof value !== "object") return "";
  const direct = value.urlTemplate || value.src || value.url || value.href;
  if (direct && isArtworkUrl(direct)) return fillArtworkTemplate(direct, size, size);
  const keys = ["dictionary", "artwork", "editorialArtwork", "iconArtwork", "customArtwork", "productArtwork", "backgroundArtwork", "lockupArtwork", "image", "platformAttributes", "ios", "iphone", "ipad"];
  for (const key of keys) {
    const found = resolveArtwork(value[key], size);
    if (found) return found;
  }
  return "";
}

function artworkFromPath(node, paths, size = 960) {
  for (const path of paths) {
    let current = node;
    for (const part of path.split(".")) current = current?.[part];
    const found = resolveArtwork(current, size);
    if (found) return found;
  }
  return "";
}

function editorialImage(node) {
  const attrs = node?.attributes || node || {};
  const artwork = attrs.editorialArtwork
    || attrs.platformAttributes?.ios?.editorialArtwork
    || attrs.platformAttributes?.iphone?.editorialArtwork
    || attrs.artwork
    || node?.editorialArtwork;
  return artworkFromPath(artwork, [
    "dayCard", "generalCard", "storyCenteredStatic16x9", "universalAStatic16x9",
    "bannerUber", "subscriptionHero", "storeFlowcase", "categoryDetailStatic16x9",
    "searchCategoryBrick", "contentGraphicTrimmed", "productPageHero",
  ], 2160) || resolveArtwork(artwork, 2160);
}

function eventImage(node) {
  const attrs = node?.attributes || {};
  return artworkFromPath(attrs, ["lockupArtwork", "productArtwork", "lockupVideo.previewFrame", "productVideo.previewFrame"], 1180);
}

function eventVideo(node) {
  const attrs = node?.attributes || {};
  for (const key of ["lockupVideo", "productVideo"]) {
    const video = attrs[key]?.video;
    if (video) return String(video);
  }
  return "";
}

function videoInfo(node) {
  const attrs = node?.attributes || node || {};
  const roots = [
    attrs.platformAttributes?.ios?.videoPreviewsByType,
    attrs.platformAttributes?.iphone?.videoPreviewsByType,
    attrs.videoPreviewsByType,
    attrs.editorialVideo,
    attrs.lockupVideo,
    attrs.productVideo,
  ];
  const seen = new Set();
  const find = (value, depth = 0) => {
    if (!value || typeof value !== "object" || depth > 6 || seen.has(value)) return null;
    seen.add(value);
    if (Array.isArray(value)) {
      for (const item of value) {
        const found = find(item, depth + 1);
        if (found) return found;
      }
      return null;
    }
    const url = typeof value.video === "string" ? value.video : (typeof value.url === "string" && /\\.(m3u8|mp4)(\\?|$)/i.test(value.url) ? value.url : "");
    const previewFrame = resolveArtwork(value.previewFrame, 1180);
    if (url) return { video: url, image: previewFrame };
    for (const child of Object.values(value)) {
      const found = find(child, depth + 1);
      if (found) return found;
    }
    return null;
  };
  for (const root of roots) {
    const found = find(root);
    if (found) return found;
  }
  return { video: eventVideo(node), image: "" };
}

function placementMedia(item, appNode, eventNode, includeAppMedia = false) {
  const targets = [];
  if (eventNode) targets.push(eventNode);
  if (item && item !== appNode) targets.push(item);
  if (includeAppMedia && appNode) targets.push(appNode);
  let image = "";
  let video = "";
  for (const target of targets) {
    const media = videoInfo(target);
    if (!video && media.video) video = media.video;
    if (!image) image = eventImage(target) || editorialImage(target) || media.image || "";
    if (image && video) break;
  }
  return { image, video };
}

function appIcon(node, fallback = "") {
  const attrs = node?.attributes || node || {};
  const paths = [
    "platformAttributes.ios.artwork",
    "platformAttributes.ios.customAttributes.default.default.customArtwork",
    "platformAttributes.iphone.artwork",
    "artwork",
    "customArtwork",
    "platformAttributes.ios.iconArtwork",
    "iconArtwork",
    "customIconArtwork",
  ];
  let placeholder = "";
  for (const path of paths) {
    const found = artworkFromPath(attrs, [path], 512);
    if (!found) continue;
    if (found.toLowerCase().includes("placeholder")) {
      placeholder = placeholder || found;
      continue;
    }
    return found;
  }
  return fallback || placeholder;
}

function fieldValue(node, keys) {
  for (const key of keys) {
    let current = node;
    for (const part of key.split(".")) current = current?.[part];
    if (typeof current === "string" && current.trim()) return clean(current, 260);
  }
  return "";
}

function titleFromNode(node) {
  return fieldValue(node, [
    "attributes.name", "attributes.title", "attributes.headerName", "attributes.displayName",
    "attributes.editorialNotes.name", "attributes.enrichedEditorialNotes.name", "attributes.artistName",
    "attributes.offerName", "attributes.label", "name", "title", "headerName", "displayName",
  ]);
}

function presentationFromItem(node) {
  const attrs = node?.attributes || {};
  const notes = attrs.editorialNotes || attrs.enrichedEditorialNotes || {};
  return {
    title: clean(notes.name || attrs.headerName || attrs.name || attrs.title || ""),
    subtitle: clean(notes.tagline || notes.short || attrs.headerTagline || attrs.tagline || attrs.subtitle || ""),
  };
}

function appTitleFromNode(appNode) {
  const attrs = appNode?.attributes || {};
  return clean(attrs.name || attrs.platformAttributes?.ios?.name || attrs.platformAttributes?.iphone?.name || appNode?.name || "");
}

function appSubtitleFromNode(appNode) {
  const attrs = appNode?.attributes || {};
  return clean(attrs.subtitle?.value || attrs.subtitle || attrs.platformAttributes?.ios?.subtitle?.value || attrs.platformAttributes?.ios?.subtitle || "");
}

// ---------- 展位提取（games 页） ----------
function gamesChildren(data) {
  return (((((((data || {}).data || [{}])[0] || {}).relationships || {}).tabs || {}).data || [{}])[0] || {}).relationships?.children?.data || [];
}

function directPlacementParts(item) {
  const parts = [];
  if (!item || typeof item !== "object") return parts;
  if (item.type === "apps") {
    return [{ appNode: item, eventNode: null }];
  }
  if (item.type === "app-events") {
    const appNode = (item.relationships?.app?.data || []).find((child) => child.type === "apps");
    return appNode ? [{ appNode, eventNode: item }] : [];
  }
  for (const key of ["card-contents", "primary-content", "marketing-items"]) {
    const related = item.relationships?.[key]?.data || [];
    for (const relatedItem of related) {
      if (relatedItem.type === "apps") {
        parts.push({ appNode: relatedItem, eventNode: null });
      } else if (relatedItem.type === "app-events") {
        const appNode = (relatedItem.relationships?.app?.data || []).find((child) => child.type === "apps");
        if (appNode) parts.push({ appNode, eventNode: relatedItem });
      }
    }
  }
  return parts;
}

function sectionTitle(section, item) {
  const raw = titleFromNode(section);
  if (raw) return raw;
  const presentation = presentationFromItem(item);
  const kind = String(section?.attributes?.editorialElementKind || "");
  const displayStyle = String(item?.attributes?.displayStyle || "");
  if (kind === "422" && displayStyle === "Media" && presentation.title) return presentation.title;
  return presentation.title || "活动";
}

function makePlacement({ section, item, appNode, eventNode, mediaMode, sectionIndex, position }) {
  const presentation = presentationFromItem(item);
  const heroAttrs = eventNode?.attributes || {};
  const placementSectionTitle = clean(titleFromNode(section) || presentation.title || "");
  const media = placementMedia(item, appNode, eventNode, placementSectionTitle.includes("新游视频速递"));
  const resolvedMediaMode = mediaMode === "icon" ? (media.video ? "video" : (media.image ? "hero" : "icon")) : mediaMode;
  return {
    mediaMode: resolvedMediaMode,
    sectionTitle: placementSectionTitle,
    sectionSubtitle: presentation.subtitle || "",
    title: clean(heroAttrs.name || presentation.title || titleFromNode(section) || ""),
    subtitle: clean(heroAttrs.subtitle || presentation.subtitle || appSubtitleFromNode(appNode) || ""),
    id: clean(appNode?.id || "", 80),
    appTitle: appTitleFromNode(appNode),
    appSubtitle: appSubtitleFromNode(appNode),
    appIcon: appIcon(appNode),
    image: media.image,
    video: media.video,
    eventStatus: clean(heroAttrs.eventState || "", 80),
    eventKind: clean(heroAttrs.eventType || "", 120),
    eventStartDate: clean(heroAttrs.eventStartDate || "", 80),
    eventEndDate: clean(heroAttrs.eventEndDate || "", 80),
    eventRequirement: clean(heroAttrs.requirement || "", 160),
    position,
    modulePosition: sectionIndex + 1,
    sectionKey: `${mediaMode}:${sectionIndex + 1}:${position}`,
  };
}

function hasPlacementImage(match) {
  return Boolean(match.image || match.heroImage || match.appIcon);
}

export function extractPlacements(data, page = "games") {
  return page === "today" ? extractTodayPlacements(data) : extractGamesPlacements(data);
}

// ---------- Today 页提取 ----------
function todayRecommendations(content) {
  return content?.meta?.associations?.recommendations?.data
    || content?.relationships?.recommendations?.data
    || content?.recommendations?.data
    || [];
}

export function extractTodayPlacements(data) {
  const page = (((data || {}).results || {}).data || [{}])[0];
  const contents = page?.contents || [];
  const placements = [];
  contents.forEach((section, sectionIndex) => {
    const recommendations = todayRecommendations(section);
    const cards = recommendations.length ? recommendations : [section];
    cards.forEach((item, visualIndex) => {
      for (const part of directPlacementParts(item)) {
        const presentation = presentationFromItem(item);
        const media = placementMedia(item, part.appNode, part.eventNode);
        placements.push({
          page: "today",
          mediaMode: part.eventNode ? "event" : (media.image ? "hero" : "icon"),
          sectionTitle: clean(titleFromNode(section) || presentation.title || "Today"),
          sectionSubtitle: presentation.subtitle || "",
          title: clean(presentation.title || titleFromNode(section) || ""),
          subtitle: presentation.subtitle || appSubtitleFromNode(part.appNode) || "",
          id: clean(part.appNode?.id || "", 80),
          appTitle: appTitleFromNode(part.appNode),
          appSubtitle: appSubtitleFromNode(part.appNode),
          appIcon: appIcon(part.appNode),
          image: media.image,
          video: media.video,
          eventStatus: clean(part.eventNode?.attributes?.eventState || "", 80),
          eventKind: clean(part.eventNode?.attributes?.eventType || "", 120),
          eventStartDate: clean(part.eventNode?.attributes?.eventStartDate || "", 80),
          eventEndDate: clean(part.eventNode?.attributes?.eventEndDate || "", 80),
          eventRequirement: clean(part.eventNode?.attributes?.requirement || "", 160),
          position: visualIndex + 1,
          modulePosition: sectionIndex + 1,
          sectionKey: `today:${sectionIndex + 1}:${visualIndex + 1}`,
          pageDate: clean(page?.date || "", 40),
        });
      }
    });
  });
  const seen = new Set();
  return placements
    .filter((match) => {
      if (seen.has(match.sectionKey + match.id)) return false;
      seen.add(match.sectionKey + match.id);
      return true;
    });
}

export function extractGamesPlacements(data) {
  const children = gamesChildren(data);
  const placements = [];
  children.forEach((section, sectionIndex) => {
    const kind = String(section?.attributes?.editorialElementKind || "");
    if (kind === "415") {
      let visiblePosition = 0;
      const slides = section.relationships?.children?.data || [];
      slides.forEach((slide, slideIndex) => {
        const item = (slide.relationships?.contents?.data || [null])[0];
        if (!item || !editorialImage(item)) return;
        visiblePosition += 1;
        for (const part of directPlacementParts(item)) {
          placements.push(makePlacement({
            section: { attributes: { ...(slide.attributes || {}), name: "顶部轮播" } },
            item, appNode: part.appNode, eventNode: part.eventNode,
            mediaMode: part.eventNode ? "carousel" : "carousel",
            sectionIndex, position: visiblePosition,
          }));
          void slideIndex;
        }
      });
      return;
    }
    const nestedSections = section.relationships?.children?.data || [section];
    nestedSections.forEach((nested) => {
      const contents = nested.relationships?.contents?.data || [];
      contents.forEach((item, itemIndex) => {
        for (const part of directPlacementParts(item)) {
          placements.push(makePlacement({
            section: nested, item, appNode: part.appNode, eventNode: part.eventNode,
            mediaMode: part.eventNode ? "event" : "icon",
            sectionIndex, position: itemIndex + 1,
          }));
        }
      });
    });
  });
  const seen = new Set();
  return placements
    .filter((match) => {
      if (seen.has(match.sectionKey + match.id)) return false;
      seen.add(match.sectionKey + match.id);
      return true;
    })
    .sort((a, b) => (a.mediaMode === "carousel" ? -1 : 1) - (b.mediaMode === "carousel" ? -1 : 1) || (a.modulePosition - b.modulePosition) || (a.position - b.position))
    .map((item) => ({ ...item, page: "games" }));
}

// ---------- 白名单标记 ----------
function markWhitelist(items) {
  const byId = new Map();
  for (const game of GAMES) {
    for (const appId of game.appIds || []) byId.set(String(appId), game);
  }
  return items.filter((item) => !isExcludedPlacement(item)).map((item) => {
    const game = byId.get(String(item.id));
    return { ...item, whitelisted: Boolean(game), whitelistName: game ? game.name : "" };
  });
}

function lookupGameIcon(appId, countryCode) {
  const country = COUNTRIES[countryCode] || COUNTRIES[CN_FALLBACK];
  void country;
  return itunesIconCache.get(String(appId)) || "";
}

const itunesIconCache = new Map();
const CN_FALLBACK = "CN";

async function fetchItunesIcon(appId, countryCode = CN_FALLBACK) {
  const codes = [...new Set([
    COUNTRIES[countryCode] ? countryCode : CN_FALLBACK,
    CN_FALLBACK,
    "US",
  ])];
  for (const code of codes) {
    const key = `${code}:${String(appId)}`;
    if (itunesIconCache.has(key)) {
      const cached = itunesIconCache.get(key);
      if (cached) return cached;
      continue;
    }
    try {
      const url = `https://itunes.apple.com/${COUNTRIES[code].path}/lookup?id=${encodeURIComponent(appId)}&entity=software`;
      const response = await fetch(url, { headers: appleHeaders(COUNTRIES[code], false) });
      const data = await response.json();
      const result = (data.results || [{}])[0];
      const icon = result.artworkUrl512 || result.artworkUrl100 || result.artworkUrl60 || "";
      itunesIconCache.set(key, icon);
      if (icon) return icon;
    } catch {
      itunesIconCache.set(key, "");
    }
  }
  return "";
}

// 游戏中心视角：每个白名单游戏在哪些国家、哪些展位上榜
let overviewCache = null; // { at, data } —— 汇总结果也缓存，避免每次刷新重算
const OVERVIEW_TTL_MS = 10 * 60 * 1000;

async function readOverviewVersion(kv) {
  if (!kv) return "";
  try {
    const marker = await kv.get(OVERVIEW_VERSION_KEY, { type: "json" });
    return marker?.updatedAt ? String(marker.updatedAt) : "";
  } catch {
    return "";
  }
}

function buildHistoryByCountry(snaps, currentWeek) {
  const history = new Map();
  for (const snap of snaps) {
    const week = snap.week || isoWeekOf(snap.date);
    if (!snap.country || week === currentWeek) continue;
    if (!history.has(snap.country)) history.set(snap.country, new Map());
    const countryHistory = history.get(snap.country);
    if (!countryHistory.has(week)) countryHistory.set(week, new Set());
    for (const key of snap.keys || []) countryHistory.get(week).add(key);
  }
  return history;
}

function mergeWeeklyItemsByCountry(snaps, currentWeek) {
  const weeklyByCountry = new Map();
  const currentWeekSnaps = snaps
    .filter((snap) => (snap.week || isoWeekOf(snap.date)) === currentWeek)
    .sort((a, b) => a.date.localeCompare(b.date));
  for (const snap of currentWeekSnaps) {
    if (!weeklyByCountry.has(snap.country)) weeklyByCountry.set(snap.country, new Map());
    const items = weeklyByCountry.get(snap.country);
    for (const item of snap.items || []) {
      if (!isExcludedPlacement(item)) items.set(placementKey(item), item);
    }
  }
  return weeklyByCountry;
}

async function buildOverview(kv = null, force = false) {
  const version = await readOverviewVersion(kv);
  if (!force && version && overviewCache && overviewCache.version === version && Date.now() - overviewCache.at < OVERVIEW_TTL_MS) {
    return { ...overviewCache.data, cached: true };
  }
  const snaps = await loadAllSnapshots(kv);
  const currentWeek = isoWeekOf(localDateStr());
  const history = buildHistoryByCountry(snaps, currentWeek);
  const weeklyByCountry = mergeWeeklyItemsByCountry(snaps, currentWeek);
  const byId = new Map();
  for (const game of GAMES) {
    const ids = (game.appIds || []).map(String);
    for (const id of ids) byId.set(id, game);
  }
  const games = new Map();
  for (const game of GAMES) {
    games.set(game.key, { key: game.key, name: game.name, appIds: game.appIds || [], icon: "", countries: {}, total: 0, newTotal: 0, gamesCount: 0, todayCount: 0, gamesNew: 0, todayNew: 0 });
  }
  for (const [code, itemMap] of weeklyByCountry.entries()) {
    const items = markWhitelist([...itemMap.values()]);
    for (const item of classifyItems(items, history, code)) {
      if (!item.whitelisted) continue;
      const entry = games.get(
        (GAMES.find((g) => (g.appIds || []).map(String).includes(String(item.id))) || {}).key || ""
      );
      if (!entry) continue;
      if (!entry.icon && item.appIcon) entry.icon = item.appIcon;
      if (!entry.countries[code]) entry.countries[code] = [];
      entry.countries[code].push({
        mediaMode: item.mediaMode, sectionTitle: item.sectionTitle, title: item.title,
        subtitle: item.subtitle, image: item.image, video: item.video || "", appIcon: item.appIcon, appTitle: item.appTitle || item.whitelistName || "",
        whitelistName: item.whitelistName || "", id: item.id,
        position: item.position, modulePosition: item.modulePosition, status: item.status || "new",
        page: item.page, capturedAt: item.capturedAt || "",
      });
      entry.total += 1;
      if (item.page === "today") entry.todayCount += 1; else entry.gamesCount += 1;
      if (item.status === "new" || item.status === "return") {
        entry.newTotal += 1;
        if (item.page === "today") entry.todayNew += 1; else entry.gamesNew += 1;
      }
    }
  }
  const list = [...games.values()];
  // 新采集的 Apple 结果偶尔没有 appIcon，优先使用本地快照里已经验证过的图标。
  for (const game of list) {
    if (game.icon) continue;
    for (const appId of game.appIds) {
      const icon = bundledIconForAppId(appId);
      if (icon) {
        game.icon = icon;
        break;
      }
    }
  }
  // 所有实际命中的游戏都补图标，不限制前 20 个，避免排在后面的游戏只能显示首字占位图。
  const missingIcons = list.filter((g) => g.total > 0 && !g.icon && g.appIds.length);
  await Promise.all(missingIcons.map(async (g) => {
    g.icon = await fetchItunesIcon(g.appIds[0]);
  }));
  list.sort((a, b) => b.newTotal - a.newTotal || b.total - a.total || a.name.localeCompare(b.name, "zh"));
  // 更新时间必须来自完整采集发布版本，而不是每次读取时的当前时间。
  // 否则页面刷新会被误认为重新采集。
  const publishedAt = Number(version) || Date.now();
  const data = { at: publishedAt, games: list, whitelistedCount: list.filter((g) => g.total > 0).length };
  // 只有绑定了共享版本号时才复用内存缓存，避免不同 Worker 实例各自缓存不同数据。
  overviewCache = version ? { at: Date.now(), version, data } : null;
  return data;
}

// ---------- 网页 shoebox 兑底 ----------
// 网页 serialized-server-data 是新 shelves 结构（EditorialCard / Lockup），与 API 旧结构不同，需单独归一化
function fillArtwork(value, width) {
  const template = value?.urlTemplate || value?.template || value?.url || (typeof value === "string" ? value : "");
  if (!template) return "";
  return fillArtworkTemplate(template, width, width);
}

function collectAdamIds(node, out, depth = 0) {
  if (!node || typeof node !== "object" || depth > 12) return out;
  if (Array.isArray(node)) {
    for (const item of node) collectAdamIds(item, out, depth + 1);
    return out;
  }
  for (const [key, value] of Object.entries(node)) {
    if (key === "adamId" && value != null) {
      const id = String(value).replace(/[^0-9]/g, "");
      if (id) out.push(id);
    } else {
      collectAdamIds(value, out, depth + 1);
    }
  }
  return out;
}

function shelfEventDates(item) {
  const values = Array.isArray(item?.appEventFormattedDates) ? item.appEventFormattedDates : [];
  return values.map((value) => {
    if (typeof value === "string") return clean(value, 80);
    if (!value || typeof value !== "object") return "";
    return clean(value.formatted || value.display || value.displayText || value.text || value.date || value.value || "", 80);
  }).filter(Boolean);
}

function shelfItemAppInfo(item) {
  const eventDates = shelfEventDates(item);
  const isEvent = eventDates.length > 0 || Boolean(item?.video && item?.lockup?.adamId);
  // EditorialCard 活动卡的 adamId 是活动 ID；真正的 App 信息在 lockup 里。
  // 普通游戏卡仍从卡片自身读取，保持旧 shelves 结构兼容。
  const app = isEvent ? (item?.lockup || item) : item;
  const id = String(app?.adamId ?? app?.id ?? item?.adamId ?? item?.id ?? "").replace(/[^0-9]/g, "");
  const title = app?.title || app?.name || item?.lockup?.title || item?.title || "";
  const subtitle = app?.subtitle || app?.tagline || item?.lockup?.subtitle || item?.subtitle || item?.caption || "";
  const icon = fillArtwork(app?.icon, 512) || fillArtwork(item?.icon, 512);
  return { id, title, subtitle, icon, isEvent, eventDates };
}

export function parseShelvesPage(shelves, page) {
  const items = [];
  shelves.forEach((shelf, shelfIndex) => {
    const kind = shelf.contentType || shelf.$kind || "";
    const kindLower = String(kind).toLowerCase();
    if (kindLower.includes("todaycard")) {
      // Today 页卡片：从卡片子树收集关联 App，封面用 heroMedia/media 的 artwork
      (shelf.items || []).forEach((card, cardIndex) => {
        const ids = [...new Set(collectAdamIds(card, []))];
        if (!ids.length) return;
        const media = card.heroMedia || card.media || {};
        const artworkList = (media.artworks || []).concat(media.videos || []);
        let image = "";
        for (const art of artworkList) {
          image = fillArtwork(art, 1180);
          if (image) break;
        }
        if (!image) image = fillArtwork(media, 1180);
        for (const id of ids) {
          items.push({
            page: "today",
            mediaMode: "hero",
            sectionTitle: clean(card.heading || shelf.tabTitle || "Today", 200),
            sectionSubtitle: clean(card.title || card.shortTitle || "", 260),
            title: clean(card.title || card.heading || "", 220),
            subtitle: clean(card.inlineDescription?.description || card.title || "", 260),
            id,
            appTitle: "", appSubtitle: "", appIcon: "",
            image,
            video: "",
            eventStatus: "", eventKind: "", eventStartDate: "", eventEndDate: "", eventRequirement: "",
            position: cardIndex + 1,
            modulePosition: shelfIndex + 1,
            sectionKey: `today:shelf${shelfIndex + 1}:${cardIndex + 1}`,
          });
        }
      });
      return;
    }
    const mediaMode = kindLower.includes("editorialcard") ? "carousel" : "icon";
    (shelf.items || []).forEach((item, itemIndex) => {
      const appInfo = shelfItemAppInfo(item);
      const appId = appInfo.id;
      const isEvent = appInfo.isEvent;
      const icon = appInfo.icon;
      const image = fillArtwork(item.artwork, 1180);
      if (!icon && !image) return;
      items.push({
        page,
        mediaMode: mediaMode === "carousel" && isEvent ? "event" : mediaMode,
        sectionTitle: clean(shelf.title || shelf.footerTitle || kind, 200),
        sectionSubtitle: "",
        title: clean(item.title || "", 220),
        subtitle: clean(item.subtitle || item.caption || "", 260),
        id: appId,
        appTitle: clean(appInfo.title, 220),
        appSubtitle: clean(appInfo.subtitle, 260),
        appIcon: icon,
        image,
        video: typeof item.video === "string" ? item.video : (item.video?.url || ""),
        eventStatus: clean(item.eventStatus || item.eventState || "", 80),
        eventKind: clean(item.eventKind || item.eventType || "", 120),
        eventStartDate: appInfo.eventDates[0] || "",
        eventEndDate: appInfo.eventDates[1] || "",
        eventRequirement: clean(item.requirement || "", 160),
        position: itemIndex + 1,
        modulePosition: shelfIndex + 1,
        sectionKey: `${page}:shelf${shelfIndex + 1}`,
      });
    });
  });
  const seen = new Set();
  return items.filter((it) => {
    const key = it.sectionKey + ":" + it.id + ":" + it.position;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).slice(0, 150);
}

function findShelves(node, depth = 0) {
  if (!node || typeof node !== "object" || depth > 8) return null;
  if (Array.isArray(node.shelves)) return node.shelves;
  for (const key of Object.keys(node)) {
    const found = findShelves(node[key], depth + 1);
    if (found) return found;
  }
  return null;
}

async function fetchWebpageEditorial(countryCode, page = "games") {
  const c = COUNTRIES[countryCode];
  const url = `https://apps.apple.com/${c.path}/iphone/${page === "today" ? "today" : "games"}`;
  const headers = { ...appleHeaders(c, false) };
  delete headers["x-apple-store-front"]; // 网页端带 storefront 头会 404
  const response = await fetch(url, { headers });
  if (!response.ok) throw new Error(`webpage HTTP ${response.status}`);
  const html = await response.text();
  // 优先新结构：serialized-server-data（shelves）；其次旧 shoebox（editorial JSON）
  const ssm = html.match(/<script type="application\/json" id="serialized-server-data">([\s\S]*?)<\/script>/);
  if (ssm) {
    const parsed = JSON.parse(ssm[1]);
    const shelves = findShelves(parsed);
    if (shelves) {
      const items = parseShelvesPage(shelves, page);
      if (items.length) return items;
    }
  }
  const shoeboxItems = [];
  const re = /<script[^>]*id="(shoebox-[^"]+)"[^>]*>([\s\S]*?)<\/script>/g;
  let match;
  while ((match = re.exec(html)) !== null) {
    try {
      const data = JSON.parse(decodeURIComponent(match[2].trim()));
      const text = JSON.stringify(data);
      if ((text.includes("editorialElementKind") || text.includes("\"contents\"")) && text.length > 20000) {
        shoeboxItems.push(...extractPlacements(data, page));
      }
    } catch { /* 忽略非 JSON shoebox */ }
  }
  if (shoeboxItems.length) return shoeboxItems;
  throw new Error("webpage data not found (no shelves / shoebox)");
}

// ---------- 采集入口 ----------
async function captureCountry(countryCode, force = false, kv = null) {
  const cached = cache.get(countryCode);
  if (!force && cached && Date.now() - cached.at < CACHE_TTL_MS) {
    return { ...cached, cached: true };
  }
  const existing = inflight.get(countryCode);
  if (existing) return existing;
  const task = (async () => {
    const result = { at: Date.now(), items: [], error: "", sources: {}, country: countryCode };
    const capturedAt = new Date().toISOString();
    for (const page of ["games", "today"]) {
      let data = null;
      let source = "api";
      let webItems = null;
      try {
        data = await fetchEditorialJson(countryCode, page);
        // 当前 collections 接口返回的是类别入口，完整 Games shelves（含活动卡）
        // 仍在网页的 serialized-server-data 中；优先网页，避免接口成功但数据不完整。
        if (page === "games" && extractPlacements(data, page).length === 0) {
          webItems = await fetchWebpageEditorial(countryCode, page);
          source = "webpage";
        }
      } catch (apiError) {
        // 主路失败：降级到网页（shelves / shoebox），返回的是已归一化的展位列表
        try {
          webItems = await fetchWebpageEditorial(countryCode, page);
          source = "webpage";
        } catch (webError) {
          result.sources[page] = { source: "failed", error: String(apiError?.message || apiError).slice(0, 160) };
          result.error = result.error || `${page}: ${String(apiError?.message || apiError).slice(0, 120)}`;
          continue;
        }
      }
      try {
        // 完整解析后再筛选白名单，避免前 120/150 条截断导致低位游戏永久漏采。
        const pageItems = markWhitelist(webItems ? webItems : extractPlacements(data, page))
          .filter((item) => item.whitelisted);
        await hydrateItemIcons(kv, countryCode, pageItems);
        result.items.push(...pageItems.map((item) => ({ ...item, capturedAt })));
        result.sources[page] = { source, count: pageItems.length };
      } catch (parseError) {
        result.sources[page] = { source: "parse-failed", error: String(parseError?.message || parseError).slice(0, 160) };
      }
    }
    if (!result.error) result.error = "";
    result.items = classifyItems(result.items, await loadHistory(kv));
    // 同一天重复采集时只追加/更新，不删除之前已经成功记录的展位。
    result.items = await saveSnapshot(kv, countryCode, result.items, capturedAt);
    cache.set(countryCode, result);
    return { ...result, cached: false };
  })();
  inflight.set(countryCode, task);
  return task;
}

async function captureAll(force = false, kv = null) {
  const summary = [];
  const captured = [];
  const codes = Object.keys(COUNTRIES);
  // 小并发采集（避免串行太慢；并发 5 在 Apple 限流容忍范围内）
  const CONCURRENCY = 5;
  for (let i = 0; i < codes.length; i += CONCURRENCY) {
    const batch = codes.slice(i, i + CONCURRENCY);
    const results = await Promise.all(batch.map(async (code) => {
      const result = await captureCountry(code, force, kv);
      return { result, country: code, count: result.items.length, error: result.error || "", at: result.at, cached: Boolean(result.cached) };
    }));
    summary.push(...results.map(({ result, ...item }) => item));
    captured.push(...results.filter((item) => !item.error).map((item) => ({ country: item.country, items: item.result.items })));
    await sleep(300);
  }
  if (captured.length === codes.length && summary.every((item) => !item.error)) {
    await publishCollection(kv, captured);
  }
  return summary;
}

// ---------- 前端页面 ----------
export function renderPage(snapshot, options = {}) {
  const staticMode = Boolean(options.staticMode);
  const staticDataUrl = String(options.staticDataUrl || "/data.json");
  const countriesJson = JSON.stringify(Object.entries(COUNTRIES).map(([code, c]) => ({ code, ...c })));
  const snapshotJson = snapshot ? JSON.stringify(snapshot).replace(/<\//g, "<\\/") : "null";
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>AppExpo Online · 游戏展位监控</title>
<style>
  :root {
    color-scheme: light;
    --bg: #f6f7fb;
    --panel: #ffffff;
    --panel-soft: #f0f2f7;
    --line: #e4e8f0;
    --text: #1c2333;
    --muted: #6b7688;
    --accent: #3d6ef7;
    --accent2: #8b5cf6;
    --ok: #16a34a;
    --radius: 18px;
    --shadow: 0 1px 2px rgba(16,24,40,.05), 0 8px 24px rgba(16,24,40,.06);
    --shadow-lg: 0 20px 44px rgba(16,24,40,.14);
  }
  * { box-sizing: border-box; }
  html { scrollbar-gutter: stable; }
  body {
    margin: 0; font-family: -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif;
    background:
      radial-gradient(1000px 460px at 85% -8%, rgba(61,110,247,.10), transparent 60%),
      radial-gradient(860px 420px at 5% -4%, rgba(139,92,246,.09), transparent 55%),
      var(--bg);
    color: var(--text); min-height: 100vh;
  }
  .topbar {
    position: sticky; top: 0; z-index: 20;
    backdrop-filter: blur(18px); -webkit-backdrop-filter: blur(18px);
    background: rgba(255,255,255,.82); border-bottom: 1px solid var(--line);
  }
  .topbar-inner { max-width: 1200px; margin: 0 auto; padding: 14px 20px 10px; }
  .brand { display: flex; align-items: baseline; gap: 12px; flex-wrap: wrap; }
  .brand h1 { font-size: 19px; margin: 0; letter-spacing: .3px; cursor: pointer; }
  .brand h1 .grad {
    background: linear-gradient(90deg, var(--accent), var(--accent2));
    -webkit-background-clip: text; background-clip: text; color: transparent;
  }
  .brand .tagline { color: var(--muted); font-size: 12.5px; }
  .brand .spacer { flex: 1; }
  .view-switch { display: flex; gap: 4px; background: var(--panel-soft); border: 1px solid var(--line); border-radius: 999px; padding: 3px; }
  .view-switch button {
    background: transparent; color: var(--muted); border: none; border-radius: 999px;
    padding: 6px 16px; font-size: 13px; font-weight: 500; cursor: pointer; transition: all .18s;
  }
  .view-switch button.active { color: #fff; background: linear-gradient(90deg, var(--accent), var(--accent2)); box-shadow: 0 2px 8px rgba(61,110,247,.35); }
  main { max-width: 1200px; margin: 0 auto; padding: 10px 20px 60px; }
  .meta-bar { display: flex; align-items: center; gap: 12px; margin: 14px 0 6px; color: var(--muted); font-size: 12.5px; flex-wrap: wrap; }
  .meta-bar .dot { width: 7px; height: 7px; border-radius: 50%; background: var(--ok); box-shadow: 0 0 0 3px rgba(22,163,74,.15); }
  .meta-bar .dot.err { background: #ef4444; box-shadow: 0 0 0 3px rgba(239,68,68,.15); }
  .btn {
    margin-left: auto; background: var(--panel); color: var(--text); border: 1px solid var(--line);
    border-radius: 999px; padding: 7px 16px; font-size: 13px; font-weight: 500; cursor: pointer;
    transition: all .18s; box-shadow: var(--shadow);
  }
  .btn:hover { border-color: rgba(61,110,247,.45); color: var(--accent); transform: translateY(-1px); }
  .btn:disabled { opacity: .5; cursor: default; transform: none; }
  .search-wrap { position: relative; margin: 10px 0 4px; }
  .search-wrap input {
    width: 100%; background: var(--panel); border: 1px solid var(--line); color: var(--text);
    border-radius: 12px; padding: 10px 14px 10px 38px; font-size: 14px; outline: none;
    transition: border-color .2s, box-shadow .2s; box-shadow: var(--shadow);
  }
  .search-wrap input:focus { border-color: rgba(61,110,247,.55); box-shadow: 0 0 0 4px rgba(61,110,247,.12); }
  .search-wrap svg { position: absolute; left: 12px; top: 50%; transform: translateY(-50%); opacity: .4; }

  /* 游戏网格 */
  .games-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(210px, 1fr)); gap: 14px; margin-top: 14px; }
  .game-card {
    background: var(--panel); border: 1px solid var(--line); border-radius: var(--radius);
    padding: 14px; cursor: pointer; transition: transform .2s, box-shadow .2s, border-color .2s;
    display: flex; flex-direction: column; gap: 10px; animation: rise .35s ease both; box-shadow: var(--shadow);
  }
  .game-card:hover { transform: translateY(-4px); box-shadow: var(--shadow-lg); border-color: rgba(61,110,247,.4); }
  .game-card.featured { border-color: rgba(22,163,74,.3); }
  @keyframes rise { from { opacity: 0; transform: translateY(10px); } to { opacity: 1; transform: none; } }
  .game-top { display: flex; align-items: center; gap: 12px; }
  .game-top img.icon { width: 52px; height: 52px; border-radius: 13px; object-fit: cover; background: var(--panel-soft); box-shadow: 0 2px 8px rgba(16,24,40,.12); }
  .game-top .icon-ph {
    width: 52px; height: 52px; border-radius: 13px;
    background: linear-gradient(135deg, rgba(61,110,247,.14), rgba(139,92,246,.14));
    display: flex; align-items: center; justify-content: center; color: var(--accent); font-size: 20px; font-weight: 700;
  }
  .game-name { font-size: 14px; font-weight: 650; line-height: 1.35; }
  .hit-count { font-size: 12px; color: var(--muted); margin-top: 3px; }
  .hit-count b { color: var(--ok); font-size: 14px; }
  .zero { opacity: .6; }

  /* 游戏详情 */
  .back {
    display: inline-flex; align-items: center; gap: 6px; color: var(--text);
    background: var(--panel); border: 1px solid var(--line); border-radius: 999px;
    font-size: 13px; font-weight: 600; cursor: pointer; padding: 8px 18px; margin-top: 14px;
    position: relative; z-index: 2; touch-action: manipulation; user-select: none;
    -webkit-tap-highlight-color: transparent; box-shadow: var(--shadow); transition: all .18s;
  }
  .back:hover { color: var(--accent); border-color: rgba(61,110,247,.45); transform: translateY(-1px); }
  .detail-head { display: flex; align-items: center; gap: 16px; margin: 12px 0 4px; }
  .detail-head img.icon { width: 72px; height: 72px; border-radius: 18px; object-fit: cover; background: var(--panel-soft); box-shadow: 0 8px 24px rgba(16,24,40,.14); }
  .detail-head h2 { margin: 0 0 4px; font-size: 20px; }
  .detail-head .sub { color: var(--muted); font-size: 13px; }
  .hit-banner {
    margin: 14px 0; border-radius: 14px; padding: 12px 16px; font-size: 14px;
    background: linear-gradient(90deg, rgba(22,163,74,.08), rgba(61,110,247,.06));
    border: 1px solid rgba(22,163,74,.22); box-shadow: var(--shadow);
  }
  .hit-banner b { color: var(--ok); }
  .country-chips { display: flex; flex-wrap: wrap; gap: 8px; margin: 12px 0 4px; }
  .cc {
    display: inline-flex; align-items: center; gap: 6px; background: var(--panel); color: var(--muted);
    border: 1px solid var(--line); border-radius: 999px; padding: 6px 14px; font-size: 13px;
    cursor: pointer; transition: transform .12s, box-shadow .18s, border-color .18s, color .18s;
    box-shadow: var(--shadow); font-weight: 500; user-select: none;
  }
  .cc:active { transform: scale(.96); box-shadow: none; }
  .cc .n { font-size: 11px; background: var(--panel-soft); border-radius: 999px; padding: 1px 7px; }
  .cc.active .n { background: rgba(255,255,255,.25); color: #fff; }
  .cc.hit { color: var(--text); border-color: rgba(22,163,74,.35); }
  .cc.active { color: #fff; border-color: transparent; background: linear-gradient(90deg, var(--accent), var(--accent2)); }
  .status-filter { display: flex; flex-wrap: wrap; gap: 8px; margin: 12px 0 4px; }
  .status-filter button {
    display: inline-flex; align-items: center; gap: 6px; background: var(--panel); color: var(--muted);
    border: 1px solid var(--line); border-radius: 999px; padding: 6px 14px; font-size: 13px;
    cursor: pointer; transition: transform .12s, box-shadow .18s, border-color .18s, color .18s;
    box-shadow: var(--shadow); font-weight: 500; user-select: none;
  }
  .status-filter button:active { transform: scale(.96); box-shadow: none; }
  .status-filter button.active { color: #fff; border-color: transparent; background: linear-gradient(90deg, var(--accent), var(--accent2)); }
  .status-filter .n { font-size: 11px; border-radius: 999px; padding: 1px 7px; background: var(--panel-soft); }
  .status-filter button.active .n { background: rgba(255,255,255,.24); color: #fff; }
  .cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(300px, 1fr)); gap: 18px; margin-top: 12px; }
  .card {
    background: var(--panel); border: 1px solid var(--line); border-radius: var(--radius);
    overflow: hidden; transition: transform .22s, box-shadow .22s, border-color .22s;
    animation: rise .35s ease both; box-shadow: var(--shadow);
  }
  .card:hover { transform: translateY(-4px); box-shadow: var(--shadow-lg); border-color: rgba(61,110,247,.4); }
  .cover-wrap { position: relative; aspect-ratio: 16/9; background: var(--panel-soft); }
  .cover-wrap img.cover, .cover-wrap video.cover { width: 100%; height: 100%; object-fit: cover; display: block; }
  .cover-wrap.icon-cover {
    display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 12px;
    background: linear-gradient(135deg, #eef3ff 0%, #f7f0ff 100%);
  }
  .cover-wrap.icon-cover img.big-icon {
    width: 84px; height: 84px; border-radius: 20px; object-fit: cover;
    background: #fff; box-shadow: 0 8px 24px rgba(16,24,40,.16), 0 0 0 1px rgba(16,24,40,.05);
  }
  .cover-wrap.icon-cover .icon-label {
    font-size: 13px; font-weight: 600; color: var(--text); max-width: 80%;
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  }
  .cover-wrap .fallback {
    position: absolute; inset: 0; display: flex; align-items: center; justify-content: center;
    background: linear-gradient(135deg, rgba(61,110,247,.1), rgba(139,92,246,.1)); color: var(--muted); font-size: 13px;
  }
  .card .body { padding: 12px 14px 14px; display: flex; gap: 12px; align-items: center; }
  .card img.icon { width: 52px; height: 52px; border-radius: 13px; object-fit: cover; background: var(--panel-soft); flex: 0 0 auto; box-shadow: 0 2px 8px rgba(16,24,40,.12); }
  .card .txt { min-width: 0; }
  .card .title { font-size: 14.5px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .card .sub { color: var(--muted); font-size: 12px; margin-top: 3px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .card .activity-title { color: var(--text); font-weight: 600; }
  .badge {
    display: inline-flex; align-items: center; gap: 5px; font-size: 11px; border-radius: 999px; padding: 3px 10px; margin-top: 7px;
    background: rgba(61,110,247,.08); color: var(--accent); border: 1px solid rgba(61,110,247,.22); font-weight: 500;
  }
  .rank {
    position: absolute; top: 10px; left: 10px; font-size: 11px; font-weight: 700; color: #fff;
    background: rgba(15,23,42,.55); backdrop-filter: blur(8px); border-radius: 999px; padding: 3px 9px;
  }
  .rank.games { background: rgba(61,110,247,.85); }
  .rank.today { background: rgba(139,92,246,.85); }
  .skel-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(210px, 1fr)); gap: 14px; margin-top: 14px; }
  .skel { border-radius: var(--radius); height: 150px; }
  .skel {
    background: linear-gradient(100deg, var(--panel-soft) 40%, #e9edf5 50%, var(--panel-soft) 60%);
    background-size: 200% 100%; animation: shimmer 1.3s infinite linear;
  }
  @keyframes shimmer { from { background-position: 130% 0; } to { background-position: -70% 0; } }
  .empty, .error { color: var(--muted); padding: 60px 0; text-align: center; font-size: 14px; }
  .error { color: #ef4444; }
  footer { text-align: center; color: var(--muted); font-size: 12px; padding: 24px 0 40px; }
  @media (max-width: 640px) {
    .games-grid { grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); }
    .cards { grid-template-columns: 1fr; }
    main { padding: 6px 14px 50px; }
    .topbar-inner { padding: 12px 14px 8px; }
  }
</style>

</head>
<body>
<div class="topbar">
  <div class="topbar-inner">
    <div class="brand">
      <h1 id="homeBtn">AppExpo <span class="grad">Online</span></h1>
      <span class="tagline" id="tagline">心动游戏 · App Store 推荐展位监控</span>
      <span class="spacer"></span>
      <div class="view-switch">
        <button id="viewGames" class="active">本周上榜游戏</button>
        <button id="viewHistory">游戏上榜历史</button>
      </div>
    </div>
  </div>
</div>
<main>
  <div id="gamesView">
    <div class="meta-bar">
      <span class="dot" id="dot"></span><span id="meta">加载中…</span>
      ${staticMode ? "" : '<button class="btn" id="refreshOverview">⟳ 重新采集全部 18 区</button>'}
    </div>
    <div class="search-wrap">
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/></svg>
      <input id="search" type="search" placeholder="搜索心动游戏名 / App ID…">
    </div>
    <div id="gamesWrap"></div>
  </div>
  <div id="detailView" style="display:none;">
    <button class="back" id="backBtn">← 返回游戏列表</button>
    <div class="detail-head" id="detailHead"></div>
    <div class="hit-banner" id="hitBanner"></div>
    <div class="country-chips" id="countryChips"></div>
    <div class="status-filter" id="statusFilter"></div>
    <div id="detailCards"></div>
    <div id="historySection"></div>
  </div>
  <div id="historyView" style="display:none;">
    <div class="meta-bar">
      <span class="dot" id="dot4"></span><span id="meta4">选择一个游戏查看历史上榜记录</span>
    </div>
    <div class="search-wrap" style="margin-top:10px;">
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/></svg>
      <input id="histSearch" type="search" placeholder="搜索心动游戏名 / App ID…">
    </div>
    <div class="games-grid" id="histGames" style="margin-top:12px;"></div>
  </div>
  <div id="historyDetailView" style="display:none;">
    <button class="back" id="historyBackBtn">← 返回历史游戏列表</button>
    <div class="detail-head" id="historyDetailHead"></div>
    <div class="meta-bar">
      <span class="dot" id="historyDetailDot"></span><span id="historyDetailMeta">加载历史…</span>
    </div>
    <div class="country-chips" id="historyCountryChips"></div>
    <div id="histTimeline"></div>
  </div>
</main>
<footer>AppExpo Online · 数据来自 App Store 公开网页数据</footer>
<script>
const COUNTRIES = ${countriesJson};
const SNAPSHOT = ${snapshotJson};
const STATIC_MODE = ${staticMode ? "true" : "false"};
const STATIC_DATA_URL = ${JSON.stringify(staticDataUrl)};
let currentGame = null;
let currentCountry = "CN";
let currentStatusFilter = "all";
let detailItems = [];
let overviewData = null;
let staticData = null;

function el(id) { return document.getElementById(id); }
const DISPLAY_GAME_NAME_OVERRIDES = {
  "火山的女儿：再度重逢": "火山的女儿",
  "气球塔防6-超人气塔防手游": "气球塔防6",
};
function displayGameName(value) {
  const text = String(value || "");
  return DISPLAY_GAME_NAME_OVERRIDES[text] || text;
}
function escapeHtml(text) {
  return String(text ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
}

// 封面块：有实际大图就优先展示大图，没有大图才退回 App 图标。
function coverBlock(it, rankHtml) {
  if (it.video) {
    return '<div class="cover-wrap">' + (rankHtml || "")
      + '<video class="cover" controls playsinline preload="metadata"' + (it.image ? ' poster="' + escapeHtml(it.image) + '"' : '') + '>'
      + '<source src="' + escapeHtml(it.video) + '"></video></div>';
  }
  if (it.image) {
    return '<div class="cover-wrap">' + (rankHtml || "") + '<img class="cover" loading="lazy" src="' + escapeHtml(it.image) + '" alt="" onerror="this.remove()"></div>';
  }
  const label = displayGameName(it.appTitle || it.whitelistName || it.title || it.sectionTitle || "");
  return '<div class="cover-wrap icon-cover">' + (rankHtml || "")
    + (it.appIcon ? '<img class="big-icon" loading="lazy" src="' + it.appIcon + '" alt="" onerror="this.remove()">' : '<div class="icon-ph" style="width:84px;height:84px;border-radius:20px;font-size:30px;">' + escapeHtml(label[0] || "?") + '</div>')
    + '<div class="icon-label">' + escapeHtml(label) + '</div>'
    + '</div>';
}
function placementTextBlock(it) {
  const rawSectionTitle = String(it.sectionTitle || "").trim();
  const technicalSectionTitles = new Set(["editorialCard", "smallLockup", "appTrailerLockup", "顶部轮播"]);
  const sectionTitle = technicalSectionTitles.has(rawSectionTitle) ? "" : rawSectionTitle;
  const activityTitle = String(it.title || "").trim();
  const subtitle = String(it.subtitle || it.sectionSubtitle || "").trim();
  const mainTitle = sectionTitle || activityTitle;
  const showActivityTitle = Boolean(sectionTitle && activityTitle && activityTitle !== sectionTitle);
  const showSubtitle = subtitle && subtitle !== activityTitle;
  const capturedAt = formatCapturedAt(it.capturedAt);
  return '<div class="title">' + escapeHtml(mainTitle) + '</div>'
    + (showActivityTitle ? '<div class="sub activity-title">' + escapeHtml(activityTitle) + '</div>' : '')
    + (showSubtitle ? '<div class="sub">' + escapeHtml(subtitle) + '</div>' : '')
    + (capturedAt ? '<div class="sub capture-time">抓取时间：' + escapeHtml(capturedAt) + '</div>' : '');
}
function formatCapturedAt(value) {
  const date = new Date(value);
  if (!value || Number.isNaN(date.getTime())) return "";
  try {
    return new Intl.DateTimeFormat("zh-CN", {
      timeZone: "Asia/Shanghai", month: "numeric", day: "numeric",
      hour: "2-digit", minute: "2-digit", hour12: false,
    }).format(date);
  } catch {
    return "";
  }
}
function skeletonGames(n) {
  let html = '<div class="skel-grid">';
  for (let i = 0; i < (n || 12); i++) html += '<div class="skel"></div>';
  return html + '</div>';
}

// ---------- 视图切换 ----------
function showView(view) {
  el("gamesView").style.display = view === "games" ? "" : "none";
  el("detailView").style.display = view === "detail" ? "" : "none";
  el("historyView").style.display = view === "history" ? "" : "none";
  el("historyDetailView").style.display = view === "history-detail" ? "" : "none";
  el("viewGames").classList.toggle("active", view === "games" || view === "detail");
  el("viewHistory").classList.toggle("active", view === "history" || view === "history-detail");
  el("tagline").textContent = (view === "history" || view === "history-detail") ? "历史上榜记录 · 可以按周翻阅"
    : "心动游戏 · App Store 推荐展位监控";
}

el("viewGames").onclick = () => { showView(currentGame ? "detail" : "games"); if (!overviewData) loadOverview(false); };
el("viewHistory").onclick = () => {
  if (location.hash !== "#history") location.hash = "history";
  else handleHashRoute();
};
function returnToGameList(event) {
  event?.preventDefault();
  event?.stopPropagation();
  currentGame = null;
  showView("games");
  requestAnimationFrame(() => window.scrollTo({ left: 0, top: 0, behavior: "auto" }));
}
el("homeBtn").onclick = returnToGameList;
el("backBtn").addEventListener("click", returnToGameList);
el("historyBackBtn").addEventListener("click", () => {
  if (location.hash !== "#history") location.hash = "history";
  else handleHashRoute();
});

// ---------- 游戏列表 ----------
async function loadOverview(force) {
  el("gamesWrap").innerHTML = skeletonGames();
  el("meta").textContent = "加载中…";
  try {
    if (STATIC_MODE) {
      const response = await fetch(STATIC_DATA_URL, { cache: "no-store" });
      staticData = await response.json();
      overviewData = staticData.overview || staticData;
    } else {
      // 页面只读取已保存的数据，不触发采集（采集由 /api/collect 独立进行）
      const response = await fetch("/api/overview" + (force ? "?force=1" : ""));
      overviewData = await response.json();
    }
  } catch (e) {
    overviewData = { at: Date.now(), games: [], error: String(e) };
  }
  renderGames();
}

function currentGameList() {
  const keyword = el("search").value.trim().toLowerCase();
  return (overviewData?.games || [])
    .filter((g) => g.total > 0)
    .filter((g) => !keyword || [g.name, ...g.appIds].join(" ").toLowerCase().includes(keyword));
}

function renderGames() {
  const keyword = el("search").value.trim().toLowerCase();
  const wrap = el("gamesWrap");
  if (overviewData?.error) {
    wrap.innerHTML = '<div class="error">采集失败：' + escapeHtml(overviewData.error) + '</div>';
    el("dot").classList.add("err");
    el("meta").textContent = "更新失败";
    return;
  }
  el("dot").classList.remove("err");
  const games = currentGameList();
  const featuredTotal = (overviewData?.games || []).filter((g) => g.total > 0).length;
  void featuredTotal;
  if (!games.length) {
    wrap.innerHTML = '<div class="empty">' + (keyword ? "没有匹配「" + escapeHtml(keyword) + "」的游戏" : "暂无数据") + '</div>';
    el("meta").textContent = "共 0 个游戏";
    return;
  }
  const newGames = games.filter((g) => g.newTotal > 0);
  el("meta").textContent = "本周全部上榜游戏：" + games.length + " 个"
    + " · 新增展位的游戏：" + newGames.length + " 个"
    + " · 更新于 " + new Date(overviewData.at).toLocaleString();
  wrap.innerHTML = '<div class="games-grid">' + games.map((g) => {
    const isNew = g.newTotal > 0;
    return '<div class="game-card' + (isNew ? " featured" : "") + '" data-key="' + escapeHtml(g.key) + '">'
      + '<div class="game-top">'
      + (g.icon ? '<img class="icon" loading="lazy" src="' + g.icon + '" alt="" onerror="this.remove()">' : '<div class="icon-ph">' + escapeHtml((displayGameName(g.name) || "?")[0]) + '</div>')
      + '<div><div class="name game-name">' + escapeHtml(displayGameName(g.name)) + '</div>'
      + '<div class="hit-count">'
            + (g.total === 0
        ? '<b>0</b> 个展位 · 本周未上榜'
        : '本周上榜 <b>' + g.total + '</b> 个展位<br>本周新增 <b>' + g.newTotal + '</b> 个')
      + '</div></div></div>'
      + '</div>';
  }).join("") + '</div>';
  wrap.querySelectorAll(".game-card").forEach((card) => {
    card.onclick = () => openGame(card.dataset.key);
  });
}

// ---------- 游戏详情 ----------
function openGame(key) {
  currentGame = (overviewData?.games || []).find((g) => g.key === key);
  if (!currentGame) return;
  currentCountry = "ALL";
  currentStatusFilter = "all";
  detailItems = [];
  showView("detail");
  const hits = Object.keys(currentGame.countries || {});
  const hitCountries = COUNTRIES
    .filter((country) => (currentGame.countries[country.code] || []).length > 0)
    .sort((a, b) => {
      const countDiff = (currentGame.countries[b.code] || []).length - (currentGame.countries[a.code] || []).length;
      if (countDiff) return countDiff;
      if (a.code === "CN") return -1;
      if (b.code === "CN") return 1;
      return a.localName.localeCompare(b.localName);
    });
  el("detailHead").innerHTML =
    (currentGame.icon ? '<img class="icon" src="' + currentGame.icon + '" alt="" onerror="this.remove()">' : '<div class="icon-ph">' + escapeHtml((displayGameName(currentGame.name) || "?")[0]) + '</div>')
    + '<div><h2>' + escapeHtml(displayGameName(currentGame.name)) + '</h2><div class="sub">App ID: ' + currentGame.appIds.join(" / ") + '</div></div>';
  el("hitBanner").innerHTML = currentGame.total > 0
    ? 'Games 页 ' + currentGame.gamesCount + ' 个展位' + (currentGame.gamesNew ? '，本周新增 ' + currentGame.gamesNew : '') + '；Today 页 ' + currentGame.todayCount + ' 个展位' + (currentGame.todayNew ? '，本周新增 ' + currentGame.todayNew : '') + '。覆盖 <b>' + hits.length + ' / 18</b> 个国家 / 地区'
    : '当前 18 个国家 / 地区暂无推荐位';
  el("countryChips").innerHTML = '<button class="cc hit' + (currentCountry === "ALL" ? " active" : "") + '" data-code="ALL">全部国家<span class="n">' + currentGame.total + '</span></button>'
    + hitCountries.map((c) => {
      const n = (currentGame.countries[c.code] || []).length;
      return '<button class="cc hit' + (c.code === currentCountry ? " active" : "") + '" data-code="' + c.code + '">' + c.localName + '<span class="n">' + n + '</span></button>';
    }).join("");
  el("countryChips").querySelectorAll(".cc").forEach((btn) => {
    btn.onclick = () => {
      if (btn.dataset.code === currentCountry) return; // 重复点击不刷新
      currentCountry = btn.dataset.code;
      el("countryChips").querySelectorAll(".cc").forEach((b) => b.classList.toggle("active", b.dataset.code === currentCountry));
      renderGameCountry();
    };
  });
  renderGameCountry();
  historyGame = currentGame;
}

// ---------- 游戏详情本周展位 ----------
function placementDisplayOrder(a, b) {
  const pageRank = (a?.page === "today" ? 0 : 1) - (b?.page === "today" ? 0 : 1);
  if (pageRank) return pageRank;
  const mediaRank = (a?.mediaMode === "icon" ? 1 : 0) - (b?.mediaMode === "icon" ? 1 : 0);
  if (mediaRank) return mediaRank;
  return (a?.modulePosition || 0) - (b?.modulePosition || 0) || (a?.position || 0) - (b?.position || 0);
}

function isNewThisWeek(item) {
  return item.status === "new" || item.status === "return";
}

function renderStatusFilter(items) {
  const newCount = items.filter(isNewThisWeek).length;
  const ongoingCount = items.filter((item) => item.status === "ongoing").length;
  const options = [
    ["all", "本周全部", items.length],
    ["new", "本周上新", newCount],
    ["ongoing", "上周已有", ongoingCount],
  ];
  el("statusFilter").innerHTML = options.map(([key, label, count]) =>
    '<button class="' + (currentStatusFilter === key ? "active" : "") + '" data-status="' + key + '">' + label + '<span class="n">' + count + '</span></button>'
  ).join("");
  el("statusFilter").querySelectorAll("button").forEach((button) => {
    button.onclick = () => {
      currentStatusFilter = button.dataset.status;
      el("statusFilter").querySelectorAll("button").forEach((item) => item.classList.toggle("active", item.dataset.status === currentStatusFilter));
      renderDetailCards();
    };
  });
}

function renderDetailCards() {
  const wrap = el("detailCards");
  const items = detailItems.filter((item) => {
    if (currentStatusFilter === "all") return true;
    return currentStatusFilter === "new" ? isNewThisWeek(item) : item.status === "ongoing";
  });
  if (!items.length) {
    const countryLabel = currentCountry === "ALL" ? "全部国家" : currentCountry + "区";
    const filterLabel = currentStatusFilter === "all"
      ? "本周全部"
      : currentStatusFilter === "ongoing"
        ? "上周已有"
        : "本周上新";
    wrap.innerHTML = '<div class="empty">' + countryLabel + '暂无“' + filterLabel + '”展位，可切换其他筛选。</div>';
    return;
  }
  // 与上榜历史一致的格式：国家小标题 + 大卡片
  const countryGroups = new Map();
  for (const it of items) {
    const code = it._country || currentCountry;
    if (!countryGroups.has(code)) countryGroups.set(code, []);
    countryGroups.get(code).push(it);
  }
  // 排序：命中数量多的国家在前，同数量时中国大陆优先。
  const groupKeys = [...countryGroups.keys()].sort((a, b) => {
    const countDiff = countryGroups.get(b).length - countryGroups.get(a).length;
    if (countDiff) return countDiff;
    if (a === "CN") return -1;
    if (b === "CN") return 1;
    return a.localeCompare(b);
  });
  let html = "";
  for (const code of groupKeys) {
    const list = countryGroups.get(code);
    const localName = (COUNTRIES.find((c) => c.code === code) || {}).localName || code;
    const newCount = list.filter(isNewThisWeek).length;
    html += '<div style="margin:22px 0 4px;font-size:13px;color:var(--muted);font-weight:600;">'
      + escapeHtml(localName) + '　' + list.length + ' 个展位（新 ' + newCount + '）</div>'
      + '<div class="cards">';
    list.sort(placementDisplayOrder);
    for (const it of list) {
      const pageLabel = it.page === "today" ? "Today" : "Games";
      html += '<div class="card"' + (it.status === "ongoing" ? ' style="opacity:.72;"' : '') + '>'
        + coverBlock(it, '<span class="rank ' + (it.page === "today" ? "today" : "games") + '">' + pageLabel + ' #' + (it.position || "") + '</span>')
        + '<div class="body"><div class="txt">' + placementTextBlock(it)
        + (it.status === "new" ? '<span class="badge" style="background:rgba(22,163,74,.1);color:var(--ok);border-color:rgba(22,163,74,.25);">✦ 本周新上榜</span>' : it.status === "return" ? '<span class="badge" style="background:rgba(61,110,247,.1);color:var(--accent);">↻ 回归</span>' : '<span class="badge" style="background:var(--panel-soft);color:var(--muted);">持续（上周已上榜）</span>')
        + '</div></div></div>';
    }
    html += '</div>';
  }
  wrap.innerHTML = html;
}

async function renderGameCountry() {
  const wrap = el("detailCards");
  wrap.innerHTML = '<div class="empty">加载展位数据…</div>';
  let items = [];
  if (currentCountry === "ALL") {
    items = [];
    for (const [code, list] of Object.entries(currentGame?.countries || {})) {
      for (const it of list) items.push({ ...it, _country: code });
    }
    items.sort(placementDisplayOrder);
  } else {
    try {
      const data = STATIC_MODE
        ? ((staticData?.placements || {})[currentCountry] || { items: [] })
        : await (await fetch("/api/placements?country=" + currentCountry)).json();
      const ids = new Set((currentGame?.appIds || []).map(String));
      items = (data.items || []).filter((it) => ids.has(String(it.id))).map((it) => ({ ...it, _country: currentCountry }));
    } catch (e) {
      wrap.innerHTML = '<div class="error">加载失败：' + escapeHtml(String(e)) + '</div>';
      return;
    }
  }
  detailItems = items;
  renderStatusFilter(detailItems);
  renderDetailCards();
}

// ---------- 上榜历史独立页 ----------
let historyGame = null;
let historyData = null;
let historyCountry = "ALL";

function renderHistoryGames() {
  const keyword = (el("histSearch")?.value || "").trim().toLowerCase();
  const games = (overviewData?.games || []).filter((g) => g.total > 0)
    .filter((g) => !keyword || [g.name, ...g.appIds].join(" ").toLowerCase().includes(keyword));
  el("histGames").innerHTML = games.length
    ? games.map((g) =>
      '<div class="game-card' + (historyGame?.key === g.key ? " featured" : "") + '" data-key="' + escapeHtml(g.key) + '" style="padding:10px 12px;">'
      + '<div class="game-top">'
      + (g.icon ? '<img class="icon" loading="lazy" src="' + g.icon + '" alt="" onerror="this.remove()">' : '<div class="icon-ph">' + escapeHtml((displayGameName(g.name) || "?")[0]) + '</div>')
      + '<div class="name game-name">' + escapeHtml(displayGameName(g.name)) + '</div></div></div>'
    ).join("")
    : '<div class="empty">还没有心动游戏上榜（等首次采集完成）</div>';
  el("histGames").querySelectorAll(".game-card").forEach((card) => {
    card.onclick = () => {
      const key = card.dataset.key;
      const target = "#history-game=" + encodeURIComponent(key);
      if (location.hash === target) handleHashRoute();
      else location.hash = target;
    };
  });
}

el("histSearch").addEventListener("input", renderHistoryGames);

function renderHistoryDetailHead() {
  const game = historyGame;
  if (!game) return;
  el("historyDetailHead").innerHTML =
    (game.icon ? '<img class="icon" src="' + escapeHtml(game.icon) + '" alt="" onerror="this.remove()">' : '<div class="icon-ph">' + escapeHtml((displayGameName(game.name) || "?")[0]) + '</div>')
    + '<div><h2>' + escapeHtml(displayGameName(game.name)) + '</h2><div class="sub">App ID: ' + (game.appIds || []).join(" / ") + '</div></div>';
  el("historyDetailMeta").textContent = "加载历史…";
}

function openHistoryDetail(key) {
  const game = (overviewData?.games || []).find((g) => g.key === key);
  if (!game) {
    if (location.hash !== "#history") location.hash = "history";
    return;
  }
  historyGame = game;
  historyData = null;
  historyCountry = "ALL";
  showView("history-detail");
  renderHistoryDetailHead();
  requestAnimationFrame(() => window.scrollTo({ left: 0, top: 0, behavior: "auto" }));
  loadHistoryPage(game.key);
}

async function loadHistoryPage(key) {
  const wrap = el("histTimeline");
  wrap.innerHTML = '<div class="empty">加载历史…</div>';
  try {
    if (STATIC_MODE) {
      historyData = (staticData?.historyPages || {})[key] || { key, name: historyGame?.name || "", batches: [], totalBatches: 0 };
    } else {
      const response = await fetch("/api/history-page?key=" + encodeURIComponent(key));
      historyData = await response.json();
    }
  } catch (e) {
    historyData = { error: String(e), batches: [] };
  }
  renderHistoryCountryFilter();
  renderHistoryTimeline();
}

function historyVisibleItems(batch) {
  const items = batch?.items || [];
  if (historyCountry === "ALL") return items;
  return items.map((item) => ({
    ...item,
    countries: (item.countries || []).filter((country) => country.country === historyCountry),
  })).filter((item) => item.countries.length);
}

function renderHistoryCountryFilter() {
  const wrap = el("historyCountryChips");
  if (!wrap) return;
  const counts = new Map();
  let allCount = 0;
  for (const batch of historyData?.batches || []) {
    for (const item of batch.items || []) {
      allCount += 1;
      for (const country of item.countries || []) {
        counts.set(country.country, (counts.get(country.country) || 0) + 1);
      }
    }
  }
  const codes = [...counts.keys()].sort((a, b) => {
    const countDiff = (counts.get(b) || 0) - (counts.get(a) || 0);
    if (countDiff) return countDiff;
    if (a === "CN") return -1;
    if (b === "CN") return 1;
    return a.localeCompare(b);
  });
  const button = (code, label, count) => '<button class="cc hit' + (historyCountry === code ? " active" : "") + '" data-history-country="' + code + '">' + label + '<span class="n">' + count + '</span></button>';
  wrap.innerHTML = button("ALL", "全部国家", allCount) + codes.map((code) => {
    const country = COUNTRIES.find((item) => item.code === code);
    return button(code, country?.localName || code, counts.get(code) || 0);
  }).join("");
  wrap.querySelectorAll("button[data-history-country]").forEach((btn) => {
    btn.onclick = () => {
      historyCountry = btn.dataset.historyCountry;
      wrap.querySelectorAll("button[data-history-country]").forEach((item) => item.classList.toggle("active", item.dataset.historyCountry === historyCountry));
      renderHistoryTimeline();
    };
  });
}

function renderHistoryCards(batch) {
  let html = "";
  const countryGroups = new Map(); // country -> [{item, position}]
  for (const it of historyVisibleItems(batch)) {
    for (const c of it.countries) {
      if (!countryGroups.has(c.country)) countryGroups.set(c.country, []);
      countryGroups.get(c.country).push({ item: it, position: c.position });
    }
  }
  const codes = [...countryGroups.keys()].sort((a, b) => (a === "CN" ? -1 : b === "CN" ? 1 : a.localeCompare(b)));
  for (const code of codes) {
    const list = countryGroups.get(code);
    const localName = (COUNTRIES.find((c) => c.code === code) || {}).localName || code;
    const newCount = list.filter((e) => e.item.historyStatus === "new").length;
    list.sort((a, b) => placementDisplayOrder(a.item, b.item));
    html += '<div style="margin:22px 0 4px;font-size:13px;color:var(--muted);font-weight:600;">'
      + escapeHtml(localName) + '　' + list.length + ' 个展位' + (newCount ? '（新 ' + newCount + '）' : '（与上次相同）') + '</div>'
      + '<div class="cards">';
    for (const { item: it, position } of list) {
      html += '<div class="card"' + (it.historyStatus === "ongoing" ? ' style="opacity:.72;"' : '') + '>'
        + coverBlock(it, '<span class="rank ' + (it.page === "today" ? "today" : "games") + '">' + (it.page === "today" ? "Today" : "Games") + ' #' + (position || "") + '</span>')
        + '<div class="body"><div class="txt">' + placementTextBlock(it)
        + (it.historyStatus === "new" ? '<span class="badge" style="background:rgba(22,163,74,.1);color:var(--ok);border-color:rgba(22,163,74,.25);">✦ 本次新出现</span>' : '<span class="badge" style="background:var(--panel-soft);color:var(--muted);">上次已有</span>')
        + '</div></div></div>';
    }
    html += '</div>';
  }
  return html;
}

function weekNumberLabel(weekStart) {
  const d = new Date(weekStart + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + 3);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((d - yearStart) / 86400000 + 1) / 7);
  return "第 " + weekNo + " 周";
}

function weekRangeLabel(weekStart) {
  const start = new Date(weekStart + "T00:00:00Z");
  const end = new Date(start);
  end.setUTCDate(end.getUTCDate() + 6);
  const fmt = (d) => (d.getUTCMonth() + 1) + "-" + d.getUTCDate();
  return weekStart.slice(5) + " ~ " + fmt(end);
}

function imageAssetOf(url) {
  const text = String(url || "");
  const marker = "image/thumb/";
  const start = text.indexOf(marker);
  if (start === -1) return text;
  const rest = text.slice(start + marker.length);
  const slash = rest.indexOf("/");
  return slash === -1 ? rest : rest.slice(0, slash);
}

function placementKeyOf(item) {
  const cleanKey = (value) => String(value || "").replace(/\s+/g, " ").trim().toLowerCase();
  return [
    cleanKey(item.page),
    cleanKey(item.sectionTitle),
    cleanKey(item.appTitle || item.whitelistName || item.id),
    cleanKey(item.title),
  ].join("\x1f");
}

function isoWeekStart(dateStr) {
  const d = new Date(dateStr + "T00:00:00Z");
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() - (day - 1));
  return d.toISOString().slice(0, 10);
}

function localTodayStr() {
  const d = new Date();
  return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
}

function groupBatchesByWeek(batchesLatestFirst = []) {
  const ascending = [...batchesLatestFirst].reverse();
  const weeks = [];
  for (const batch of ascending) {
    if (!batch.date) continue;
    const weekStart = isoWeekStart(batch.date);
    let group = weeks.find((w) => w.weekStart === weekStart);
    if (!group) {
      group = { weekStart, entries: new Map(), captures: [] };
      weeks.push(group);
    }
    if (!group.captures.includes(batch.date)) group.captures.push(batch.date);
    for (const item of batch.items || []) {
      const key = placementKeyOf(item);
      const existing = group.entries.get(key);
      if (existing) {
        for (const c of item.countries || []) {
          const current = existing.countries.get(c.country);
          if (!current || Number(c.position || 0) > Number(current.position || 0)) {
            existing.countries.set(c.country, { country: c.country, position: c.position || 0 });
          }
        }
      } else {
        group.entries.set(key, {
          item,
          countries: new Map((item.countries || []).map((c) => [c.country, { country: c.country, position: c.position || 0 }])),
        });
      }
    }
  }
  return weeks.map((week, index) => {
    const prev = weeks[index - 1] || null;
    const items = [...week.entries.values()].map(({ item, countries }) => ({
      ...item,
      historyStatus: prev && prev.entries.has(placementKeyOf(item)) ? "ongoing" : "new",
      countries: [...countries.values()].sort((a, b) => (a.country === "CN" ? -1 : b.country === "CN" ? 1 : a.country.localeCompare(b.country))),
    }));
    items.sort((a, b) => Number(a.modulePosition || 0) - Number(b.modulePosition || 0) || Number(a.position || 0) - Number(b.position || 0));
    return { weekStart: week.weekStart, captures: week.captures, items };
  }).reverse();
}

function renderHistoryTimeline() {
  const wrap = el("histTimeline");
  if (historyData?.error) { wrap.innerHTML = '<div class="error">' + escapeHtml(historyData.error) + '</div>'; return; }
  const batches = historyData?.batches || [];
  if (!batches.length) {
    wrap.innerHTML = '<div class="empty">暂无历史快照（从部署后开始积累）</div>';
    el("historyDetailMeta").textContent = (historyData?.name || "") + " · 共 0 个统计周期";
    return;
  }
  const weeks = groupBatchesByWeek(batches);
  const currentWeekStart = isoWeekStart(localTodayStr());
  if (!weeks.length || weeks[0].weekStart !== currentWeekStart) {
    weeks.unshift({ weekStart: currentWeekStart, captures: [], items: [] });
  }
  let html = "";
  weeks.forEach((week, idx) => {
    const collapsed = idx > 0; // 最新一周默认展开
    const visibleItems = historyVisibleItems(week);
    const newCount = visibleItems.filter((it) => it.historyStatus === "new").length;
    html += '<div class="section" style="margin-top:26px;">'
      + '<div class="section-head" style="cursor:pointer;" onclick="toggleWeek(this)">'
      + '<div class="week-title" style="font-size:20px;font-weight:700;color:var(--text);">' + (collapsed ? "▸" : "▾") + ' ' + weekNumberLabel(week.weekStart) + '（' + weekRangeLabel(week.weekStart) + '）' + (collapsed ? '<span style="font-size:13px;color:var(--muted);font-weight:500;">（点击展开）</span>' : '') + '</div>'
      + '<div style="font-size:13px;color:var(--muted);margin-top:4px;font-weight:500;padding-left:20px;">' + visibleItems.length + ' 个展位（新 ' + newCount + '）</div><span class="line"></span>'
      + '</div>'
      + '<div class="week-body" style="display:' + (collapsed ? "none" : "") + ';">'
      + renderHistoryCards(week)
      + (visibleItems.length ? "" : '<div class="empty">' + (historyCountry === "ALL" ? "本周末开始采集，等自动采集入库。" : "该国家本周暂无上榜展位。") + '</div>')
      + '</div></div>';
  });
  wrap.innerHTML = html;
  el("historyDetailMeta").textContent = (historyData?.name || "") + " · 共 " + weeks.length + " 个统计周期 · 默认展开最新一周";
}

function toggleWeek(headEl) {
  const body = headEl.nextElementSibling; // 紧跟标题的 week-body 内容区
  if (!body) return;
  const collapsed = body.style.display === 'none';
  body.style.display = collapsed ? '' : 'none';
  const title = headEl.querySelector('.week-title');
  if (title) {
    const nowCollapsed = !collapsed; // 切换后的状态
    title.textContent = title.textContent.replace(collapsed ? '▸' : '▾', nowCollapsed ? '▸' : '▾');
    const hasExpandNote = title.textContent.includes('（点击展开）');
    if (nowCollapsed && !hasExpandNote) {
      title.innerHTML = title.textContent + '<span style="font-size:13px;color:var(--muted);font-weight:500;">（点击展开）</span>';
    } else if (!nowCollapsed && hasExpandNote) {
      title.textContent = title.textContent.replace('（点击展开）', '');
    }
  }
}

el("search").addEventListener("input", renderGames);
if (!STATIC_MODE) {
  el("refreshOverview").onclick = async () => {
    el("refreshOverview").disabled = true;
    el("meta").textContent = "重新采集中（约 5-20 秒）…";
    try { await fetch("/api/collect"); } catch {}
    await loadOverview(true);
    el("refreshOverview").disabled = false;
  };
}

// 浏览器刷新时回到首页；页面内点击历史/详情仍通过 hash 正常导航。
const navigationEntry = performance.getEntriesByType("navigation")[0];
if (navigationEntry?.type === "reload" && location.hash) {
  history.replaceState(history.state, "", location.pathname + location.search);
}
showView("games");
// URL hash 路由：#history / #history-game=<key> / #game=<key>
function hashRouteValue() {
  const raw = String(location.hash || "").replace(/^#/, "");
  try { return decodeURIComponent(raw); } catch { return raw; }
}
function handleHashRoute() {
  const hash = hashRouteValue();
  if (hash === "history") {
    historyGame = null;
    historyData = null;
    showView("history");
    if (overviewData) renderHistoryGames();
    return;
  }
  if (hash.startsWith("history-game=")) {
    if (overviewData) openHistoryDetail(hash.slice("history-game=".length));
    return;
  }
  if (hash.startsWith("game=")) {
    const key = hash.slice(5);
    const game = (overviewData?.games || []).find((item) => item.key === key);
    if (game) openGame(key);
    return;
  }
  showView("games");
}
window.addEventListener("hashchange", handleHashRoute);
if (STATIC_MODE) {
  loadOverview(false).then(handleHashRoute);
} else if (SNAPSHOT && SNAPSHOT.games && SNAPSHOT.games.length) {
  overviewData = SNAPSHOT;
  renderGames();
  handleHashRoute();
} else {
  loadOverview(false).then(handleHashRoute);
}
if (!STATIC_MODE) setInterval(() => { if (overviewData) loadOverview(false); }, 60 * 60 * 1000); // 在线 Worker 模式页面只读刷新
</script>
</body>
</html>`;
}

async function handleJson(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;
    const kv = getKv(env, request);
    void kv;

    if (path === "/" || path === "/index.html") {
      // 首页只读取最近一轮完整采集结果；采集由定时任务或明确的采集请求执行。
      let snapshot = null;
      try {
        const overview = await buildOverview(kv, false);
        snapshot = { ...overview, country: "CN" };
      } catch {
        const cached = cache.get("CN");
        snapshot = cached && !cached.error ? { ...cached, country: "CN" } : null;
      }
      return new Response(renderPage(snapshot), { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
    }

    if (path === "/api/placements") {
      const code = String(url.searchParams.get("country") || "CN").toUpperCase();
      if (!COUNTRIES[code]) return handleJson({ error: "未知国家: " + code }, 400);
      const force = url.searchParams.get("force") === "1" || url.searchParams.get("refresh") === "1";
      if (force) {
        if (!collectKeyConfigured(env)) return handleJson({ error: "未配置采集密钥" }, 503);
        if (!hasCollectKey(request, env)) return handleJson({ error: "采集密钥无效" }, 401);
        // 实时采集：抓 Apple 并写 KV，返回最新
        const result = await captureCountry(code, true, kv);
        return handleJson(result);
      }
      // 默认读取本周周一到周日的合并快照，状态与总览使用同一套国家维度判断。
      const snaps = await loadAllSnapshots(kv);
      const currentWeek = isoWeekOf(localDateStr());
      const history = buildHistoryByCountry(snaps, currentWeek);
      const weeklyByCountry = mergeWeeklyItemsByCountry(snaps, currentWeek);
      const weeklyItems = [...(weeklyByCountry.get(code)?.values() || [])];
      const currentWeekDates = snaps
        .filter((snap) => snap.country === code && (snap.week || isoWeekOf(snap.date)) === currentWeek)
        .map((snap) => snap.date)
        .sort();
      const items = classifyItems(markWhitelist(weeklyItems), history, code).map((item) => ({
        ...item,
        appIcon: item.appIcon || bundledIconForAppId(item.id),
      }));
      return handleJson({ at: Date.now(), items, error: "", country: code, cached: true, date: currentWeekDates.at(-1) || "" });
    }

    if (path === "/api/collect") {
      // 在线自动化采集入口：定时任务/按钮触发，写 KV
      const force = url.searchParams.get("force") === "1";
      if (force) {
        if (!collectKeyConfigured(env)) return handleJson({ error: "未配置采集密钥" }, 503);
        if (!hasCollectKey(request, env)) return handleJson({ error: "采集密钥无效" }, 401);
      }
      const result = await maybeHourlyCollect(env, request);
      return handleJson({ collectedAt: new Date().toISOString(), ...(result || { status: "unavailable" }) });
    }

    if (path === "/api/verify") {
      // 接口 vs 网页一致性校验：两边各自采集 games 页，对比展位 App ID 集合
      const code = String(url.searchParams.get("country") || "CN").toUpperCase();
      if (!COUNTRIES[code]) return handleJson({ error: "未知国家: " + code }, 400);
      const report = {};
      for (const page of ["games", "today"]) {
        try {
          const apiData = await fetchEditorialJson(code, page);
          const apiItems = extractPlacements(apiData, page);
          const webItems = await fetchWebpageEditorial(code, page);
          // collections 接口当前提供的是 Games 类别入口，不含完整 shelves；
          // 没有可比较的接口展位时，按实际采集链路使用网页结果，避免误报 0% 覆盖。
          const comparisonItems = apiItems.length ? apiItems : webItems;
          const comparisonSource = apiItems.length ? "collections" : "webpage";
          const apiIdSet = new Set(comparisonItems.map((i) => i.id).filter(Boolean));
          const webIdSet = new Set(webItems.map((i) => i.id).filter(Boolean));
          const commonIds = [...apiIdSet].filter((id) => webIdSet.has(id));
          const share = commonIds.length / Math.max(1, apiIdSet.size);
          report[page] = {
            apiCount: apiItems.length,
            webCount: webItems.length,
            appIdsApi: apiIdSet.size,
            appIdsWeb: webIdSet.size,
            appIdsCommon: commonIds.length,
            apiCoverage: Math.round(share * 100) + "%",
            source: comparisonSource,
            note: comparisonSource === "collections"
              ? "网页(shelves)与 collections 结构不同，按 App ID 覆盖率核对；网页含广告位故略多"
              : "collections 仅返回类别入口，Games 实际展位按网页(shelves)采集",
            match: share >= 0.7 ? "consistent" : "divergent",
          };
        } catch (error) {
          report[page] = { error: String(error?.message || error).slice(0, 160) };
        }
      }
      return handleJson({ country: code, report, at: Date.now() });
    }

    if (path === "/api/history-page") {
      // 独立历史页：按采集日期分批（一天内多次采集合并为一批），
      // 状态与上一个采集批次比较：创意上次没有 → 本批新出现；有 → 已有
      const key = String(url.searchParams.get("key") || "");
      const game = GAMES.find((g) => g.key === key);
      if (!game) return handleJson({ error: "未知游戏: " + key }, 400);
      const ids = new Set((game.appIds || []).map(String));
      const snaps = await loadAllSnapshots(kv);
      const sorted = [...snaps].sort((a, b) => a.date.localeCompare(b.date));
      // 按采集日期聚合（跨国家同一天 = 一批）
      const batches = []; // [{date, entries: Map(dedupeKey -> {item, countries: Map(country->pos)})}]
      for (const snap of sorted) {
        let batch = batches.find((b) => b.date === snap.date);
        if (!batch) { batch = { date: snap.date, entries: new Map() }; batches.push(batch); }
        for (const it of snap.items) {
          if (isExcludedPlacement(it)) continue;
          if (!ids.has(String(it.id))) continue;
          const dedupeKey = placementKey(it);
          const existing = batch.entries.get(dedupeKey);
          if (existing) {
            existing.countries.set(snap.country, it.position || existing.countries.get(snap.country) || 0);
          } else {
            batch.entries.set(dedupeKey, { item: it, countries: new Map([[snap.country, it.position || 0]]) });
          }
        }
      }
      // 状态：与上一个有数据的批次比较
      const output = [];
      for (let i = 0; i < batches.length; i++) {
        const batch = batches[i];
        if (batch.entries.size === 0) continue;
        const prev = batches.slice(0, i).reverse().find((b) => b.entries.size > 0) || null;
        const items = [];
        for (const [dedupeKey, { item: it, countries }] of batch.entries) {
          const existed = prev ? prev.entries.has(dedupeKey) : false;
          items.push({
            ...it,
            historyStatus: existed ? "ongoing" : "new",
            countries: [...countries.entries()].map(([country, position]) => ({ country, position })).sort((a, b) => (a.country === "CN" ? -1 : b.country === "CN" ? 1 : a.country.localeCompare(b.country))),
          });
        }
        items.sort((a, b) => a.modulePosition - b.modulePosition || a.position - b.position);
        output.push({ date: batch.date, items });
      }
      output.reverse(); // 最新批次在前
      return handleJson({
        key,
        name: game.name,
        icon: overviewCache?.data?.games?.find((g) => g.key === key)?.icon || "",
        appIds: game.appIds || [],
        totalBatches: output.length,
        batches: output,
      });
    }

    if (path === "/api/game-history") {
      // 某个白名单游戏的上榜历史（过去 40 天快照回放）
      const key = String(url.searchParams.get("key") || "");
      const game = GAMES.find((g) => g.key === key);
      if (!game) return handleJson({ error: "未知游戏: " + key }, 400);
      const ids = new Set((game.appIds || []).map(String));
        const snaps = await loadSnapshots(kv);
      const days = [];
      for (const snap of snaps) {
        const matched = snap.items.filter((it) => !isExcludedPlacement(it) && ids.has(String(it.id)));
        if (!matched.length) continue;
        let day = days.find((d) => d.date === snap.date);
        if (!day) {
          day = { date: snap.date, week: snap.week, countries: [] };
          days.push(day);
        }
        day.countries.push({ country: snap.country, items: matched });
      }
      return handleJson({ key, name: game.name, icon: overviewCache?.data?.games?.find((g) => g.key === key)?.icon || "", appIds: game.appIds || [], days });
    }

    if (path === "/api/changes") {
      // 本周 vs 上周：白名单展位的新增 / 消失
      const snaps = await loadSnapshots(kv);
      const currentWeek = isoWeekOf(localDateStr());
      const weeks = [...new Set(snaps.map((s) => s.week))].sort();
      const prevWeeks = weeks.filter((w) => w < currentWeek);
      const lastWeek = prevWeeks.length ? prevWeeks[prevWeeks.length - 1] : null;
      const collect = (weekFilter) => {
        const map = new Map(); // key -> {item, country, date}
        for (const snap of snaps) {
          if (weekFilter !== null && snap.week !== weekFilter) continue;
          for (const it of snap.items) {
            if (isExcludedPlacement(it)) continue;
            if (!it.whitelisted) continue;
            const key = `${it.page}|${it.sectionTitle}|${it.id}`;
            const existing = map.get(key);
            if (!existing || snap.date < existing.date) {
              map.set(key, { item: it, country: snap.country, date: snap.date, week: snap.week });
            }
          }
        }
        return map;
      };
      const currentMap = collect(currentWeek);
      const lastMap = lastWeek ? collect(lastWeek) : new Map();
      // 同一展位跨国家合并：一张卡 + 国家/位置列表
      const groupEntries = (entriesMap) => {
        const grouped = new Map();
        for (const [key, entry] of entriesMap) {
          const dedupeKey = placementKey(entry.item);
          const existing = grouped.get(dedupeKey);
          if (existing) {
            existing.countries.push({ country: entry.country, position: entry.item.position });
            if (entry.date < existing.date) existing.date = entry.date;
          } else {
            grouped.set(dedupeKey, { ...entry.item, date: entry.date, countries: [{ country: entry.country, position: entry.item.position }] });
          }
        }
        return [...grouped.values()];
      };
      const added = groupEntries(currentMap).filter((e) => {
        const dedupeKey = placementKey(e);
        return !lastMap.has(dedupeKey);
      });
      const removed = groupEntries(lastMap).filter((e) => {
        const dedupeKey = placementKey(e);
        return !currentMap.has(dedupeKey);
      });
      const byCountryThenPos = (a, b) => (a.countries[0]?.country || "").localeCompare(b.countries[0]?.country || "") || a.modulePosition - b.modulePosition || a.position - b.position;
      added.sort(byCountryThenPos);
      removed.sort(byCountryThenPos);
      return handleJson({
        currentWeek,
        lastWeek,
        added,
        removed,
      });
    }

    if (path === "/api/export-snapshots") {
      // KV → JSON：导出全部快照（备份 / 迁移 / 复原用）
        const snaps = await loadSnapshots(kv);
      const exported = snaps.map((s) => ({
        key: `snap:${s.country}:${s.date}`,
        date: s.date,
        week: s.week,
        country: s.country,
        keys: [...new Set(s.items.map(placementKey))],
        items: s.items,
      }));
      const body = JSON.stringify({ exportedAt: new Date().toISOString(), total: exported.length, snapshots: exported }, null, 1);
      return new Response(body, {
        headers: {
          "content-type": "application/json; charset=utf-8",
          "content-disposition": 'attachment; filename="appexpo-snapshots.json"',
          "cache-control": "no-store",
        },
      });
    }

    if (path === "/api/import-snapshots" && request.method === "POST") {
      // JSON → KV：从导出的 JSON 文件复原快照
      try {
        const body = await request.json();
        const snapshots = Array.isArray(body) ? body : body.snapshots || [];
        if (!Array.isArray(snapshots)) return handleJson({ ok: false, error: "snapshots 必须是数组" }, 400);
        let imported = 0;
        for (const snap of snapshots) {
          if (!snap.key || !Array.isArray(snap.items)) continue;
          await kv.put(snap.key, { date: snap.date, week: isoWeekOf(snap.date), keys: snap.keys || [...new Set(snap.items.map(placementKey))], items: snap.items }, { type: "json", expirationTtl: SNAPSHOT_TTL_SECONDS });
          imported += 1;
        }
        if (snapshots.length) {
          await kv.put(OVERVIEW_VERSION_KEY, { updatedAt: Date.now(), source: "snapshot-import" }, { type: "json", expirationTtl: SNAPSHOT_TTL_SECONDS });
        }
        cache.clear(); // 让后续读取重新从 KV 加载
        overviewCache = null;
        return handleJson({ ok: true, imported });
      } catch (error) {
        return handleJson({ ok: false, error: String(error?.message || error).slice(0, 200) }, 400);
      }
    }

    if (path === "/api/refresh-all") {
      if (!collectKeyConfigured(env)) return handleJson({ error: "未配置采集密钥" }, 503);
      if (!hasCollectKey(request, env)) return handleJson({ error: "采集密钥无效" }, 401);
      const summary = await captureAll(true, kv);
      return handleJson({ summary });
    }

    if (path === "/api/overview") {
      const force = url.searchParams.get("force") === "1";
      if (force) {
        cache.clear();
        overviewCache = null;
      }
      return handleJson(await buildOverview(kv, force));
    }

    if (path === "/api/status") {
      const status = {};
      for (const [code, value] of cache.entries()) {
        status[code] = { at: value.at, count: value.items.length, error: value.error };
      }
      return handleJson({ countries: Object.keys(COUNTRIES), cache: status });
    }

    if (path === "/api/games") {
      return handleJson({ games: GAMES });
    }

    return new Response("Not Found", { status: 404 });
  },
  async scheduled(event, env, ctx) {
    void event;
    void ctx;
    try { await maybeHourlyCollect(env, null); } catch {}
  },
};
