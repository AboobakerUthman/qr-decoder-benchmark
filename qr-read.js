/* QRotto reader: finds every QR code in an image or PDF and checks what each one does.
   Everything runs in this browser tab. Nothing is uploaded and no address is looked up online.
   Needs /vendor/jsqr-1.4.0.js loaded first. PDF support loads /vendor/pdfjs-4.10.38.min.mjs only when a PDF is opened.
   API: QRRead.fromFile(file, onProgress) -> Promise<[{data, page, how}]>
        QRRead.fromCanvas(canvas, budgetMs) -> [{data, how}]
        QRRead.analyse(text) -> {verdict, level, items:[{level,text}], copy, kind} */
(function (root) {
  "use strict";
  var MAX_SIDE = 1600, MAX_CODES = 12;

  function now() { return (window.performance && performance.now()) || Date.now(); }
  function canvasOf(w, h) { var c = document.createElement("canvas"); c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h)); return c; }
  function ctx2d(c) { return c.getContext("2d", { willReadFrequently: true }); }

  // ---------- image variants that rescue hard photos ----------
  function scaled(src, f) {
    var c = canvasOf(src.width * f, src.height * f), x = ctx2d(c);
    x.imageSmoothingEnabled = f < 1; x.drawImage(src, 0, 0, c.width, c.height); return c;
  }
  function rotated(src, deg) {
    var r = deg * Math.PI / 180, s = Math.abs(Math.sin(r)), co = Math.abs(Math.cos(r));
    var c = canvasOf(src.width * co + src.height * s, src.width * s + src.height * co), x = ctx2d(c);
    x.fillStyle = "#fff"; x.fillRect(0, 0, c.width, c.height);
    x.translate(c.width / 2, c.height / 2); x.rotate(r); x.drawImage(src, -src.width / 2, -src.height / 2); return c;
  }
  // grey + contrast stretch + Otsu threshold: helps faded, low contrast and coloured codes
  function binarised(src) {
    var c = canvasOf(src.width, src.height), x = ctx2d(c); x.drawImage(src, 0, 0);
    var im = x.getImageData(0, 0, c.width, c.height), d = im.data, n = d.length / 4, g = new Uint8ClampedArray(n), hist = new Array(256).fill(0), i;
    for (i = 0; i < n; i++) { var v = (d[i * 4] * 299 + d[i * 4 + 1] * 587 + d[i * 4 + 2] * 114) / 1000 | 0; g[i] = v; hist[v]++; }
    var sum = 0; for (i = 0; i < 256; i++) sum += i * hist[i];
    var sumB = 0, wB = 0, best = 0, th = 128;
    for (i = 0; i < 256; i++) { wB += hist[i]; if (!wB) continue; var wF = n - wB; if (!wF) break; sumB += i * hist[i];
      var mB = sumB / wB, mF = (sum - sumB) / wF, between = wB * wF * (mB - mF) * (mB - mF); if (between > best) { best = between; th = i; } }
    for (i = 0; i < n; i++) { var o = g[i] > th ? 255 : 0; d[i * 4] = d[i * 4 + 1] = d[i * 4 + 2] = o; d[i * 4 + 3] = 255; }
    x.putImageData(im, 0, 0); return c;
  }
  // local threshold (each pixel against the average around it): rescues dark, uneven and dim photos
  function adaptive(src) {
    var w = src.width, h = src.height, c = canvasOf(w, h), x = ctx2d(c); x.drawImage(src, 0, 0);
    var im = x.getImageData(0, 0, w, h), d = im.data, g = new Float64Array(w * h), I = new Float64Array((w + 1) * (h + 1)), i, yy, xx;
    for (i = 0; i < w * h; i++) g[i] = d[i * 4] * 0.299 + d[i * 4 + 1] * 0.587 + d[i * 4 + 2] * 0.114;
    for (yy = 0; yy < h; yy++) { var row = 0; for (xx = 0; xx < w; xx++) { row += g[yy * w + xx]; I[(yy + 1) * (w + 1) + xx + 1] = I[yy * (w + 1) + xx + 1] + row; } }
    var r = Math.max(8, Math.round(Math.min(w, h) / 16));
    for (yy = 0; yy < h; yy++) for (xx = 0; xx < w; xx++) {
      var x0 = Math.max(0, xx - r), y0 = Math.max(0, yy - r), x1 = Math.min(w, xx + r), y1 = Math.min(h, yy + r);
      var s = I[y1 * (w + 1) + x1] - I[y0 * (w + 1) + x1] - I[y1 * (w + 1) + x0] + I[y0 * (w + 1) + x0], mean = s / ((x1 - x0) * (y1 - y0));
      var o = g[yy * w + xx] < mean * 0.92 ? 0 : 255, k = (yy * w + xx) * 4; d[k] = d[k + 1] = d[k + 2] = o; d[k + 3] = 255;
    }
    x.putImageData(im, 0, 0); return c;
  }
  function gamma(src, g) {
    var c = canvasOf(src.width, src.height), x = ctx2d(c); x.drawImage(src, 0, 0);
    var im = x.getImageData(0, 0, c.width, c.height), d = im.data, lut = new Uint8ClampedArray(256);
    for (var i = 0; i < 256; i++) lut[i] = 255 * Math.pow(i / 255, g);
    for (i = 0; i < d.length; i += 4) { d[i] = lut[d[i]]; d[i + 1] = lut[d[i + 1]]; d[i + 2] = lut[d[i + 2]]; }
    x.putImageData(im, 0, 0); return c;
  }
  // overlapping windows: jsQR reads one code at a time and can be confused by codes side by side
  function windows(src) {
    var out = [], W = src.width, H = src.height;
    [0.5, 0.58].forEach(function (f) {
      for (var sx = 0; sx + f <= 1.0001; sx += 0.07) { var cw = Math.round(W * f), x0 = Math.round(W * sx), c = canvasOf(cw, H); ctx2d(c).drawImage(src, x0, 0, cw, H, 0, 0, cw, H); out.push({ c: c, x: x0, y: 0 }); }
    });
    [[1, 2], [2, 2], [3, 1], [3, 3]].forEach(function (g) {
      var cw = W / g[0], ch = H / g[1];
      for (var gy = 0; gy < g[1] * 2 - 1; gy++) for (var gx = 0; gx < g[0] * 2 - 1; gx++) {
        var x0 = Math.round(gx * cw / 2), y0 = Math.round(gy * ch / 2), c = canvasOf(cw, ch);
        ctx2d(c).drawImage(src, x0, y0, cw, ch, 0, 0, cw, ch); out.push({ c: c, x: x0, y: y0 });
      }
    });
    return out;
  }
  function sharpened(src) {
    var c = canvasOf(src.width, src.height), x = ctx2d(c);
    if ("filter" in x) { x.filter = "contrast(1.8) grayscale(1)"; x.drawImage(src, 0, 0); x.filter = "none"; return c; }
    x.drawImage(src, 0, 0); return c;
  }

  function jsqrOn(c) {
    if (typeof jsQR !== "function") return null;
    var x = ctx2d(c), im = x.getImageData(0, 0, c.width, c.height);
    return jsQR(im.data, im.width, im.height, { inversionAttempts: "attemptBoth" });
  }
  // paint over a found code so the next pass can find the one beside it
  function blank(c, loc, f) {
    if (!loc) return; var x = ctx2d(c), p = [loc.topLeftCorner, loc.topRightCorner, loc.bottomRightCorner, loc.bottomLeftCorner];
    var cx = 0, cy = 0; p.forEach(function (q) { cx += q.x / 4; cy += q.y / 4; });
    x.fillStyle = "#fff"; x.beginPath();
    p.forEach(function (q, i) { var px = (cx + (q.x - cx) * 1.25) / f, py = (cy + (q.y - cy) * 1.25) / f; if (i) x.lineTo(px, py); else x.moveTo(px, py); });
    x.closePath(); x.fill();
  }

  // ---------- decode every code in one canvas ----------
  function fromCanvas(src, budgetMs) {
    var t0 = now(), out = [], seen = {}, budget = budgetMs || 2500, bigArea = 0;
    var work = canvasOf(src.width, src.height); ctx2d(work).drawImage(src, 0, 0);
    function push(data, how) { if (data && !seen[data]) { seen[data] = 1; out.push({ data: data, how: how }); return true; } return false; }
    var passes = [
      ["photo", function (c) { return [c, 1]; }],
      ["higher contrast", function (c) { return [sharpened(c), 1]; }],
      ["black and white", function (c) { return [binarised(c), 1]; }],
      ["local contrast", function (c) { return [adaptive(c), 1]; }],
      ["glare reduced", function (c) { return [adaptive(gamma(c, 3)), 1]; }],
      ["enlarged", function (c) { return c.width < 700 ? [scaled(c, 2), 2] : null; }],
      ["reduced", function (c) { return c.width > 900 ? [scaled(c, 0.5), 0.5] : null; }],
      ["turned 90 degrees", function (c) { return [rotated(c, 90), 0]; }],
      ["straightened 15 degrees", function (c) { return [rotated(c, 15), 0]; }],
      ["straightened minus 15 degrees", function (c) { return [rotated(c, -15), 0]; }],
      ["black and white, enlarged", function (c) { return c.width < 900 ? [binarised(scaled(c, 2)), 2] : null; }]
    ];
    // Several codes: after each find, paint that code white and look again.
    // Rotated passes cannot map the corners back, so a find there ends the search.
    for (var round = 0; round < MAX_CODES; round++) {
      var hit = null;
      for (var i = 0; i < passes.length; i++) {
        if (round > 0 && i > 2) break;                     // later rounds only need the fast passes
        if (out.length && now() - t0 > budget) break;
        var v = passes[i][1](work); if (!v) continue;
        var r = jsqrOn(v[0]);
        if (r && r.data) { hit = { r: r, f: v[1], how: passes[i][0] }; break; }
      }
      if (!hit) break;
      if (hit.f && hit.r.location) { var L = hit.r.location, Q = [L.topLeftCorner, L.topRightCorner, L.bottomRightCorner, L.bottomLeftCorner], ar = 0;
        for (var qi = 0; qi < 4; qi++) { var A = Q[qi], B = Q[(qi + 1) % 4]; ar += A.x * B.y - B.x * A.y; }
        ar = Math.abs(ar) / 2 / (hit.f * hit.f);
        bigArea = Math.max(bigArea, ar / (work.width * work.height)); }
      if (!push(hit.r.data, hit.how) || !hit.f) break;
      blank(work, hit.r.location, hit.f);
    }
    // codes side by side, or a second code the passes above missed: read the picture in pieces
    if (out.length < MAX_CODES && now() - t0 < budget && !(out.length === 1 && bigArea > 0.12)) {
      var ws = windows(work);
      for (var j = 0; j < ws.length && now() - t0 < budget; j++) {
        var rr = jsqrOn(ws[j].c) || jsqrOn(binarised(ws[j].c));
        if (rr && rr.data) push(rr.data, "read in pieces");
      }
    }
    return out;
  }

  async function nativeAll(bitmapLike) {
    if (!("BarcodeDetector" in window)) return [];
    try {
      var fmts = await BarcodeDetector.getSupportedFormats(); if (fmts.indexOf("qr_code") < 0) return [];
      var det = new BarcodeDetector({ formats: ["qr_code"] });
      return (await det.detect(bitmapLike)).map(function (b) { return { data: b.rawValue, how: "browser decoder" }; });
    } catch (e) { return []; }
  }

  function loadImage(file) {
    return new Promise(function (ok, bad) {
      var url = URL.createObjectURL(file), im = new Image();
      im.onload = function () { URL.revokeObjectURL(url); ok(im); };
      im.onerror = function () { URL.revokeObjectURL(url); bad(new Error("That file is not an image this browser can open.")); };
      im.src = url;
    });
  }
  function toCanvas(im) {
    var f = Math.min(1, MAX_SIDE / Math.max(im.width, im.height)), c = canvasOf(im.width * f, im.height * f);
    ctx2d(c).drawImage(im, 0, 0, c.width, c.height); return c;
  }
  function merge(a, b) { var seen = {}, out = []; a.concat(b).forEach(function (r) { if (!seen[r.data]) { seen[r.data] = 1; out.push(r); } }); return out; }

  var pdfjs = null;
  async function pdfLib() {
    if (!pdfjs) {
      pdfjs = await import("/vendor/pdfjs-4.10.38.min.mjs");
      pdfjs.GlobalWorkerOptions.workerSrc = "/vendor/pdfjs-4.10.38.worker.min.mjs";
    }
    return pdfjs;
  }

  async function fromFile(file, onProgress) {
    if (!file) return [];
    var isPdf = file.type === "application/pdf" || /\.pdf$/i.test(file.name || "");
    if (!isPdf) {
      var im = await loadImage(file), c = toCanvas(im);
      var a = await nativeAll(c), b = fromCanvas(c);
      return merge(a, b).map(function (r) { r.page = 0; return r; });
    }
    var lib = await pdfLib(), buf = await file.arrayBuffer();
    var doc = await lib.getDocument({ data: buf, isEvalSupported: false }).promise, all = [], pages = Math.min(doc.numPages, 50);
    for (var p = 1; p <= pages; p++) {
      if (onProgress) onProgress(p, pages);
      var page = await doc.getPage(p), vp = page.getViewport({ scale: 1 });
      var scale = Math.min(3, MAX_SIDE / Math.max(vp.width, vp.height)), v2 = page.getViewport({ scale: scale });
      var cv = canvasOf(v2.width, v2.height), x = ctx2d(cv); x.fillStyle = "#fff"; x.fillRect(0, 0, cv.width, cv.height);
      await page.render({ canvasContext: x, viewport: v2 }).promise;
      merge(await nativeAll(cv), fromCanvas(cv, 1500)).forEach(function (r) { r.page = p; all.push(r); });
    }
    var seen = {}; return all.filter(function (r) { var k = r.data; if (seen[k]) return false; seen[k] = 1; return true; });
  }

  // ---------- what the code does, and what to watch for ----------
  var SHORT = { "bit.ly": "Bitly", "bitly.com": "Bitly", "tinyurl.com": "TinyURL", "t.co": "X (Twitter)", "goo.gl": "Google (old short links)", "ow.ly": "Hootsuite", "is.gd": "is.gd", "buff.ly": "Buffer", "rebrand.ly": "Rebrandly", "cutt.ly": "Cuttly", "shorturl.at": "ShortURL", "tiny.cc": "tiny.cc", "rb.gy": "rb.gy", "s.id": "s.id", "lnkd.in": "LinkedIn", "v.gd": "v.gd", "qr.io": "QR.io" };
  var QRS = { "qrco.de": "QR Code Generator (Bitly)", "l.ead.me": "QR Code Generator (Bitly)", "qr1.be": "QR TIGER", "me-qr.com": "ME-QR", "q.qrotto.com": "QRotto Dynamic", "qrfy.com": "Qrfy", "qrcodechimp.com": "QRCodeChimp", "hovercode.com": "Hovercode", "flowcode.com": "Flowcode" };
  var TWO = ["co.uk", "org.uk", "ac.uk", "gov.uk", "com.au", "net.au", "org.au", "co.nz", "co.in", "com.pk", "com.br", "co.jp", "com.mx", "com.tr", "co.za", "com.sg", "com.my", "com.cn", "com.hk", "co.kr", "com.sa", "com.ng"];
  // brands scammers copy most; a brand name in the address but not as the real domain is a classic trick
  var BRANDS = ["paypal", "apple", "icloud", "amazon", "microsoft", "office365", "outlook", "google", "facebook", "instagram", "whatsapp", "netflix", "usps", "fedex", "dhl", "ups", "irs", "chase", "wellsfargo", "bankofamerica", "citibank", "coinbase", "binance", "venmo", "zelle", "cashapp", "docusign", "dropbox", "paybyphone"];
  var RISKY_FILE = /\.(apk|exe|msi|dmg|pkg|scr|bat|cmd|ps1|vbs|js|jar|iso|zip|rar|7z)(\?|#|$)/i;
  var RISKY_TLD = ["zip", "mov", "top", "xyz", "click", "country", "gq", "tk", "ml", "cf", "ga", "work", "support", "rest", "cam", "icu", "monster", "sbs", "cfd"];

  function realDomain(host) {
    var p = host.split("."); if (p.length <= 2) return host;
    var last2 = p.slice(-2).join(".");
    return TWO.indexOf(last2) >= 0 ? p.slice(-3).join(".") : last2;
  }
  function analyse(data) {
    var items = [], level = "ok", t = String(data || "").trim(), kind = "text";
    function add(l, text) { items.push({ level: l, text: text }); if (l === "danger") level = "danger"; else if (l === "warn" && level !== "danger") level = "warn"; }
    if (/^(javascript|data|vbscript|file|intent):/i.test(t)) {
      add("danger", "This code holds a " + t.split(":")[0].toLowerCase() + ": address. Normal QR codes never need one; it can run code or open a hidden file. Do not open it.");
      return { verdict: "Do not open this code.", level: "danger", items: items, copy: t, kind: "script" };
    }
    if (/^https?:\/\//i.test(t) || /^[a-z0-9-]+(\.[a-z0-9-]+)+(\/\S*)?$/i.test(t)) {
      kind = "link";
      var u = null; try { u = new URL(/^https?:\/\//i.test(t) ? t : "https://" + t); } catch (e) { u = null; }
      if (!u) return { verdict: "This looks like a link, but it is not a valid address.", level: "warn", items: items, copy: t, kind: kind };
      var host = u.hostname.toLowerCase().replace(/^www\./, ""), dom = realDomain(host), name = dom.split(".")[0], tld = dom.split(".").pop();
      items.push({ level: "info", text: "Real domain: " + dom + (host !== dom ? " (the full address starts with " + host + ")" : "") });
      if (u.protocol === "http:") add("warn", "Not encrypted (http). Anyone on the same network could see or change the page.");
      if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.charAt(0) === "[") add("danger", "The address is a bare number, not a name. Real businesses almost never send people to one.");
      if (/(^|\.)xn--/.test(host)) add("danger", "The name uses lookalike letters from another alphabet (xn--). It can look like a famous site and be a different one.");
      if (/@/.test(t.replace(/^https?:\/\//i, "").split(/[/?#]/)[0])) add("danger", "There is an @ sign in the address. Everything before it is ignored: the real site is " + host + ".");
      var copied = BRANDS.filter(function (b) { return host.replace(/[-.]/g, "").indexOf(b) >= 0 && name.replace(/-/g, "") !== b; });
      if (copied.length) add("danger", "The address mentions " + copied[0] + ", but the real domain is " + dom + ". Copying a famous name like this is the most common QR scam.");
      if (RISKY_TLD.indexOf(tld) >= 0) add("warn", "The domain ends in ." + tld + ", an ending that is cheap to buy and common in scams. Not proof, but look twice.");
      if (host.split(".").length > 4) add("warn", "A long chain of names. Only the end counts: this site is " + dom + ".");
      if ((name.match(/-/g) || []).length >= 2 || /\d{3,}/.test(name)) add("warn", "The domain name is a jumble of words, dashes or numbers. Real brands usually have short, clean names.");
      if (RISKY_FILE.test(u.pathname)) add("danger", "The link downloads a file (" + u.pathname.split(".").pop() + "). A QR code on a poster or parking meter should never install anything.");
      var redirect = Array.from(u.searchParams.entries()).find(function (kv) { return /^(url|u|redirect|redirect_uri|next|target|dest|destination|goto|link)$/i.test(kv[0]) && /^https?:|^\/\//i.test(kv[1]); });
      if (redirect) { var to = ""; try { to = realDomain(new URL(redirect[1].replace(/^\/\//, "https://")).hostname.replace(/^www\./, "")); } catch (e) { }
        add("warn", "This link forwards you on to " + (to || "another site") + ". The site you land on is the one that matters."); }
      if (/(login|log-in|signin|sign-in|verify|account|password|wallet|payment|pay|billing|unlock|suspend)/i.test(u.pathname + u.search) && !/(^|\.)(google|apple|microsoft|amazon|paypal)\.com$/.test(dom))
        add("warn", "The address asks for a login, payment or account check. Type the company's address yourself instead of signing in through a scanned code.");
      var svc = QRS[host] || QRS[dom], shortName = SHORT[host] || SHORT[dom];
      if (svc) add("warn", "This code goes through " + svc + ", a QR service. The owner can change where it leads, and it can stop working or show an extra page if their plan ends.");
      else if (shortName) add("warn", "This is a short link from " + shortName + ". It hides the final address, so you cannot see where you will land.");
      else if (level === "ok") items.push({ level: "ok", text: "The code holds the website address itself, so it does not depend on a QR service and will not expire on its own." });
      if (u.protocol === "https:" && level === "ok") items.push({ level: "ok", text: "Encrypted (https)." });
      var verdict = level === "danger" ? "Warning signs of a scam. Do not open this link." : level === "warn" ? "Look twice before opening: see the notes below." : "No warning signs in the address. Still check that " + dom + " is the site you expect.";
      return { verdict: verdict, level: level, items: items, copy: u.href, kind: kind };
    }
    if (/^WIFI:/i.test(t)) {
      var ssid = ((t.match(/S:((?:\\.|[^;])*)/i) || [])[1] || "").replace(/\\(.)/g, "$1"), sec = (t.match(/T:([^;]*)/i) || [])[1] || "", pw = ((t.match(/P:((?:\\.|[^;])*)/i) || [])[1] || "").replace(/\\(.)/g, "$1");
      items.push({ level: "info", text: "WiFi network \"" + ssid + "\"" + (sec ? " (" + sec + ")" : "") + (pw ? ", password: " + pw : ", no password") + ". Your phone will ask before joining." });
      if (!sec || /nopass/i.test(sec)) add("warn", "An open network with no password. Others nearby can see unencrypted traffic.");
      items.push({ level: "info", text: "Join only networks you expect in this place. A copycat network with the same name can watch what you do." });
      return { verdict: "A WiFi network, not a website.", level: level === "ok" ? "info" : level, items: items, copy: pw || ssid, kind: "wifi" };
    }
    if (/^BEGIN:VCARD/i.test(t)) { items.push({ level: "info", text: "A contact card. Your phone will offer to save it as a contact." }); return { verdict: "A contact card, not a website.", level: "info", items: items, copy: t, kind: "contact" }; }
    if (/^BEGIN:VEVENT|^BEGIN:VCALENDAR/i.test(t)) { items.push({ level: "info", text: "A calendar event. Your phone will offer to add it." }); return { verdict: "A calendar event.", level: "info", items: items, copy: t, kind: "event" }; }
    if (/^mailto:/i.test(t)) { items.push({ level: "info", text: "Starts an email to " + t.slice(7).split("?")[0] + ". Nothing is sent until you press send." }); return { verdict: "An email draft.", level: "info", items: items, copy: t, kind: "email" }; }
    if (/^tel:/i.test(t)) { add("warn", "Calls " + t.slice(4) + ". Check the number before calling: premium numbers cost money."); return { verdict: "A phone call.", level: level, items: items, copy: t.slice(4), kind: "phone" }; }
    if (/^(smsto|sms):/i.test(t)) { var num = t.replace(/^(smsto|sms):/i, "").split(/[:?]/)[0]; add("warn", "Starts a text message to " + num + ". Check the number: short numbers can be paid services."); return { verdict: "A text message.", level: level, items: items, copy: num, kind: "sms" }; }
    if (/^geo:/i.test(t)) { items.push({ level: "info", text: "A map location. Your phone will open it in a maps app." }); return { verdict: "A location.", level: "info", items: items, copy: t, kind: "place" }; }
    if (/^(bitcoin|ethereum|litecoin|monero|tron|solana):/i.test(t) || /^(bc1|0x[0-9a-f]{40})/i.test(t)) {
      add("danger", "A crypto payment address. Payments cannot be reversed. Only pay if you started this payment yourself and the address matches exactly.");
      return { verdict: "A crypto payment request.", level: "danger", items: items, copy: t, kind: "crypto" };
    }
    items.push({ level: "info", text: "Plain text. Nothing opens when you scan it." });
    return { verdict: "Plain text.", level: "info", items: items, copy: t, kind: "text" };
  }

  root.QRRead = { fromFile: fromFile, fromCanvas: fromCanvas, analyse: analyse, realDomain: realDomain };
})(window);
