"use strict";
/* INBOX connect page. Performs the two wallet signatures (session and key
   derivation), publishes the encryption public key, and, when opened from
   the Chrome extension (?ext=<extension id>), hands the session and the
   derived key material to the extension with chrome.runtime.sendMessage.
   Without ?ext it simply confirms the connection on screen. */

function $(id) { return document.getElementById(id); }
function actionMessage(action, address, timestamp) {
  return "INBOX " + action + " v1\naddress: " + String(address).toLowerCase() + "\ntimestamp: " + timestamp;
}
function registerMessage(address, publicKey, timestamp) {
  return "INBOX register-key v1\naddress: " + String(address).toLowerCase() + "\npublicKey: " + publicKey + "\ntimestamp: " + timestamp;
}
function api(path, body) {
  var opts = { method: body ? "POST" : "GET", headers: { "Content-Type": "application/json" } };
  if (body) opts.body = JSON.stringify(body);
  return fetch(path, opts).then(function (r) {
    return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || ("HTTP " + r.status)); return j; });
  });
}
function setStatus(text, isErr) {
  var el = $("status");
  el.textContent = text;
  el.className = "status" + (isErr ? " err" : "");
}

$("connect-btn").addEventListener("click", function () {
  if (!window.ethereum) { setStatus("No wallet found in this browser.", true); return; }
  var address = null;
  var session = null;
  var keyPair = null;
  function sign(message) { return window.ethereum.request({ method: "personal_sign", params: [message, address] }); }
  setStatus("Connecting...");
  window.ethereum.request({ method: "eth_requestAccounts" }).then(function (accounts) {
    address = accounts[0];
    var ts = Date.now();
    return sign(actionMessage("session", address, ts)).then(function (sig) {
      return api("/api/session", { address: address, timestamp: ts, signature: sig });
    });
  }).then(function (s) {
    session = s;
    setStatus("Deriving your key...");
    return InboxCrypto.deriveKeyPair(sign, address);
  }).then(function (kp) {
    keyPair = kp;
    return api("/api/pubkey?address=" + address).then(function (info) {
      if (info.registered && info.publicKey === kp.publicKey) return null;
      var ts = Date.now();
      return sign(registerMessage(address, kp.publicKey, ts)).then(function (sig) {
        return api("/api/register-key", { address: address, publicKey: kp.publicKey, timestamp: ts, signature: sig });
      });
    });
  }).then(function () {
    var ext = new URLSearchParams(location.search).get("ext");
    var payload = {
      type: "INBOX_CONNECT",
      address: address,
      sessionToken: session.sessionToken,
      expiresAt: session.expiresAt,
      publicKey: keyPair.publicKey,
      secretKey: InboxCrypto.b64encode(keyPair.secretKey)
    };
    if (ext && window.chrome && chrome.runtime && chrome.runtime.sendMessage) {
      chrome.runtime.sendMessage(ext, payload, function () {
        setStatus("Connected. Your box is " + address + ". You can close this tab and open INBOX from your toolbar.");
      });
    } else {
      setStatus("Connected. Your box is " + address + ". Your public key is published and your mail is ready.");
    }
  }).catch(function (e) {
    setStatus("Could not connect: " + e.message, true);
  });
});
