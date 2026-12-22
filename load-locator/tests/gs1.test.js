// Run: node tests/gs1.test.js
"use strict";
const assert = require("assert");
const G = require("../gs1.js");

let n = 0;
const t = (name, fn) => { fn(); n++; console.log("ok -", name); };

// Numbers read off real labels (all printed with valid check digits).
const GINC = ["70703070407966080", "70705591006067865", "70706400117412602", "70727320763391454"];
const SSCC = ["370201511027491654", "370265910010832654", "370727320731392453", "373402395000014447"];

t("check digits of real label numbers", () => {
  for (const x of [...GINC, ...SSCC]) assert.ok(G.isValidNumber(x), x);
  assert.ok(!G.isValidNumber("70703070407966081"));
  assert.ok(!G.isValidNumber("7070307040796608"));   // 16 digits
  assert.ok(!G.isValidNumber("70703070407966080 ")); // must be digits only
});

t("parse GS1-128 consignment barcode in every scanner form", () => {
  for (const raw of ["40170703070407966080", "]C140170703070407966080", "(401)70703070407966080",
                     "(401) 70703070407966080", "\x1D40170703070407966080"]) {
    const c = G.parseScan(raw);
    assert.deepStrictEqual(c, [{ type: "consignment", value: "70703070407966080", open: false }], raw);
  }
});

t("parse SSCC barcode forms", () => {
  for (const raw of ["00370201511027491654", "]C100370201511027491654", "(00)370201511027491654", "(00) 370201511027491654"]) {
    const c = G.parseScan(raw);
    assert.deepStrictEqual(c, [{ type: "sscc", value: "370201511027491654", open: false }], raw);
  }
});

t("plain Code 128 of the bare number (Toten paper label)", () => {
  assert.deepStrictEqual(G.parseScan("70705591006067865"), [{ type: "plain", value: "70705591006067865", open: false }]);
  assert.deepStrictEqual(G.parseScan("373402395000014447"), [{ type: "plain", value: "373402395000014447", open: false }]);
  assert.deepStrictEqual(G.parseScan("7070 5591 0060 67865"), [{ type: "plain", value: "70705591006067865", open: false }]);
});

t("barcodes that can't hold the number are ignored", () => {
  assert.deepStrictEqual(G.parseScan("4202760"), []);                              // (420)2760
  assert.deepStrictEqual(G.parseScan("(420)2050"), []);
  assert.deepStrictEqual(G.parseScan("021705804011700415270601\x1D3748"), []);   // (02)(15)(37)
  assert.deepStrictEqual(G.parseScan("10161126"), []);                             // (10) batch
  assert.deepStrictEqual(G.parseScan("70705591006067866"), []);                    // bad check digit
  assert.deepStrictEqual(G.parseScan(""), []);
  assert.deepStrictEqual(G.parseScan(null), []);
});

// index the way the app builds it: last 7 digits -> [entries]
const mkIndex = (pairs) => {
  const idx = new Map();
  for (const [n, loc] of pairs) { const k = G.keyOf(n); idx.set(k, (idx.get(k) || []).concat({ n, loc })); }
  return idx;
};
const locOf = (hit) => (hit ? hit.entries.map((e) => e.loc).join("|") : null);

t("401 followed by more data without separator is 'open' and still matched", () => {
  const c = G.parseScan("40170703070407966080420" + "2050"); // separators stripped
  assert.strictEqual(c.length, 1);
  assert.strictEqual(c[0].open, true);
  const hit = G.lookup(c, mkIndex([["70703070407966080", "B6"]]));
  assert.strictEqual(locOf(hit), "B6");
  assert.strictEqual(hit.number, "70703070407966080");
});

t("401 with separator then another AI", () => {
  const c = G.parseScan("]C140170703070407966080\x1D4202050");
  assert.deepStrictEqual(c, [{ type: "consignment", value: "70703070407966080", open: false }]);
});

t("combined barcode: SSCC after fixed-length fields", () => {
  const c = G.parseScan("(02)17058040117004(15)270601(00)370201511027491654");
  assert.deepStrictEqual(c.map((x) => x.value), ["370201511027491654"]);
});

