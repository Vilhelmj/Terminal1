/* Load Locator — photograph a loading list, give its consignments a warehouse
 * location, then scan a carrier label to see that location.
 * Everything is stored on this phone (localStorage); nothing is sent anywhere.
 */
"use strict";
const APP_VERSION = "1.6.1"; // keep in step with sw.js VERSION and the ?v= in index.html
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
let lastRaw = null; // the stored text this copy of the app last read or wrote
function loadDb() {
  let raw = null;
  try {
    raw = lastRaw = localStorage.getItem(STORE_KEY);
    if (!raw) return { locations: [], lists: [] };
    const d = JSON.parse(raw);
    const locations = Array.isArray(d.locations) ? d.locations.map((x) => cleanStr(x, 40)).filter(Boolean) : [];
    const lists = [];
    for (const L of Array.isArray(d.lists) ? d.lists : []) {
      if (!L || typeof L !== "object") continue;
      const items = (Array.isArray(L.items) ? L.items : [])
        .map((it) => it && typeof it.n === "string" ? { ...it, n: G.storable(it.n) } : null)
        .filter((it) => it && it.n) // never let corrupt entries back in
        .map((it) => {
          const x = { n: it.n, o: /^\d{1,10}$/.test(it.o || "") ? it.o : "" };
          const c = Number(it.c);
          if (Number.isInteger(c) && c >= 1 && c <= 999) x.c = c;                 // labels to expect (kolli)
          if (["kolli", "paller", "manual"].includes(it.cs)) x.cs = it.cs;
          if (Array.isArray(it.sc)) x.sc = it.sc.filter((r) => r && Number(r.t) > 0).slice(0, 2000)
            .map((r) => ({ t: Number(r.t), id: /^\d{18}$/.test(r.id || "") ? r.id : "" })); // each label scan
          if (Number(it.s) > 0) x.s = Number(it.s);                                 // when all were scanned
          if (x.sc) { if (G.complete(x) && !x.s) x.s = x.sc[x.sc.length - 1].t; if (!G.complete(x)) delete x.s; }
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
    todo += Math.max(0, G.need(it) - G.got(it));
  }
  $("savedCount").textContent = db.lists.length;
  $("todoCount").textContent = todo;
  $("todoCount").classList.toggle("hot", todo > 0);
}
/** Scanned / total for every number saved at a location (all its lists). */
function locProgress(loc) {
  let done = 0, total = 0;
  for (const L of db.lists) if (L.loc === loc) for (const it of L.items) { total += G.need(it); done += Math.min(G.got(it), G.need(it)); }
  return { done, total };
}
/** How a stored number is shown: a partial read shows only its trusted last 7 digits. */
function showNum(n) { return G.isValidNumber(n) ? n : "…" + G.keyOf(n); }
/** "kolli" or "pallet(s)" — what the count of this number is counting. */
function unit(it, n) { return it.cs === "paller" ? (n === 1 ? "pallet" : "pallets") : "kolli"; }
function countText(it) { return `${G.got(it)}/${G.need(it)} ${unit(it, G.need(it))}`; }
function persist() {
  try { const raw = JSON.stringify(db); localStorage.setItem(STORE_KEY, raw); lastRaw = raw; return true; }
  catch (e) { toast("Could not save on this phone (storage full or blocked)!", "err", 5000); return false; }
}
function touchLocation(loc) {
  const existing = db.locations.find((x) => x.toLowerCase() === loc.toLowerCase());
  const name = existing || loc;
  db.locations = [name, ...db.locations.filter((x) => x !== name)].slice(0, 60);
  return name;
}
rebuildIndex();
/** The app can be open twice (home-screen app and browser tab), sharing one storage: take
 *  over what the other copy saved, so this one doesn't write its older data back. */
function syncDb() {
  let raw = lastRaw;
  try { raw = localStorage.getItem(STORE_KEY); } catch (e) {}
  if (raw === lastRaw) return;
  db = loadDb(); rebuildIndex();
  for (const l of inView) l.count = null; // they point into the old data
  if ($("itemDialog").open) $("itemDialog").close();
  if (currentTab === "saved") renderSaved();
  if (currentTab === "todo") renderTodo();
}
window.addEventListener("storage", (e) => { if (e.key === STORE_KEY || e.key === null) syncDb(); });
document.addEventListener("visibilitychange", () => { if (!document.hidden) syncDb(); });

/* ================================ tabs ================================ */
let currentTab = "scan";
function showTab(name) {
  currentTab = name;
  for (const t of ["scan", "todo", "add", "saved"]) {
    $("tab-" + t).hidden = t !== name;
    $("tabbtn-" + t).classList.toggle("active", t === name);
    $("tabbtn-" + t).setAttribute("aria-selected", t === name ? "true" : "false");
  }
  if (name !== "scan" && (scanning || starting)) stopCamera();
  if (name === "saved") renderSaved();
  if (name === "todo") renderTodo();
  if (name === "add") { renderDraft(); warmOcr(); }
  window.scrollTo(0, 0);
}
document.querySelectorAll(".tabs button").forEach((b) => { b.onclick = () => showTab(b.dataset.tab); });

/* ================================ SCAN ================================ */
const resultEl = $("result");
let recent = [];
function setResult(kind, label, loc, info, count) {
  $("rCount").hidden = !count; $("rCount").textContent = count || "";
  resultEl.className = "result " + kind + (count ? " has-count" : "");
  void resultEl.offsetWidth; resultEl.classList.add("pulse");
  $("rLabel").textContent = label;
  $("rLoc").textContent = loc;
  $("rLoc").classList.toggle("mono", kind === "notfound");
  $("rInfo").textContent = info;
}
function kindName(n) { return n.length === 18 ? "SSCC" : n.length === 17 ? "Consignment" : "Number"; }
/** Show where a number is and count the label. Returns what was counted (rec = the new scan
 *  record, null if nothing was added) so its pallet ID (SSCC) can be attached when the camera
 *  reads it a moment later (a label's two barcodes may be read in different frames). */
function showFound(hit, id) {
  const es = hit.entries.slice().sort((a, b) => b.t - a.t);
  const locs = [...new Set(es.map((e) => e.loc))];
  if (locs.length > 1) {
    // two different saved numbers end in the same 7 digits (rare): show both, don't guess
    setResult("found", locs.length + " possible locations", locs.join(" / "),
      "Saved numbers ending in " + G.keyOf(hit.number) + ":\n" + es.map((e) => showNum(e.n) + " → " + e.loc).join("\n") +
      "\nNot counted — count the right one in “Not scanned”.");
    addRecent(locs.join(" / "), showNum(hit.number));
    return null;
  }
  const e = es[0], it = e.item;
  const res = G.addScan(it, id || "");
  if (res === "added") rebuildIndex();
  if (res === "added" || id) persist(); // a full number may have learned its label's pallet ID
  renderFound(hit, e, res);
  return { hit, e, it, rec: res === "added" ? it.sc[it.sc.length - 1] : null };
}
function renderFound(hit, e, res) {
  const it = e.item, n = G.need(it), k = G.got(it), u = unit(it, n), pr = locProgress(e.loc);
  const lines = [kindName(hit.number) + " " + showNum(hit.number)];
  if (!G.isValidNumber(e.n)) lines.push("Matched on the last " + G.TAIL + " digits");
  if (e.o) lines.push("Order " + e.o);
  let status;
  if (res === "dup") status = n === 1 ? "Already scanned " + fmtTime(it.s || Date.now()) : `Already counted this label · ${Math.min(k, n)} of ${n} ${u} found`;
  else if (res === "full") status = n === 1 ? "Already scanned " + fmtTime(it.s) : `Already scanned · all ${n} ${u} found`;
  else if (k > n) status = `⚠ ${k} scanned, but the list says ${n} — check the count`;
  else if (n === 1) status = "✓ Scanned";
  else if (k < n) status = `${u === "kolli" ? "Kolli" : "Pallet"} ${k} of ${n} · ${n - k} more to find`;
  else status = `✓ All ${n} ${u} found`;
  lines.push(status, `${e.loc}: ${pr.done} of ${pr.total} scanned` + (pr.done >= pr.total ? " — all done!" : ""));
  setResult("found", res === "added" ? "Location" : "Location (scanned before)", e.loc, lines.join("\n"),
    n > 1 || k > n ? `${k}/${n}` : null);
  addRecent(e.loc, showNum(hit.number) + (n > 1 ? `  ${k}/${n}` : ""));
}
/** The camera read a label's pallet ID right after counting its consignment barcode. */
function attachSscc(label, id) {
  const lc = label.count;
  if (!lc || !lc.rec || lc.rec.id || !lc.it.sc) return;
  if (lc.it.sc.some((x) => x !== lc.rec && x.id === id)) {
    // this exact label was counted before: take the extra count back
    lc.it.sc.splice(lc.it.sc.indexOf(lc.rec), 1);
    if (!G.complete(lc.it)) delete lc.it.s;
    lc.rec = null; persist(); rebuildIndex();
    renderFound(lc.hit, lc.e, "dup"); beep(440, 0.12);
  } else { lc.rec.id = id; persist(); }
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
// The labels in front of the camera, newest last: { key (last 7 digits of the consignment
// number), sscc (its pallet ID, once read), t0 and t (first and last time it was seen),
// count (what showFound counted for it) }.
// Several kolli of one shipment share the consignment number but each has its own
// pallet ID, so a different pallet ID means a new label to count.
let inView = [], recentSscc = null, lastFoundAt = 0, pendingNF = null;
const nfSeen = new Map(); // numbers just reported as not found -> last time seen
const IN_VIEW_MS = 1500;
function handleRaws(raws, fromCamera) {
  let cands = [];
  for (const r of raws) cands = cands.concat(G.parseScan(r));
  if (!cands.length) return false;
  const now = Date.now();
  const numbers = cands.filter((c) => c.type !== "sscc");
  const feedback = (count) => {
    if (count && count.rec) { beep(880, 0.09); vibe(60); flash(false); } else { beep(440, 0.12); vibe(30); }
  };
  if (!fromCamera) {
    const hit = G.lookup(numbers, index) || G.lookup(cands, index);
    if (hit) feedback(showFound(hit, null));
    else { showNotFound(G.displayNumber(cands)); beep(300, 0.18); vibe([40, 50, 40]); flash(true); }
    return true;
  }

  inView = inView.filter((l) => now - l.t < IN_VIEW_MS);
  for (const [k, t] of nfSeen) if (now - t >= IN_VIEW_MS) nfSeen.delete(k);
  // everything in this frame that is on a list, one hit per number
  const hits = [];
  for (const c of numbers) {
    const h = G.lookup([c], index);
    if (h && !hits.some((x) => G.keyOf(x.number) === G.keyOf(h.number))) hits.push(h);
  }
  if (!hits.length) { const h = G.lookup(cands, index); if (h) hits.push(h); }
  const ssccs = [...new Set(cands.filter((c) => c.type === "sscc").map((c) => c.value))];

  // With labels of two shipments in the picture, nobody knows whose pallet ID was read.
  // (A label not seen again since this one appeared is just the previous one.)
  const alone = (label) => !inView.some((l) => l.key !== label.key && l.t > label.t0);

  if (hits.length) {
    for (const hit of hits) {
      const key = G.keyOf(hit.number), same = inView.filter((l) => l.key === key);
      for (const l of same) l.t = now;
      const single = hits.length === 1 && same.every(alone);
      const ids = !single ? [] : ssccs.length ? ssccs
        : recentSscc && now - recentSscc.t < IN_VIEW_MS ? [recentSscc.id] : [];
      const fresh = ids.filter((x) => !same.some((l) => l.sscc === x));
      if (same.length) {
        // still the same label: stay quiet (and learn its pallet ID if new)
        const open = same.find((l) => !l.sscc);
        if (open && fresh.length) { open.sscc = fresh.shift(); attachSscc(open, open.sscc); }
        if (!fresh.length) continue;
      }
      if (pendingNF) { clearTimeout(pendingNF); pendingNF = null; }
      lastFoundAt = now; recentSscc = null;
      for (const id of fresh.length ? fresh : [null]) {
        const count = showFound(hit, id);
        inView.push({ key, sscc: id, t0: now, t: now, count });
        feedback(count);
      }
    }
    return true;
  }

  if (ssccs.length && !numbers.length) {
    // a pallet ID on its own: part of a label in view, or of the next label
    const id = ssccs[0], known = inView.find((l) => l.sscc === id);
    if (known) { known.t = now; return true; }
    const l = inView[inView.length - 1];
    if (l && !l.sscc && alone(l)) {
      l.t = now; l.sscc = id; attachSscc(l, id);
      return true;
    }
  }
  if (ssccs.length) recentSscc = { id: ssccs[0], t: now };

  // a plain number (no "401") may be another barcode of the found label still in view
  if (numbers.length && inView.length && !numbers.some((c) => c.type === "consignment")) return true;

  const shown = G.displayNumber(cands), seen = nfSeen.has(shown.value);
  nfSeen.set(shown.value, now);
  if (seen) return true;
  const report = () => { showNotFound(shown); beep(300, 0.18); vibe([40, 50, 40]); flash(true); };
  if (numbers.length) { if (pendingNF) { clearTimeout(pendingNF); pendingNF = null; } report(); return true; }
  // only a pallet ID: a label usually has both barcodes, so give the (401) one a moment to
  // be read first, and don't report the other barcode of a label that was just found
  if (!pendingNF) pendingNF = setTimeout(() => {
    pendingNF = null;
    if (Date.now() - lastFoundAt < 3000 || inView.some((l) => Date.now() - l.t < IN_VIEW_MS)) return;
    report();
  }, 700);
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
    if (hit) showFound(hit, null);
    else { showNotFound({ value: d, type: "tail" }); }
    $("findInput").value = "";
    return;
  }
  toast(d.length > 16 ? "That number has a typing error. Check it, or type just the last " + G.TAIL + " digits"
    : "Type at least the last " + G.TAIL + " digits of the number", "warn", d.length > 16 ? 4000 : 0);
});

/* ---------------------------- camera engine ---------------------------- */
// Ported from Terminal1: the phone's own BarcodeDetector when available,
// otherwise the bundled ZXing library (same pinned version as Terminal1).
const video = $("video"), startBtn = $("startBtn"), stopBtn = $("stopBtn"), torchBtn = $("torchBtn");
let camRun = 0; // goes up at every start and stop: a start that finds it changed was cancelled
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
  const run = ++camRun;
  starting = true; startBtn.disabled = true; setStatus("Starting camera…");
  try {
    if (await nativeReady()) { await startNative(run); setStatus("Scanning. Point at the (401) consignment barcode."); }
    else { setStatus("Loading scanner…"); await startZXing(run); setStatus("Scanning (ZXing). Point at the (401) consignment barcode."); }
  } catch (err) {
    if (run !== camRun) return; // stopped while starting (another tab was opened)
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
function cancelled() { return Object.assign(new Error("Camera start cancelled"), { name: "AbortError" }); }
async function startNative(run) {
  nativeDetector = nativeDetector || new window.BarcodeDetector({ formats: ["code_128"] });
  const stream = await navigator.mediaDevices.getUserMedia({
    video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false,
  });
  if (run !== camRun) { stream.getTracks().forEach((t) => t.stop()); throw cancelled(); }
  video.srcObject = stream;
  try { await video.play(); } catch (e) { stream.getTracks().forEach((t) => t.stop()); if (run === camRun) video.srcObject = null; throw e; }
  if (run !== camRun) { stream.getTracks().forEach((t) => t.stop()); throw cancelled(); }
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
async function startZXing(run) {
  const Z = await loadZXing();
  if (run !== camRun) throw cancelled();
  // @zxing/browser@0.2.0 hint keys are numeric: POSSIBLE_FORMATS = 2, ASSUME_GS1 = 8.
  try {
    const hints = new Map();
    if (Z.BarcodeFormat && Z.BarcodeFormat.CODE_128 != null) hints.set(2, [Z.BarcodeFormat.CODE_128]);
    hints.set(8, true);
    zxingReader = new Z.BrowserMultiFormatReader(hints);
  } catch (e) { zxingReader = new Z.BrowserMultiFormatReader(); }
  const constraints = { video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false };
  const controls = await zxingReader.decodeFromConstraints(constraints, video, (result) => {
    if (result && run === camRun) handleRaws([result.getText()], true);
  });
  if (run !== camRun) { try { controls.stop(); } catch (e) {} throw cancelled(); }
  zxingControls = controls;
}
function currentTrack() { const s = video.srcObject; return s && s.getVideoTracks ? s.getVideoTracks()[0] : null; }
async function toggleTorch() {
  const track = currentTrack(); if (!track) return;
  try { await track.applyConstraints({ advanced: [{ torch: !torchOn }] }); torchOn = !torchOn; torchBtn.classList.toggle("active", torchOn); }
  catch (e) { toast("Flashlight not available", "err"); torchBtn.hidden = true; }
}
function stopCamera() {
  camRun++;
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
document.addEventListener("visibilitychange", () => { if (document.hidden && (scanning || starting)) stopCamera(); });
window.addEventListener("pagehide", () => { if (scanning || starting) stopCamera(); });

/* ================================ OCR ================================ */
// Tesseract.js (bundled in vendor/) reads the photo on the phone itself.
// Pass 1 finds the long numbers on a shadow-corrected copy of the page;
// pass 2 re-reads any number whose check digit fails, digits-only, from a close crop.
const SIMD_PROBE = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11]);
let ocrLibP = null, ocrWorkerP = null, ocrExtraP = null, ocrProgress = null, ocrPool = null;
function ocrLib() {
  if (!ocrLibP) {
    ocrLibP = window.Tesseract ? Promise.resolve() : loadScript("vendor/tesseract/tesseract.min.js");
    ocrLibP.catch(() => { ocrLibP = null; });
  }
  return ocrLibP;
}
async function makeOcrWorker() {
  await ocrLib();
  let simd = false; try { simd = WebAssembly.validate(SIMD_PROBE); } catch (e) {}
  return window.Tesseract.createWorker("eng", 1, {
        workerPath: abs("vendor/tesseract/worker.min.js"),
        corePath: abs(simd ? "vendor/tesseract/core/tesseract-core-simd-lstm.wasm.js" : "vendor/tesseract/core/tesseract-core-lstm.wasm.js"),
        langPath: abs(window.LL_LANG || "vendor/tesseract/lang"),
        cachePath: window.LL_LANG ? "test-" + window.LL_LANG.replace(/\W/g, "") : undefined,
        workerBlobURL: false,
        logger: (m) => { if (ocrProgress) ocrProgress(m); },
      });
}
function getOcr() {
  if (!ocrWorkerP) {
    ocrWorkerP = makeOcrWorker();
    ocrWorkerP.catch(() => { ocrWorkerP = null; });
  }
  return ocrWorkerP;
}
/** How many readers work side by side: one on phones with few cores or little memory. */
function readerCount() {
  if (window.LL_READERS) return window.LL_READERS; // test hook
  const cores = navigator.hardwareConcurrency || 2, mem = navigator.deviceMemory || 4;
  return window.LL_ONE_READER || cores < 4 || mem < 3 ? 1 : 2;
}
/** The readers, shared by every read: a job runs on whichever reader is free. They all start
 *  at once, and reading begins as soon as the first is ready (the others join when ready). */
function getPool() {
  if (ocrPool) return ocrPool;
  const free = [], waiting = [];
  const give = (w) => { const next = waiting.shift(); if (next) next(w); else free.push(w); };
  const pool = {
    size: readerCount(),
    run: async (fn) => {
      if (pool.broken) throw new Error("the text reader was restarted");
      const w = free.length ? free.shift() : await new Promise((res) => waiting.push(res));
      try { return await fn(w); } finally { give(w); }
    },
  };
  pool.ready = getOcr().then((w) => { give(w); return w; });
  if (!ocrExtraP) ocrExtraP = Array.from({ length: pool.size - 1 }, () => makeOcrWorker().catch(() => null));
  for (const p of ocrExtraP) p.then((w) => { if (w && ocrPool === pool) give(w); });
  pool.ready.catch(() => { // e.g. offline before the reader was ever downloaded: start over next time
    if (ocrPool !== pool) return;
    ocrPool = null;
    for (const p of ocrExtraP || []) p.then((w) => { if (w) w.terminate(); });
    ocrExtraP = null;
  });
  ocrPool = pool;
  return pool;
}
/** One read, with a way out: a reader that crashes (phone low on memory) or never answers
 *  fails this read instead of blocking every photo after it. The readers start afresh then. */
const READ_LIMIT_MS = 120000;
async function ocrRead(w, canvas, opts) {
  let timer = null, onDead = null;
  const dead = new Promise((_, rej) => {
    const fail = () => rej(new Error("the text reader stopped. Take the photo again."));
    timer = setTimeout(fail, window.LL_READ_LIMIT || READ_LIMIT_MS);
    onDead = fail;
    if (w.worker) w.worker.addEventListener("error", onDead);
  });
  dead.catch(() => { resetOcr(); });
  try { return (await Promise.race([w.recognize(canvas, opts, { text: true, blocks: true }), dead])).data; }
  finally { clearTimeout(timer); if (w.worker) w.worker.removeEventListener("error", onDead); }
}
function resetOcr() {
  if (!ocrPool) return;
  ocrPool.broken = true;
  for (const p of [ocrWorkerP, ...(ocrExtraP || [])]) if (p) p.then((w) => { if (w) w.terminate(); }).catch(() => {});
  ocrPool = ocrWorkerP = ocrExtraP = ocrProgress = null;
}
/** Start the readers early (on the Add list tab, while the camera is open), so they are
 *  ready by the time the photo comes back. */
function warmOcr() { try { getPool(); } catch (e) {} }

async function decodeImage(file) {
  if (window.createImageBitmap) {
    try { return await createImageBitmap(file, { imageOrientation: "from-image" }); } catch (e) {}
  }
  const url = URL.createObjectURL(file);
  try { const img = new Image(); img.src = url; await img.decode(); return img; }
  finally { setTimeout(() => URL.revokeObjectURL(url), 5000); }
}
/** Draw the image at `longSide` px and return its grayscale pixels. */
function toGray(src, longSide, rot) {
  rot = rot || 0; // clockwise degrees: 0, 90, 180, 270
  const w0 = src.naturalWidth || src.width, h0 = src.naturalHeight || src.height;
  const sc = longSide / Math.max(w0, h0);
  const w = Math.max(1, Math.round(w0 * sc)), h = Math.max(1, Math.round(h0 * sc));
  const W = rot % 180 ? h : w, H = rot % 180 ? w : h;
  const c = document.createElement("canvas"); c.width = W; c.height = H;
  const g = c.getContext("2d", { willReadFrequently: true });
  g.imageSmoothingQuality = "high";
  g.translate(W / 2, H / 2); g.rotate((rot * Math.PI) / 180); g.drawImage(src, -w / 2, -h / 2, w, h);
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
// Pages are often photographed sideways (a landscape list with the phone held upright).
// Try the way that worked last time first; if that finds no numbers, find which way up
// the text is with a quick low-resolution read of each rotation.
const ROT_KEY = "loadlocator.rot";
async function probeRotations(pool, img, rots, onProg) {
  const opts = { tessedit_pageseg_mode: "11", tessedit_char_whitelist: "", user_defined_dpi: "300" };
  const probe = async (w, rot) => {
    const g = toGray(img, 1400, rot);
    const cx0 = Math.round(g.W * 0.2), cy0 = Math.round(g.H * 0.2), cw = Math.round(g.W * 0.6), ch = Math.round(g.H * 0.6);
    const sub = new Uint8Array(cw * ch);
    for (let y = 0; y < ch; y++) sub.set(g.gray.subarray((cy0 + y) * g.W + cx0, (cy0 + y) * g.W + cx0 + cw), y * cw);
    const data = await ocrRead(w, grayToCanvas(sub, cw, ch), opts);
    let good = 0;
    for (const b of data.blocks || []) for (const p of b.paragraphs || []) for (const l of p.lines || [])
      for (const wd of l.words || []) if (wd.confidence > 75 && /[A-Za-z0-9]{3,}/.test(wd.text)) good++;
    return { rot, good };
  };
  let best = { rot: null, good: -1 };
  const step = Math.max(1, pool.size);
  for (let i = 0; i < rots.length; i += step) {
    onProg(0.1 + 0.1 * (i / rots.length), "Finding which way up the page is…");
    const res = await Promise.all(rots.slice(i, i + step).map((rot) => pool.run((w) => probe(w, rot))));
    for (const r of res) if (r && r.good > best.good) best = r;
    if (best.good >= 25) break;
  }
  return best.good >= 6 ? best.rot : null;
}

/**
 * Read each row's Kolli (else Paller) count. The headings are found with a close-up read
 * of the heading row; then each row's cell is read on its own, digits only (the counts
 * are bold and underlined, which a whole-page read tends to drop).
 * Returns [{ c, cs }] per row: cs = "kolli" | "paller" | "" (not found -> c = 1).
 */
/** The x-range that holds the page's ink (the desk around the page thresholds to white). */
function inkRange(bin, W, H) {
  const col = new Float64Array(W);
  const step = Math.max(1, Math.floor(H / 600));
  for (let y = 0; y < H; y += step) { const o = y * W; for (let x = 0; x < W; x++) if (!bin[o + x]) col[x]++; }
  const win = Math.max(5, Math.round(W / 60)), sm = new Float64Array(W);
  let acc = 0;
  for (let x = 0; x < W; x++) { acc += col[x]; if (x >= win) acc -= col[x - win]; sm[x] = acc / Math.min(win, x + 1); }
  const sorted = Array.from(sm).sort((a, b) => a - b), thr = Math.max(1, sorted[Math.floor(W * 0.9)] * 0.12);
  let a = 0, b = W - 1;
  while (a < W - 1 && sm[a] < thr) a++;
  while (b > a && sm[b] < thr) b--;
  a = Math.max(0, a - win); // the smoothing window lags behind the real edge
  return b - a > W * 0.25 ? [a, b] : [0, W];
}

async function readCounts(page, bin, cands, lines, recog, prog, pool) {
  const none = cands.map(() => ({ c: 1, cs: "" }));
  if (!cands.length) return none;
  const hs = cands.map((c) => c.bbox.y1 - c.bbox.y0).sort((a, b) => a - b), h = hs[hs.length >> 1];
  const mid = (b) => [(b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2];
  const colSlope = G.slopeXY(cands.map((c) => [mid(c.bbox)[1], c.bbox.x0])); // dx/dy of columns
  const words = []; for (const l of lines) for (const w of l.words || []) if (String(w.text).trim()) words.push(mid(w.bbox));
  // Each row's first line (order number + counts) and its own slope across the page:
  // the slope that lines up the most words with that line (photos are often a bit skewed).
  const lineA = cands.map((c) => {
    const w = G.orderWordAbove(c, lines);
    let [x, y] = w ? mid(w.bbox) : mid(c.bbox);
    if (!w) y -= 1.8 * h;
    let best = { s: -colSlope, n: -1 };
    for (let k = -120; k <= 120; k++) {
      const s2 = k * 0.0005; let n = 0;
      for (const [wx, wy] of words) if (wx > x + 4 * h && Math.abs(wy - (y + s2 * (wx - x))) < 0.35 * h) n++;
      if (n > best.n || (n === best.n && Math.abs(s2 + colSlope) < Math.abs(best.s + colSlope))) best = { s: s2, n };
    }
    return { x, y, s: best.s };
  });
  const yAt = (i, x) => lineA[i].y + lineA[i].s * (x - lineA[i].x);
  const readBox = async (box, psm, whitelist, textH, target, mode, reader) => {
    box = { x0: Math.max(0, box.x0), x1: Math.min(page.W, box.x1), y0: Math.max(0, box.y0), y1: Math.min(page.H, box.y1) };
    if (box.x1 - box.x0 < 8 || box.y1 - box.y0 < 8) return { data: { text: "", blocks: [] }, words: [] }; // off the photo
    const crop = cropScaled(page, { ...box, textH }, target);
    if (crop.W < 16 || crop.H < 10) return { data: { text: "", blocks: [] }, words: [] };
    const sc = crop.W / Math.max(1, Math.min(page.W, Math.ceil(box.x1)) - Math.max(0, Math.floor(box.x0)));
    const canvas = mode === "gray" ? crop.canvas : grayToCanvas(otsu(crop.gray), crop.W, crop.H);
    const data = await recog(canvas, psm, whitelist, 0, 0, "", reader);
    const ox = Math.max(0, Math.floor(box.x0)), oy = Math.max(0, Math.floor(box.y0));
    const ws = linesFromBlocks(data).flatMap((l) => l.words).map((w) => ({
      text: w.text, x: ox + ((w.bbox.x0 + w.bbox.x1) / 2) / sc, y: oy + ((w.bbox.y0 + w.bbox.y1) / 2) / sc,
      x0: ox + w.bbox.x0 / sc, x1: ox + w.bbox.x1 / sc }));
    return { data, words: ws };
  };

  const out = cands.map(() => ({ c: 1, cs: "" }));
  const missing = () => cands.map((c, i) => i).filter((i) => !out[i].cs);
  const med = (a) => a.slice().sort((p, q) => p - q)[a.length >> 1];
  prog(0);

  // 0) The Kolli numbers are printed bold with a line under them. Find those lines on the
  //    page (pixels only, no reading), keep the ones standing in one column, one under each
  //    row's first line, and read just the number above each line.
  let underlined = 0, ulCol = null;
  if (bin && !window.LL_NOUNDERLINE) {
    const ys = cands.map((c, i) => yAt(i, page.W / 2)).sort((p, q) => p - q);
    const rowGap = ys.length > 1 ? med(ys.slice(1).map((y, i) => y - ys[i])) : 4 * h;
    const xFrom = med(cands.map((c) => c.bbox.x1)) + 2 * h, xTo = page.W - 0.01 * page.W, last = cands.length - 1;
    const yTop = Math.min(yAt(0, xFrom), yAt(0, xTo)) - 2 * h, yEnd = Math.max(yAt(last, xFrom), yAt(last, xTo)) + 3 * h;
    const segs = G.findUnderlines(bin, page.W, page.H, h, xFrom, xTo, yTop, yEnd);
    const bars = [];
    for (const s of segs) {
      if (s.x1 - s.x0 < 0.7 * h) continue; // a line under even one bold digit is about a text height long
      const xc = (s.x0 + s.x1) / 2, yc = (s.y0 + s.y1) / 2;
      // its row: the line sits just under the row's first line (with room for a skewed photo)
      let row = -1, bd = Infinity;
      for (let i = 0; i < cands.length; i++) { const d = Math.abs(yc - yAt(i, xc) - 0.6 * h); if (d < bd) { bd = d; row = i; } }
      if (bd > Math.max(1.4 * h, 0.45 * rowGap)) continue;
      bars.push({ s, row, xc, yc, d: yc - yAt(row, xc) });
    }
    // The column: of the lines through the right ends of two bars (counts are right-aligned),
    // the one passing right ends in the most rows. It has its own tilt: on a photo taken at
    // an angle, the columns on the right lean differently from the number column.
    const fit = (A, sl) => {
      const per = new Map(); let err = 0;
      for (const q of bars) {
        if (Math.abs(q.s.x1 - (A.s.x1 + sl * (q.yc - A.yc))) > 0.6 * h) continue;
        const o = per.get(q.row);
        if (!o || Math.abs(q.d - 0.6 * h) < Math.abs(o.d - 0.6 * h)) per.set(q.row, q);
      }
      for (const q of per.values()) err += Math.abs(q.s.x1 - (A.s.x1 + sl * (q.yc - A.yc)));
      if (!ulCol || per.size > ulCol.per.size || (per.size === ulCol.per.size && err < ulCol.err)) ulCol = { per, err, x: A.s.x1, y: A.yc, s: sl };
    };
    for (let a = 0; a < bars.length; a++) for (let b = a + 1; b < bars.length; b++) {
      const A = bars[a], B = bars[b], sl = (B.s.x1 - A.s.x1) / (B.yc - A.yc);
      if (A.row !== B.row && Math.abs(sl) <= 0.12) fit(A, sl);
    }
    if (!ulCol && cands.length <= 2) for (const A of bars) fit(A, colSlope); // one row: no pair to line up
    const enough = cands.length >= 3 ? Math.max(2, Math.ceil(0.4 * cands.length)) : 1;
    if (window.LL_DEBUG) console.log("[dbg] underlines " + segs.length + " bars " + bars.length + " column " +
      (ulCol ? Math.round(ulCol.x) + "," + Math.round(ulCol.y) + " tilt " + ulCol.s.toFixed(3) + " rows " + ulCol.per.size + "/" + cands.length : "none"));
    if (ulCol && ulCol.per.size < enough) ulCol = null;
    if (ulCol) {
      await Promise.all([...ulCol.per.values()].map((b) => pool.run(async (rd) => {
        const r = await readBox({ x0: b.s.x0 - 0.3 * h, x1: b.s.x1 + 0.3 * h, y0: b.s.y0 - 1.6 * h, y1: b.s.y0 - 1 }, 7, "0123456789", h, 34, "otsu", rd);
        const t = digitsOnly(r.data.text), v = parseInt(t, 10);
        if (window.LL_DEBUG) console.log("[dbg] underlined row " + b.row + " read " + JSON.stringify(r.data.text.trim()));
        if (/^\d{1,3}$/.test(t) && v >= 1) { out[b.row] = { c: v, cs: "kolli" }; underlined++; b.ok = true; }
      })));
    }
  }

  // 1) Rows still without a count: read the cell where the Kolli column is (from the lines
  //    found above, else from the "Kolli" heading), then "Paller" where Kolli is empty.
  //    The headings are found with a close-up read of the heading row above the first row.
  const cols = {};
  let headingsRead = false;
  const findHeadings = async () => {
    headingsRead = true;
    const look = (ws) => { for (const w of ws) for (const name of ["kolli", "paller"]) if (!cols[name] && G.looksLike(w.text, name)) cols[name] = { x: w.x, y: w.y }; };
    const x0 = Math.min(page.W - 1, cands[0].bbox.x1 + 2 * h), x1 = page.W;
    const yh0 = Math.min(yAt(0, x0), yAt(0, x1)), yh1 = Math.max(yAt(0, x0), yAt(0, x1));
    const band = { x0, x1, y0: yh0 - 5 * h, y1: yh1 - 0.5 * h };
    const readBand = async (psm, target, mode) => {
      // with several readers, read it in overlapping pieces side by side
      const n = Math.max(1, Math.min(pool.size, 3)), step = (band.x1 - band.x0) / n, ov = 6 * h;
      const parts = await Promise.all(Array.from({ length: n }, (_, k) => readBox({ ...band,
        x0: k ? band.x0 + k * step - ov : band.x0, x1: k < n - 1 ? band.x0 + (k + 1) * step + ov : band.x1 }, psm, "", 0.7 * h, target, mode)));
      return parts.flatMap((r) => r.words);
    };
    let headWords = await readBand(11, 24, "otsu"); look(headWords);
    const gapReads = async () => {
      // a heading squeezed between table lines can be missed in a wide read: re-read the gaps
      // between the headings found on that row, close to the one we have
      const ref = cols.kolli || cols.paller;
      const row = headWords.filter((w) => Math.abs(w.y - ref.y) < 1.2 * h && Math.abs(w.x - ref.x) < 14 * h).sort((p, q) => p.x0 - q.x0);
      const gaps = [];
      for (let i = 0; i + 1 < row.length; i++) if (row[i + 1].x0 - row[i].x1 > 1.5 * h) gaps.push([row[i].x1 - 0.3 * h, row[i + 1].x0 + 0.3 * h]);
      if (row.length) { gaps.push([row[0].x0 - 6 * h, row[0].x0 + 0.3 * h]); gaps.push([row[row.length - 1].x1 - 0.3 * h, row[row.length - 1].x1 + 6 * h]); }
      for (const [gx0, gx1] of gaps.slice(0, 8)) {
        if (cols.kolli && cols.paller) break;
        look((await readBox({ x0: gx0, x1: gx1, y0: ref.y - 1.3 * h, y1: ref.y + 1.3 * h }, 11, "", 0.7 * h, 40, "gray")).words);
      }
    };
    if ((!cols.kolli || !cols.paller) && (cols.kolli || cols.paller)) await gapReads();
    if (!cols.kolli && !cols.paller) {
      // nothing found in the first wide read: one more in another mode, then the gaps again
      const more = await readBand(4, 30, "gray"); headWords = headWords.concat(more); look(more);
      if ((!cols.kolli || !cols.paller) && (cols.kolli || cols.paller)) await gapReads();
    }
    if (window.LL_DEBUG) console.log("[dbg] count columns " + JSON.stringify(cols) + " colSlope " + colSlope.toFixed(4) + " h " + h +
      " rows " + JSON.stringify(lineA.map((a) => [Math.round(a.x), Math.round(a.y), a.s])));
    if (window.LL_NOHEAD) { delete cols.kolli; delete cols.paller; } // test hook: pretend the headings weren't read
  };
  // where the heading's centre would be: the counts end about 2.2 text heights right of it
  let kolliCol = ulCol ? { x: ulCol.x - 2.2 * h, y: ulCol.y, s: ulCol.s } : null;
  if (!kolliCol && missing().length) { await findHeadings(); kolliCol = cols.kolli || null; }
  const spacing = Math.min(cols.kolli && cols.paller ? Math.abs(cols.kolli.x - cols.paller.x) : 5 * h, 6 * h);

  // 2) each row's cell, digits only. Where a cell is actually found tells where that row
  //    really is at this column (an angled photo bends the rows), so rows read later, and
  //    rows read again, aim with that correction.
  const found = []; // { y: row height on the page, dx, dy: found minus aimed }
  const correction = (y) => {
    if (!found.length) return { dx: 0, dy: 0 };
    const mx = found.reduce((a, f) => a + f.dx, 0) / found.length;
    if (found.length < 3) return { dx: mx, dy: found.reduce((a, f) => a + f.dy, 0) / found.length };
    const n = found.length, my = found.reduce((a, f) => a + f.y, 0) / n, md = found.reduce((a, f) => a + f.dy, 0) / n;
    let num = 0, den = 0; for (const f of found) { num += (f.y - my) * (f.dy - md); den += (f.y - my) ** 2; }
    const b = den ? num / den : 0;
    return { dx: mx, dy: md + b * (y - my) };
  };
  const readCell = async (col, i, reader, tall) => {
    if (!col) return 0;
    const px = col.x + (col.s != null ? col.s : colSlope) * (yAt(i, col.x) - col.y), py = yAt(i, px);
    const corr = correction(py), x = px + corr.dx, y = py + corr.dy;
    const hh = tall ? 1.7 * h : 0.95 * h;
    // counts are right-aligned under a centred heading: the cell reaches further right than left
    const r = await readBox({ x0: x - 0.35 * spacing, x1: x + 0.62 * spacing, y0: y - hh, y1: y + hh }, tall ? 11 : 7, "0123456789", h, 34, "otsu", reader);
    let best = null;
    for (const w of r.words) {
      const t = G.cleanCell(w.text);
      if (!/^\d{1,3}$/.test(t)) continue;
      const d = Math.abs(w.y - y) + 0.3 * Math.abs(w.x - (x + 0.3 * spacing));
      if (!best || d < best.d) best = { v: parseInt(t, 10), d, wx: w.x, wy: w.y };
    }
    if (!tall && !(digitsOnly(r.data.text).match(/^\d{1,3}$/))) best = null; // one clean number in the cell, nothing else
    if (!best || !(best.v >= 1 && best.v <= 999)) return 0;
    if (col === kolliCol) found.push({ y: py, dx: best.wx - (px + 0.3 * spacing), dy: best.wy - py });
    return best.v;
  };
  // the numbers read above their lines show where the cells are
  if (ulCol) for (const b of ulCol.per.values()) {
    if (!b.ok) continue;
    const px = kolliCol.x + kolliCol.s * (yAt(b.row, kolliCol.x) - kolliCol.y), py = yAt(b.row, px);
    found.push({ y: py, dx: b.xc - (px + 0.3 * spacing), dy: b.s.y0 - 0.55 * h - py });
  }
  // every row on the next free reader (a row's cell is aimed when its read starts, so it
  // uses the correction learned from the rows read before it)
  const pairs = (rows, fn) => Promise.all(rows.map((i) => pool.run((rd) => fn(i, rd))));
  if (kolliCol && missing().length) {
    prog(0.2);
    await pairs(missing(), async (i, rd) => { const v = await readCell(kolliCol, i, rd); if (v) out[i] = { c: v, cs: "kolli" }; });
    // again with the correction learned from the cells that were found, then with a taller look
    if (missing().length && found.length) await pairs(missing(), async (i, rd) => { const v = await readCell(kolliCol, i, rd); if (v) out[i] = { c: v, cs: "kolli" }; });
    if (missing().length) await pairs(missing(), async (i, rd) => { const v = await readCell(kolliCol, i, rd, true); if (v) out[i] = { c: v, cs: "kolli" }; });
  }
  if (missing().length && !headingsRead && kolliCol) await findHeadings(); // Kolli empty on some rows: Paller
  if (cols.paller && missing().length) {
    prog(0.3);
    await pairs(missing(), async (i, rd) => { const v = await readCell(cols.paller, i, rd); if (v) out[i] = { c: v, cs: "paller" }; });
  }

  // 3) backup for rows still without a count (e.g. the headings couldn't be read): read
  //    the row's first line as a whole, straightened, and take the numbers after "NO-100"
  let pageCanvas = null, tried = 0, anchors = 0;
  for (let i = 0; i < cands.length; i++) {
    if (out[i].cs) continue;
    if (tried >= 2 && !anchors) break;          // no count columns on this photo: stop early
    prog(0.5 + i / (2 * cands.length));
    if (!pageCanvas) pageCanvas = grayToCanvas(page.gray, page.W, page.H);
    const xs = lineA[i].x + 3 * h, len = page.W - xs;
    if (len < 10 * h) continue;
    const sc = Math.min(2, 34 / h);
    const c = document.createElement("canvas"); c.width = Math.round(len * sc); c.height = Math.round(2.2 * h * sc);
    const g = c.getContext("2d", { willReadFrequently: true });
    g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height);
    g.setTransform(sc, 0, 0, sc, 0, 0); g.translate(0, 1.1 * h); g.rotate(-Math.atan(lineA[i].s));
    g.translate(-xs, -yAt(i, xs)); g.imageSmoothingQuality = "high"; g.drawImage(pageCanvas, 0, 0);
    const d = g.getImageData(0, 0, c.width, c.height).data, gray = new Uint8Array(c.width * c.height);
    for (let q = 0, j = 0; j < gray.length; q += 4, j++) gray[j] = d[q];
    const data = await recog(grayToCanvas(otsu(gray), c.width, c.height), 7, "", 0, 0, "");
    tried++;
    const r = G.countsFromRow(linesFromBlocks(data).flatMap((l) => l.words));
    if (window.LL_DEBUG) console.log("[dbg] row line " + i + " " + JSON.stringify(data.text.trim()) + " -> " + JSON.stringify(r));
    if (!r) continue;
    anchors++;
    if (r.kolli) out[i] = { c: r.kolli, cs: "kolli" };
    else if (r.paller) out[i] = { c: r.paller, cs: "paller" };
  }
  if (pageCanvas) { pageCanvas.width = pageCanvas.height = 0; }
  out.found = out.some((x) => x.cs) ? (underlined ? "underline" : kolliCol || cols.paller ? "columns" : "rows") : "";
  return out;
}

async function readPage(file, onProg) {
  // timing per step, shown on the page card
  const T = { t0: performance.now(), last: performance.now(), reads: [], laps: [] };
  const lap = (name) => { const t = performance.now(); T.laps.push([name, t - T.last]); T.last = t; };
  const pool = getPool();
  await pool.ready;
  lap("start");
  onProg(0.05, "Preparing photo…");
  const img = await decodeImage(file);
  let pref = 90; // the app asks for sideways photos; the way that worked last time is remembered
  try { const r = localStorage.getItem(ROT_KEY); if (r !== null && [0, 90, 180, 270].includes(Number(r))) pref = Number(r); } catch (e) {}

  const recog = async (canvas, psm, whitelist, from, to, label, w) => {
    if (!w) return pool.run((x) => recog(canvas, psm, whitelist, from, to, label, x));
    if (label) ocrProgress = (m) => { if (m.status === "recognizing text") onProg(from + (to - from) * (m.progress || 0), label); };
    const opts = { tessedit_pageseg_mode: String(psm), tessedit_char_whitelist: whitelist, preserve_interword_spaces: "1", user_defined_dpi: "300" };
    const t = performance.now();
    try { return await ocrRead(w, canvas, opts); }
    finally { if (label) ocrProgress = null; T.reads.push([T.step || "?", psm, canvas.width + "x" + canvas.height, Math.round(performance.now() - t)]); }
  };
  /** Read the columns x0..x1 of a thresholded page. With several readers, the area is cut
   *  into that many pieces at blank lines between text lines, read at the same time. */
  const readArea = async (page, arr, x0, x1, psm, whitelist, from, to, label) => {
    const w = x1 - x0;
    const part = (ya, yb, lab) => pool.run(async (reader) => {
      const sub = new Uint8Array(w * (yb - ya));
      for (let y = ya; y < yb; y++) sub.set(arr.subarray(y * page.W + x0, y * page.W + x1), (y - ya) * w);
      let c = grayToCanvas(sub, w, yb - ya);
      const data = await recog(c, psm, whitelist, from, to, lab, reader);
      c.width = c.height = 0; c = null;
      return linesFromBlocks(data).map((l) => ({ words: l.words.map((wd) => ({ text: wd.text,
        bbox: { x0: wd.bbox.x0 + x0, x1: wd.bbox.x1 + x0, y0: wd.bbox.y0 + ya, y1: wd.bbox.y1 + ya } })) }));
    });
    const n = Math.min(pool.size, Math.floor(page.H / 400));
    if (n < 2) return part(0, page.H, label);
    // cut at the emptiest pixel row near each 1/n mark, so no text line is cut
    const b = [0];
    for (let k = 1; k < n; k++) {
      let cut = Math.round((page.H * k) / n), least = Infinity;
      for (let y = Math.round(page.H * (k - 0.2) / n); y < Math.round(page.H * (k + 0.2) / n); y++) {
        let m = 0; const o = y * page.W; for (let x = x0; x < x1; x++) if (!arr[o + x]) m++;
        if (m < least) { least = m; cut = y; }
      }
      b.push(cut);
    }
    b.push(page.H);
    const ov = 40;
    const res = await Promise.all(b.slice(0, -1).map((ya, k) => part(Math.max(0, ya - ov), Math.min(page.H, b[k + 1] + ov), k ? "" : label)));
    const keep = (lines, test) => lines.map((l) => ({ words: l.words.filter((wd) => test((wd.bbox.y0 + wd.bbox.y1) / 2)) })).filter((l) => l.words.length);
    return res.flatMap((lines, k) => keep(lines, (y) => y >= b[k] && y < b[k + 1]));
  };
  const mark = (name) => { T.step = name; };

  const cy = (c) => (c.bbox.y0 + c.bbox.y1) / 2;
  const sameRow = (a, b) => Math.abs(cy(a) - cy(b)) < 0.7 * Math.max(a.bbox.y1 - a.bbox.y0, b.bbox.y1 - b.bbox.y0) &&
    a.bbox.x0 < b.bbox.x1 && a.bbox.x1 > b.bbox.x0;

  // Pass 1: the whole page, the right way up.
  // Reading every word on the page is what takes time, and only the left part (order and
  // consignment numbers) is needed here: read that first, the whole page only if needed.
  const readRegion = (page, bin, x0, x1, psm, from, to, label) => readArea(page, bin, x0, x1, psm, "", from, to, label);
  const pages = {}; // the thresholded page per rotation, made once
  const pageAt = (rot) => {
    if (!pages[rot]) {
      const page = toGray(img, 3500, rot);
      const bin = adaptive(page.gray, page.W, page.H, Math.max(8, Math.round(Math.max(page.W, page.H) / 40)), 0.12);
      pages[rot] = { page, bin, ink: inkRange(bin, page.W, page.H) };
    }
    return pages[rot];
  };
  const firstPass = async (rot, from, to, whole) => {
    const { page, bin, ink: [ix0, ix1] } = pageAt(rot);
    let lines, cands, region;
    if (!whole) {
      const lx1 = Math.min(page.W, Math.round(ix0 + 0.42 * (ix1 - ix0)) + 20);
      lines = await readRegion(page, bin, Math.max(0, ix0 - 20), lx1, 11, from, to, "Reading page…");
      cands = G.candidatesFromLines(lines); region = "left";
    } else {
      // not the usual layout: read the whole page
      lines = await readRegion(page, bin, 0, page.W, 11, from, to, "Reading the whole page…");
      cands = G.candidatesFromLines(lines); region = "page";
      if (!cands.length) { // sparse mode found nothing number-like: try block mode once
        lines = await readRegion(page, bin, 0, page.W, 6, to, to + 0.05, "Reading page again…");
        cands = G.candidatesFromLines(lines); region = "page6";
      }
    }
    if (window.LL_DEBUG) console.log("[dbg] first pass rot " + rot + " region " + region + " ink " + ix0 + "-" + ix1 + " of " + page.W + " cands " + cands.length);
    return { rot, page, bin, lines, cands, score: cands.filter((c) => c.valid).length * 3 + cands.length };
  };
  // one number with a correct check digit is enough: the page is the right way up, and the
  // second look at the number column below finds any rows this read missed
  const weak = (f) => f.cands.length < 3 && !f.cands.some((c) => c.valid);
  mark("pass1");
  let fp = await firstPass(pref, 0.1, 0.5);
  lap("page");
  if (weak(fp)) {
    // found (almost) nothing: probably held the other way — find which way up the text is
    const rot = await probeRotations(pool, img, [0, 90, 270, 180].filter((r) => r !== pref), onProg);
    if (rot !== null) { const fp2 = await firstPass(rot, 0.2, 0.5); if (fp2.score > fp.score) fp = fp2; }
    if (weak(fp)) { const fp3 = await firstPass(fp.rot, 0.2, 0.55, true); if (fp3.score > fp.score) fp = fp3; }
    lap("turn");
  }
  for (const r of Object.keys(pages)) if (Number(r) !== fp.rot) delete pages[r]; // free memory
  const imgW = img.width || img.naturalWidth, imgH = img.height || img.naturalHeight;
  let thumb = "";
  try { // a small preview: showing the full photo costs ~50 MB of memory per page
    const k = 240 / Math.max(imgW, imgH), c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(imgW * k)); c.height = Math.max(1, Math.round(imgH * k));
    c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
    thumb = c.toDataURL("image/jpeg", 0.7);
  } catch (e) {}
  if (img.close) img.close();
  if (fp.cands.length) { try { localStorage.setItem(ROT_KEY, String(fp.rot)); } catch (e) {} }
  const page = fp.page, bin = fp.bin;
  let lines = fp.lines, cands = fp.cands;

  mark("strip");
  // Pass 1b: a second, digits-only look at just the number column. Its reads with a
  // correct check digit are taken directly; the others count as "votes" below.
  let stripCands = [];
  const med = (a) => a.slice().sort((p, q) => p - q)[a.length >> 1];
  // the number column: candidates near the typical position (a phone number elsewhere doesn't widen it)
  const colC = cands.length ? med(cands.map((c) => (c.bbox.x0 + c.bbox.x1) / 2)) : 0;
  const colW = cands.length ? med(cands.map((c) => c.bbox.x1 - c.bbox.x0)) : 0;
  const inCol = cands.filter((c) => Math.abs((c.bbox.x0 + c.bbox.x1) / 2 - colC) < 1.2 * colW + 0.05 * page.W);
  // skip the second look when every row already read cleanly and no row seems to be missing
  const ys = inCol.map((c) => c.bbox.y0).sort((p, q) => p - q), gaps = ys.slice(1).map((y, i) => y - ys[i]);
  const gapMissing = gaps.length >= 2 && Math.max(...gaps) > 1.6 * med(gaps);
  // Always worth it: an independent second read is what catches a misread that passes the
  // check digit by luck (about 1 misread in 10) and rows the first read missed.
  const needStrip = inCol.length > 0;
  if (window.LL_DEBUG) console.log("[dbg] strip " + (needStrip ? "yes" : "skipped") + " (rows " + inCol.length + ", gapMissing " + gapMissing + ")");
  if (needStrip) {
    const hs = inCol.map((c) => c.bbox.y1 - c.bbox.y0).sort((a, b) => a - b), hMed = hs[hs.length >> 1];
    const sx0 = Math.max(0, Math.floor(Math.min(...inCol.map((c) => c.bbox.x0)) - 2.5 * hMed));
    const sx1 = Math.min(page.W, Math.ceil(Math.max(...inCol.map((c) => c.bbox.x1)) + 1.5 * hMed));
    const stripLines = await readArea(page, bin, sx0, sx1, 6, "0123456789", 0.6, 0.7, "Double-checking numbers…");
    stripCands = G.candidatesFromLines(stripLines);
    for (const c2 of stripCands.filter((c) => c.valid)) {
      if (cands.some((c) => c.valid && c.digits === c2.digits)) continue;
      const same = cands.find((c) => !c.valid && sameRow(c, c2));
      if (same) Object.assign(same, c2); else cands.push(Object.assign({}, c2));
    }
    lines = lines.concat(stripLines); // also helps find order numbers
  }
  lap("recheck");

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
  // How many labels to expect per number: the Kolli column, or Paller when Kolli is empty.
  mark("counts");
  const counts = await readCounts(page, bin, cands, lines, recog, (f) => onProg(0.6 + 0.15 * f, "Reading kolli…"), pool);
  lap("kolli");
  mark("fix");
  const meta = { w: imgW, h: imgH, counts: counts.found || "", thumb };
  const countOf = new Map(cands.map((c, i) => [c, counts[i]]));
  const kolli = counts.map((x) => (x.cs === "kolli" ? x.c : null)), paller = counts.map((x) => (x.cs === "paller" ? x.c : null));
  if (window.LL_DEBUG) {
    console.log("[ocr] rot", fp.rot, "kolli", JSON.stringify(kolli), "paller", JSON.stringify(paller));
    const ws = []; for (const l of lines) for (const w of l.words) ws.push(w);
    console.log("[dbg] headers " + JSON.stringify(ws.filter((w) => /ol+i|al+er|lev|base/i.test(w.text)).map((w) => [w.text, Math.round(w.bbox.x0), Math.round(w.bbox.y0), Math.round(w.bbox.x1), Math.round(w.bbox.y1)])));
    console.log("[dbg] row1 " + JSON.stringify(cands.slice(0, 3).map((c) => [c.digits, Math.round(c.bbox.x0), Math.round(c.bbox.y0), Math.round(c.bbox.x1), Math.round(c.bbox.y1)])));
    const c0 = cands[0];
    console.log("[dbg] smallnums near row1 " + JSON.stringify(ws.filter((w) => /^\W*\d{1,3}\W*$/.test(w.text) && Math.abs((w.bbox.y0 + w.bbox.y1) / 2 - (c0.bbox.y0 + c0.bbox.y1) / 2) < 250).map((w) => [w.text, Math.round(w.bbox.x0), Math.round(w.bbox.y0), Math.round(w.bbox.x1), Math.round(w.bbox.y1)])));
  }

  const bad = cands.filter((c) => !c.valid || c.conflict);
  let done = 0;
  const settle = async (c, reader) => {
    const o = G.orderAbove(c, lines);
    const cnt = countOf.get(c);
    if (c.valid && !c.conflict) return { n: c.digits, o, valid: true, ...cnt };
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
      onProg(0.8 + 0.19 * (done / bad.length), "Checking numbers…"); // after kolli
      const read = digitsOnly((await recog(variants[v](), 7, "0123456789", 0, 0, "", reader)).text);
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
    if (fixed) return { n: fixed, o, valid: true, ...cnt };
    if (partial) return { n: G.storable(partial), o, valid: true, partial: true, ...cnt };
    return { n: c.digits, o, valid: false, alt: c.conflict || null, crop: crop.canvas.toDataURL("image/jpeg", 0.85), ...cnt };
  };
  // misread numbers are re-read side by side, one per free reader
  const results = new Array(cands.length);
  const todo = cands.map((c, i) => i).filter((i) => !cands[i].valid || cands[i].conflict);
  await Promise.all(todo.map((i) => pool.run((rd) => settle(cands[i], rd)).then((r) => { results[i] = r; })));
  const out = [];
  for (let i = 0; i < cands.length; i++) out.push(results[i] || (await settle(cands[i])));
  lap("fix");
  meta.times = T.laps.filter(([n, ms]) => n === "start" || ms >= 50).map(([n, ms]) => n + " " + (ms / 1000).toFixed(1)).join(" · ") + " s";
  if (window.LL_DEBUG) {
    const by = {}; for (const [st, , , ms] of T.reads) by[st] = (by[st] || 0) + ms;
    console.log("[time] total " + Math.round(performance.now() - T.t0) + " ms; steps " + meta.times + "; OCR by step " + JSON.stringify(by) + "; reads " + JSON.stringify(T.reads));
  }

  onProg(1, "");
  out.meta = meta;
  return out;
}

/* ============================ ADD LIST: draft ============================ */
// draft.pages: [{id, url, status:'queued'|'reading'|'done'|'error', progress, msg, found}]
// draft.items: [{id, n, o, valid, crop, pages: [numbers of the pages it was found on; 0 = typed]}]
// draft.oldPages: pages read before the app was closed and reopened; lastNum: last page number used
let draft = { gen: 0, pages: [], items: [], oldPages: 0, unread: 0, lastNum: 0 };
// The numbers not saved to a location yet are kept on the phone too: Android often closes
// the app while the camera is open. (The photos themselves are not kept.)
const DRAFT_KEY = "loadlocator.draft.v1";
let draftStored = false;
function storeDraft() {
  const unread = draft.pages.filter((p) => p.status === "queued" || p.status === "reading").length;
  if (!draft.items.length && !unread) {
    if (draftStored) { try { localStorage.removeItem(DRAFT_KEY); } catch (e) {} draftStored = false; }
    return;
  }
  const data = (crops) => JSON.stringify({ pages: draft.oldPages + draft.pages.length - unread, unread,
    items: draft.items.map((x) => ({ n: x.n, o: x.o, valid: x.valid, alt: x.alt, crop: crops ? x.crop : null, c: x.c, cs: x.cs, typed: x.typed })) });
  try { localStorage.setItem(DRAFT_KEY, data(true)); draftStored = true; }
  catch (e) { try { localStorage.setItem(DRAFT_KEY, data(false)); draftStored = true; } catch (_) {} }
}
/** Bring back the numbers from before the app was closed. Returns true if there were any. */
function restoreDraft() {
  let d = null;
  try { d = JSON.parse(localStorage.getItem(DRAFT_KEY)); } catch (e) {}
  if (!d || typeof d !== "object" || !Array.isArray(d.items)) return false;
  draftStored = true;
  for (const x of d.items) {
    if (!x || typeof x.n !== "string" || !/^\d{7,40}$/.test(x.n)) continue;
    const n = x.valid ? G.storable(x.n) : x.n, c = Number(x.c);
    draft.items.push({ id: uid(), n, o: /^\d{1,10}$/.test(x.o || "") ? x.o : "", valid: !!x.valid,
      alt: /^\d{7,40}$/.test(x.alt || "") ? x.alt : null, crop: /^data:image\/jpeg;base64,/.test(x.crop || "") ? x.crop : null,
      pages: [0], c: Number.isInteger(c) && c >= 1 && c <= 999 ? c : 1, cs: ["kolli", "paller", "manual"].includes(x.cs) ? x.cs : "",
      typed: typeof x.typed === "string" ? x.typed.slice(0, 30) : undefined });
  }
  draft.oldPages = Math.max(0, Number(d.pages) || 0); draft.unread = Math.max(0, Number(d.unread) || 0);
  return draft.items.length > 0 || draft.unread > 0;
}
let queue = Promise.resolve();

function addFiles(files) {
  if (!files || !files.length) return;
  $("addDone").hidden = true; $("addWork").hidden = false;
  for (const f of files) {
    if (!/^image\//.test(f.type || "image/")) continue;
    const p = { id: uid(), url: URL.createObjectURL(f), file: f, status: "queued", progress: 0, msg: "Waiting…", found: 0, num: ++draft.lastNum };
    draft.pages.push(p);
    const gen = draft.gen;
    queue = queue.then(() => processPage(p, f, gen)).catch(() => {});
  }
  renderDraft();
}
async function processPage(p, file, gen) {
  if (gen !== draft.gen) return;
  p.status = "reading"; p.msg = "Loading text reader…"; renderPages();
  const t0 = Date.now();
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
        if (!twin.cs && r.cs) { twin.c = r.c; twin.cs = r.cs; }
        if (!twin.pages.includes(p.num)) twin.pages.push(p.num);
        dup++; continue;
      }
      draft.items.push({ id: uid(), n: r.n, o: r.o, valid: r.valid, alt: r.alt || null, crop: r.crop || null, pages: [p.num], c: r.c || 1, cs: r.cs || "" });
      added++;
    }
    p.status = "done"; p.found = added; p.progress = 1;
    const nBad = res.filter((r) => !r.valid).length;
    p.msg = res.length === 0
      ? "No numbers found. Retake the photo closer, flat and sharp."
      : `${added} number${added === 1 ? "" : "s"} found` + (dup ? `, ${dup} already added` : "") + (nBad ? ` — ${nBad} need${nBad === 1 ? "s" : ""} checking` : "");
    p.bad = res.length === 0;
    const m = res.meta || {};
    p.size = m.w ? `${m.w}×${m.h}` : "";
    p.times = m.times || "";
    p.thumb = m.thumb || "";
    p.secs = ((Date.now() - t0) / 1000).toFixed(1);
    if (res.length && !m.counts) {
      p.warn = "Kolli numbers (bold, underlined) not found on this photo, so every count is set to 1 (tap a count to change it). " +
        "Hold the phone upright and photograph the page sideways, so the whole page with the Kolli column fills the picture.";
    } else p.warn = "";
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
    const img = el(p.thumb ? "img" : "div", "p-img");
    if (p.thumb) { img.src = p.thumb; img.alt = "Page " + p.num; }
    const main = el("div", "p-main");
    main.append(el("div", "p-title", "Page " + p.num + (p.secs ? `  ·  read in ${p.secs} s` : "")), el("div", "p-status" + (p.bad ? " bad" : ""), p.msg));
    if (p.size) main.append(el("div", "p-size", `photo ${p.size} px`));
    if (p.times) main.append(el("div", "p-size", p.times));
    if (p.warn) main.append(el("div", "p-warn", p.warn));
    if (p.file && (p.status === "done" || p.status === "error")) {
      // send the exact photo the app read (to report a problem)
      const sh = el("button", "linkish", "Share photo"); sh.type = "button";
      sh.onclick = async () => {
        try {
          if (navigator.canShare && navigator.canShare({ files: [p.file] })) { await navigator.share({ files: [p.file], title: "Loading list photo" }); return; }
        } catch (e) { if (e && e.name === "AbortError") return; }
        const a = document.createElement("a"); a.href = p.url; a.download = p.file.name || "loading-list.jpg"; document.body.appendChild(a); a.click(); a.remove();
      };
      main.append(sh);
    }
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
  const only = (x) => x.pages.length === 1 && x.pages[0] === p.num; // not found on another photo too
  const n = draft.items.filter(only).length;
  if (n && !confirm(`Remove page ${p.num} and its ${n} number${n === 1 ? "" : "s"}?`)) return;
  draft.items = draft.items.filter((x) => !only(x));
  for (const x of draft.items) x.pages = x.pages.filter((k) => k !== p.num);
  draft.pages = draft.pages.filter((x) => x !== p);
  URL.revokeObjectURL(p.url);
  renderDraft();
}
function busy() { return draft.pages.some((p) => p.status === "reading" || p.status === "queued"); }
function renderDraft() {
  storeDraft();
  renderPages();
  const note = $("draftNote") || el("p"); // missing when an update meets the page of version 1.5.0
  note.hidden = !draft.oldPages && !draft.unread;
  note.textContent = "The app was closed before these numbers were saved to a location; they were kept." +
    (draft.unread ? ` ${draft.unread} photo${draft.unread === 1 ? " was" : "s were"} not read yet: take ${draft.unread === 1 ? "it" : "them"} again.` : "");
  const ol = $("draft"), was = document.activeElement; // the correction being typed right now
  const typing = was && ol.contains(was) && was.dataset.item ? { id: was.dataset.item, a: was.selectionStart, b: was.selectionEnd } : null;
  ol.innerHTML = "";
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
    // how many labels (kolli) to expect; tap to correct
    const cnt = el("button", "cnt" + (it.cs ? "" : " unsure"), `${it.c || 1} ${unit(it, it.c || 1)}${it.cs ? "" : "?"}`);
    cnt.title = it.cs ? "Read from the list — tap to change" : "Not read from the list — tap to set the number of kolli";
    cnt.onclick = () => {
      const v = prompt(`Number of kolli for ${showNum(it.n)}:`, String(it.c || 1));
      if (v == null) return;
      const k = parseInt(digitsOnly(v), 10);
      if (!(k >= 1 && k <= 999)) { toast("Type a number from 1 to 999", "warn"); return; }
      it.c = k; it.cs = it.cs === "paller" ? "paller" : "manual"; renderDraft();
    };
    const del = el("button", "del", "×"); del.title = "Remove"; del.setAttribute("aria-label", "Remove " + it.n);
    del.onclick = () => { draft.items = draft.items.filter((x) => x !== it); renderDraft(); };
    row.append(mid, cnt, del);
    li.appendChild(row);
    if (!it.valid) {
      const box = el("div", "fix-box");
      box.append(el("p", "fix-msg", it.alt
        ? `Read two ways: …${G.keyOf(it.n)} or …${G.keyOf(it.alt)}. Check the last ${G.TAIL} digits against the paper.`
        : `Couldn't read this one for sure. Check the last ${G.TAIL} digits against the paper (${G.keyOf(it.n)}) and correct them.`));
      if (it.crop) { const im = el("img"); im.src = it.crop; im.alt = "Photo of the number"; box.appendChild(im); }
      const f = el("form", "manual"); f.autocomplete = "off";
      const inp = el("input"); inp.type = "text"; inp.inputMode = "numeric"; inp.maxLength = 30; inp.value = it.typed != null ? it.typed : it.alt ? "" : it.n;
      inp.dataset.item = it.id;
      inp.addEventListener("input", () => { it.typed = inp.value; storeDraft(); });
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
        } else { it.n = v; it.valid = true; it.crop = null; it.alt = null; delete it.typed; toast("OK ✓"); }
        renderDraft();
      });
      box.appendChild(f); li.appendChild(box);
    }
    ol.appendChild(li);
  }
  const again = typing && ol.querySelector(`[data-item="${typing.id}"]`);
  if (again) { again.focus({ preventScroll: true }); try { again.setSelectionRange(typing.a, typing.b); } catch (e) {} }
  const show = draft.items.length > 0 || draft.pages.length > 0;
  $("draftActions").hidden = !show;
  const b = $("chooseLocBtn");
  b.disabled = busy() || valid === 0;
  b.textContent = busy() ? "Reading…" : `Choose location (${valid})`;
}
function discardDraft(silent) {
  if (!silent && (draft.items.length || draft.pages.length) && !confirm("Discard these pages and numbers?")) return;
  for (const p of draft.pages) URL.revokeObjectURL(p.url);
  draft = { gen: draft.gen + 1, pages: [], items: [], oldPages: 0, unread: 0, lastNum: 0 };
  renderDraft();
}

