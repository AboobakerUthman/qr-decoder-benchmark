# QR decoder benchmark

How well do QR code readers cope with real world damage? This repo builds 200 pictures of QR codes
with 20 kinds of damage at 10 strengths each, then lets eight decoders try every picture inside
headless Chrome. A fixed seed makes the exact same 200 pictures on every machine, so anyone can rerun
it and check the numbers.

Full write up with charts and example pictures: https://qrotto.com/blog/qr-decoder-test

Try it on your own QR code, no install needed: https://qrotto.com/qr-reader-test runs a picture through the same eight readers in your browser.

## Results (29 December 2026)

| Decoder | Read (of 200) | Wrong text | Mean time per picture |
|---|---|---|---|
| BarcodeDetector (Chrome on macOS) | 181 | 0 | 79 ms |
| html5-qrcode 2.3.9, default settings | 179 | 0 | 87 ms |
| QRotto reader (`qr-read.js`) | 177 | 0 | 989 ms |
| zxing-cpp (zxing-wasm 3.1.9) | 171 | 0 | 6 ms |
| paulmillr/qr 0.7.2 | 154 | 0 | 5 ms |
| ZBar (@undecaf/zbar-wasm 0.11.0) | 125 | 0 | 27 ms |
| jsQR 1.4.0 | 120 | 0 | 73 ms |
| html5-qrcode 2.3.9, own engine (BarcodeDetector off) | 116 | 0 | 34 ms |
| @zxing/library 0.21.3 | 109 | 0 | 43 ms |
| QRotto + BarcodeDetector merged | 183 | 0 | |

Machine: Intel MacBook Pro (i7-9750H), headless Chrome 159. Times include reading the pixels out of
the canvas. No decoder ever returned wrong text, so the only difference is how many it could read.

Some findings worth knowing:

* BarcodeDetector is the strongest on macOS, but it is not available in every browser, and on other
  systems Chrome uses a different engine, so expect other numbers there.
* zxing-cpp is the best pure library: fast and accurate. Its weak spot is a damaged finder corner
  (see [zxing-cpp#1226](https://github.com/zxing-cpp/zxing-cpp/issues/1226)): it misses corner damage
  levels 6 to 8, which the older @zxing/library still reads.
* html5-qrcode uses the browser's BarcodeDetector when there is one, so in Chrome it scores almost the
  same (it returns one code at a time, so it loses half a point on the "two codes" pictures). Where
  there is no BarcodeDetector, such as Safari and Firefox, it falls back to its own engine and reads 116:
  0 of 10 inverted codes, 1 of 10 noisy, 2 of 10 with glare.
* ZBar, the long running C reader behind pyzbar, reads 125 overall but is the best of all on corner
  damage (9 of 10), and picture 129 (corner damage, level 9) is read by ZBar and by nothing else.
  It reads no inverted codes and no pictures with screen lines.
* jsQR and @zxing/library are still widely used but read noticeably fewer hard pictures.

## Run it yourself

    npm install
    npm run bench            # results in out/results.json, totals printed
    npm run bench:images     # also saves the 200 pictures in out/pictures

Needs Node 18 or newer and Google Chrome or Chromium. If Chrome is not in the usual place, set
`CHROME_PATH` to its executable. A full run takes about 4 minutes, most of it the QRotto reader,
which has a 4 second budget per picture.

The run also checks itself against the 15 December 2026 results picture by picture and prints
whether the four original decoders matched.

## The 20 kinds of damage

Blur, motion blur, low contrast, dim light, uneven light, glare, noise, JPEG compression, a small code
in a big photo, rotation, perspective, damage in the middle, damage on a corner, inverted, faded,
colour on colour, screen lines, busy background, no quiet zone, two codes close together and a
simulated phone photo. Level 1 is mild, level 10 is brutal.

## Settings used

| Decoder | Settings |
|---|---|
| jsQR | `inversionAttempts: "attemptBoth"` |
| @zxing/library | HybridBinarizer, TRY_HARDER, QR_CODE only |
| zxing-cpp | `readBarcodes(imageData, { formats: ["QRCode"], tryHarder: true, maxNumberOfSymbols: 8 })`, invalid results dropped |
| paulmillr/qr | `decodeQR` with default options, and a second column with `{ effort: Infinity, timeLimit: Infinity }` (same score) |
| BarcodeDetector | `formats: ["qr_code"]` |
| html5-qrcode | `new Html5Qrcode(id, { formatsToSupport: [QR_CODE], useBarCodeDetectorIfSupported })` then `scanFile(pngFile, false)`; run once with the default (true) and once with false |
| ZBar | `ZBarScanner` with every symbology off except `ZBAR_QRCODE`, then `scanImageData(imageData)` |
| QRotto | jsQR plus rescue passes (scaling, rotation, thresholds, windows), 4 s budget |

Scoring: 1 means the right text came back. On the ten "two codes close together" pictures each code
is worth 0.5, so a decoder that returns one code at most can score 0.5 there. "Wrong text" counts any
text returned that was not in the picture.

## Files

- `bench.html` builds the pictures and runs the decoders in the page
- `bench.mjs` serves this folder locally, drives headless Chrome, writes and prints the results
- `qr-read.js` the QRotto reader, as used on [qrotto.com](https://qrotto.com/qr-scanner)
- `results/` every published run (15 Dec: first four decoders, 26 Dec: added paulmillr/qr, 28 Dec: added zxing-cpp, then html5-qrcode, 29 Dec: added ZBar)

## Adding a decoder

Add a function to `bench.html` that takes a canvas and returns an array of strings, then add a
`run("name", ...)` line next to the others. Pull requests with new decoders are welcome.

## License

MIT. Made by Aboobacker Uthman, who builds [QRotto](https://qrotto.com), free QR code tools.