t("lookup matches exact numbers, misses unknown ones", () => {
  const idx = mkIndex([["70705591006067865", "C2"], ["370265910010832654", "A1"]]);
  assert.strictEqual(locOf(G.lookup(G.parseScan("(401)70705591006067865"), idx)), "C2");
  assert.strictEqual(locOf(G.lookup(G.parseScan("70705591006067865"), idx)), "C2");
  assert.strictEqual(locOf(G.lookup(G.parseScan("(00)370265910010832654"), idx)), "A1");
  assert.strictEqual(G.lookup(G.parseScan("(401)70703070407966080"), idx), null);
});

t("last-7 matching: a partial read from a cut-off photo matches the full label", () => {
  // photo cut off the start: only "03078000176998" was read (its last 7: 0176998)
  const idx = mkIndex([["03078000176998", "B6"]]);
  assert.strictEqual(locOf(G.lookup(G.parseScan("(401)70703078000176998"), idx)), "B6");
  // a misread start doesn't matter either
  const idx2 = mkIndex([["20703070407597789", "C1"]]);
  assert.strictEqual(locOf(G.lookup(G.parseScan("(401)70703070407597789"), idx2)), "C1");
});

t("last-7 matching: two different complete numbers with the same ending don't match", () => {
  const idx = mkIndex([["70703078000176998", "B6"]]);
  // build a different VALID 17-digit number that also ends in 0176998
  let other = null;
  for (let d = 0; d <= 9 && !other; d++) { const x = "7072732" + d + "00" + "0176998"; if (G.isValidNumber(x)) other = x; }
  assert.ok(other && other !== "70703078000176998" && G.keyOf(other) === "0176998", "found a colliding valid number");
  assert.strictEqual(G.lookup(G.parseScan("(401)" + other), idx), null);
  assert.strictEqual(G.sameShipment(other, "70703078000176998"), false);
  assert.strictEqual(G.sameShipment("03078000176998", "70703078000176998"), true);
});

t("typed tail: 7 digits find the number; ambiguity shows every location", () => {
  const idx = mkIndex([["70703078000176998", "B6"], ["70705591006067865", "C2"]]);
  assert.strictEqual(locOf(G.lookup([{ type: "tail", value: "0176998" }], idx)), "B6");
  assert.strictEqual(locOf(G.lookup([{ type: "tail", value: "006067865" }], idx)), "C2");
  assert.strictEqual(G.lookup([{ type: "tail", value: "1234567" }], idx), null);
  const amb = mkIndex([["11111110176998", "B6"], ["22222220176998", "A3"]]); // two partial reads, same ending
  assert.strictEqual(locOf(G.lookup([{ type: "tail", value: "0176998" }], amb)), "B6|A3");
});

t("isUsable: full valid numbers or 7-16 digit partial reads only", () => {
  assert.ok(G.isUsable("70703078000176998"));
  assert.ok(G.isUsable("0176998"));
  assert.ok(!G.isUsable("176998"));             // 6 digits: too short
  assert.ok(!G.isUsable("70703078000176999"));  // 17 digits with wrong check digit
  assert.ok(!G.isUsable("abc1234567"));
});

t("OCR token normalisation", () => {
  assert.strictEqual(G.digitToken("70703078000176998"), "70703078000176998");
  assert.strictEqual(G.digitToken(")3078010310306"), "3078010310306");
  assert.strictEqual(G.digitToken("7O7O3O78000176998"), "70703078000176998"); // O for 0
  assert.strictEqual(G.digitToken("15.12.2026"), null);
  assert.strictEqual(G.digitToken("GARDERMOEN"), null);
  assert.strictEqual(G.digitToken("NO"), null);
});

const W = (text, x0, y0, x1, y1) => ({ text, bbox: { x0, y0, x1, y1 } });

