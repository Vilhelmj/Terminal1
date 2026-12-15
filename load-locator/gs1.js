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

  const api = { TAIL, checkDigit, isValidNumber, kindOf, keyOf, isUsable, sameShipment, parseScan, lookup, displayNumber,
    digitToken, candidatesFromLines, orderAbove };
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.GS1 = api;
})(typeof self !== "undefined" ? self : this);
