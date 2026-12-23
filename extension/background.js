/* INBOX background service worker.
   Polls the count endpoint on an alarm and shows the unopened count on
   the toolbar badge. The badge carries a number only, never content.
   Also receives the connect handoff from the INBOX connect page. */
importScripts("config.js");

var POLL_ALARM = "inbox-poll";

chrome.runtime.onInstalled.addListener(function () {
  chrome.alarms.create(POLL_ALARM, { periodInMinutes: 1 });
  refreshBadge();
});
chrome.runtime.onStartup.addListener(function () {
  chrome.alarms.create(POLL_ALARM, { periodInMinutes: 1 });
  refreshBadge();
});
chrome.alarms.onAlarm.addListener(function (alarm) {
  if (alarm.name === POLL_ALARM) refreshBadge();
});

chrome.runtime.onMessage.addListener(function (message) {
  if (message && message.type === "INBOX_REFRESH_BADGE") refreshBadge();
});

chrome.runtime.onMessageExternal.addListener(function (message, sender, sendResponse) {
  if (!message || message.type !== "INBOX_CONNECT") return;
  var auth = {
    address: message.address,
    sessionToken: message.sessionToken,
    expiresAt: message.expiresAt,
    publicKey: message.publicKey,
    secretKey: message.secretKey
  };
  chrome.storage.local.set({ inboxAuth: auth }, function () {
    refreshBadge();
    sendResponse({ ok: true });
  });
  return true;
});

function refreshBadge() {
  chrome.storage.local.get(["inboxAuth"], function (res) {
    var auth = res.inboxAuth;
    if (!auth || !auth.sessionToken || Date.now() > auth.expiresAt) {
      chrome.action.setBadgeText({ text: "" });
      return;
    }
    fetch(INBOX_API_BASE + "/api/count", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sessionToken: auth.sessionToken })
    }).then(function (r) { return r.json(); }).then(function (j) {
      if (typeof j.unopened === "number") {
        chrome.action.setBadgeBackgroundColor({ color: "#8c1a0e" });
        chrome.action.setBadgeText({ text: j.unopened > 0 ? String(j.unopened) : "" });
      }
    }).catch(function () { /* service unreachable: leave the badge as is */ });
  });
}
