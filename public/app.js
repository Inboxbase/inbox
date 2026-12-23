"use strict";
/* INBOX landing: receive only.
   Connect wallet, sign a session, derive the encryption keypair from a
   wallet signature, publish the public key if needed, then list and open
   the sealed mail waiting for this address. Sending lives in the Chrome
   extension; there is no compose form here by design. */

var state = { address: null, sessionToken: null, secretKey: null, publicKey: null };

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
function personalSign(message) {
  return window.ethereum.request({ method: "personal_sign", params: [message, state.address] });
}
function setStatus(text, isErr) {
  var el = $("status");
  el.textContent = text;
  el.className = "status" + (isErr ? " err" : "");
}
function shortAddr(a) { return a.slice(0, 6) + "..." + a.slice(-4); }

function refreshCounter() {
  api("/api/stats").then(function (s) { $("waiting").textContent = s.sealedWaiting; }).catch(function () {});
}
refreshCounter();
setInterval(refreshCounter, 15000);

$("connect-btn").addEventListener("click", function () {
  if (!window.ethereum) { setStatus("No wallet found in this browser. Install a wallet extension and reload.", true); return; }
  setStatus("Connecting...");
  window.ethereum.request({ method: "eth_requestAccounts" }).then(function (accounts) {
    state.address = accounts[0];
    var ts = Date.now();
    return personalSign(actionMessage("session", state.address, ts)).then(function (sig) {
      return api("/api/session", { address: state.address, timestamp: ts, signature: sig });
    });
  }).then(function (session) {
    state.sessionToken = session.sessionToken;
    setStatus("Deriving your key. One more signature, it never leaves this device...");
    return InboxCrypto.deriveKeyPair(personalSign, state.address);
  }).then(function (kp) {
    state.publicKey = kp.publicKey;
    state.secretKey = kp.secretKey;
    return api("/api/pubkey?address=" + state.address).then(function (info) {
      if (info.registered && info.publicKey === state.publicKey) return null;
      var ts = Date.now();
      return personalSign(registerMessage(state.address, state.publicKey, ts)).then(function (sig) {
        return api("/api/register-key", { address: state.address, publicKey: state.publicKey, timestamp: ts, signature: sig });
      });
    });
  }).then(function () {
    $("connect-box").style.display = "none";
    $("box").style.display = "block";
    $("my-address").textContent = "Your box: " + state.address;
    return loadInbox();
  }).catch(function (e) {
    setStatus("Could not open your box: " + e.message, true);
  });
});

function loadInbox() {
  return api("/api/inbox", { sessionToken: state.sessionToken }).then(function (res) {
    var list = $("mail-list");
    list.innerHTML = "";
    var waiting = res.messages.filter(function (m) { return !m.opened; }).length;
    $("box-status").textContent = waiting === 0
      ? "No sealed mail waiting. Your box is open and empty."
      : waiting + (waiting === 1 ? " sealed message is" : " sealed messages are") + " waiting for you.";
    if (res.messages.length === 0) {
      list.innerHTML = '<p class="empty">Nothing here yet. Anyone can leave sealed mail for this address.</p>';
      return;
    }
    res.messages.forEach(function (m) { list.appendChild(renderMessage(m)); });
  }).catch(function (e) {
    $("box-status").textContent = "Could not load your mail: " + e.message;
  });
}

function renderMessage(m) {
  var div = document.createElement("div");
  div.className = "msg" + (m.opened ? " opened" : "");
  var date = new Date(m.createdAt).toLocaleString();
  var html = '<div class="row"><div class="meta">From <b>' + shortAddr(m.from) + "</b> · " + date +
    (m.mode === "courier" ? " · courier" : "") + (m.opened ? " · opened" : " · sealed") + "</div>";
  if (!m.opened) html += '<button class="ghost">Open</button>';
  html += '</div><div class="body" style="display:none"></div>';
  div.innerHTML = html;
  var btn = div.querySelector("button");
  if (btn) btn.addEventListener("click", function () { openMessage(m, div); });
  return div;
}

function openMessage(m, div) {
  var bodyEl = div.querySelector(".body");
  var decrypt;
  if (m.mode === "direct") {
    decrypt = Promise.resolve().then(function () {
      return InboxCrypto.decryptDirect(m.ciphertext, m.nonce, m.senderPubKey, state.secretKey);
    });
  } else {
    decrypt = api("/api/release", { sessionToken: state.sessionToken, messageId: m.id }).then(function (rel) {
      return InboxCrypto.decryptCourier(m.ciphertext, m.nonce, m.keyShareA, rel.keyShareB);
    });
  }
  decrypt.then(function (text) {
    bodyEl.textContent = text;
    bodyEl.style.display = "block";
    return api("/api/open", { sessionToken: state.sessionToken, messageId: m.id });
  }).then(function () {
    refreshCounter();
    return loadInbox();
  }).catch(function (e) {
    bodyEl.textContent = "Could not open this message: " + e.message;
    bodyEl.style.display = "block";
  });
}
