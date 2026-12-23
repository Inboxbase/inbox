"use strict";
/* INBOX: the wallet mailbox for Base.
   - Every Base wallet already has mail. Anyone can send a sealed message
     to any wallet address, even one that has never connected. Only the
     owner's wallet signature opens it.
   - Direct mode: the recipient has published an x25519 encryption public
     key (derived client-side from a wallet signature, "INBOX key
     derivation v1"). Senders seal with nacl.box. The server stores only
     ciphertext and never holds key material.
   - Courier mode: the recipient has never connected, so no public key
     exists. The sender seals with a random one-time key and splits it
     into two XOR shares. Share A is stored with the message; share B is
     stored in a separate vault file and is released only after the
     recipient proves control of the address with a fresh signature.
     Trust model, plainly: for courier mail the server is a key courier.
     It holds both shares in separate stores and could in principle
     recombine them. Once a wallet connects and publishes its own key,
     senders use direct mode and the server holds nothing.
   - LAUNCH-GATED features (the $INBOX token does not exist yet): the
     anti-spam micro-fee and holder handles are structured in code and
     disabled. Nothing public claims they work today. */

var http = require("http");
var fs = require("fs");
var path = require("path");
var crypto = require("crypto");
var viem = require("viem");
var storeLib = require("./lib/store");
var auth = require("./lib/auth");

// ---------- optional .env in the app dir (never overrides real env) ----------
(function loadDotEnv() {
  try {
    var txt = fs.readFileSync(path.join(__dirname, ".env"), "utf8");
    txt.split(/\r?\n/).forEach(function (line) {
      var m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
      if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
    });
  } catch (e) { /* no .env: fine */ }
})();

var CONFIG = {
  port: parseInt(process.env.INBOX_PORT || "8310", 10),
  host: process.env.INBOX_HOST || "127.0.0.1",
  dataDir: process.env.INBOX_DATA_DIR || path.join(__dirname, "data")
};
fs.mkdirSync(CONFIG.dataDir, { recursive: true });

var store = storeLib.createStore(path.join(CONFIG.dataDir, "store.json"), {
  keys: {},        // address(lowercase) -> { publicKey, registeredAt }
  messages: [],    // sealed message records (no plaintext, no full keys)
  totalSent: 0,
  openedBoxes: []  // addresses that have opened at least one message
});
var vault = storeLib.createStore(path.join(CONFIG.dataDir, "vault.json"), {
  shares: {}       // messageId -> keyShareB (courier mode only)
});
var handles = storeLib.createStore(path.join(CONFIG.dataDir, "handles.json"), {
  handles: {}      // LAUNCH-GATED: handle -> address. Empty until launch.
});

// ---------- limits ----------
var MAX_BODY = 64 * 1024;
var MAX_CIPHERTEXT = 16384; // base64 chars; plaintext cap is about 12 KB
var MAX_MESSAGES_PER_BOX = 500;

// ---------- sessions (in memory, house pattern) ----------
// A client signs the "session" action once and receives a token good for
// SESSION_TTL. Mailbox actions (inbox, count, release, open) accept either
// a fresh action signature or a live session token for the same address.
var sessions = new Map(); // token -> { address, exp }
var SESSION_TTL = 2 * 3600 * 1000;
function sessionAddress(token) {
  if (typeof token !== "string" || !token) return null;
  var s = sessions.get(token);
  if (!s) return null;
  if (Date.now() > s.exp) { sessions.delete(token); return null; }
  return s.address;
}
async function resolveSigner(body) {
  var viaSession = sessionAddress(body.sessionToken);
  if (viaSession) return viaSession;
  return null;
}

// ---------- per-IP and per-sender rate limits (fixed window, in memory) ----------
var buckets = new Map(); // bucket|key -> { start, count }
var WINDOW_MS = 60 * 1000;
function allowed(bucket, key, max) {
  var k = bucket + "|" + key;
  var t = Date.now();
  var b = buckets.get(k);
  if (!b || t - b.start >= WINDOW_MS) { buckets.set(k, { start: t, count: 1 }); return true; }
  b.count++;
  return b.count <= max;
}
function clientIp(req) {
  var cf = req.headers["cf-connecting-ip"];
  if (cf) return String(cf);
  return (req.socket && req.socket.remoteAddress) || "unknown";
}

