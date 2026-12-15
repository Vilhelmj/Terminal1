/* Load Locator — photograph a loading list, give its consignments a warehouse
 * location, then scan a carrier label to see that location.
 * Everything is stored on this phone (localStorage); nothing is sent anywhere.
 */
"use strict";
const APP_VERSION = "1.2.0"; // keep in step with sw.js VERSION and the ?v= in index.html
const G = window.GS1;
const $ = (id) => document.getElementById(id);

/* ============================== helpers ============================== */
let toastTimer = null;
function toast(msg, kind, ms) {
  const t = $("toast");
  t.textContent = msg; t.className = "show" + (kind ? " " + kind : "");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.className = ""; }, ms || 2200);
}
function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text; // SECURITY: always textContent, never innerHTML, for stored/OCR text
  return e;
}
function fmtTime(t) {
  try { return new Date(t).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }); }
  catch (e) { return new Date(t).toISOString().slice(0, 16).replace("T", " "); }
}
function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }
function abs(path) { return new URL(path, location.href).href; }
function digitsOnly(s) { return String(s || "").replace(/\D/g, ""); }

let audioCtx = null;
function unlockAudio() {
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === "suspended") audioCtx.resume();
  } catch (e) {}
}
function beep(freq, secs) {
  try {
    if (!audioCtx) return;
    if (audioCtx.state === "suspended") audioCtx.resume();
    const o = audioCtx.createOscillator(), g = audioCtx.createGain();
    o.frequency.value = freq; o.type = "sine"; o.connect(g); g.connect(audioCtx.destination);
    g.gain.setValueAtTime(0.0001, audioCtx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.18, audioCtx.currentTime + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, audioCtx.currentTime + secs);
    o.start(); o.stop(audioCtx.currentTime + secs + 0.02);
  } catch (e) {}
}
function vibe(p) { try { if (navigator.vibrate) navigator.vibrate(p); } catch (e) {} }
function flash(bad) {
  const f = $("flash");
  f.classList.remove("on", "bad"); void f.offsetWidth;
  f.classList.add("on"); if (bad) f.classList.add("bad");
}

/* ============================== storage ============================== */
// db = { locations: ["B6", …] (most recently used first),
//        lists: [{ id, loc, t, pages, items: [{ n, o }] }] }
const STORE_KEY = "loadlocator.v1";
function cleanStr(s, max) { return String(s == null ? "" : s).replace(/[\x00-\x1F]/g, "").trim().slice(0, max); }
function loadDb() {
  let raw = null;
  try {
    raw = localStorage.getItem(STORE_KEY);
    if (!raw) return { locations: [], lists: [] };
    const d = JSON.parse(raw);
    const locations = Array.isArray(d.locations) ? d.locations.map((x) => cleanStr(x, 40)).filter(Boolean) : [];
    const lists = [];
    for (const L of Array.isArray(d.lists) ? d.lists : []) {
      if (!L || typeof L !== "object") continue;
      const items = (Array.isArray(L.items) ? L.items : [])
        .filter((it) => it && typeof it.n === "string" && G.isUsable(it.n)) // never let corrupt entries back in
        .map((it) => {
          const x = { n: it.n, o: /^\d{1,10}$/.test(it.o || "") ? it.o : "" };
          if (Number(it.s) > 0) x.s = Number(it.s); // when its label was scanned
          return x;
        });
      const loc = cleanStr(L.loc, 40);
      if (!items.length || !loc) continue;
      lists.push({ id: cleanStr(L.id, 40) || uid(), loc, t: Number(L.t) || Date.now(), pages: Number(L.pages) || 1, items });
    }
    return { locations: [...new Set(locations)], lists };
  } catch (e) {
    // keep the unreadable data instead of silently destroying it
    if (raw) { try { localStorage.setItem(STORE_KEY + ".bak." + Date.now(), raw); } catch (_) {} }
    setTimeout(() => toast("Saved data could not be read; a backup copy was kept.", "err", 5000), 300);
    return { locations: [], lists: [] };
  }
}
let db = loadDb();
let index = new Map(); // last 7 digits -> [{ n, loc, o, t, listId, size, item }]
function rebuildIndex() {
  index = new Map();
  let todo = 0;
  for (const L of db.lists) for (const it of L.items) {
    const k = G.keyOf(it.n), arr = index.get(k) || [];
    arr.push({ n: it.n, loc: L.loc, o: it.o, t: L.t, listId: L.id, size: L.items.length, item: it });
    index.set(k, arr);
    if (!it.s) todo++;
  }
  $("savedCount").textContent = db.lists.length;
  $("todoCount").textContent = todo;
  $("todoCount").classList.toggle("hot", todo > 0);
}
/** Scanned / total for every number saved at a location (all its lists). */
function locProgress(loc) {
  let done = 0, total = 0;
  for (const L of db.lists) if (L.loc === loc) for (const it of L.items) { total++; if (it.s) done++; }
  return { done, total };
}
/** How a stored number is shown: a partial read shows only its trusted last 7 digits. */
function showNum(n) { return G.isValidNumber(n) ? n : "…" + G.keyOf(n); }
function persist() {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(db)); return true; }
  catch (e) { toast("Could not save on this phone (storage full or blocked)!", "err", 5000); return false; }
}
function touchLocation(loc) {
  const existing = db.locations.find((x) => x.toLowerCase() === loc.toLowerCase());
  const name = existing || loc;
  db.locations = [name, ...db.locations.filter((x) => x !== name)].slice(0, 60);
  return name;
}
rebuildIndex();

/* ================================ tabs ================================ */
let currentTab = "scan";
function showTab(name) {
  currentTab = name;
  for (const t of ["scan", "todo", "add", "saved"]) {
    $("tab-" + t).hidden = t !== name;
    $("tabbtn-" + t).classList.toggle("active", t === name);
    $("tabbtn-" + t).setAttribute("aria-selected", t === name ? "true" : "false");
  }
  if (name !== "scan" && scanning) stopCamera();
  if (name === "saved") renderSaved();
  if (name === "todo") renderTodo();
  if (name === "add") renderDraft();
  window.scrollTo(0, 0);
}
document.querySelectorAll(".tabs button").forEach((b) => { b.onclick = () => showTab(b.dataset.tab); });