t("OCR lines -> valid numbers, split tokens joined, order number above", () => {
  const lines = [
    { words: [W("1", 10, 100, 20, 120), W("2174418", 120, 100, 260, 120), W("Coolingpartner", 300, 100, 500, 120)] },
    { words: [W("707030780", 10, 130, 180, 150), W("00176998", 186, 130, 330, 150), W("NO", 360, 130, 390, 150), W("3474", 400, 130, 460, 150)] },
    { words: [W("70703078010386685", 10, 200, 330, 220)] },  // last digit misread
  ];
  const c = G.candidatesFromLines(lines);
  assert.strictEqual(c.length, 2);
  assert.deepStrictEqual([c[0].digits, c[0].valid], ["70703078000176998", true]);
  assert.strictEqual(G.orderAbove(c[0], lines), "2174418");
  assert.deepStrictEqual([c[1].digits, c[1].valid], ["70703078010386685", false]);
});

t("stray digit glued to a number is trimmed when the rest is valid", () => {
  const lines = [{ words: [W("170703078000176998", 0, 0, 300, 20)] }];
  const c = G.candidatesFromLines(lines);
  assert.deepStrictEqual([c[0].digits, c[0].valid], ["70703078000176998", true]);
});

t("colli counting: each label once, pallet ID prevents double counts", () => {
  const it = { n: "70703078010285161", c: 2 };
  assert.strictEqual(G.got(it), 0);
  assert.strictEqual(G.addScan(it, "370703070000000011", 1), "added");
  assert.strictEqual(G.complete(it), false);
  assert.strictEqual(G.addScan(it, "370703070000000011", 2), "dup");     // same label again
  assert.strictEqual(G.addScan(it, "370703070000000028", 3), "added");   // second kolli
  assert.ok(G.complete(it) && it.s === 3);
  assert.strictEqual(G.addScan(it, "", 4), "full");                      // can't tell it apart: don't count
  assert.strictEqual(G.addScan(it, "370703070000000035", 5), "added");   // a 3rd different label: extra
  assert.strictEqual(G.got(it), 3);
  G.undoScan(it); G.undoScan(it);
  assert.strictEqual(G.got(it), 1); assert.ok(!G.complete(it) && !it.s);
});

t("colli counting: old saved data (scanned before counts existed) still counts as done", () => {
  const old = { n: "70703078010285161", s: 1000 };          // no c, no sc
  assert.ok(G.complete(old)); assert.strictEqual(G.need(old), 1); assert.strictEqual(G.got(old), 1);
  assert.strictEqual(G.addScan(old, ""), "full");
  G.undoScan(old); assert.strictEqual(G.got(old), 0); assert.ok(!old.s);
});

t("headings are recognised even when slightly misread", () => {
  for (const x of ["Kolli", "KOLLI", "|Kolli", "Koll", "Kolh", "Kolll"]) assert.ok(G.looksLike(x, "kolli"), x);
  for (const x of ["Paller", "Paller|", "Pallor"]) assert.ok(G.looksLike(x, "paller"), x);
  for (const x of ["Pallepl.", "Volum", "Kollisjon"]) { assert.ok(!G.looksLike(x, "paller")); assert.ok(!G.looksLike(x, "kolli")); }
});

t("backup count reading from a whole row line", () => {
  const row = (t) => t.split(" ");
  assert.deepStrictEqual(G.countsFromRow(row("N 2 2174564 Berika - Røra TERMINAL TRONDHEIM Oda Norway TERMINAL 1, B6 NO-100 11 6 5,5 2.300,00 2.300,00 12,672 3.802")), { kolli: 11, paller: 6, anchor: true });
  assert.deepStrictEqual(G.countsFromRow(row("N 1 2174560 Berika TERMINAL 1, B6 NO-100 1_ ,5 425,00 425,00 1,152 425")), { kolli: 1, paller: null, anchor: true });
  assert.deepStrictEqual(G.countsFromRow(row("N 5 2176745 NORGESKJELL TERMINAL 1, B6 N0-900 NATT 65 2 1,5 541,00")), { kolli: 65, paller: 2, anchor: true });
  assert.deepStrictEqual(G.countsFromRow(row("BOK TERMINAL TERMINALL,B6 / NOOO 1 1 1,0 100,00")), { kolli: 1, paller: 1, anchor: true });
  assert.strictEqual(G.countsFromRow(row("NOR-LOG TRONDHEIM NO 7093 TILLER")), null);
  assert.strictEqual(G.countsFromRow(row("N 1 2174418 Coolingpartner avd. Asker TERMINAL 1, B6 LANTMANNEN UNIBAKE")), null); // no count columns
});