// ---------- helpers ----------
function sendJson(res, status, obj) {
  var body = JSON.stringify(obj);
  res.writeHead(status, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) });
  res.end(body);
}
function readBody(req) {
  return new Promise(function (resolve, reject) {
    var chunks = [];
    var size = 0;
    req.on("data", function (c) {
      size += c.length;
      if (size > MAX_BODY) { reject(new Error("BODY_TOO_LARGE")); req.destroy(); return; }
      chunks.push(c);
    });
    req.on("end", function () {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}")); }
      catch (e) { reject(new Error("BAD_JSON")); }
    });
    req.on("error", reject);
  });
}
function isB64OfLen(s, len) {
  if (typeof s !== "string" || s.length > 200) return false;
  try { return Buffer.from(s, "base64").length === len; } catch (e) { return false; }
}
function normAddr(a) { return viem.isAddress(a || "") ? a.toLowerCase() : null; }
function publicStats() {
  var d = store.get();
  var waiting = 0;
  d.messages.forEach(function (m) { if (!m.opened) waiting++; });
  return { sealedWaiting: waiting, totalSent: d.totalSent, boxesOpened: d.openedBoxes.length };
}

// LAUNCH-GATED: anti-spam micro-fee in $INBOX.
// The token does not exist yet, so no fee is charged in v1 and this flag
// must stay false. Structure only: at launch, a send to a stranger address
// will have to attach fee proof before the message is accepted, while
// sends between mutual contacts stay free. Never claim in public copy
// that the fee works today.
var SPAM_FEE_ENABLED = false; // LAUNCH-GATED