/* ================================ SCAN ================================ */
const resultEl = $("result");
let recent = [];
function setResult(kind, label, loc, info) {
  resultEl.className = "result " + kind;
  void resultEl.offsetWidth; resultEl.classList.add("pulse");
  $("rLabel").textContent = label;
  $("rLoc").textContent = loc;
  $("rLoc").classList.toggle("mono", kind === "notfound");
  $("rInfo").textContent = info;
}
function kindName(n) { return n.length === 18 ? "SSCC" : n.length === 17 ? "Consignment" : "Number"; }
function showFound(hit) {
  const es = hit.entries.slice().sort((a, b) => b.t - a.t);
  const locs = [...new Set(es.map((e) => e.loc))];
  if (locs.length === 1) {
    const e = es[0];
    // mark it as scanned (it has been found and is going to its location)
    const before = es.map((x) => x.item.s || 0).filter(Boolean).sort((a, b) => a - b)[0] || 0;
    if (!before) { const now = Date.now(); for (const x of es) x.item.s = now; persist(); rebuildIndex(); }
    const pr = locProgress(e.loc);
    const lines = [kindName(hit.number) + " " + showNum(hit.number)];
    if (!G.isValidNumber(e.n)) lines.push("Matched on the last " + G.TAIL + " digits");
    if (e.o) lines.push("Order " + e.o);
    lines.push((before ? "Already scanned " + fmtTime(before) : "✓ Marked as scanned") +
      ` · ${e.loc}: ${pr.done} of ${pr.total} scanned` + (pr.done === pr.total ? " — all done!" : ""));
    setResult("found", before ? "Location (scanned before)" : "Location", e.loc, lines.join("\n"));
  } else {
    // two different saved numbers end in the same 7 digits (rare): show both, don't guess
    setResult("found", locs.length + " possible locations", locs.join(" / "),
      "Saved numbers ending in " + G.keyOf(hit.number) + ":\n" + es.map((e) => showNum(e.n) + " → " + e.loc).join("\n") +
      "\nNot marked as scanned — mark the right one in “Not scanned”.");
  }
  addRecent(locs.join(" / "), showNum(hit.number));
}
function showNotFound(d) {
  const hint = d.type === "sscc"
    ? "This is the pallet ID (SSCC). Scan the consignment barcode “(401)” on the carrier label instead."
    : "This number is not on any loading list saved on this phone.";
  setResult("notfound", "Not on any saved list", d.value, hint);
  addRecent(null, d.value);
}
function addRecent(loc, num) {
  recent = [{ loc, num, t: Date.now() }, ...recent.filter((r) => r.num !== num)].slice(0, 8);
  const ol = $("recent"); ol.innerHTML = "";
  for (const r of recent) {
    const li = el("li");
    li.append(el("span", "loc" + (r.loc ? "" : " none"), r.loc || "—"), el("span", "num mono", r.num),
      el("span", "when", new Date(r.t).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })));
    ol.appendChild(li);
  }
  $("recentTitle").hidden = recent.length === 0;
}

// Decide what to show for the barcodes seen in one camera frame (or one typed value).
let lastKey = null, lastSeen = 0, lastFoundAt = 0, pendingNF = null;
function handleRaws(raws, fromCamera) {
  let cands = [];
  for (const r of raws) cands = cands.concat(G.parseScan(r));
  if (!cands.length) return false;
  const hit = G.lookup(cands, index);
  const shown = hit ? null : G.displayNumber(cands);
  const key = hit ? "F" + G.keyOf(hit.number) : "N" + shown.value;
  const now = Date.now();
  if (fromCamera) {
    const same = key === lastKey && now - lastSeen < 4000; // label still in view: stay quiet
    lastSeen = now;
    if (same) return true;
  }
  if (hit) {
    if (pendingNF) { clearTimeout(pendingNF); pendingNF = null; }
    lastKey = key; lastFoundAt = now;
    showFound(hit); beep(880, 0.09); vibe(60); flash(false);
    return true;
  }
  const onlySscc = cands.every((c) => c.type === "sscc");
  const report = () => {
    pendingNF = null;
    if (fromCamera && Date.now() - lastFoundAt < 3000) return; // same label's other barcode
    lastKey = key;
    showNotFound(shown); beep(300, 0.18); vibe([40, 50, 40]); flash(true);
  };
  if (fromCamera && onlySscc) {
    // a label usually has both barcodes: give the (401) one a moment to be read first
    if (!pendingNF) pendingNF = setTimeout(report, 700);
  } else report();
  return true;
}

$("findForm").addEventListener("submit", (ev) => {
  ev.preventDefault();
  unlockAudio();
  const v = $("findInput").value, d = digitsOnly(v);
  if (handleRaws([v], false)) { $("findInput").value = ""; return; }
  if (d.length >= G.TAIL && d.length <= 16 && d.length === v.replace(/[\s.-]/g, "").length) {
    // just the end of a number (at least the last 7 digits)
    const hit = G.lookup([{ type: "tail", value: d }], index);
    if (hit) showFound(hit);
    else { showNotFound({ value: d, type: "tail" }); }
    $("findInput").value = "";
    return;
  }
  toast("Type at least the last " + G.TAIL + " digits of the number", "warn");
});

/* ---------------------------- camera engine ---------------------------- */
// Ported from Terminal1: the phone's own BarcodeDetector when available,
// otherwise the bundled ZXing library (same pinned version as Terminal1).
const video = $("video"), startBtn = $("startBtn"), stopBtn = $("stopBtn"), torchBtn = $("torchBtn");
let scanning = false, starting = false, inFlight = false, lastRun = 0, rafId = null, torchProbeTimer = null;
let nativeDetector = null, zxingReader = null, zxingControls = null, torchOn = false;
function setStatus(msg, bad) { const s = $("status"); s.textContent = msg; s.classList.toggle("bad", !!bad); }