for (const id of ["photoInput", "galleryInput"]) $(id).addEventListener("click", warmOcr);
$("photoInput").addEventListener("change", (e) => { unlockAudio(); addFiles([...e.target.files]); e.target.value = ""; });
$("galleryInput").addEventListener("change", (e) => { unlockAudio(); addFiles([...e.target.files]); e.target.value = ""; });
$("discardDraftBtn").onclick = () => discardDraft(false);
$("addNumForm").addEventListener("submit", (ev) => {
  ev.preventDefault();
  const raw = $("addNumInput").value, d = digitsOnly(raw);
  const c = G.parseScan(raw).find((x) => !x.open);
  let n = c && G.isUsable(c.value) ? c.value : null;
  if (!n && d.length >= G.TAIL && d.length <= 16) n = d;                                  // just the end of the number
  if (!n && (d.length === 17 || d.length === 18 || (c && d.length > 18))) { n = G.keyOf(d); toast("Check digit doesn't match — saving the last " + G.TAIL + " digits", "warn"); }
  if (!n) { toast("Type at least the last " + G.TAIL + " digits of the number", "warn"); return; }
  if (draft.items.some((x) => x.valid && G.sameShipment(x.n, n))) { toast("Already in the list", "warn"); return; }
  $("addDone").hidden = true; $("addWork").hidden = false;
  draft.items.push({ id: uid(), n, o: "", valid: true, crop: null, pages: [0], c: 1, cs: "" });
  $("addNumInput").value = "";
  renderDraft();
});
$("chooseLocBtn").onclick = async () => {
  const valid = draft.items.filter((x) => x.valid);
  const bad = draft.items.length - valid.length;
  if (!valid.length) return;
  if (bad && !confirm(`${bad} number${bad === 1 ? " still needs" : "s still need"} fixing and won't be saved.\nSave the other ${valid.length} anyway?`)) return;
  const loc = await pickLocation({ title: "Choose location", sub: `${valid.length} number${valid.length === 1 ? "" : "s"} from ${pageCount()} page${pageCount() > 1 ? "s" : ""}` });
  if (!loc) return;
  saveDraft(loc, valid);
};
function pageCount() { return Math.max(1, draft.oldPages + draft.pages.length); }
function saveDraft(locIn, valid) {
  syncDb();
  const loc = touchLocation(locIn);
  const items = valid.map((x) => ({ n: x.n, o: x.o || "", c: x.c || 1, cs: x.cs || "" }));
  let moved = 0, kept = 0;
  for (const L of db.lists) {
    L.items = L.items.filter((old) => {
      const it = items.find((x) => G.sameShipment(x.n, old.n));
      if (!it) return true;
      // saved before (the page was photographed again): the new entry takes over its scans
      if (L.loc !== loc) moved++;
      if (G.got(old)) kept++;
      G.mergeInto(it, old);
      return false;
    });
  }
  db.lists = db.lists.filter((L) => L.items.length);
  db.lists.push({ id: uid(), loc, t: Date.now(), pages: pageCount(), items });
  const ok = persist();
  rebuildIndex();
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  discardDraft(true);
  $("addWork").hidden = true; $("addDone").hidden = false;
  const t = $("addDoneText"); t.textContent = "";
  t.append(document.createTextNode(`${valid.length} number${valid.length === 1 ? "" : "s"} saved to `), el("b", "", loc));
  if (moved) t.append(el("div", "hint small", `${moved} of them were on another location before and have been moved.`));
  if (kept) t.append(el("div", "hint small", `${kept} of them had been scanned already; those scans are kept.`));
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
    const uDone = L.items.reduce((a, it) => a + Math.min(G.got(it), G.need(it)), 0), uAll = L.items.reduce((a, it) => a + G.need(it), 0);
    sum.append(el("span", "l-loc", L.loc), el("span", "l-meta", `${L.items.length} number${L.items.length === 1 ? "" : "s"} · ${fmtTime(L.t)}`),
      el("span", "l-prog" + (uDone >= uAll ? " all" : ""), `${uDone}/${uAll} scanned`));
    det.appendChild(sum);
    const body = el("div", "l-body"), nums = el("ul", "l-nums");
    for (const it of L.items) {
      const r = el("li");
      const n = el("span", "mono");
      if (numHit(it) && it.n.includes(qd) && G.isValidNumber(it.n)) {
        const i = it.n.indexOf(qd);
        n.append(document.createTextNode(it.n.slice(0, i)), el("mark", "", qd), document.createTextNode(it.n.slice(i + qd.length)));
      } else n.textContent = showNum(it.n);
      const multi = G.need(it) > 1 || G.got(it) > 1;
      const tick = el("button", "tick" + (G.complete(it) ? " on" : "") + (multi ? " wide" : ""),
        multi ? `${G.got(it)}/${G.need(it)}` : G.complete(it) ? "✓" : "");
      tick.title = multi ? countText(it) + " — tap to change" : G.complete(it) ? "Scanned " + fmtTime(it.s) + " — tap to undo" : "Not scanned — tap to mark as scanned";
      tick.setAttribute("aria-label", tick.title);
      tick.onclick = () => {
        if (multi) { openItem(it, L.loc, renderSaved); return; }
        if (G.complete(it)) G.undoScan(it); else G.addScan(it, "");
        persist(); rebuildIndex(); renderSaved();
      };
      r.prepend(tick);
      r.append(n, el("span", "", it.o ? "Order " + it.o : ""));
      nums.appendChild(r);
    }
    const acts = el("div", "row");
    const mv = el("button", "", "Change location"), del = el("button", "", "Delete list");
    mv.onclick = async () => {
      const loc = await pickLocation({ title: "Move list to…", sub: `${L.items.length} numbers now at ${L.loc}`, current: L.loc });
      if (!loc) return;
      const T = db.lists.find((x) => x.id === L.id); // the data may have been reloaded meanwhile
      if (!T) return;
      T.loc = touchLocation(loc); T.t = Date.now(); persist(); rebuildIndex(); renderSaved(); toast("Moved to " + T.loc);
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
  const groups = new Map(); // loc -> { loc, rows: [{it, L}], left (labels), total (labels), open (numbers), lastT }
  for (const L of db.lists) {
    const g = groups.get(L.loc) || { loc: L.loc, rows: [], left: 0, total: 0, open: 0, lastT: 0 };
    for (const it of L.items) {
      g.total += G.need(it); g.left += Math.max(0, G.need(it) - G.got(it));
      if (!G.complete(it)) g.open++;
      g.rows.push({ it, L });
    }
    g.lastT = Math.max(g.lastT, L.t);
    groups.set(L.loc, g);
  }
  // not finished first inside each location
  for (const g of groups.values()) g.rows.sort((x, y) => (G.complete(x.it) ? 1 : 0) - (G.complete(y.it) ? 1 : 0));
  return [...groups.values()].sort((a, b) => (b.left > 0) - (a.left > 0) || b.lastT - a.lastT);
}
function renderTodo() {
  const box = $("todoGroups"); box.innerHTML = "";
  const groups = todoGroups();
  const total = groups.reduce((s, g) => s + g.total, 0), left = groups.reduce((s, g) => s + g.left, 0);
  const open = groups.reduce((s, g) => s + g.open, 0);
  const sum = $("todoSummary"); sum.innerHTML = "";
  sum.className = "todo-summary" + (total && !left ? " complete" : "");
  if (!total) sum.append(el("div", "sum-big", "Nothing saved yet"), el("div", "", "Use “Add list” to photograph a loading list."));
  else if (!left) sum.append(el("div", "sum-big", "✓ Everything scanned"), el("div", "", `All ${total} kolli have been scanned.`));
  else sum.append(el("div", "sum-big", `${left} kolli not scanned`), el("div", "", `${total - left} of ${total} scanned · ${open} number${open === 1 ? "" : "s"} not complete`));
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
    const rows = todoShowAll ? g.rows : g.rows.filter((r) => !G.complete(r.it));
    if (rows.length) {
      const ul = el("ul", "todo-list");
      for (const { it } of rows) {
        const done = G.complete(it), n = G.need(it), k = G.got(it);
        const li = el("li", done ? "scanned" : "");
        li.append(el("span", "loc-chip", g.loc)); // the location this number was assigned to
        const txt = el("button", "todo-num");      // tap: count / undo / change the number of kolli
        txt.type = "button"; txt.title = "Tap for count options";
        const num = el("span", "mono tailnum"), shown = showNum(it.n);
        num.append(el("span", "head", shown.slice(0, -G.TAIL)), el("b", "", shown.slice(-G.TAIL)));
        txt.append(num);
        const sub = [];
        if (n > 1 || k > 1) sub.push(`${k}/${n} ${unit(it, n)}`);
        if (it.o) sub.push("Order " + it.o);
        if (done && it.s) sub.push("✓ " + fmtTime(it.s));
        if (sub.length) txt.append(el("span", "d-order", sub.join(" · ")));
        txt.onclick = () => openItem(it, g.loc, renderTodo);
        const btn = el("button", "", done ? "Undo" : n > 1 ? "+1 ✓" : "Mark ✓");
        btn.title = done ? "Take the last scan back" : "Count one label as scanned (e.g. it can't be read)";
        btn.onclick = () => {
          if (done) { G.undoScan(it); toast("Took one scan back"); } else { G.addScan(it, ""); toast(n > 1 ? `Counted: ${G.got(it)}/${n}` : "Marked as scanned"); }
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
    const rows = todoShowAll ? g.rows : g.rows.filter((r) => !G.complete(r.it));
    if (!rows.length) continue;
    lines.push("", `${g.loc} — ${g.left} of ${g.total} kolli not scanned:`);
    for (const { it } of rows) lines.push(`  ${g.loc}  ${showNum(it.n)}  ${G.got(it)}/${G.need(it)}` + (it.o ? `  order ${it.o}` : "") + (G.complete(it) ? "  ✓" : ""));
  }
  const text = lines.join("\n");
  if (navigator.share) { try { await navigator.share({ title: "Load Locator", text }); return; } catch (e) { if (e && e.name === "AbortError") return; } }
  try { await navigator.clipboard.writeText(text); toast("List copied"); } catch (e) { toast("Could not share or copy", "err"); }
};

/* ============================ count options ============================ */
let itemCtx = null;
function openItem(it, loc, rerender) {
  itemCtx = { it, loc, rerender };
  renderItem();
  $("itemDialog").showModal();
}
function renderItem() {
  const { it, loc } = itemCtx, n = G.need(it), k = G.got(it);
  $("itTitle").textContent = showNum(it.n);
  $("itSub").textContent = `${loc}` + (it.o ? ` · Order ${it.o}` : "");
  $("itCount").textContent = `${k} / ${n}`;
  $("itUnit").textContent = `${unit(it, n)} scanned` + (k > n ? " — more than the list says" : "");
  $("itMinus").disabled = k === 0; $("itReset").disabled = k === 0; $("itAll").disabled = k >= n;
}
function itemChanged() { persist(); rebuildIndex(); renderItem(); if (itemCtx.rerender) itemCtx.rerender(); }
$("itPlus").onclick = () => { G.addScan(itemCtx.it, "") === "full" ? (itemCtx.it.sc.push({ t: Date.now(), id: "" })) : 0; itemChanged(); };
$("itMinus").onclick = () => { G.undoScan(itemCtx.it); itemChanged(); };
$("itAll").onclick = () => { const it = itemCtx.it; while (G.got(it) < G.need(it)) it.sc ? it.sc.push({ t: Date.now(), id: "" }) : G.addScan(it, ""); if (!it.s) it.s = Date.now(); itemChanged(); };
$("itReset").onclick = () => { const it = itemCtx.it; if (!confirm("Set the count back to 0 scanned?")) return; it.sc = []; delete it.s; itemChanged(); };
$("itSetCount").onclick = () => {
  const it = itemCtx.it, v = prompt(`Number of kolli for ${showNum(it.n)}:`, String(G.need(it)));
  if (v == null) return;
  const k = parseInt(digitsOnly(v), 10);
  if (!(k >= 1 && k <= 999)) { toast("Type a number from 1 to 999", "warn"); return; }
  it.c = k; if (it.cs !== "paller") it.cs = "manual";
  if (G.complete(it)) { if (!it.s) it.s = Date.now(); } else delete it.s;
  itemChanged();
};

/* ================================ start ================================ */
if (restoreDraft()) { showTab("add"); toast("Your unsaved numbers are still here"); } else renderDraft();
if (!window.isSecureContext) setStatus("Opened without https — the camera won't start here. You can still type numbers.", true);
if ("serviceWorker" in navigator && window.isSecureContext) {
  window.addEventListener("load", () => { navigator.serviceWorker.register("sw.js").catch(() => {}); });
}
$("appVersion").textContent = "v" + APP_VERSION;
window.LoadLocator = { version: APP_VERSION }; // for debugging from the console
