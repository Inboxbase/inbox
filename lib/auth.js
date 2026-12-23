"use strict";
/* INBOX: signed-request authentication.
   Every authenticated API call carries { address, timestamp, signature },
   where the signature is a personal_sign over a canonical action message.
   The server recovers the signer with viem and compares it to the claimed
   address. Timestamps must be fresh (plus or minus 5 minutes) so a captured
   request cannot be replayed later. */

var viem = require("viem");

var FRESH_MS = 5 * 60 * 1000;

function actionMessage(action, address, timestamp) {
  return "INBOX " + action + " v1\naddress: " + String(address).toLowerCase() + "\ntimestamp: " + timestamp;
}

function registerMessage(address, publicKey, timestamp) {
  return "INBOX register-key v1\naddress: " + String(address).toLowerCase() +
    "\npublicKey: " + publicKey + "\ntimestamp: " + timestamp;
}

function fresh(timestamp) {
  var ts = Number(timestamp);
  return Number.isFinite(ts) && Math.abs(Date.now() - ts) <= FRESH_MS;
}

async function verifySignature(address, message, signature) {
  if (!viem.isAddress(address) || typeof signature !== "string") return false;
  try {
    return await viem.verifyMessage({
      address: viem.getAddress(address),
      message: message,
      signature: signature
    });
  } catch (e) {
    return false;
  }
}

async function verifyAction(action, address, timestamp, signature) {
  if (!fresh(timestamp)) return false;
  return verifySignature(address, actionMessage(action, address, Number(timestamp)), signature);
}

async function verifyRegister(address, publicKey, timestamp, signature) {
  if (!fresh(timestamp)) return false;
  return verifySignature(address, registerMessage(address, publicKey, Number(timestamp)), signature);
}

module.exports = {
  actionMessage: actionMessage,
  registerMessage: registerMessage,
  verifyAction: verifyAction,
  verifyRegister: verifyRegister
};