async function nativeReady() {
  if (!("BarcodeDetector" in window)) return false;
  try { return (await window.BarcodeDetector.getSupportedFormats()).includes("code_128"); }
  catch (e) { return false; }
}
function loadScript(src) {
  return new Promise((res, rej) => {
    const sc = document.createElement("script");
    sc.src = src; sc.onload = res;
    sc.onerror = () => rej(new Error("Could not load " + src));
    document.head.appendChild(sc);
  });
}
async function loadZXing() {
  if (!window.ZXingBrowser) await loadScript("vendor/zxing/zxing-browser.min.js");
  return window.ZXingBrowser;
}
async function startCamera() {
  if (scanning || starting) return;
  unlockAudio();
  if (!window.isSecureContext || !(navigator.mediaDevices && navigator.mediaDevices.getUserMedia)) {
    setStatus("The camera needs an https:// page (GitHub Pages). You can still type numbers.", true);
    return;
  }
  starting = true; startBtn.disabled = true; setStatus("Starting camera…");
  try {
    if (await nativeReady()) { await startNative(); setStatus("Scanning. Point at the (401) consignment barcode."); }
    else { setStatus("Loading scanner…"); await startZXing(); setStatus("Scanning (ZXing). Point at the (401) consignment barcode."); }
  } catch (err) {
    try { if (zxingControls) zxingControls.stop(); } catch (e) {}
    zxingControls = null;
    const lv = video.srcObject;
    if (lv) { try { lv.getTracks().forEach((t) => t.stop()); } catch (e) {} video.srcObject = null; }
    starting = false; startBtn.disabled = false;
    const name = err && err.name;
    if (name === "NotAllowedError" || name === "SecurityError") setStatus("Camera permission denied. Allow the camera and tap Start again.", true);
    else if (name === "NotFoundError") setStatus("No camera found on this device.", true);
    else setStatus("Could not start the camera: " + ((err && err.message) || err), true);
    return;
  }
  scanning = true; starting = false;
  startBtn.hidden = true; stopBtn.hidden = false;
  $("reticle").classList.remove("hidden");
  torchProbeTimer = setTimeout(() => {
    torchProbeTimer = null;
    if (!scanning) return;
    const track = currentTrack();
    let caps = {}; try { caps = track && track.getCapabilities ? track.getCapabilities() : {}; } catch (e) {}
    torchBtn.hidden = !(caps && caps.torch);
  }, 700);
}
async function startNative() {
  nativeDetector = nativeDetector || new window.BarcodeDetector({ formats: ["code_128"] });
  const stream = await navigator.mediaDevices.getUserMedia({
    video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false,
  });
  video.srcObject = stream;
  try { await video.play(); } catch (e) { stream.getTracks().forEach((t) => t.stop()); video.srcObject = null; throw e; }
  rafId = requestAnimationFrame(nativeLoop);
}
async function nativeLoop(ts) {
  if (!scanning) return;
  rafId = requestAnimationFrame(nativeLoop);
  if (inFlight || ts - lastRun < 150 || video.readyState < 2 || !video.videoWidth) return;
  lastRun = ts; inFlight = true;
  try {
    const codes = await nativeDetector.detect(video);
    const raws = codes.filter((c) => !c.format || c.format === "code_128").map((c) => c.rawValue);
    if (raws.length) handleRaws(raws, true);
  } catch (e) { /* transient */ }
  finally { inFlight = false; }
}
async function startZXing() {
  const Z = await loadZXing();
  // @zxing/browser@0.2.0 hint keys are numeric: POSSIBLE_FORMATS = 2, ASSUME_GS1 = 8.
  try {
    const hints = new Map();
    if (Z.BarcodeFormat && Z.BarcodeFormat.CODE_128 != null) hints.set(2, [Z.BarcodeFormat.CODE_128]);
    hints.set(8, true);
    zxingReader = new Z.BrowserMultiFormatReader(hints);
  } catch (e) { zxingReader = new Z.BrowserMultiFormatReader(); }
  const constraints = { video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false };
  zxingControls = await zxingReader.decodeFromConstraints(constraints, video, (result) => {
    if (result) handleRaws([result.getText()], true);
  });
}
function currentTrack() { const s = video.srcObject; return s && s.getVideoTracks ? s.getVideoTracks()[0] : null; }
async function toggleTorch() {
  const track = currentTrack(); if (!track) return;
  try { await track.applyConstraints({ advanced: [{ torch: !torchOn }] }); torchOn = !torchOn; torchBtn.classList.toggle("active", torchOn); }
  catch (e) { toast("Flashlight not available", "err"); torchBtn.hidden = true; }
}
function stopCamera() {
  scanning = false; starting = false;
  if (torchProbeTimer) { clearTimeout(torchProbeTimer); torchProbeTimer = null; }
  if (rafId) { cancelAnimationFrame(rafId); rafId = null; }
  const tk = currentTrack();
  if (tk && torchOn) { try { tk.applyConstraints({ advanced: [{ torch: false }] }); } catch (e) {} }
  if (zxingControls) { try { zxingControls.stop(); } catch (e) {} zxingControls = null; }
  const s = video.srcObject;
  if (s) { try { s.getTracks().forEach((t) => t.stop()); } catch (e) {} }
  video.srcObject = null;
  torchOn = false; torchBtn.classList.remove("active"); torchBtn.hidden = true;
  startBtn.hidden = false; startBtn.disabled = false; stopBtn.hidden = true;
  $("reticle").classList.add("hidden");
  setStatus("Camera stopped.");
}
startBtn.onclick = startCamera;
stopBtn.onclick = stopCamera;
torchBtn.onclick = toggleTorch;
document.addEventListener("visibilitychange", () => { if (document.hidden && scanning) stopCamera(); });
window.addEventListener("pagehide", () => { if (scanning) stopCamera(); });

/* ================================ OCR ================================ */
// Tesseract.js (bundled in vendor/) reads the photo on the phone itself.
// Pass 1 finds the long numbers on a shadow-corrected copy of the page;
// pass 2 re-reads any number whose check digit fails, digits-only, from a close crop.
const SIMD_PROBE = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11]);
let ocrWorkerP = null, ocrProgress = null;
function getOcr() {
  if (!ocrWorkerP) {
    ocrWorkerP = (async () => {
      if (!window.Tesseract) await loadScript("vendor/tesseract/tesseract.min.js");
      let simd = false; try { simd = WebAssembly.validate(SIMD_PROBE); } catch (e) {}
      return window.Tesseract.createWorker("eng", 1, {
        workerPath: abs("vendor/tesseract/worker.min.js"),
        corePath: abs(simd ? "vendor/tesseract/core/tesseract-core-simd-lstm.wasm.js" : "vendor/tesseract/core/tesseract-core-lstm.wasm.js"),
        langPath: abs("vendor/tesseract/lang"),
        workerBlobURL: false,
        logger: (m) => { if (ocrProgress) ocrProgress(m); },
      });
    })();
    ocrWorkerP.catch(() => { ocrWorkerP = null; });
  }
  return ocrWorkerP;
}

