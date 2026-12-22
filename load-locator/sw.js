/* Service worker: keeps the app (and its text reader) usable without internet.
 * The page: network first (so updates show up), the cached copy when offline, slow or in error.
 * Its app files (?v=…): always the same version as the page, never a mix of two versions.
 * vendor/ + icons/: pinned files, served from cache first.
 * Bump VERSION whenever any file in PRECACHE changes.
 */
const VERSION = "loadlocator-v1.6.1";
const PRECACHE = [
  "./", "index.html", "app.js", "app.css", "gs1.js", "manifest.webmanifest",
  "icons/icon-192.png", "icons/icon-512.png",
  "vendor/tesseract/tesseract.min.js", "vendor/tesseract/worker.min.js",
  "vendor/tesseract/core/tesseract-core-simd-lstm.wasm.js",
  "vendor/tesseract/lang/eng.traineddata.gz",
  "vendor/zxing/zxing-browser.min.js",
];

const CURRENT = VERSION.replace(/^.*-v/, "");
const versionIn = (html) => (html.match(/app\.js\?v=([\w.-]+)/) || [])[1];
async function install() {
  const c = await caches.open(VERSION);
  await Promise.all(PRECACHE.map(async (u) => {
    // For 10 minutes after an update, GitHub's servers and the browser may still hand out the
    // old file. "?v=" and cache: "reload" get past both.
    const res = await fetch(/^(vendor|icons)\//.test(u) ? u : `${u}?v=${CURRENT}`, { cache: "reload" });
    if (!res.ok) throw new Error(u + ": HTTP " + res.status);
    if (u === "index.html" && versionIn(await res.clone().text()) !== CURRENT) throw new Error("old page"); // try again later
    await c.put(u, res);
  }));
}
self.addEventListener("install", (e) => {
  e.waitUntil(install().then(() => self.skipWaiting()));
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
const APP_FILES = ["app.js", "app.css", "gs1.js"];
const cached = (name) => caches.open(VERSION).then((c) => c.match(name));

/** The newest page from GitHub, handed over only once the app files of its version are here too. */
async function newestPage() {
  // a different address each time: always the newest file, never one GitHub kept for 10 minutes,
  // so an update shows the first time the app is opened with internet
  const res = await fetch("index.html?t=" + Date.now(), { cache: "no-store" });
  if (!res.ok) throw new Error("HTTP " + res.status);
  const v = versionIn(await res.clone().text());
  if (!v) throw new Error("not the app"); // e.g. the sign-in page of a wifi network
  if (v.localeCompare(CURRENT, "en", { numeric: true }) < 0) throw new Error("older than the copy here");
  if (v !== CURRENT) {
    const c = await caches.open(VERSION);
    await c.addAll(APP_FILES.map((f) => new Request(`${f}?v=${v}`, { cache: "no-cache" })));
  }
  return res;
}
function page(e) {
  const net = newestPage();
  e.waitUntil(net.catch(() => {}));
  const slow = new Promise((resolve) => setTimeout(resolve, 4000));
  return Promise.race([net, slow]).catch(() => null)
    .then((res) => res || cached("index.html").then((hit) => hit || net))
    .catch(() => fetch(e.request)); // never cached and no usable answer: show what the server says
}
function appFile(req, url) {
  const v = url.searchParams.get("v"), name = url.pathname.split("/").pop();
  // the installed version's files are stored without ?v=, a newer version's with it
  return (v && v !== CURRENT ? cached(req) : cached(name)).then((hit) => hit || fetch(req));
}
self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  const here = new URL("./", self.location).pathname, name = url.pathname.startsWith(here) ? url.pathname.slice(here.length) : null;
  if (url.pathname.includes("/vendor/") || url.pathname.includes("/icons/")) e.respondWith(cacheFirst(req));
  else if (name === "" || name === "index.html") e.respondWith(page(e));
  else if (APP_FILES.includes(name) || name === "manifest.webmanifest") e.respondWith(appFile(req, url));
});