// ---------- API ----------
async function handleApi(req, res, url) {
  var p = url.pathname;

  if (p === "/api/stats" && req.method === "GET") {
    return sendJson(res, 200, publicStats());
  }

  if (p === "/api/pubkey" && req.method === "GET") {
    var addr = normAddr(url.searchParams.get("address"));
    if (!addr) return sendJson(res, 400, { error: "BAD_ADDRESS" });
    var rec = store.get().keys[addr];
    return sendJson(res, 200, {
      address: addr,
      registered: !!rec,
      publicKey: rec ? rec.publicKey : null
    });
  }

  if (p === "/api/handles/claim" && req.method === "POST") {
    // LAUNCH-GATED: holder handles open at token launch. The registry file
    // and this endpoint exist so the shape is fixed; claiming is closed.
    return sendJson(res, 403, { error: "HANDLE_LAUNCH_GATED", launchGated: true });
  }
  if (p === "/api/handles/resolve" && req.method === "GET") {
    var handle = String(url.searchParams.get("handle") || "").toLowerCase();
    var found = handles.get().handles[handle] || null;
    return sendJson(res, 200, { handle: handle, address: found, launchGated: true });
  }

  if (req.method !== "POST") return sendJson(res, 404, { error: "NOT_FOUND" });
  var body;
  try { body = await readBody(req); }
  catch (e) { return sendJson(res, 400, { error: e.message }); }
  var ip = clientIp(req);

  if (p === "/api/register-key") {
    if (!allowed("register", ip, 20)) return sendJson(res, 429, { error: "RATE_LIMITED" });
    var rAddr = normAddr(body.address);
    if (!rAddr) return sendJson(res, 400, { error: "BAD_ADDRESS" });
    if (!isB64OfLen(body.publicKey, 32)) return sendJson(res, 400, { error: "BAD_PUBLIC_KEY" });
    var okReg = await auth.verifyRegister(body.address, body.publicKey, body.timestamp, body.signature);
    if (!okReg) return sendJson(res, 401, { error: "BAD_SIGNATURE" });
    store.update(function (d) {
      d.keys[rAddr] = { publicKey: body.publicKey, registeredAt: new Date().toISOString() };
    });
    return sendJson(res, 200, { registered: true, address: rAddr });
  }

  if (p === "/api/send") {
    if (!allowed("send-ip", ip, 60)) return sendJson(res, 429, { error: "RATE_LIMITED" });
    var from = normAddr(body.from);
    var to = normAddr(body.to);
    if (!from || !to) return sendJson(res, 400, { error: "BAD_ADDRESS" });
    if (!allowed("send-from", from, 30)) return sendJson(res, 429, { error: "RATE_LIMITED" });
    if (typeof body.ciphertext !== "string" || body.ciphertext.length === 0 || body.ciphertext.length > MAX_CIPHERTEXT) {
      return sendJson(res, 400, { error: "BAD_CIPHERTEXT" });
    }
    if (!isB64OfLen(body.nonce, 24)) return sendJson(res, 400, { error: "BAD_NONCE" });
    if (SPAM_FEE_ENABLED) {
      // LAUNCH-GATED: verify the anti-spam fee proof here at launch.
      return sendJson(res, 403, { error: "SPAM_FEE_LAUNCH_GATED", launchGated: true });
    }
    var mode = body.mode;
    var record = {
      id: crypto.randomUUID(),
      to: to,
      from: from,
      mode: mode,
      ciphertext: body.ciphertext,
      nonce: body.nonce,
      createdAt: new Date().toISOString(),
      opened: false,
      openedAt: null
    };
    if (mode === "direct") {
      var recip = store.get().keys[to];
      if (!recip) return sendJson(res, 400, { error: "RECIPIENT_NOT_REGISTERED" });
      if (!isB64OfLen(body.senderPubKey, 32)) return sendJson(res, 400, { error: "BAD_SENDER_KEY" });
      record.senderPubKey = body.senderPubKey;
    } else if (mode === "courier") {
      if (!isB64OfLen(body.keyShareA, 32) || !isB64OfLen(body.keyShareB, 32)) {
        return sendJson(res, 400, { error: "BAD_KEY_SHARE" });
      }
      record.keyShareA = body.keyShareA;
      // Share B goes to the separate vault store, never into the message
      // record, and leaves the server only through /api/release after a
      // fresh signature from the recipient address.
      vault.update(function (v) { v.shares[record.id] = body.keyShareB; });
    } else {
      return sendJson(res, 400, { error: "BAD_MODE" });
    }
    var boxCount = 0;
    store.get().messages.forEach(function (m) { if (m.to === to) boxCount++; });
    if (boxCount >= MAX_MESSAGES_PER_BOX) return sendJson(res, 429, { error: "BOX_FULL" });
    store.update(function (d) { d.messages.push(record); d.totalSent++; });
    return sendJson(res, 200, { id: record.id, mode: mode, sealedWaiting: publicStats().sealedWaiting });
  }

  if (p === "/api/session") {
    if (!allowed("session", ip, 30)) return sendJson(res, 429, { error: "RATE_LIMITED" });
    var sAddr = normAddr(body.address);
    if (!sAddr) return sendJson(res, 400, { error: "BAD_ADDRESS" });
    var okSession = await auth.verifyAction("session", body.address, body.timestamp, body.signature);
    if (!okSession) return sendJson(res, 401, { error: "BAD_SIGNATURE" });
    var token = crypto.randomBytes(32).toString("hex");
    var exp = Date.now() + SESSION_TTL;
    sessions.set(token, { address: sAddr, exp: exp });
    return sendJson(res, 200, { sessionToken: token, address: sAddr, expiresAt: exp });
  }

  if (p === "/api/count") {
    // Count only, for the extension badge. No senders, no content.
    var cAddr = await resolveSigner(body);
    if (!cAddr) return sendJson(res, 401, { error: "BAD_SESSION" });
    var unopened = 0;
    store.get().messages.forEach(function (m) { if (m.to === cAddr && !m.opened) unopened++; });
    return sendJson(res, 200, { address: cAddr, unopened: unopened });
  }

  // Signed mailbox actions: inbox, release, open.
  var action = p === "/api/inbox" ? "inbox" : p === "/api/release" ? "release" : p === "/api/open" ? "open" : null;
  if (!action) return sendJson(res, 404, { error: "NOT_FOUND" });
  if (!allowed("signed", ip, 120)) return sendJson(res, 429, { error: "RATE_LIMITED" });
  var signer = await resolveSigner(body);
  if (!signer) {
    var claimed = normAddr(body.address);
    if (!claimed) return sendJson(res, 400, { error: "BAD_ADDRESS" });
    var ok = await auth.verifyAction(action, body.address, body.timestamp, body.signature);
    if (!ok) return sendJson(res, 401, { error: "BAD_SIGNATURE" });
    signer = claimed;
  }

  if (action === "inbox") {
    var list = store.get().messages
      .filter(function (m) { return m.to === signer; })
      .slice()
      .sort(function (a, b) { return a.createdAt < b.createdAt ? 1 : -1; })
      .map(function (m) {
        var out = {
          id: m.id, from: m.from, mode: m.mode, ciphertext: m.ciphertext,
          nonce: m.nonce, createdAt: m.createdAt, opened: m.opened
        };
        if (m.mode === "direct") out.senderPubKey = m.senderPubKey;
        if (m.mode === "courier") out.keyShareA = m.keyShareA;
        return out;
      });
    return sendJson(res, 200, { address: signer, messages: list });
  }

  var msg = null;
  store.get().messages.forEach(function (m) { if (m.id === body.messageId) msg = m; });
  if (!msg) return sendJson(res, 404, { error: "MESSAGE_NOT_FOUND" });
  if (msg.to !== signer) return sendJson(res, 403, { error: "NOT_YOUR_MAIL" });

  if (action === "release") {
    if (msg.mode !== "courier") return sendJson(res, 400, { error: "NOT_COURIER" });
    var shareB = vault.get().shares[msg.id];
    if (!shareB) return sendJson(res, 404, { error: "SHARE_NOT_FOUND" });
    return sendJson(res, 200, { id: msg.id, keyShareB: shareB });
  }

  if (action === "open") {
    store.update(function (d) {
      d.messages.forEach(function (m) {
        if (m.id === msg.id && !m.opened) {
          m.opened = true;
          m.openedAt = new Date().toISOString();
        }
      });
      if (d.openedBoxes.indexOf(signer) === -1) d.openedBoxes.push(signer);
    });
    return sendJson(res, 200, { id: msg.id, opened: true, stats: publicStats() });
  }

  return sendJson(res, 404, { error: "NOT_FOUND" });
}