async function decodeImage(file) {
  if (window.createImageBitmap) {
    try { return await createImageBitmap(file, { imageOrientation: "from-image" }); } catch (e) {}
  }
  const url = URL.createObjectURL(file);
  try { const img = new Image(); img.src = url; await img.decode(); return img; }
  finally { setTimeout(() => URL.revokeObjectURL(url), 5000); }
}
/** Draw the image at `longSide` px and return its grayscale pixels. */
function toGray(src, longSide) {
  const w0 = src.naturalWidth || src.width, h0 = src.naturalHeight || src.height;
  const sc = longSide / Math.max(w0, h0);
  const W = Math.max(1, Math.round(w0 * sc)), H = Math.max(1, Math.round(h0 * sc));
  const c = document.createElement("canvas"); c.width = W; c.height = H;
  const g = c.getContext("2d", { willReadFrequently: true });
  g.imageSmoothingQuality = "high"; g.drawImage(src, 0, 0, W, H);
  const a = g.getImageData(0, 0, W, H).data, gray = new Uint8Array(W * H);
  for (let i = 0, j = 0; j < gray.length; i += 4, j++) gray[j] = (a[i] * 77 + a[i + 1] * 150 + a[i + 2] * 29) >> 8;
  c.width = c.height = 0; // free memory
  return { W, H, gray };
}
/** Local-mean threshold: dark where the pixel is k below its neighbourhood (beats shadows). */
function adaptive(gray, W, H, r, k) {
  const I = new Uint32Array((W + 1) * (H + 1)), out = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) {
    let s = 0;
    for (let x = 0; x < W; x++) { s += gray[y * W + x]; I[(y + 1) * (W + 1) + x + 1] = I[y * (W + 1) + x + 1] + s; }
  }
  for (let y = 0; y < H; y++) {
    const y0 = Math.max(0, y - r), y1 = Math.min(H, y + r + 1);
    for (let x = 0; x < W; x++) {
      const x0 = Math.max(0, x - r), x1 = Math.min(W, x + r + 1);
      const sum = I[y1 * (W + 1) + x1] - I[y0 * (W + 1) + x1] - I[y1 * (W + 1) + x0] + I[y0 * (W + 1) + x0];
      out[y * W + x] = gray[y * W + x] * (x1 - x0) * (y1 - y0) < sum * (1 - k) ? 0 : 255;
    }
  }
  return out;
}
function otsu(gray) {
  const hist = new Uint32Array(256); for (const v of gray) hist[v]++;
  let sum = 0; for (let i = 0; i < 256; i++) sum += i * hist[i];
  let sumB = 0, wB = 0, best = 0, th = 127; const tot = gray.length;
  for (let t = 0; t < 256; t++) {
    wB += hist[t]; if (!wB) continue; const wF = tot - wB; if (!wF) break;
    sumB += t * hist[t];
    const mB = sumB / wB, mF = (sum - sumB) / wF, v = wB * wF * (mB - mF) * (mB - mF);
    if (v > best) { best = v; th = t; }
  }
  const out = new Uint8Array(gray.length); for (let i = 0; i < gray.length; i++) out[i] = gray[i] <= th ? 0 : 255;
  return out;
}
function grayToCanvas(px, W, H) {
  const c = document.createElement("canvas"); c.width = W; c.height = H;
  const g = c.getContext("2d"), id = g.createImageData(W, H), a = id.data;
  for (let i = 0, j = 0; j < px.length; i += 4, j++) { a[i] = a[i + 1] = a[i + 2] = px[j]; a[i + 3] = 255; }
  g.putImageData(id, 0, 0); return c;
}
/** Cut a box out of the gray page and scale it so text is ~`textH` px tall. */
function cropScaled(page, box, textH) {
  const x0 = Math.max(0, Math.floor(box.x0)), y0 = Math.max(0, Math.floor(box.y0));
  const x1 = Math.min(page.W, Math.ceil(box.x1)), y1 = Math.min(page.H, Math.ceil(box.y1));
  const w = Math.max(1, x1 - x0), h = Math.max(1, y1 - y0);
  const sub = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) sub.set(page.gray.subarray((y0 + y) * page.W + x0, (y0 + y) * page.W + x0 + w), y * w);
  const src = grayToCanvas(sub, w, h);
  const sc = Math.min(4, Math.max(0.5, textH / Math.max(1, box.textH || h)));
  const W = Math.max(1, Math.round(w * sc)), H = Math.max(1, Math.round(h * sc));
  const c = document.createElement("canvas"); c.width = W; c.height = H;
  const g = c.getContext("2d", { willReadFrequently: true }); g.imageSmoothingQuality = "high"; g.drawImage(src, 0, 0, W, H);
  const a = g.getImageData(0, 0, W, H).data, gray = new Uint8Array(W * H);
  for (let i = 0, j = 0; j < gray.length; i += 4, j++) gray[j] = a[i];
  return { W, H, gray, canvas: c };
}
function linesFromBlocks(data) {
  const lines = [];
  for (const b of data.blocks || []) for (const p of b.paragraphs || []) for (const l of p.lines || [])
    lines.push({ words: (l.words || []).map((w) => ({ text: w.text, bbox: w.bbox })) });
  return lines;
}
function validWindow(digits, hint) {
  const wins = [];
  for (const L of [17, 18]) for (let k = 0; k + L <= digits.length; k++) {
    const s = digits.slice(k, k + L); if (G.isValidNumber(s)) wins.push(s);
  }
  if (wins.length <= 1) return wins[0] || null;
  const suffix = (a, b) => { let i = 0; while (i < a.length && i < b.length && a[a.length - 1 - i] === b[b.length - 1 - i]) i++; return i; };
  return wins.sort((a, b) => suffix(b, hint) - suffix(a, hint))[0];
}

