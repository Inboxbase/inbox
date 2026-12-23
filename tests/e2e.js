"use strict";
/* INBOX E2E test. Two throwaway wallets generated locally (never the
   dev's wallet):
     A: connects and registers its encryption key.
     B: never connected. Receives a courier message from A, then connects,
        releases share B with a fresh signature, decrypts the exact text,
        opens it, and the public stats move up and back down.
   Then B registers and A sends a direct message, decrypted client-side.
   Also checks the session flow (what the landing and the extension use)
   and the LAUNCH-GATED handle claim (403 HANDLE_LAUNCH_GATED).
   Run: INBOX_URL=http://127.0.0.1:8310 node tests/e2e.js */

var { generatePrivateKey, privateKeyToAccount } = require("viem/accounts");
var InboxCrypto = require("../public/inbox-crypto");
var authLib = require("../lib/auth");

var BASE = process.env.INBOX_URL || "http://127.0.0.1:8310";
var TEXT_COURIER = "INBOX E2E courier round trip: the vault doors open at dawn, bring the ledger.";
var TEXT_DIRECT = "INBOX E2E direct round trip: sealed to your own key, no courier.";

var failures = 0;
function check(name, cond, extra) {
  console.log((cond ? "PASS" : "FAIL") + "  " + name + (extra ? "  [" + extra + "]" : ""));
  if (!cond) failures++;
}
async function api(path, body, expectStatus) {
  var res = await fetch(BASE + path, {
    method: body ? "POST" : "GET",
    headers: { "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined
  });
  var json = await res.json().catch(function () { return {}; });
  if (!expectStatus && res.status >= 300) throw new Error(path + " -> " + res.status + " " + JSON.stringify(json));
  if (expectStatus && res.status !== expectStatus) throw new Error(path + " -> " + res.status + ", expected " + expectStatus);
  return json;
}
function signerFor(account) {
  return function (message) { return account.signMessage({ message: message }); };
}
async function signed(account, action) {
  var ts = Date.now();
  var sig = await account.signMessage({ message: authLib.actionMessage(action, account.address, ts) });
  return { address: account.address, timestamp: ts, signature: sig };
}
async function registerKey(account, keyPair) {
  var ts = Date.now();
  var sig = await account.signMessage({ message: authLib.registerMessage(account.address, keyPair.publicKey, ts) });
  return api("/api/register-key", { address: account.address, publicKey: keyPair.publicKey, timestamp: ts, signature: sig });
}

(async function main() {
  console.log("INBOX E2E against " + BASE);
  var A = privateKeyToAccount(generatePrivateKey());
  var B = privateKeyToAccount(generatePrivateKey());
  console.log("wallet A (sender, registers):", A.address);
  console.log("wallet B (never connected):  ", B.address);

  var stats0 = await api("/api/stats");
  console.log("stats before:", JSON.stringify(stats0));

  // A derives and registers its key.
  var kpA = await InboxCrypto.deriveKeyPair(signerFor(A), A.address);
  var reg = await registerKey(A, kpA);
  check("A registers its encryption key", reg.registered === true);
  var pub = await api("/api/pubkey?address=" + B.address);
  check("B has no published key (never connected)", pub.registered === false);

  // A sends a courier message to B (never connected).
  var courier = InboxCrypto.encryptCourier(TEXT_COURIER);
  var sent = await api("/api/send", {
    from: A.address, to: B.address, mode: "courier",
    ciphertext: courier.ciphertext, nonce: courier.nonce,
    keyShareA: courier.keyShareA, keyShareB: courier.keyShareB
  });
  check("courier message stored", !!sent.id, sent.id);
  var stats1 = await api("/api/stats");
  console.log("stats after courier send:", JSON.stringify(stats1));
  check("sealedWaiting +1", stats1.sealedWaiting === stats0.sealedWaiting + 1);
  check("totalSent +1", stats1.totalSent === stats0.totalSent + 1);

  // B connects: session (the flow the landing and extension use).
  var sessReq = await signed(B, "session");
  var session = await api("/api/session", sessReq);
  check("B opens a session with one signature", !!session.sessionToken);
  var count = await api("/api/count", { sessionToken: session.sessionToken });
  check("count endpoint: B has 1 unopened", count.unopened === 1, JSON.stringify(count));

  // B lists its box with the session token.
  var inbox = await api("/api/inbox", { sessionToken: session.sessionToken });
  var msg = inbox.messages.find(function (m) { return m.id === sent.id; });
  check("B sees the sealed message in its box", !!msg && msg.opened === false);
  check("listing carries share A only", !!msg.keyShareA && !msg.keyShareB);

  // Release must fail for a stranger (A tries to release B's share).
  var stranger = await signed(A, "release");
  await api("/api/release", Object.assign(stranger, { messageId: sent.id }), 403)
    .then(function () { check("stranger cannot release share B", true); })
    .catch(function (e) { check("stranger cannot release share B", false, e.message); });

  // B releases share B with a fresh signature and decrypts the exact text.
  var relReq = await signed(B, "release");
  var rel = await api("/api/release", Object.assign(relReq, { messageId: sent.id }));
  var plain = InboxCrypto.decryptCourier(msg.ciphertext, msg.nonce, msg.keyShareA, rel.keyShareB);
  check("B decrypts the exact original text", plain === TEXT_COURIER, JSON.stringify(plain));

  // B opens it; stats come back down.
  var openReq = await signed(B, "open");
  var opened = await api("/api/open", Object.assign(openReq, { messageId: sent.id }));
  check("B marks the message opened", opened.opened === true);
  var stats2 = await api("/api/stats");
  console.log("stats after open:", JSON.stringify(stats2));
  check("sealedWaiting back down", stats2.sealedWaiting === stats0.sealedWaiting);
  check("boxesOpened +1", stats2.boxesOpened === stats0.boxesOpened + 1);

  // B registers; A sends direct; B decrypts with its own derived key.
  var kpB = await InboxCrypto.deriveKeyPair(signerFor(B), B.address);
  await registerKey(B, kpB);
  var direct = InboxCrypto.encryptDirect(TEXT_DIRECT, kpB.publicKey, kpA.secretKey);
  var sent2 = await api("/api/send", {
    from: A.address, to: B.address, mode: "direct",
    ciphertext: direct.ciphertext, nonce: direct.nonce, senderPubKey: kpA.publicKey
  });
  var inbox2 = await api("/api/inbox", { sessionToken: session.sessionToken });
  var msg2 = inbox2.messages.find(function (m) { return m.id === sent2.id; });
  var plain2 = InboxCrypto.decryptDirect(msg2.ciphertext, msg2.nonce, msg2.senderPubKey, kpB.secretKey);
  check("direct round trip decrypts exactly", plain2 === TEXT_DIRECT, JSON.stringify(plain2));
  var open2 = await api("/api/open", { sessionToken: session.sessionToken, messageId: sent2.id });
  check("direct message opened via session", open2.opened === true);

  // Sending direct to an unregistered wallet must be refused.
  var C = privateKeyToAccount(generatePrivateKey());
  var badDirect = InboxCrypto.encryptDirect("x", kpB.publicKey, kpA.secretKey);
  await api("/api/send", {
    from: A.address, to: C.address, mode: "direct",
    ciphertext: badDirect.ciphertext, nonce: badDirect.nonce, senderPubKey: kpA.publicKey
  }, 400).then(function (j) {
    check("direct to unregistered wallet refused", j.error === "RECIPIENT_NOT_REGISTERED", j.error);
  }).catch(function (e) { check("direct to unregistered wallet refused", false, e.message); });

  // Handles are LAUNCH-GATED.
  var claim = await api("/api/handles/claim", { handle: "berta", address: B.address }, 403);
  check("handle claim is LAUNCH-GATED", claim.error === "HANDLE_LAUNCH_GATED", claim.error);

  var statsF = await api("/api/stats");
  console.log("stats final:", JSON.stringify(statsF));
  console.log(failures === 0 ? "E2E RESULT: PASS" : "E2E RESULT: FAIL (" + failures + ")");
  process.exit(failures === 0 ? 0 : 1);
})().catch(function (e) {
  console.error("E2E ERROR:", e.message);
  process.exit(1);
});