// ---------- static (whitelist only) ----------
var STATIC = {
  "/": { file: path.join(__dirname, "public", "index.html"), type: "text/html; charset=utf-8" },
  "/index.html": { file: path.join(__dirname, "public", "index.html"), type: "text/html; charset=utf-8" },
  "/app.js": { file: path.join(__dirname, "public", "app.js"), type: "text/javascript; charset=utf-8" },
  "/connect": { file: path.join(__dirname, "public", "connect.html"), type: "text/html; charset=utf-8" },
  "/connect.html": { file: path.join(__dirname, "public", "connect.html"), type: "text/html; charset=utf-8" },
  "/connect.js": { file: path.join(__dirname, "public", "connect.js"), type: "text/javascript; charset=utf-8" },
  "/seal.png": { file: path.join(__dirname, "assets", "seal-official.png"), type: "image/png" },
  "/favicon.png": { file: path.join(__dirname, "assets", "icon-128.png"), type: "image/png" },
  "/inbox-crypto.js": { file: path.join(__dirname, "public", "inbox-crypto.js"), type: "text/javascript; charset=utf-8" },
  "/nacl.min.js": { file: path.join(__dirname, "node_modules", "tweetnacl", "nacl.min.js"), type: "text/javascript; charset=utf-8" }
};

var server = http.createServer(function (req, res) {
  var url;
  try { url = new URL(req.url, "http://localhost"); } catch (e) { return sendJson(res, 400, { error: "BAD_URL" }); }
  if (url.pathname.indexOf("/api/") === 0) {
    handleApi(req, res, url).catch(function (e) {
      console.error("api error", e);
      if (!res.headersSent) sendJson(res, 500, { error: "INTERNAL" });
    });
    return;
  }
  var entry = STATIC[url.pathname];
  if (!entry || req.method !== "GET") return sendJson(res, 404, { error: "NOT_FOUND" });
  fs.readFile(entry.file, function (err, buf) {
    if (err) return sendJson(res, 404, { error: "NOT_FOUND" });
    res.writeHead(200, { "Content-Type": entry.type, "Content-Length": buf.length, "Cache-Control": "no-store" });
    res.end(buf);
  });
});

server.listen(CONFIG.port, CONFIG.host, function () {
  console.log("INBOX listening on " + CONFIG.host + ":" + CONFIG.port + " (data: " + CONFIG.dataDir + ")");
});