/** Read one page photo. Returns [{n, o, valid, crop}] — crop only for numbers needing a fix. */
async function readPage(file, onProg) {
  const worker = await getOcr();
  onProg(0.05, "Preparing photo…");
  const img = await decodeImage(file);
  const page = toGray(img, 3500);
  if (img.close) img.close();
  const bin = adaptive(page.gray, page.W, page.H, Math.max(8, Math.round(Math.max(page.W, page.H) / 40)), 0.12);
  let binCanvas = grayToCanvas(bin, page.W, page.H);

  const recog = async (canvas, psm, whitelist, from, to, label) => {
    ocrProgress = (m) => { if (m.status === "recognizing text") onProg(from + (to - from) * (m.progress || 0), label); };
    await worker.setParameters({ tessedit_pageseg_mode: String(psm), tessedit_char_whitelist: whitelist,
      preserve_interword_spaces: "1", user_defined_dpi: "300" });
    try { return (await worker.recognize(canvas, {}, { text: true, blocks: true })).data; }
    finally { ocrProgress = null; }
  };

  const cy = (c) => (c.bbox.y0 + c.bbox.y1) / 2;
  const sameRow = (a, b) => Math.abs(cy(a) - cy(b)) < 0.7 * Math.max(a.bbox.y1 - a.bbox.y0, b.bbox.y1 - b.bbox.y0) &&
    a.bbox.x0 < b.bbox.x1 && a.bbox.x1 > b.bbox.x0;

  // Pass 1: the whole page.
  onProg(0.1, "Reading page…");
  let lines = linesFromBlocks(await recog(binCanvas, 11, "", 0.1, 0.6, "Reading page…"));
  let cands = G.candidatesFromLines(lines);
  if (!cands.length) { // sparse mode found nothing number-like: try block mode once
    lines = linesFromBlocks(await recog(binCanvas, 6, "", 0.6, 0.7, "Reading page again…"));
    cands = G.candidatesFromLines(lines);
  }
  binCanvas.width = binCanvas.height = 0; binCanvas = null;

  // Pass 1b: a second, digits-only look at just the number column. Its reads with a
  // correct check digit are taken directly; the others count as "votes" below.
  let stripCands = [];
  if (cands.length) {
    const hs = cands.map((c) => c.bbox.y1 - c.bbox.y0).sort((a, b) => a - b), hMed = hs[hs.length >> 1];
    const sx0 = Math.max(0, Math.floor(Math.min(...cands.map((c) => c.bbox.x0)) - 2.5 * hMed));
    const sx1 = Math.min(page.W, Math.ceil(Math.max(...cands.map((c) => c.bbox.x1)) + 1.5 * hMed));
    const sw = sx1 - sx0, strip = new Uint8Array(sw * page.H);
    for (let y = 0; y < page.H; y++) strip.set(bin.subarray(y * page.W + sx0, y * page.W + sx1), y * sw);
    const stripLines = linesFromBlocks(await recog(grayToCanvas(strip, sw, page.H), 6, "0123456789", 0.7, 0.8, "Double-checking numbers…"))
      .map((l) => ({ words: l.words.map((w) => ({ text: w.text, bbox: { x0: w.bbox.x0 + sx0, x1: w.bbox.x1 + sx0, y0: w.bbox.y0, y1: w.bbox.y1 } })) }));
    stripCands = G.candidatesFromLines(stripLines);
    for (const c2 of stripCands.filter((c) => c.valid)) {
      if (cands.some((c) => c.valid && c.digits === c2.digits)) continue;
      const same = cands.find((c) => !c.valid && sameRow(c, c2));
      if (same) Object.assign(same, c2); else cands.push(Object.assign({}, c2));
    }
    lines = lines.concat(stripLines); // also helps find order numbers
  }

  // Numbers sit in one column: drop unchecked reads far from it (phone numbers etc.).
  if (cands.length >= 3) {
    const med = (a) => a.slice().sort((x, y) => x - y)[a.length >> 1];
    const colX1 = med(cands.map((c) => c.bbox.x1)), colW = med(cands.map((c) => c.bbox.x1 - c.bbox.x0));
    cands = cands.filter((c) => c.valid || Math.abs(c.bbox.x1 - colX1) < 0.8 * colW);
  }

  // One number per row of the list. When a row has several reads (e.g. the right
  // 17 digits and a 1-in-10 "valid by luck" 18-digit read with a stray digit), keep
  // a valid one whose length matches most numbers on this page.
  let n17 = 0, n18 = 0;
  for (const c of cands) if (c.valid) c.digits.length === 17 ? n17++ : n18++;
  const usual = n17 >= n18 ? 17 : 18;
  const rank = (c) => (c.valid ? (c.digits.length === usual ? 0 : 1) : 2);
  const kept = [];
  for (const c of cands.slice().sort((a, b) => rank(a) - rank(b))) {
    const k = kept.find((x) => x.digits === c.digits || sameRow(x, c));
    if (!k) { kept.push(c); continue; }
    // two different full numbers that both pass the check digit; only matters if
    // their last 7 digits differ (matching uses the last 7)
    if (c.valid && rank(k) === rank(c) && G.keyOf(k.digits) !== G.keyOf(c.digits)) k.conflict = c.digits;
  }
  cands = kept.sort((a, b) => a.bbox.y0 - b.bbox.y0); // top-to-bottom

  // Settle every unchecked read: a close-up digits-only re-read either yields a number
  // with a correct check digit, or two independent reads agree on the last 7 digits.
  const out = [];
  const bad = cands.filter((c) => !c.valid || c.conflict);
  let done = 0;
  for (const c of cands) {
    const o = G.orderAbove(c, lines);
    if (c.valid && !c.conflict) { out.push({ n: c.digits, o, valid: true }); continue; }
    const votes = [c.digits];
    if (c.conflict) votes.push(c.conflict);
    else for (const s2 of stripCands) if (!s2.valid && sameRow(s2, c)) votes.push(s2.digits);
    const agreed = () => {
      if (c.conflict) return null; // two full numbers with different endings: needs a 3rd read
      // A read "supports" an ending if it ends with it, allowing up to 2 stray digits
      // after it (a close-up can catch a digit or two from the next column).
      const long = votes.filter((v) => v.length >= G.TAIL);
      for (const v of long.slice().sort((a, b) => b.length - a.length)) {
        const k = G.keyOf(v);
        const support = long.filter((u) => u.slice(-(G.TAIL + 2)).includes(k)).length;
        if (support >= 2) return v;
      }
      return null;
    };
    const h = c.bbox.y1 - c.bbox.y0;
    const box = { x0: c.bbox.x0 - 1.4 * h, x1: c.bbox.x1 + 0.45 * h, y0: c.bbox.y0 - 0.45 * h, y1: c.bbox.y1 + 0.45 * h, textH: h };
    const crop = cropScaled(page, box, 34);
    let fixed = null, partial = agreed();
    const variants = [
      () => grayToCanvas(otsu(crop.gray), crop.W, crop.H),
      () => grayToCanvas(adaptive(crop.gray, crop.W, crop.H, Math.max(6, Math.round(crop.H * 0.8)), 0.15), crop.W, crop.H),
      () => crop.canvas,
    ];
    for (let v = 0; v < variants.length && !fixed && !partial; v++) {
      const from = 0.8 + 0.19 * (done / bad.length), to = 0.8 + 0.19 * ((done + 1) / bad.length);
      const read = digitsOnly((await recog(variants[v](), 7, "0123456789", from, to, "Checking numbers…")).text);
      fixed = validWindow(read, c.digits);
      if (fixed && c.conflict && fixed !== c.digits && fixed !== c.conflict) fixed = null; // a third reading: no
      if (c.conflict && !fixed && read.length >= G.TAIL) {
        // the close-up's last 7 digits pick between the two readings
        const pick = [c.digits, c.conflict].filter((x) => G.keyOf(x) === G.keyOf(read));
        if (pick.length === 1) fixed = pick[0];
      }
      if (!fixed && read.length >= G.TAIL) { votes.push(read); partial = agreed(); }
    }
    done++;
    if (window.LL_DEBUG) console.log("[ocr] row", c.digits, "votes", JSON.stringify(votes), "fixed", fixed, "partial", partial);
    if (fixed) out.push({ n: fixed, o, valid: true });
    else if (partial) out.push({ n: partial, o, valid: true, partial: true });
    else out.push({ n: c.digits, o, valid: false, alt: c.conflict || null, crop: crop.canvas.toDataURL("image/jpeg", 0.85) });
  }
  // restore defaults for the next page
  await worker.setParameters({ tessedit_char_whitelist: "", tessedit_pageseg_mode: "11" });
  onProg(1, "");
  return out;
}

/* ============================ ADD LIST: draft ============================ */
// draft.pages: [{id, url, status:'queued'|'reading'|'done'|'error', progress, msg, found}]
// draft.items: [{id, n, o, valid, crop, page}]
let draft = { gen: 0, pages: [], items: [] };
let queue = Promise.resolve();

