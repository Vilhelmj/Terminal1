# Load Locator

Live at **https://vilhelmj.github.io/Terminal1/load-locator/** (this folder of the Terminal1 repo; Terminal1's own page is unchanged).

A web app for an Android phone (it also works on iPhone):

1. **Add list:** photograph one or more pages of a loading list ("Lasteliste"). The app
   reads the consignment numbers in the left column on the phone itself.
2. **Choose location:** pick a warehouse location (B6, Ramp 3, …) for those pages.
3. **Scan:** later, scan the carrier label on a pallet or parcel. The app shows the
   location you chose for it in big letters.

## How numbers are matched

The long number on the loading list is the shipment's **consignment number**. On carrier
labels it is the barcode printed as `(401) 707…`, labelled "Sendings-ID / Consignment".
The app matches on the **last 7 digits** of that number:

- A photo may cut off the start of the numbers, and a misread first digit does no harm.
- Typing a number by hand only needs the last 7 digits.
- With a few pages saved at a time, two different shipments sharing the same last 7
  digits is very unlikely (about 1 in 200,000 per scan with 50 numbers saved). If it
  ever happens, the app shows both locations instead of guessing.

When the app reads a page, a number is accepted if its GS1 check digit is correct, or if
two separate readings agree on its last 7 digits. Anything else is shown with a close-up
of the photo for you to check.

Barcodes that cannot be a consignment number are ignored, for example `(420)` postcodes
and `(02)…(37)…` product barcodes. If you scan an SSCC `(00)` pallet ID, the app tells you
to scan the `(401)` barcode instead. Some supplier labels (e.g. Grilstad) only have an
SSCC, so they need the carrier's label.

## Kolli counts

When the photo shows the whole page, the app also reads each row's **Kolli** count (or
**Paller** when Kolli is empty). The Kolli numbers are printed bold with a line under them,
so the app finds those lines on the photo first (no text reading needed), lines them up
into a column and reads just the number above each line. The column headings are only
read for rows where that finds nothing. Every scanned label then counts one kolli. The scan shows
**1/2**, **2/2** and so on, and *Not scanned* lists what is still missing. Each kolli label
has its own pallet ID (the `(00)` SSCC barcode next to the `(401)` one). The app uses it to
recognise the same label scanned twice, so that scan isn't counted again. Pages
photographed sideways are turned the right way automatically.

## Using it

- **Scan tab:** tap *Start camera* and point at the `(401)` barcode. A high beep means
  the label was found; a low buzz means it is not on any saved list. You can also type
  the last 7 digits.
- **Add list tab:** *Take photo of page* (or *From gallery*). Hold the phone flat over
  the page, fill the screen with it, and keep it sharp. Reading takes a few seconds per
  page; the text reader starts when this tab opens, so it is ready when the photo comes
  back. Each page card shows how long each step took (start, page, turn, recheck, kolli,
  fix). Add more pages, then *Choose location*.
- **Saved tab:** search, move a list to another location, delete a list, remove
  location buttons, or *Delete all saved lists* when the job is done.

Everything is stored on the phone (browser storage). Nothing is uploaded anywhere. After
the first visit the app works without internet, text reading included.

## Hosting (GitHub Pages)

The camera only works on an `https://` page. In the repository: **Settings → Pages →
Build and deployment → Source: Deploy from a branch → Branch: `main`, folder `/ (root)`
→ Save**. After about a minute the app is at `https://<user>.github.io/<repo>/`. On the
phone, open it in Chrome and use *Add to Home screen*.

## Files

| Path | What |
|---|---|
| `index.html`, `app.css`, `app.js` | the app |
| `gs1.js` | number logic: check digits, barcode parsing, last-7 matching, OCR number picking |
| `sw.js`, `manifest.webmanifest`, `icons/` | offline support and home-screen install |
| `vendor/tesseract/` | [Tesseract.js](https://github.com/naptha/tesseract.js) 7.0.0 + core 7.0.0 + English data (Apache-2.0) for reading the photo |
| `vendor/zxing/` | [@zxing/browser](https://github.com/zxing-js/browser) 0.2.0 (MIT), camera barcode fallback when the phone has no built-in barcode detector |
| `tests/gs1.test.js` | `node tests/gs1.test.js` |

**What is kept on the phone:** the saved lists, and the numbers read from photos that have no
location yet (so nothing is lost if Android closes the app while the camera is open). Photos
are not kept.

**Offline and updates (`sw.js`):** the page and its script files are always from the same
version. If GitHub is slow, down or answers with an error, the copy on the phone is used.
The unit tests check that the version number is the same in the three places below.

**Updating:** when you change the app, raise the version number in three places:
`APP_VERSION` in `app.js`, `VERSION` in `sw.js`, and the `?v=` in `index.html`. Phones load
the new version the next time the app is opened with internet. The version number is
shown in the header, so you can check which one a phone is running.
