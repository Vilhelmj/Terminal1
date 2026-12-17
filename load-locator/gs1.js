/* gs1.js — number logic shared by the app and the tests (no DOM use).
 *
 * The loading list ("Lasteliste") prints each shipment's consignment number:
 * a 17-digit GS1 number (the carrier label's "(401) 707…" Sendings-ID barcode).
 * Pallet labels can also carry an 18-digit SSCC "(00) 3…". Both end in a GS1
 * mod-10 check digit, which is what lets us reject misreads from OCR and typing.
 */
(function (root) {
  "use strict";

  const GS = "\x1D"; // FNC1 / group separator as transmitted by scanners

  /** GS1 mod-10 check digit for a digit string (weights 3,1,3,… from the right). */
  function checkDigit(body) {
    let sum = 0;
    for (let i = 0; i < body.length; i++) {
      const d = body.charCodeAt(body.length - 1 - i) - 48;
      sum += i % 2 === 0 ? d * 3 : d;
    }
    return (10 - (sum % 10)) % 10;
  }

  /** True for a 17-digit consignment number or 18-digit SSCC with a correct check digit. */
  function isValidNumber(s) {
    if (typeof s !== "string" || !/^\d{17,18}$/.test(s)) return false;
    return checkDigit(s.slice(0, -1)) === s.charCodeAt(s.length - 1) - 48;
  }

  function kindOf(s) {
    return s.length === 18 ? "SSCC" : s.length === 17 ? "consignment" : "number";
  }

  /* Matching uses only the LAST 7 DIGITS. Lists are a few pages at a time and are
   * erased after the work, so two different numbers sharing their last 7 digits is
   * very unlikely (~1 in 200,000 per scan with 50 numbers saved) — and it means a photo
   * may cut off the start of a number, and a person only has to type 7 digits. */
  const TAIL = 7;
  function keyOf(n) { return String(n).slice(-TAIL); }
  /** A stored number: a full valid 17/18-digit number, or a partial read of 7–16 digits. */
  function isUsable(n) { return isValidNumber(n) || /^\d{7,16}$/.test(String(n)); }
  /** Two stored/scanned numbers refer to the same shipment (same last 7 digits, and no
   *  proof they differ: if both are complete numbers they must be equal). */
  function sameShipment(a, b) {
    if (keyOf(a) !== keyOf(b) || a.length < TAIL || b.length < TAIL) return false;
    return a === b || !isValidNumber(a) || !isValidNumber(b);
  }

  /* ------------------------------------------------------------------ */
  /* Barcode / typed input -> lookup candidates                          */
  /* ------------------------------------------------------------------ */
  // GS1 AIs with a predefined fixed length (AI + data = total chars).
  const FIXED_LEN_AI = {
    "00": 20, "01": 16, "02": 16, "03": 16, "04": 18,
    "11": 8, "12": 8, "13": 8, "14": 8, "15": 8, "16": 8, "17": 8, "18": 8, "19": 8, "20": 4,
    "31": 10, "32": 10, "33": 10, "34": 10, "35": 10, "36": 10, "41": 16,
  };

  /**
   * Turn one scanned/typed value into lookup candidates.
   * Returns [{type:'sscc'|'consignment'|'plain', value, open}], where open=true
   * means "value may have trailing data" (a (401) field whose end separator was
   * stripped by the scanner), so matching uses startsWith.
   * Ignores barcodes that cannot hold either number, e.g. (420)2760 or (02)…(37)….
   */
  function parseScan(raw) {
    if (raw == null) return [];
    let s = String(raw);
    s = s.replace(/^\](?:C1|d2|e0|E0|Q3|C0)/, "");             // AIM symbology id
    s = s.replace(/^[\x00-\x1F\s]+|[\x00-\x1F\s]+$/g, "");       // trim (keep inner GS)
    if (/[()]/.test(s) && s.indexOf(GS) === -1) s = s.replace(/[()\s]/g, ""); // "(401)707…" form
    else if (/^[\d\s]+$/.test(s)) s = s.replace(/\s+/g, "");      // typed with spaces
    s = s.replace(/^\x1D+/, "");
    const out = [];
    const push = (type, value, open) => {
      if (!out.some((c) => c.value === value && c.type === type)) out.push({ type, value, open: !!open });
    };

    // Plain numbers (no AI): a carrier's own Code 128 of the bare consignment number,
    // or a number typed by hand.
    if (/^\d+$/.test(s) && (s.length === 17 || s.length === 18) && isValidNumber(s)) {
      push("plain", s, false);
    }

    // Walk GS1 element strings.
    let i = 0, guard = 0;
    while (i < s.length && guard++ < 50) {
      if (s.charCodeAt(i) === 0x1d) { i++; continue; }
      if (!/^\d\d/.test(s.substr(i, 2))) break;
      const ai2 = s.substr(i, 2);
      if (ai2 === "00") {
        const code = s.substr(i + 2, 18);
        if (/^\d{18}$/.test(code) && isValidNumber(code)) push("sscc", code, false);
        i += 20; continue;
      }
      if (s.substr(i, 3) === "401") {
        let j = s.indexOf(GS, i + 3); if (j === -1) j = s.length;
        const v = s.slice(i + 3, j);
        if (/^\d{10,30}$/.test(v)) {
          // "open" = no separator seen and longer than a consignment number, so other
          // fields may trail it (Android's detector drops the separators).
          const open = j === s.length && v.length > 17;
          push("consignment", v, open);
        }
        i = j; continue;
      }
      if (FIXED_LEN_AI[ai2]) { i += FIXED_LEN_AI[ai2]; continue; }
      // variable-length AI we don't need: skip to the next separator (if any)
      const j = s.indexOf(GS, i);
      if (j === -1) break;
      i = j;
    }
    return out;
  }

  /**
   * Find stored entries for scan candidates. `index` is a Map keyOf(n) -> [entry],
   * each entry carrying its stored number `n`. A typed tail is {type:'tail', value}.
   * Returns {entries, number, candidate} or null; several entries = ambiguous.
   */
  function lookup(cands, index) {
    const find = (num, c) => {
      const arr = index.get(keyOf(num)) || [];
      const exact = arr.filter((e) => e.n === num);
      let hits;
      if (exact.length) hits = exact;
      else if (c.type === "tail") {
        // typed digits: prefer entries consistent with every typed digit, else any with the same last 7
        const consistent = arr.filter((e) => e.n.endsWith(num) || num.endsWith(e.n));
        hits = consistent.length ? consistent : arr;
      } else hits = arr.filter((e) => sameShipment(e.n, num));
      return hits.length ? { entries: hits, number: num, candidate: c } : null;
    };
    for (const c of cands) {
      if (!c.open) { const r = find(c.value, c); if (r) return r; continue; }
      // (401) whose separator was stripped: try the standard 17 digits, then other lengths.
      const tryLens = [17].concat(Array.from({ length: 21 }, (_, i) => 30 - i).filter((L) => L !== 17));
      for (const L of tryLens) {
        if (L > c.value.length) continue;
        const r = find(c.value.slice(0, L), c);
        if (r && (L === 17 || r.entries.some((e) => e.n === c.value.slice(0, L)))) return r;
      }
    }
    return null;
  }

  /** The number to show for an unmatched scan (most specific first). */
  function displayNumber(cands) {
    const c = cands.find((x) => x.type === "consignment") || cands.find((x) => x.type === "plain") || cands[0];
    if (!c) return null;
    return { value: c.open && c.value.length > 17 ? c.value.slice(0, 17) : c.value, type: c.type };
  }

  /* ------------------------------------------------------------------ */
  /* OCR text -> candidate numbers                                        */
  /* ------------------------------------------------------------------ */
  // Characters OCR commonly confuses with digits on printed lists.
  const CONFUSABLE = { O: "0", o: "0", D: "0", Q: "0", I: "1", l: "1", "|": "1", i: "1", "!": "1",
    S: "5", s: "5", B: "8", Z: "2", z: "2", g: "9", q: "9", G: "6" };

  /** Normalise one OCR token; returns digit string or null when it isn't number-like. */
  function digitToken(text) {
    const t = String(text).replace(/^[^0-9A-Za-z|!]+|[^0-9A-Za-z|!]+$/g, ""); // strip edge punctuation
    if (!t) return null;
    let real = 0, out = "";
    for (const ch of t) {
      if (ch >= "0" && ch <= "9") { real++; out += ch; }
      else if (CONFUSABLE[ch]) out += CONFUSABLE[ch];
      else if (ch === "," || ch === "." || ch === "-") return null; // dates, amounts, ranges
      else return null;
    }
    if (real === 0 || real / out.length < 0.75) return null;
    return out;
  }

  /**
   * From OCR lines (each {words:[{text,bbox:{x0,y0,x1,y1}}]}) build candidate numbers:
   * runs of adjacent number-like words, joined. Returns
   * [{digits, valid, bbox}] where valid = correct 17/18-digit GS1 number.
   * Runs shorter than minLen digits are ignored (order numbers, postcodes, …).
   */
  function candidatesFromLines(lines, minLen) {
    minLen = minLen || 10; // a number cut at the photo's edge still shows 10+ digits; order numbers have 7
    const found = [];
    for (const line of lines) {
      const ws = line.words || [];
      let run = [];
      const flush = () => {
        if (!run.length) return;
        const pick = bestWindow(run);
        if (pick) found.push(pick);
        run = [];
      };
      for (const w of ws) {
        const d = digitToken(w.text);
        if (d === null) { flush(); continue; }
        if (run.length) {
          // only glue words that sit close together on the line
          const prev = run[run.length - 1];
          const h = Math.max(1, prev.bbox.y1 - prev.bbox.y0);
          if (w.bbox.x0 - prev.bbox.x1 > 1.6 * h) flush();
        }
        run.push({ d, bbox: w.bbox });
      }
      flush();
    }
    return found;

    function bestWindow(run) {
      // Prefer any contiguous window of words that forms a valid 17/18-digit number.
      for (let a = 0; a < run.length; a++) {
        let s = "";
        for (let b = a; b < run.length; b++) {
          s += run[b].d;
          if (s.length > 18) break;
          if ((s.length === 17 || s.length === 18) && isValidNumber(s)) return mk(run.slice(a, b + 1), s, true);
        }
      }
      // A single token can carry stray leading/trailing digits: look inside it too.
      const all = run.map((r) => r.d).join("");
      for (const L of [17, 18]) {
        for (let k = 0; k + L <= all.length; k++) {
          const sub = all.slice(k, k + L);
          if (isValidNumber(sub) && all.length - L <= 2) return mk(run, sub, true);
        }
      }
      if (all.length >= minLen) return mk(run, all, false);
      return null;
    }
    function mk(words, digits, valid) {
      const bb = words.reduce((u, w) => ({
        x0: Math.min(u.x0, w.bbox.x0), y0: Math.min(u.y0, w.bbox.y0),
        x1: Math.max(u.x1, w.bbox.x1), y1: Math.max(u.y1, w.bbox.y1),
      }), { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity });
      return { digits, valid, bbox: bb };
    }
  }

  /** Like orderAbove, but returns the word itself ({text, bbox}) or null. */
  function orderWordAbove(cand, lines) {
    const b = cand.bbox, h = Math.max(1, b.y1 - b.y0);
    let best = null, bestDy = Infinity;
    for (const line of lines) for (const w of line.words || []) {
      const t = String(w.text).replace(/[^0-9]/g, "");
      if (!/^\d{6,9}$/.test(t) || t.length !== String(w.text).replace(/[^0-9A-Za-z]/g, "").length) continue;
      const wb = w.bbox, dy = b.y0 - wb.y1;
      if (dy < -0.4 * h || dy > 1.5 * h || wb.x1 < b.x0 || wb.x0 > b.x1) continue;
      if (dy < bestDy) { bestDy = dy; best = w; }
    }
    return best;
  }

  /** Edit distance (small strings only). */
  function editDistance(a, b) {
    const d = Array.from({ length: a.length + 1 }, (_, i) => [i].concat(new Array(b.length).fill(0)));
    for (let j = 1; j <= b.length; j++) d[0][j] = j;
    for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++)
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    return d[a.length][b.length];
  }
  /** Does an OCR'd word look like the given column heading? ("Kolli" read as "Koll", "Kolh", …) */
  function looksLike(text, heading) {
    const t0 = String(text).toLowerCase().replace(/[^a-zæøå]/g, "");
    // OCR often merges "li" into "h" ("Kolli" -> "Kolh")
    return [t0, t0.replace(/h/g, "li")].some((t) =>
      t.length >= heading.length - 1 && t.length <= heading.length + 1 && editDistance(t, heading) <= 1);
  }

  /**
   * Order number ("Oppdrag", 6–8 digits) printed just above a consignment number
   * in the same column. Returns the string or "".
   */
  function orderAbove(cand, lines) {
    const b = cand.bbox, h = Math.max(1, b.y1 - b.y0);
    let best = null, bestDy = Infinity;
    for (const line of lines) for (const w of line.words || []) {
      const t = String(w.text).replace(/[^0-9]/g, "");
      if (!/^\d{6,9}$/.test(t) || t.length !== String(w.text).replace(/[^0-9A-Za-z]/g, "").length) continue;
      const wb = w.bbox;
      const dy = b.y0 - wb.y1;                      // gap above the number
      if (dy < -0.4 * h || dy > 1.5 * h) continue;  // must be the line directly above
      if (wb.x1 < b.x0 || wb.x0 > b.x1) continue;    // must overlap horizontally
      if (dy < bestDy) { bestDy = dy; best = t.length > 7 ? t.slice(-7) : t; }
    }
    return best || "";
  }

  /* ------------------------------------------------------------------ */
  /* Count columns ("Kolli", "Paller") on the loading list                 */
  /* ------------------------------------------------------------------ */
  function cleanCell(t) {
    // count cells can be underlined or catch a stray mark: "1_", "_65", "|11"
    let s = String(t).replace(/^[_\-—=~.,:;'"`|]+|[_\-—=~.,:;'"`|]+$/g, "");
    s = s.replace(/[Il|]/g, "1").replace(/[Oo]/g, "0").replace(/S/g, "5");
    return s;
  }
  const mid = (b) => [(b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2];
  /** Least-squares slope dx/dy through points [y, x] (0 when it can't be estimated). */
  function slopeXY(pts) {
    if (pts.length < 3) return 0;
    // the median of the slopes between every two points (Theil–Sen): one number read with a
    // stray character in front (its box starts too far left) doesn't tilt the whole column
    const sl = [];
    for (let i = 0; i < pts.length; i++) for (let j = i + 1; j < pts.length; j++) {
      const dy = pts[j][0] - pts[i][0];
      if (Math.abs(dy) > 1e-6) sl.push((pts[j][1] - pts[i][1]) / dy);
    }
    if (!sl.length) return 0;
    sl.sort((a, b) => a - b);
    const m = sl.length >> 1, s = sl.length % 2 ? sl[m] : (sl[m - 1] + sl[m]) / 2;
    return Math.abs(s) < 0.2 ? s : 0; // more than ~11° of tilt: don't trust it
  }

  /**
   * For each candidate row (a long number with its bbox), read the small whole number
   * printed in the column whose header matches `headerRe` (e.g. /^kolli$/i).
   * The column follows the page's tilt, estimated from the left edges of the long
   * numbers. Returns an array (same order as cands) of integers or null.
   * `neighbourRes` are headers of the columns next to it; they narrow the search.
   */
  function columnValues(lines, headerRe, cands, neighbourRes) {
    if (!cands.length) return [];
    const words = [];
    for (const l of lines) for (const w of l.words || []) words.push(w);
    const top = Math.min(...cands.map((c) => c.bbox.y0));
    const heads = words.filter((w) => headerRe.test(String(w.text).replace(/[^A-Za-zÆØÅæøå.]/g, "")) && w.bbox.y1 <= top + 5);
    if (!heads.length) return cands.map(() => null);
    const H = heads.sort((a, b) => b.bbox.y1 - a.bbox.y1)[0];   // the header just above the rows
    const [hx, hy] = mid(H.bbox), hw = H.bbox.x1 - H.bbox.x0, hh = H.bbox.y1 - H.bbox.y0;
    const s = slopeXY(cands.map((c) => [mid(c.bbox)[1], c.bbox.x0])); // page tilt, dx/dy
    let tol = Math.max(0.9 * hw, 2 * hh);
    for (const w of words) {
      if (w === H || !(neighbourRes || []).some((r) => r.test(String(w.text).replace(/[^A-Za-zÆØÅæøå.]/g, "")))) continue;
      const [wx, wy] = mid(w.bbox);
      if (Math.abs(wy - hy) < 3 * hh && Math.abs(wx - hx) > 0.3 * hw) tol = Math.min(tol, 0.5 * Math.abs(wx - hx));
    }
    return cands.map((c) => {
      const h = Math.max(1, c.bbox.y1 - c.bbox.y0), [ncx, ncy] = mid(c.bbox);
      const ex = hx + s * (ncy - hy);                 // where the column is at this row's height
      let best = null, bestScore = Infinity;
      for (const w of words) {
        const t = cleanCell(w.text);
        if (!/^\d{1,3}$/.test(t)) continue;
        const [wx, wy] = mid(w.bbox);
        const dx = wx - ex;
        if (Math.abs(dx) > tol) continue;
        const yRow = ncy - s * (wx - ncx);            // the number's line carried across the row
        const dy = wy - yRow;                         // <0: above (the row's first line)
        if (dy < -2.1 * h || dy > 0.7 * h) continue;
        const score = Math.abs(dx) / tol + Math.abs(dy + 0.7 * h) / h * 0.3;
        if (score < bestScore) { bestScore = score; best = t; }
      }
      const v = best == null ? null : parseInt(best, 10);
      return v >= 1 && v <= 999 ? v : null;
    });
  }

  /* ------------------------------------------------------------------ */
  /* Counting colli/pallets per number                                     */
  /* item: { n, o, c (expected count, default 1), cs ('kolli'|'paller'|''),  */
  /*         sc: [{t, id}] scans (id = the label's SSCC when seen), s (time  */
  /*         all were scanned) }                                          */
  /* ------------------------------------------------------------------ */
  const need = (it) => (it.c > 0 ? it.c : 1);
  const got = (it) => (Array.isArray(it.sc) ? it.sc.length : it.s ? need(it) : 0);
  const complete = (it) => got(it) >= need(it);
  /** Record one scan. id = the label's SSCC if known. Returns 'added' | 'dup' | 'full'. */
  function addScan(it, id, now) {
    now = now || Date.now();
    if (!Array.isArray(it.sc)) it.sc = it.s ? Array.from({ length: need(it) }, () => ({ t: it.s, id: "" })) : [];
    if (id && it.sc.some((x) => x.id === id)) return "dup";
    // already complete and this label can't be told apart from the counted ones: don't count again
    if (complete(it) && !id) return "full";
    it.sc.push({ t: now, id: id || "" });
    if (complete(it) && !it.s) it.s = now;
    return "added";
  }
  function undoScan(it) {
    if (!Array.isArray(it.sc)) it.sc = it.s ? Array.from({ length: need(it) }, () => ({ t: it.s, id: "" })) : [];
    it.sc.pop();
    if (!complete(it)) delete it.s;
  }

  /**
   * Backup for when the headings can't be read: one row's first line read as a whole
   * (words in order). On these lists the count columns come right after "Levering
   * basested" ("NO-100"): the first whole number after it is Kolli, the next one
   * (before any decimal such as ",5" or "1,0") is Paller. Returns {kolli, paller} or null.
   */
  function countsFromRow(words) {
    const toks = words.map((w) => String(w.text || w).trim()).filter(Boolean);
    // "NO-100", also when misread: "N0-100", "NO100", "NOOO", "NO-1OO"
    const j = toks.findIndex((t) => /^N[O0Q][-\dOQIL]{2,4}$/.test(t.toUpperCase().replace(/[^A-Z0-9-]/g, "")) && /[\dOQ]{2}/.test(t.toUpperCase().slice(2)));
    if (j < 0) return null;
    const ints = [];
    for (let k = j + 1; k < toks.length && k <= j + 5 && ints.length < 2; k++) {
      const raw = toks[k];
      if (/\d[,.]\d|^[,.]\d/.test(raw)) break;   // a decimal: past the count columns
      const v = cleanCell(raw);
      if (/^\d{1,3}$/.test(v)) ints.push(parseInt(v, 10));
    }
    if (!ints.length || !(ints[0] >= 1 && ints[0] <= 999)) return { kolli: null, paller: null, anchor: true };
    return { kolli: ints[0], paller: ints[1] >= 1 && ints[1] <= 999 ? ints[1] : null, anchor: true };
  }

  /**
   * The bars under the Kolli numbers: those numbers are printed bold with a line under them.
   * Finds thin horizontal bars 0.45–4.5 text heights long (h = text height in px) with a
   * clear gap above them, then digits above the gap. A letter's foot (L, E, 2) is joined to
   * the letter, so it has no gap. `bin`: W×H pixels, 0 = ink; only columns x0..x1 and rows
   * y0..y1 are searched. Returns [{ x0, x1, y0, y1 }].
   */
  function findUnderlines(bin, W, H, h, x0, x1, y0, y1) {
    x0 = Math.max(0, Math.round(x0 || 0)); x1 = Math.min(W, Math.round(x1 == null ? W : x1));
    const ya = Math.max(0, Math.round(y0 || 0)), yz = Math.min(H, Math.round(y1 == null ? H : y1));
    const minLen = Math.max(6, Math.round(0.45 * h)), maxLen = Math.round(4.5 * h);
    const maxT = Math.max(3, Math.round(0.34 * h)), up = Math.round(1.1 * h);
    const ink = (x, y) => y >= 0 && y < H && !bin[y * W + x];
    const segs = [];
    const close = (s) => {
      const len = s.b - s.a + 1, t = s.y1 - s.y0 + 1;
      if (len < minLen || t > maxT + 2 || len < 2.5 * t) return;
      // column by column (works for a slightly slanted bar too): the bar stands alone there
      // (not the foot of a letter), has paper under it, and digits close above it
      let thin = 0, below = 0, cover = 0, n = 0;
      const dist = [];
      for (let x = s.a; x <= s.b; x++) {
        let yb = s.y0; while (yb <= s.y1 && !ink(x, yb)) yb++;
        if (yb > s.y1) continue;
        n++;
        let top = yb, bot = yb;
        while (ink(x, top - 1) && bot - top <= maxT) top--;
        while (ink(x, bot + 1) && bot - top <= maxT) bot++;
        if (bot - top + 1 <= maxT) thin++;
        if (!ink(x, bot + 1)) below++;
        for (let y = top - 1; y >= top - up && y >= 0; y--) if (ink(x, y)) { cover++; dist.push(top - y); break; }
      }
      if (n < 0.8 * len || thin < 0.9 * n || below < 0.6 * n || cover < 0.3 * n) return;
      dist.sort((p, q) => p - q);
      if (dist[dist.length >> 2] > Math.max(3, 0.3 * h)) return; // the digits sit just above the bar
      segs.push({ x0: s.a, x1: s.b, y0: s.y0, y1: s.y1 });
    };
    let open = [];
    for (let y = ya; y < yz; y++) {
      const o = y * W, next = [];
      for (let x = x0; x < x1;) {
        if (bin[o + x]) { x++; continue; }
        const a = x; while (x < x1 && !bin[o + x]) x++;
        const len = x - a;
        if (len < 0.6 * minLen || len > maxLen) continue;
        const b = x - 1;
        // the same bar one row down: overlapping (a slanted bar steps sideways a little)
        const q = open.find((r) => !r.hit && Math.min(b, r.b) - Math.max(a, r.a) + 1 >= 0.5 * Math.min(b - a + 1, r.b - r.a + 1));
        if (q) { q.hit = true; q.a = Math.min(q.a, a); q.b = Math.max(q.b, b); q.y1 = y; next.push(q); }
        else next.push({ a, b, y0: y, y1: y, hit: true });
      }
      for (const r of open) if (!r.hit) close(r);
      for (const r of next) r.hit = false;
      open = next;
    }
    for (const r of open) close(r);
    return segs;
  }

  const api = { TAIL, checkDigit, isValidNumber, kindOf, keyOf, isUsable, sameShipment, parseScan, lookup, displayNumber,
    digitToken, candidatesFromLines, orderAbove, orderWordAbove, looksLike, slopeXY, columnValues, countsFromRow, cleanCell, findUnderlines, need, got, complete, addScan, undoScan };
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.GS1 = api;
})(typeof self !== "undefined" ? self : this);
