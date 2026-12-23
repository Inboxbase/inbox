/* INBOX client crypto. Shared by the landing page (browser) and the E2E
   test (Node). Works with tweetnacl in both environments.

   Key derivation v1: the wallet signs a fixed domain message
   ("INBOX key derivation v1" plus the address). The signature bytes are
   hashed with SHA-512 (nacl.hash) and the first 32 bytes become the
   x25519 secret key. The same wallet always derives the same keypair, on
   any device, with no key material stored anywhere.

   Two delivery modes:
   - direct: the recipient has published an encryption public key. The
     sender seals with nacl.box to that key. The server never holds any
     key material for direct mail.
   - courier: the recipient has never connected, so no public key exists.
     The sender seals with a random one-time key (nacl.secretbox) and
     splits that key into two XOR shares. Share A is stored with the
     message; share B is stored in a separate server vault and released
     only after the recipient proves control of the address with a fresh
     wallet signature. Trust model, stated plainly: for courier mail the
     server is a key courier. It holds both shares in separate stores and
     could in principle recombine them. Once a wallet connects and
     publishes its own key, senders use direct mode and the server holds
     nothing. */
(function (root, factory) {
  var nacl = null;
  if (typeof module !== "undefined" && module.exports) {
    nacl = require("tweetnacl");
    module.exports = factory(nacl);
  } else {
    root.InboxCrypto = factory(root.nacl);
  }
})(typeof self !== "undefined" ? self : this, function (nacl) {
  "use strict";

  var KEY_DERIVATION_VERSION = "INBOX key derivation v1";

  // ---------- base64 (portable: Buffer in Node, atob/btoa in browser) ----------
  function b64encode(bytes) {
    if (typeof Buffer !== "undefined") return Buffer.from(bytes).toString("base64");
    var s = "";
    for (var i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
    return btoa(s);
  }
  function b64decode(str) {
    if (typeof Buffer !== "undefined") return new Uint8Array(Buffer.from(str, "base64"));
    var s = atob(str);
    var out = new Uint8Array(s.length);
    for (var i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
    return out;
  }
  function utf8Encode(str) {
    if (typeof Buffer !== "undefined") return new Uint8Array(Buffer.from(str, "utf8"));
    return new TextEncoder().encode(str);
  }
  function utf8Decode(bytes) {
    if (typeof Buffer !== "undefined") return Buffer.from(bytes).toString("utf8");
    return new TextDecoder().decode(bytes);
  }
  function hexToBytes(hex) {
    var h = hex.indexOf("0x") === 0 ? hex.slice(2) : hex;
    var out = new Uint8Array(h.length / 2);
    for (var i = 0; i < out.length; i++) out[i] = parseInt(h.substr(i * 2, 2), 16);
    return out;
  }
  function xorBytes(a, b) {
    var out = new Uint8Array(a.length);
    for (var i = 0; i < a.length; i++) out[i] = a[i] ^ b[i];
    return out;
  }

  function derivationMessage(address) {
    return KEY_DERIVATION_VERSION + "\naddress: " + String(address).toLowerCase();
  }

  /* signMessage: async (messageString) => signatureHex (personal_sign).
     Returns { publicKey: b64, secretKey: Uint8Array }. */
  function deriveKeyPair(signMessage, address) {
    return Promise.resolve(signMessage(derivationMessage(address))).then(function (sigHex) {
      var digest = nacl.hash(hexToBytes(sigHex));
      var secret = digest.slice(0, 32);
      var kp = nacl.box.keyPair.fromSecretKey(secret);
      return { publicKey: b64encode(kp.publicKey), secretKey: kp.secretKey };
    });
  }

  // ---------- direct mode (recipient key is published) ----------
  function encryptDirect(plaintext, recipientPubB64, senderSecretKey) {
    var nonce = nacl.randomBytes(nacl.box.nonceLength);
    var cipher = nacl.box(utf8Encode(plaintext), nonce, b64decode(recipientPubB64), senderSecretKey);
    if (!cipher) throw new Error("encryption failed");
    return { ciphertext: b64encode(cipher), nonce: b64encode(nonce) };
  }
  function decryptDirect(ciphertextB64, nonceB64, senderPubB64, recipientSecretKey) {
    var plain = nacl.box.open(b64decode(ciphertextB64), b64decode(nonceB64), b64decode(senderPubB64), recipientSecretKey);
    if (!plain) throw new Error("decryption failed");
    return utf8Decode(plain);
  }

  // ---------- courier mode (recipient never connected) ----------
  function encryptCourier(plaintext) {
    var key = nacl.randomBytes(nacl.secretbox.keyLength);
    var nonce = nacl.randomBytes(nacl.secretbox.nonceLength);
    var cipher = nacl.secretbox(utf8Encode(plaintext), nonce, key);
    var shareA = nacl.randomBytes(key.length);
    var shareB = xorBytes(key, shareA);
    return {
      ciphertext: b64encode(cipher),
      nonce: b64encode(nonce),
      keyShareA: b64encode(shareA),
      keyShareB: b64encode(shareB)
    };
  }
  function decryptCourier(ciphertextB64, nonceB64, shareAB64, shareBB64) {
    var key = xorBytes(b64decode(shareAB64), b64decode(shareBB64));
    var plain = nacl.secretbox.open(b64decode(ciphertextB64), b64decode(nonceB64), key);
    if (!plain) throw new Error("decryption failed");
    return utf8Decode(plain);
  }

  return {
    KEY_DERIVATION_VERSION: KEY_DERIVATION_VERSION,
    derivationMessage: derivationMessage,
    deriveKeyPair: deriveKeyPair,
    encryptDirect: encryptDirect,
    decryptDirect: decryptDirect,
    encryptCourier: encryptCourier,
    decryptCourier: decryptCourier,
    b64encode: b64encode,
    b64decode: b64decode
  };
});
