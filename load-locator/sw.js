/* Service worker: keeps the app (and its text reader) usable without internet.
 * App files: network first (so updates show up), cached copy when offline.
 * vendor/ + icons/: pinned files, served from cache first.
 * Bump VERSION whenever any file in PRECACHE changes.
 */
const VERSION = "loadlocator-v1.4.0";
const PRECACHE = [
  "./", "index.html", "app.js", "app.css", "gs1.js", "manifest.webmanifest",
  "icons/icon-192.png", "icons/icon-512.png",
  "vendor/tesseract/tesseract.min.js", "vendor/tesseract/worker.min.js",
  "vendor/tesseract/core/tesseract-core-simd-lstm.wasm.js",
  "vendor/tesseract/lang/eng.traineddata.gz",
  "vendor/zxing/zxing-browser.min.js",
];

self.addEventListener("install", (e) => {
  // cache: "reload" skips the browser's 10-minute copy so the new version is cached, not an old one
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(PRECACHE.map((u) => new Request(u, { cache: "reload" }))))
    .then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k.startsWith("loadlocator-") && k !== VERSION).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

function cacheFirst(req) {
  return caches.match(req).then((hit) => hit || fetch(req).then((res) => {
    if (res.ok) { const copy = res.clone(); caches.open(VERSION).then((c) => c.put(req, copy)); }
    return res;
  }));
}
function networkFirst(req) {
  // "no-cache": always check with GitHub for a newer file (a quick "not modified" when unchanged),
  // so an update shows the first time the app is opened with internet
  const net = fetch(new Request(req, { cache: "no-cache" })).then((res) => {
    if (res.ok) { const copy = res.clone(); caches.open(VERSION).then((c) => c.put(req, copy)); }
    return res;
  });
  const timeout = new Promise((resolve) => setTimeout(resolve, 4000));
  return Promise.race([net, timeout.then(() => undefined)])
    .then((res) => res || caches.match(req, { ignoreSearch: true }).then((hit) => hit || net))
    .catch(() => caches.match(req, { ignoreSearch: true }).then((hit) => hit || caches.match("index.html")));
}
self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.includes("/vendor/") || url.pathname.includes("/icons/")) e.respondWith(cacheFirst(req));
  else e.respondWith(networkFirst(req));
});