function addFiles(files) {
  if (!files || !files.length) return;
  $("addDone").hidden = true; $("addWork").hidden = false;
  for (const f of files) {
    if (!/^image\//.test(f.type || "image/")) continue;
    const p = { id: uid(), url: URL.createObjectURL(f), status: "queued", progress: 0, msg: "Waiting…", found: 0, num: draft.pages.length + 1 };
    draft.pages.push(p);
    const gen = draft.gen;
    queue = queue.then(() => processPage(p, f, gen)).catch(() => {});
  }
  renderDraft();
}
async function processPage(p, file, gen) {
  if (gen !== draft.gen) return;
  p.status = "reading"; p.msg = "Loading text reader…"; renderPages();
  try {
    const res = await readPage(file, (prog, msg) => {
      if (gen !== draft.gen) return;
      p.progress = prog; if (msg) p.msg = msg; renderPageProgress(p);
    });
    if (gen !== draft.gen) return;
    let added = 0, dup = 0;
    for (const r of res) {
      const twin = r.valid && draft.items.find((x) => x.valid && G.sameShipment(x.n, r.n));
      if (twin) { // same number already found (e.g. same page photographed twice): keep the fuller read
        if (!G.isValidNumber(twin.n) && G.isValidNumber(r.n)) { twin.n = r.n; twin.o = twin.o || r.o; }
        dup++; continue;
      }
      draft.items.push({ id: uid(), n: r.n, o: r.o, valid: r.valid, alt: r.alt || null, crop: r.crop || null, page: p.num });
      added++;
    }
    p.status = "done"; p.found = added; p.progress = 1;
    const nBad = res.filter((r) => !r.valid).length;
    p.msg = res.length === 0
      ? "No numbers found. Retake the photo closer, flat and sharp."
      : `${added} number${added === 1 ? "" : "s"} found` + (dup ? `, ${dup} already added` : "") + (nBad ? ` — ${nBad} need${nBad === 1 ? "s" : ""} checking` : "");
    p.bad = res.length === 0;
    beep(660, 0.07); vibe(40);
  } catch (err) {
    if (gen !== draft.gen) return;
    p.status = "error"; p.bad = true;
    p.msg = navigator.onLine === false
      ? "Text reader not downloaded yet. Connect to the internet once and try again."
      : "Could not read this photo: " + ((err && err.message) || err);
  }
  renderDraft();
}
function renderPageProgress(p) {
  const li = document.querySelector(`[data-page="${p.id}"]`);
  if (!li) return renderPages();
  li.querySelector(".p-status").textContent = p.msg;
  const bar = li.querySelector(".bar > i"); if (bar) bar.style.width = Math.round(p.progress * 100) + "%";
}
function renderPages() {
  const ol = $("pages"); ol.innerHTML = "";
  for (const p of draft.pages) {
    const li = el("li"); li.dataset.page = p.id;
    const img = el("img"); img.src = p.url; img.alt = "Page " + p.num;
    const main = el("div", "p-main");
    main.append(el("div", "p-title", "Page " + p.num), el("div", "p-status" + (p.bad ? " bad" : ""), p.msg));
    if (p.status === "reading" || p.status === "queued") {
      const bar = el("div", "bar"), i = el("i"); i.style.width = Math.round(p.progress * 100) + "%"; bar.appendChild(i); main.appendChild(bar);
    }
    li.append(img, main);
    if (p.status === "done" || p.status === "error") {
      const del = el("button", "del", "×"); del.title = "Remove this page and its numbers";
      del.onclick = () => removePage(p);
      li.appendChild(del);
    }
    ol.appendChild(li);
  }
}
function removePage(p) {
  const n = draft.items.filter((x) => x.page === p.num).length;
  if (n && !confirm(`Remove page ${p.num} and its ${n} number${n === 1 ? "" : "s"}?`)) return;
  draft.items = draft.items.filter((x) => x.page !== p.num);
  draft.pages = draft.pages.filter((x) => x !== p);
  URL.revokeObjectURL(p.url);
  renderDraft();
}
function busy() { return draft.pages.some((p) => p.status === "reading" || p.status === "queued"); }
function renderDraft() {
  renderPages();
  const ol = $("draft"); ol.innerHTML = "";
  const valid = draft.items.filter((x) => x.valid).length, bad = draft.items.length - valid;
  $("draftBox").hidden = draft.items.length === 0;
  $("draftTitle").textContent = `Numbers found: ${valid}` + (bad ? ` (+${bad} to check)` : "");
  // numbers needing a fix first
  const items = [...draft.items.filter((x) => !x.valid), ...draft.items.filter((x) => x.valid)];
  for (const it of items) {
    const li = el("li", it.valid ? "" : "fix");
    const row = el("div", "d-row");
    row.append(el("span", it.valid ? "d-ok" : "d-bad", it.valid ? "✓" : "!"));
    const mid = el("div", "d-num");
    mid.append(el("div", "mono", it.valid ? showNum(it.n) : it.n));
    const sub = [];
    if (it.valid && !G.isValidNumber(it.n)) sub.push("start unclear — last " + G.TAIL + " digits used");
    if (it.o) sub.push("Order " + it.o);
    if (sub.length) mid.append(el("div", "d-order", sub.join(" · ")));
    const del = el("button", "del", "×"); del.title = "Remove"; del.setAttribute("aria-label", "Remove " + it.n);
    del.onclick = () => { draft.items = draft.items.filter((x) => x !== it); renderDraft(); };
    row.append(mid, del);
    li.appendChild(row);
    if (!it.valid) {
      const box = el("div", "fix-box");
      box.append(el("p", "fix-msg", it.alt
        ? `Read two ways: …${G.keyOf(it.n)} or …${G.keyOf(it.alt)}. Check the last ${G.TAIL} digits against the paper.`
        : `Couldn't read this one for sure. Check the last ${G.TAIL} digits against the paper (${G.keyOf(it.n)}) and correct them.`));
      if (it.crop) { const im = el("img"); im.src = it.crop; im.alt = "Photo of the number"; box.appendChild(im); }
      const f = el("form", "manual"); f.autocomplete = "off";
      const inp = el("input"); inp.type = "text"; inp.inputMode = "numeric"; inp.maxLength = 30; inp.value = it.alt ? "" : it.n;
      inp.placeholder = "Last " + G.TAIL + " digits (or the whole number)";
      const ok = el("button", "", "OK"); ok.type = "submit";
      f.append(inp, ok);
      f.addEventListener("submit", (ev) => {
        ev.preventDefault();
        let v = digitsOnly(inp.value);
        if (v.length < G.TAIL) { toast("Type at least the last " + G.TAIL + " digits", "warn"); return; }
        // a full-length number whose check digit is wrong: trust only the end you checked
        if ((v.length === 17 || v.length === 18) && !G.isValidNumber(v)) { v = G.keyOf(v); }
        if (v.length > 18) { toast("Too many digits", "warn"); return; }
        if (draft.items.some((x) => x !== it && x.valid && G.sameShipment(x.n, v))) {
          draft.items = draft.items.filter((x) => x !== it); toast("That number is already in the list");
        } else { it.n = v; it.valid = true; it.crop = null; it.alt = null; toast("OK ✓"); }
        renderDraft();
      });
      box.appendChild(f); li.appendChild(box);
    }
    ol.appendChild(li);
  }
  const show = draft.items.length > 0 || draft.pages.length > 0;
  $("draftActions").hidden = !show;
  const b = $("chooseLocBtn");
  b.disabled = busy() || valid === 0;
  b.textContent = busy() ? "Reading…" : `Choose location (${valid})`;
}
function discardDraft(silent) {
  if (!silent && (draft.items.length || draft.pages.length) && !confirm("Discard these pages and numbers?")) return;
  for (const p of draft.pages) URL.revokeObjectURL(p.url);
  draft = { gen: draft.gen + 1, pages: [], items: [] };
  renderDraft();
}

$("photoInput").addEventListener("change", (e) => { unlockAudio(); addFiles([...e.target.files]); e.target.value = ""; });
$("galleryInput").addEventListener("change", (e) => { unlockAudio(); addFiles([...e.target.files]); e.target.value = ""; });
$("discardDraftBtn").onclick = () => discardDraft(false);
$("addNumForm").addEventListener("submit", (ev) => {
  ev.preventDefault();
  const raw = $("addNumInput").value, d = digitsOnly(raw);
  const c = G.parseScan(raw).find((x) => !x.open);
  let n = c ? c.value : null;
  if (!n && d.length >= G.TAIL && d.length <= 16) n = d;                                  // just the end of the number
  if (!n && (d.length === 17 || d.length === 18)) { n = G.keyOf(d); toast("Check digit doesn't match — saving the last " + G.TAIL + " digits", "warn"); }
  if (!n) { toast("Type at least the last " + G.TAIL + " digits of the number", "warn"); return; }
  if (draft.items.some((x) => x.valid && G.sameShipment(x.n, n))) { toast("Already in the list", "warn"); return; }
  $("addDone").hidden = true; $("addWork").hidden = false;
  draft.items.push({ id: uid(), n, o: "", valid: true, crop: null, page: 0 });
  $("addNumInput").value = "";
  renderDraft();
});
$("chooseLocBtn").onclick = async () => {
  const valid = draft.items.filter((x) => x.valid);
  const bad = draft.items.length - valid.length;
  if (!valid.length) return;
  if (bad && !confirm(`${bad} number${bad === 1 ? " still needs" : "s still need"} fixing and won't be saved.\nSave the other ${valid.length} anyway?`)) return;
  const loc = await pickLocation({ title: "Choose location", sub: `${valid.length} number${valid.length === 1 ? "" : "s"} from ${Math.max(1, draft.pages.length)} page${draft.pages.length > 1 ? "s" : ""}` });
  if (!loc) return;
  saveDraft(loc, valid);
};
function saveDraft(locIn, valid) {
  const loc = touchLocation(locIn);
  let moved = 0;
  for (const L of db.lists) {
    L.items = L.items.filter((it) => {
      if (valid.some((x) => G.sameShipment(x.n, it.n))) { if (L.loc !== loc) moved++; return false; }
      return true;
    });
  }
  db.lists = db.lists.filter((L) => L.items.length);
  db.lists.push({ id: uid(), loc, t: Date.now(), pages: Math.max(1, draft.pages.length), items: valid.map((x) => ({ n: x.n, o: x.o || "" })) });
  const ok = persist();
  rebuildIndex();
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  discardDraft(true);
  $("addWork").hidden = true; $("addDone").hidden = false;
  const t = $("addDoneText"); t.textContent = "";
  t.append(document.createTextNode(`${valid.length} number${valid.length === 1 ? "" : "s"} saved to `), el("b", "", loc));
  if (moved) t.append(el("div", "hint small", `${moved} of them were on another location before and have been moved.`));
  if (!ok) t.append(el("div", "status bad", "Warning: the phone refused to store the data."));
  beep(990, 0.1); vibe(80);
}
$("addAnotherBtn").onclick = () => { $("addDone").hidden = true; $("addWork").hidden = false; renderDraft(); };
$("goScanBtn").onclick = () => { $("addDone").hidden = true; $("addWork").hidden = false; showTab("scan"); };

/* ============================ location picker ============================ */
function pickLocation(opts) {
  const dlg = $("locDialog");
  $("locTitle").textContent = opts.title || "Choose location";
  $("locSub").textContent = opts.sub || "";
  $("newLocInput").value = "";
  const grid = $("locGrid"); grid.innerHTML = "";
  return new Promise((resolve) => {
    let chosen = null;
    for (const loc of db.locations) {
      const b = el("button", loc === opts.current ? "current" : "", loc); b.type = "button";
      b.onclick = () => { chosen = loc; dlg.close("pick"); };
      grid.appendChild(b);
    }
    if (!db.locations.length) grid.appendChild(el("p", "hint small", "No locations yet — type the first one below."));
    const onClose = () => {
      dlg.removeEventListener("close", onClose);
      if (dlg.returnValue === "new") chosen = cleanStr($("newLocInput").value, 40) || null;
      resolve(dlg.returnValue === "cancel" ? null : chosen);
    };
    dlg.addEventListener("close", onClose);
    dlg.returnValue = "";
    dlg.showModal();
    if (!db.locations.length) setTimeout(() => $("newLocInput").focus(), 50);
  });
}
$("newLocBtn").addEventListener("click", (e) => {
  if (!cleanStr($("newLocInput").value, 40)) { e.preventDefault(); toast("Type a location name", "warn"); $("newLocInput").focus(); }
});

/* ================================ SAVED ================================ */
function renderSaved() {
  const q = $("searchInput").value.trim().toLowerCase(), qd = digitsOnly(q);
  const ol = $("lists"); ol.innerHTML = "";
  const lists = [...db.lists].sort((a, b) => b.t - a.t);
  let shown = 0;
  for (const L of lists) {
    const numHit = (it) => qd.length >= 3 && (it.n.includes(qd) || (it.o && it.o.includes(qd)));
    const match = !q || L.loc.toLowerCase().includes(q) || L.items.some(numHit);
    if (!match) continue;
    shown++;
    const li = el("li"), det = el("details"), sum = el("summary");
    if (q) det.open = true;
    const nDone = L.items.filter((it) => it.s).length;
    sum.append(el("span", "l-loc", L.loc), el("span", "l-meta", `${L.items.length} number${L.items.length === 1 ? "" : "s"} · ${fmtTime(L.t)}`),
      el("span", "l-prog" + (nDone === L.items.length ? " all" : ""), `${nDone}/${L.items.length} scanned`));
    det.appendChild(sum);
    const body = el("div", "l-body"), nums = el("ul", "l-nums");
    for (const it of L.items) {
      const r = el("li");
      const n = el("span", "mono");
      if (numHit(it) && it.n.includes(qd) && G.isValidNumber(it.n)) {
        const i = it.n.indexOf(qd);
        n.append(document.createTextNode(it.n.slice(0, i)), el("mark", "", qd), document.createTextNode(it.n.slice(i + qd.length)));
      } else n.textContent = showNum(it.n);
      const tick = el("button", "tick" + (it.s ? " on" : ""), it.s ? "✓" : "");
      tick.title = it.s ? "Scanned " + fmtTime(it.s) + " — tap to mark as NOT scanned" : "Not scanned — tap to mark as scanned";
      tick.setAttribute("aria-label", tick.title);
      tick.onclick = () => { if (it.s) delete it.s; else it.s = Date.now(); persist(); rebuildIndex(); renderSaved(); };
      r.prepend(tick);
      r.append(n, el("span", "", it.o ? "Order " + it.o : ""));
      nums.appendChild(r);
    }
    const acts = el("div", "row");
    const mv = el("button", "", "Change location"), del = el("button", "", "Delete list");
    mv.onclick = async () => {
      const loc = await pickLocation({ title: "Move list to…", sub: `${L.items.length} numbers now at ${L.loc}`, current: L.loc });
      if (!loc) return;
      L.loc = touchLocation(loc); L.t = Date.now(); persist(); rebuildIndex(); renderSaved(); toast("Moved to " + L.loc);
    };
    del.onclick = () => {
      if (!confirm(`Delete this list (${L.loc}, ${L.items.length} numbers)?`)) return;
      db.lists = db.lists.filter((x) => x !== L); persist(); rebuildIndex(); renderSaved(); toast("Deleted");
    };
    acts.append(mv, del);
    body.append(nums, acts); det.appendChild(body); li.appendChild(det); ol.appendChild(li);
  }
  if (!shown) ol.appendChild(el("li", "empty", q ? "Nothing matches." : "No saved lists yet. Use “Add list” to photograph a loading list."));
  const chips = $("locManage"); chips.innerHTML = "";
  for (const loc of db.locations) {
    const c = el("li"); c.append(el("span", "", loc));
    const x = el("button", "", "×"); x.title = "Remove button"; x.setAttribute("aria-label", "Remove location button " + loc);
    x.onclick = () => { db.locations = db.locations.filter((l) => l !== loc); persist(); renderSaved(); };
    c.appendChild(x); chips.appendChild(c);
  }
  if (!db.locations.length) chips.appendChild(el("li", "empty", "None yet"));
  $("clearAllBtn").disabled = db.lists.length === 0;
}
$("searchInput").addEventListener("input", renderSaved);
$("searchForm").addEventListener("submit", (e) => e.preventDefault());
$("clearAllBtn").onclick = () => {
  const n = db.lists.reduce((s, L) => s + L.items.length, 0);
  if (!confirm(`Delete ALL ${db.lists.length} saved lists (${n} numbers)? This cannot be undone.`)) return;
  db.lists = []; persist(); rebuildIndex(); renderSaved(); toast("All lists deleted");
};

/* ============================= NOT SCANNED ============================= */
// Everything from the photographed pages whose label hasn't been scanned yet, by location.
let todoShowAll = false;
function todoGroups() {
  const groups = new Map(); // loc -> { loc, rows: [{it, L}], left, total, lastT }
  for (const L of db.lists) {
    const g = groups.get(L.loc) || { loc: L.loc, rows: [], left: 0, total: 0, lastT: 0 };
    for (const it of L.items) { g.total++; if (!it.s) g.left++; g.rows.push({ it, L }); }
    g.lastT = Math.max(g.lastT, L.t);
    groups.set(L.loc, g);
  }
  // not-scanned first inside each location
  for (const g of groups.values()) g.rows.sort((x, y) => (x.it.s ? 1 : 0) - (y.it.s ? 1 : 0));
  return [...groups.values()].sort((a, b) => (b.left > 0) - (a.left > 0) || b.lastT - a.lastT);
}
function renderTodo() {
  const box = $("todoGroups"); box.innerHTML = "";
  const groups = todoGroups();
  const total = groups.reduce((s, g) => s + g.total, 0), left = groups.reduce((s, g) => s + g.left, 0);
  const sum = $("todoSummary"); sum.innerHTML = "";
  sum.className = "todo-summary" + (total && !left ? " complete" : "");
  if (!total) sum.append(el("div", "sum-big", "Nothing saved yet"), el("div", "", "Use “Add list” to photograph a loading list."));
  else if (!left) sum.append(el("div", "sum-big", "✓ Everything scanned"), el("div", "", `All ${total} numbers have been scanned.`));
  else sum.append(el("div", "sum-big", `${left} not scanned`), el("div", "", `${total - left} of ${total} scanned so far`));
  $("todoShareBtn").hidden = !total;
  $("todoShareBtn").textContent = todoShowAll ? "Share all numbers" : "Share this list";
  $("todoShowAllRow").hidden = !total;
  $("todoShowAll").checked = todoShowAll;
  for (const g of groups) {
    const card = el("div", "todo-card" + (g.left ? "" : " complete"));
    const head = el("div", "todo-head");
    head.append(el("span", "l-loc", g.loc),
      el("span", "l-meta", g.left ? `${g.left} left of ${g.total}` : `all ${g.total} scanned ✓`));
    card.appendChild(head);
    const rows = todoShowAll ? g.rows : g.rows.filter((r) => !r.it.s);
    if (rows.length) {
      const ul = el("ul", "todo-list");
      for (const { it } of rows) {
        const li = el("li", it.s ? "scanned" : "");
        // the location this number was assigned to, on every row
        li.append(el("span", "loc-chip", g.loc));
        const txt = el("div", "todo-num");
        // the last 7 digits (the ones that are matched) in bold
        const num = el("span", "mono tailnum"), shown = showNum(it.n);
        num.append(el("span", "head", shown.slice(0, -G.TAIL)), el("b", "", shown.slice(-G.TAIL)));
        txt.append(num);
        const sub = [];
        if (it.o) sub.push("Order " + it.o);
        if (it.s) sub.push("✓ scanned " + fmtTime(it.s));
        if (sub.length) txt.append(el("span", "d-order", sub.join(" · ")));
        const btn = el("button", "", it.s ? "Undo" : "Mark ✓");
        btn.title = it.s ? "Mark as NOT scanned" : "Mark as scanned (e.g. the label can't be read)";
        btn.onclick = () => {
          if (it.s) { delete it.s; toast("Marked as not scanned"); } else { it.s = Date.now(); toast("Marked as scanned"); }
          persist(); rebuildIndex(); renderTodo();
        };
        li.append(txt, btn); ul.appendChild(li);
      }
      card.appendChild(ul);
    }
    box.appendChild(card);
  }
}
$("todoShowAll").addEventListener("change", (e) => { todoShowAll = e.target.checked; renderTodo(); });
$("todoShareBtn").onclick = async () => {
  const lines = [(todoShowAll ? "All numbers " : "Not scanned ") + fmtTime(Date.now())];
  for (const g of todoGroups()) {
    const rows = todoShowAll ? g.rows : g.rows.filter((r) => !r.it.s);
    if (!rows.length) continue;
    lines.push("", `${g.loc} — ${g.left} of ${g.total} not scanned:`);
    for (const { it } of rows) lines.push(`  ${g.loc}  ${showNum(it.n)}` + (it.o ? `  order ${it.o}` : "") + (it.s ? "  ✓" : ""));
  }
  const text = lines.join("\n");
  if (navigator.share) { try { await navigator.share({ title: "Load Locator", text }); return; } catch (e) { if (e && e.name === "AbortError") return; } }
  try { await navigator.clipboard.writeText(text); toast("List copied"); } catch (e) { toast("Could not share or copy", "err"); }
};

/* ================================ start ================================ */
renderDraft();
if (!window.isSecureContext) setStatus("Opened without https — the camera won't start here. You can still type numbers.", true);
if ("serviceWorker" in navigator && window.isSecureContext) {
  window.addEventListener("load", () => { navigator.serviceWorker.register("sw.js").catch(() => {}); });
}
$("appVersion").textContent = "v" + APP_VERSION;
window.LoadLocator = { version: APP_VERSION }; // for debugging from the console
