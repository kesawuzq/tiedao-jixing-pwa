/* Service Worker for 《铁道纪行》 PWA
 * Tiered caching:
 * - tj-shell-v1: App shell, icons, WebP assets, meta.json, geom-0.bin, timetable metadata
 * - tj-map-v1: LOD 1/2 geometry & routing data (cached on demand)
 * - tj-timetable-v1: Timetable shards (cached on demand or via one-tap offline download)
 * - tj-ocr-v1: PP-OCRv4 models (cached ONLY when user triggers ticket scanning)
 */

const APP_VERSION = "1.0.0-3";
const SHELL_CACHE = `tj-shell-${APP_VERSION}`;
const MAP_CACHE = "tj-map-v1";
const TT_CACHE = "tj-timetable-v1";
const OCR_CACHE = "tj-ocr-v1";

const PRECACHE = [
  "./",
  "./index.html",
  "./manifest.webmanifest",
  "./css/app.css",
  "./js/app.js",
  "./js/models.js",
  "./js/storage.js",
  "./js/routing_engine.js",
  "./js/timetable_engine.js",
  "./js/ticket_parser.js",
  "./js/ocr_engine.js",
  "./js/stock_client.js",
  "./js/map_renderer.js",
  "./js/ui/icons.js",
  "./js/ui/shell.js",
  "./js/ui/wallet.js",
  "./js/ui/editor.js",
  "./js/ui/route_picker.js",
  "./js/ui/train_finder.js",
  "./js/ui/heatmap_stats.js",
  "./js/ui/settings.js",
  "./js/ui/scanner.js",
  "./icons/favicon.png",
  "./icons/apple-touch-icon.png",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./assets/relief.webp",
  "./assets/national-train.webp",
  "./assets/intercity-train.webp",
  "./assets/side-train.webp",
  "./assets/shenzhen-ticket.webp",
  "./assets/blue-ticket.webp",
  "./data/meta.json",
  "./data/geom-0.bin",
  "./data/timetable/manifest.json",
  "./data/timetable/revisions.json",
  "./data/timetable/special.json",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE).then((cache) => cache.addAll(PRECACHE)).catch(() => {})
  );
});

self.addEventListener("activate", (event) => {
  const keep = new Set([SHELL_CACHE, MAP_CACHE, TT_CACHE, OCR_CACHE]);
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => !keep.has(k)).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener("message", (event) => {
  if (event.data?.type === "SKIP_WAITING") {
    self.skipWaiting();
  }
});

async function cacheFirst(req, cacheName) {
  const cache = await caches.open(cacheName);
  const hit = await cache.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok) cache.put(req, res.clone());
  return res;
}

async function networkFirst(req, cacheName) {
  const cache = await caches.open(cacheName);
  try {
    const res = await fetch(req);
    if (res.ok) cache.put(req, res.clone());
    return res;
  } catch {
    const hit = await cache.match(req);
    if (hit) return hit;
    throw new Error("Offline and not cached");
  }
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;
  if (url.pathname.startsWith("/api/")) return;

  if (url.pathname.includes("/data/ocr/")) {
    event.respondWith(cacheFirst(req, OCR_CACHE));
    return;
  }
  if (url.pathname.includes("/data/timetable/")) {
    event.respondWith(cacheFirst(req, TT_CACHE));
    return;
  }
  if (url.pathname.includes("/data/geom-") || url.pathname.includes("/data/routing")) {
    event.respondWith(cacheFirst(req, MAP_CACHE));
    return;
  }
  if (url.pathname.includes("/assets/") || url.pathname.includes("/icons/")) {
    event.respondWith(cacheFirst(req, SHELL_CACHE));
    return;
  }
  event.respondWith(networkFirst(req, SHELL_CACHE));
});