t("finds the line under a bold number, not letters' feet or table lines", () => {
  // a small page, 0 = ink; text height 25 px
  const W = 400, H = 120, h = 25, bin = new Uint8Array(W * H).fill(255);
  const box = (x0, y0, x1, y1) => { for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) bin[y * W + x] = 0; };
  // a bold "1" (stem and foot), a 1-px gap, then its underline
  box(60, 40, 67, 63); box(55, 64, 72, 69); box(52, 71, 76, 75);
  // an "L": its foot is joined to the stem (no gap above the foot)
  box(150, 40, 153, 72); box(150, 70, 168, 72);
  // a "7": its top bar has nothing above it, and the stroke goes down from it
  box(220, 40, 236, 43); box(230, 44, 234, 65);
  // a table line across the page
  box(0, 100, W - 1, 101);
  const segs = G.findUnderlines(bin, W, H, h, 0, W);
  assert.deepStrictEqual(segs, [{ x0: 52, x1: 76, y0: 71, y1: 75 }]);
  // only the rows and columns asked for are searched
  assert.deepStrictEqual(G.findUnderlines(bin, W, H, h, 100, W), []);
  assert.deepStrictEqual(G.findUnderlines(bin, W, H, h, 0, W, 0, 60), []);
});

t("column tilt ignores one number read with a stray character in front", () => {
  const pts = [[100, 50], [200, 52], [300, 54], [400, 56], [500, 20], [600, 60], [700, 62]]; // [y, x0]
  assert.ok(Math.abs(G.slopeXY(pts) - 0.02) < 1e-9);
});

t("storable: a full number with a wrong check digit keeps only its trusted last 7 digits", () => {
  assert.strictEqual(G.storable("70703078010285116"), "70703078010285116");
  assert.strictEqual(G.storable("70703078010285117"), "0285117");
  assert.strictEqual(G.storable("0285117"), "0285117");
  assert.strictEqual(G.storable("12"), "");
});
t("a finished label scanned again is not a second label when its pallet ID was missed before", () => {
  const it = { n: "70703078010285116", c: 1 };
  assert.strictEqual(G.addScan(it, "", 1), "added");
  assert.strictEqual(G.addScan(it, "370703070000000011", 2), "full");
  assert.strictEqual(G.got(it), 1);
  assert.strictEqual(G.addScan(it, "370703070000000011", 3), "dup");
  assert.strictEqual(G.addScan(it, "370703070000000028", 4), "added"); // really another label
});
t("mergeInto: a page photographed again keeps scans, hand-made counts and the full number", () => {
  const old = { n: "70703078010285116", o: "2174418", c: 11, cs: "manual", sc: [{ t: 5, id: "370703070000000011" }, { t: 6, id: "" }] };
  const it = { n: "0285116", o: "", c: 1, cs: "" };
  G.mergeInto(it, old);
  assert.deepStrictEqual([it.n, it.o, it.c, it.cs, it.sc.length, it.s], ["70703078010285116", "2174418", 11, "manual", 2, undefined]);
  const done = { n: "0285116", c: 1, cs: "kolli" };
  G.mergeInto(done, { n: "0285116", c: 1, cs: "kolli", s: 9 });
  assert.strictEqual(G.complete(done) && done.s, 9);
});
t("the version is the same in app.js, sw.js and index.html (the service worker relies on it)", () => {
  const fs = require("fs"), path = require("path"), read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
  const v = read("app.js").match(/APP_VERSION = "([^"]+)"/)[1];
  assert.strictEqual(read("sw.js").match(/VERSION = "loadlocator-v([^"]+)"/)[1], v);
  assert.deepStrictEqual(read("index.html").match(/\?v=[\w.]+/g), ["?v=" + v, "?v=" + v, "?v=" + v]);
});

console.log(`\n${n} tests passed`);
