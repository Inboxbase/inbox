"use strict";
/* INBOX popup: receive and send.
   Auth arrives from the connect page (see public/connect.js on the
   service): address, session token, and the derived encryption keypair,
   stored in chrome.storage.local on this device only. Decryption happens
   here, locally. Sending seals on this device: direct to the recipient
   public key when published, courier (split key) when it is not. */

var auth = null;

function $(id) { return document.getElementById(id); }
function api(path, body) {
  var opts = { method: body ? "POST" : "GET", headers: { "Content-Type": "application/json" } };
  if (body) opts.body = JSON.stringify(body);
  return fetch(INBOX_API_BASE + path, opts).then(function (r) {
    return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || ("HTTP " + r.status)); return j; });
  });
}
function shortAddr(a) { return a.slice(0, 6) + "..." + a.slice(-4); }
function setStatus(t) { $("status").textContent = t || ""; }

document.addEventListener("DOMContentLoaded", function () {
  chrome.storage.local.get(["inboxAuth"], function (res) {
    auth = res.inboxAuth || null;
    if (!auth || !auth.sessionToken || Date.now() > auth.expiresAt) {
      $("connect-view").style.display = "block";
      return;
    }
    $("box-view").style.display = "block";
    $("box-line").textContent = auth.address;
    loadInbox();
  });

  $("connect-btn").addEventListener("click", function () {
    var url = INBOX_API_BASE + "/connect?ext=" + chrome.runtime.id;
    chrome.tabs.create({ url: url });
    setStatus("Finish the two signatures in the tab that opened, then reopen this popup.");
  });

  $("send-btn").addEventListener("click", sendMessage);
});

function loadInbox() {
  api("/api/inbox", { sessionToken: auth.sessionToken }).then(function (res) {
    var list = $("mail-list");
    list.innerHTML = "";
    var waiting = res.messages.filter(function (m) { return !m.opened; }).length;
    $("count-line").innerHTML = "<b>" + waiting + "</b> sealed waiting";
    if (res.messages.length === 0) {
      list.innerHTML = '<p class="empty">Your box is open and empty.</p>';
      return;
    }
    res.messages.forEach(function (m) { list.appendChild(renderMessage(m)); });
  }).catch(function (e) { setStatus("Could not load your mail: " + e.message); });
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
  var secret = InboxCrypto.b64decode(auth.secretKey);
  var decrypt;
  if (m.mode === "direct") {
    decrypt = Promise.resolve().then(function () {
      return InboxCrypto.decryptDirect(m.ciphertext, m.nonce, m.senderPubKey, secret);
    });
  } else {
    decrypt = api("/api/release", { sessionToken: auth.sessionToken, messageId: m.id }).then(function (rel) {
      return InboxCrypto.decryptCourier(m.ciphertext, m.nonce, m.keyShareA, rel.keyShareB);
    });
  }
  decrypt.then(function (text) {
    bodyEl.textContent = text;
    bodyEl.style.display = "block";
    return api("/api/open", { sessionToken: auth.sessionToken, messageId: m.id });
  }).then(function () {
    chrome.runtime.sendMessage({ type: "INBOX_REFRESH_BADGE" });
    loadInbox();
  }).catch(function (e) {
    bodyEl.textContent = "Could not open: " + e.message;
    bodyEl.style.display = "block";
  });
}

function sendMessage() {
  var to = $("to").value.trim();
  var text = $("text").value;
  var out = $("send-status");
  if (!/^0x[0-9a-fA-F]{40}$/.test(to)) { out.textContent = "That recipient is not a wallet address."; return; }
  if (!text.trim()) { out.textContent = "Write a message first."; return; }
  out.textContent = "Sealing...";
  api("/api/pubkey?address=" + to).then(function (info) {
    var secret = InboxCrypto.b64decode(auth.secretKey);
    var payload;
    if (info.registered) {
      var enc = InboxCrypto.encryptDirect(text, info.publicKey, secret);
      payload = { from: auth.address, to: to, mode: "direct", ciphertext: enc.ciphertext, nonce: enc.nonce, senderPubKey: auth.publicKey };
    } else {
      var c = InboxCrypto.encryptCourier(text);
      payload = { from: auth.address, to: to, mode: "courier", ciphertext: c.ciphertext, nonce: c.nonce, keyShareA: c.keyShareA, keyShareB: c.keyShareB };
    }
    return api("/api/send", payload);
  }).then(function () {
    out.textContent = "Sealed and sent to " + shortAddr(to) + ".";
    $("text").value = "";
  }).catch(function (e) {
    out.textContent = "Could not send: " + e.message;
  });
}
